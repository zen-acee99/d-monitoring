# Survey Explorer 2 Handoff Report — File Upload, Storage, Serving & Binary Persistence Audit (`dict-monitoring`)

**Summary**: `dict-monitoring` has **zero object storage** (no Cloudflare R2, S3, Vercel Blob, Supabase Storage, or Firebase Storage SDK calls; no `multer`/`FormData` multipart routes; no runtime server-disk upload persistence). Instead, every uploaded PDF, `.p12`/`.pfx` certificate, and digital signature PNG/JPG image is encoded in-browser via `FileReader.readAsDataURL` or `btoa()`, sent as a Base64/data-URL string inside JSON payloads through Express/Vercel origin (`/api/index.ts`), and stored directly in Turso Cloud (`@libsql/client`) `TEXT` columns — consuming Vercel Fast Origin Transfer (FOT) on every upload, preview, download, and signing roundtrip, alongside ~5.3 MB of static PDFs/fonts/PNGs served from `public/`.

---

## 1. Observation

### 1.1 Architecture & Current Storage Stack (`package.json`, `api/index.ts`, `server/`, `.env.example`, `vercel.json.bak`)
- **Framework**: Vite + React SPA (`src/`) paired with an Express API (`server/index.ts`) wrapped for Vercel Serverless via `serverless-http` (`api/index.ts`) and Netlify (`netlify/functions/index.ts`). There are **no** Next.js `app/api/**` routes or React Server Actions.
- **No Object Storage Dependencies (`package.json:22-62`)**: Only `@libsql/client` (`^0.17.4`), `firebase` (`^12.18.0`, initialized in `src/config/firebase.ts` for Google Auth only — zero Firebase Storage usage), `pdf-lib`, `@signpdf/*`, `node-forge`, `jspdf`, `jszip`, `xlsx`, `html2canvas`, `qrcode`. No `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`, `multer`, `busboy`, or `@vercel/blob`.
- **No R2 Env Vars (`.env.example:1-23`)**: Only `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`, `PORT`, `GEMINI_API_KEY`, `APP_URL`, `VITE_SECONDARY_API_URL`, `VITE_PEER_VERCEL_URL`, `VITE_API_LOAD_BALANCE`.
- **Express Body Limits vs. Vercel Ceiling**:
  - `api/index.ts:83-84` and `server/index.ts:89-90`:
    ```ts
    app.use(express.json({ limit: "50mb" }));
    app.use(express.urlencoded({ extended: true, limit: "50mb" }));
    ```
  - `SigningWorkspace.tsx:5275` explicitly notes Vercel's serverless payload constraint:
    `// Uploading individually keeps each HTTP payload lean (<2MB, well within Vercel's 4.5MB ceiling)`
- **Vercel Function & Rewrite Config (`vercel.json.bak:38-47`)**: `api/index.ts` (`maxDuration: 60`, `memory: 1024`), rewrites `/api/(.*)` -> `/api/index` and `/(.*)` -> `/index.html`.
- **Content Security Policy (`api/index.ts:32-35`, `server/index.ts:36`, `vercel.json.bak:32-34`)**:
  ```
  default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' ...; style-src 'self' 'unsafe-inline' https:;
  img-src 'self' data: blob: https:; font-src 'self' data: https:; connect-src 'self' https: wss: ws:;
  frame-src 'self' blob: data: ...; object-src 'self' blob: data:; child-src 'self' blob: data:; frame-ancestors 'self';
  ```
  `https:` is already allowed in `connect-src`, `img-src`, and `font-src`, whereas `frame-src`, `object-src`, and `child-src` restrict to `'self' blob: data:` (except Google/Firebase domains in `frame-src`). Presigned R2 `PUT`/`GET` via `fetch()` uses `connect-src 'self' https:`. Direct `<iframe>`/`<object>` rendering of external `https://` R2 URLs would be blocked unless fetched as `Blob` (current pattern) or added to `frame-src`/`object-src`.
- **Disk Writes in `server/`**: Only a standalone script (`server/generate-ralph-dtr.ts:646,655,664`) uses `fs.writeFileSync` to write static sample PDFs into `public/`. No Express route reads or writes uploaded user files to disk.

---

### 1.2 Database Schema — Binary, Signature & Asset Columns (`server/schema.ts`)

| Table | `server/schema.ts` Lines | Binary / URL / File Metadata Columns | Current Storage Format |
|---|---|---|---|
| `dtr_storage` | `534-605` | `pdf_filename TEXT`, `pdf_filesize TEXT`, `pdf_data TEXT`, `has_p12 INTEGER DEFAULT 0`, `signature_image TEXT`, `signer_name TEXT`, `employee_signature_image TEXT`, `employee_has_p12 INTEGER DEFAULT 0`, `employee_signer_name TEXT`, `supervisor_signature_image TEXT`, `supervisor_has_p12 INTEGER DEFAULT 0`, `doc_type TEXT DEFAULT 'DTR'` | Base64 data URLs (`data:application/pdf;base64,...` and `data:image/png;base64,...`) stored inline in Turso SQLite `TEXT` |
| `signing_workspace_documents` | `671-691` | `id TEXT PRIMARY KEY`, `file_name TEXT NOT NULL`, `file_size TEXT`, `uploaded_at TEXT`, `uploaded_by TEXT`, `status TEXT DEFAULT 'pending'`, `target_personnel TEXT`, `required_signers TEXT`, `signers_matrix TEXT`, `scanned_info TEXT`, `pdf_data TEXT`, `province TEXT DEFAULT 'Regional Office'`, `section_division TEXT DEFAULT 'Regional Office V'`, `notes TEXT`, `has_p12 INTEGER DEFAULT 0`, `signature_image TEXT` | Full PDF (`pdf_data`) + visual stamp PNG/JPG (`signature_image`) stored inline as Base64 data URLs in `TEXT` |
| `dtr_generator` | `500-512` | `id TEXT PRIMARY KEY`, `user_Id TEXT`, `Name TEXT NOT NULL`, `p12 TEXT`, `p12_filename TEXT`, `p12_filesize INTEGER`, `p12_password TEXT`, `image_digiSigned TEXT` | Raw `.p12`/`.pfx` binary (`p12`, Base64/data URL), AES-256-GCM encrypted password (`p12_password`), signature image (`image_digiSigned`) |
| `users` | `397-421` (`404`) | `avatar_url TEXT` | Google OAuth `photoURL` (`https://lh3.googleusercontent.com/...`) synced via `POST /api/users/google-sync` |
| `administration` | `345-369` (`365`) | `avatar_url TEXT` | Google OAuth `photoURL` URL string |
| `user_presence` | `700-715` (`706`) | `avatar_url TEXT` | Online presence heartbeat `avatarUrl` URL string |

> No R2/object-storage key columns (e.g., `pdf_r2_key`, `p12_r2_key`, `signature_r2_key`) currently exist in `server/schema.ts`. Other tables (`projects`, `PROJECT_TABLES`, `dtr_user_setup`, `dtr_work_schedule_settings`, `module`, `app_metadata`) store structured JSON metadata/credentials only (confirmed via `server/routes/*.ts` audit).

---

### 1.3 Backend Endpoints Inventory (`server/routes/`)

#### A. `server/routes/dtrStorage.ts` (mounted at `/api/dtr-storage` and `/api/dtr/storage`)
- **`GET /events` (SSE)** (`server/routes/dtrStorage.ts:27-30`): Real-time SSE stream; strips `pdfDataUrl` / `pdf_data` from payloads before broadcasting.
- **`GET /`** (`server/routes/dtrStorage.ts:134-196`): Queries `DTR_STORAGE_LEAN_FIELDS` (`9+`) or `SELECT *` when `req.query.include_pdf === "true"` (`137`). **Important**: Even when `include_pdf !== "true"`, `DTR_STORAGE_LEAN_FIELDS` still selects `signature_image`, `employee_signature_image`, and `supervisor_signature_image` (Base64 PNG/JPG columns) on every list call.
- **`GET /database-capacity`** (`server/routes/dtrStorage.ts:199-258`): Inspects SQLite PRAGMA page stats and `SUM(length(pdf_data))` from `dtr_storage`.
- **`GET /:id`** (`server/routes/dtrStorage.ts:261-278`): `SELECT * FROM dtr_storage WHERE id = ?`, returning full `pdfDataUrl: row.pdf_data` through Vercel origin.
- **`POST /batch`** (`server/routes/dtrStorage.ts:281-499`) & **`POST /`** (`server/routes/dtrStorage.ts:502-735`): Accept JSON with `pdfDataUrl`, `signatureImage`, `employeeSignatureImage`, `supervisorSignatureImage`, validate/normalize filenames (fallback `${recordId}.pdf` for `SIGNING_WORKSPACE` or `DTR_${employeeName}.pdf`), upsert into `dtr_storage`. `POST /` omits `pdfDataUrl` in its response (`709`).
- **`PATCH /:id`** (`738-778`) & **`DELETE /:id`** (`781-800`): Metadata/status update (`SELECT ${DTR_STORAGE_LEAN_FIELDS}`) and row deletion.
- **Auth / Limits / Validation**: **No authentication or authorization middleware** on any `dtrStorage` route; no explicit file size or MIME checks beyond Express `50mb` JSON cap.

#### B. `server/routes/signingWorkspace.ts` (mounted at `/api/signing-workspace`)
- **`GET /events` (SSE)**: Real-time SSE broadcast (strips binary `pdfDataUrl`).
- **`GET /`** (`102-148`): `includePdf = req.query.include_pdf === "true"` (`105`) omits `pdf_data` by default, **but always returns `signature_image`**.
- **`GET /:id`** (`151-217`): `SELECT *` returns full `pdf_data`. If `pdf_data` is empty, queries `dtr_storage` by `id` and self-heals `signing_workspace_documents.pdf_data`.
- **`POST /`** (`220-320`): Upserts document JSON including `pdfDataUrl` and `signatureImage`. Enforces `pdfDataUrl` length `>= 50` chars when filename ends in `.pdf` (`241-253`). Returns `savedDoc` without `pdfDataUrl`.
- **`POST /batch`** (`323-417`), **`PUT /:id`** (`420-470`), **`DELETE /:id`** (`473-487`), **`POST /bulk-delete`** (`490-514`).
- **Auth / Limits**: **No authentication or authorization checks**; no explicit binary byte limit beyond Express `50mb` (and Vercel's 4.5 MB serverless limit).

#### C. `server/routes/dtrGenerator.ts` (mounted at `/api/dtr-generator`) + `server/services/pnpkiSigningService.ts`
- **`GET /`** (`60-101`): Filters `user_Id NOT LIKE 'g-%'`; omits `p12` unless `req.query.user_Id` is passed (`includeP12 = Boolean(user_Id)`), **but always returns `image_digiSigned`**. No caller auth check.
- **`GET /:id`** (`104-134`): Returns full row including `p12` Base64 and `image_digiSigned`. No caller auth check.
- **`POST /`** (`137-361`):
  - **Auth/Registration check (`258`)**: Verifies `cleanUserId` exists in `administration`, `users`, or `DEFAULT_USERS` (returns `403` otherwise); does **not** verify a bearer/session token.
  - **Size & Extension Validation**: `cleanP12.length > 14_000_000` ("Maximum P12 size is 10MB", `156-158`), filename `/\.(p12|pfx)$/i` (`159`), `cleanImage.length > 7_000_000` ("Maximum signature image size is 5MB", `168-173`).
  - **ID Convention**: `id || \`dtr-sig-${cleanUserId}\`` (`264`). Password encrypted with AES-256-GCM (`encryptP12Password` in `pnpkiSigningService.ts`).
- **`POST /p12-identity`** (`364-425`): Accepts inline `p12` Base64 or reads `dtr_generator.p12` from Turso to extract signer CN/certificate metadata via `getSignerIdentityFromP12()`.
- **`POST /sign-pdf`** (`428-742`):
  - Accepts `pdfBase64` (+ optional inline `p12` & `signatureImage`, or resolves them from `dtr_generator` by `profileId`/`user_Id`).
  - Validates user registration + optional `account_password` check.
  - Decodes `Buffer.from(pdfBase64, "base64")`, calls `signPdfBuffer()` (`pnpkiSigningService.ts:1597+` using `pdf-lib`, `@signpdf/signpdf`, `@signpdf/signer-p12`, and `node-forge`, embedding PNG/JPG signature image into `/AP /N`), and returns `signedPdfBase64: signedBuffer.toString("base64")` (`719`) directly in the JSON HTTP response.
- **`DELETE /:id`** (`745-767`): Deletes row from `dtr_generator` (no auth check).

#### D. Avatar / Metadata / Proxy Routes
- **`server/routes/users.ts`** (`/api/users`) & **`server/routes/administration.ts`** (`/api/administration`): Store Google `avatar_url` URL strings only (no avatar file upload endpoint).
- **`server/load-balancer.ts`**: Local dev reverse proxy (`:8080`) buffering request bodies (`682, 875`) and serving static assets by extension (`ASSET_EXTENSIONS` lines `107-129`).

---

### 1.4 Frontend Upload, Download, Signing & Export Flows (`src/`)

1. **API Load Balancing / Origin Multiplier (`src/services/api.ts:111-170`)**:
   - `ROUND_ROBIN_SHARED_PATHS` (`129-136`) alternates `/api/dtr-generator/sign-pdf`, `/api/dtr-generator/p12-identity`, `/api/dtr-storage`, and `/api/dtr/storage` across `VITE_SECONDARY_API_URL` / `VITE_PEER_VERCEL_URL` when configured, fanning binary traffic across peer Vercel origin deployments.
2. **Client-Side Caching (`src/data/dtrStorage.ts:1-276`)**:
   - `localStorage` key `dict_r5_dtr_storage_records_v1` explicitly **strips `pdfDataUrl`** to stay within browser storage quota, storing binaries in `inMemoryPdfCache` (`Map<string, string>`) and lazy-fetching via `dtrStorageApi.getRecord(id)`.
3. **Signing Workspace (`src/pages/SigningWorkspace.tsx`)**:
   - **Upload (`handleUploadScanned` at `5183`, `FileReader.readAsDataURL` at `1799-1802`)**: Reads local PDFs into `data:application/pdf;base64,...` and uploads each individually via `signingWorkspaceApi.saveDocument()` (`5318`), then **replicates the full `pdfDataUrl` again** via `dtrStorageApi.saveRecord()` (`5379`) with `module: "SIGNING_WORKSPACE"`, `docType: "AR"`.
   - **Single Sign (`signDocumentItem` at `4493`) & Bulk Sign (`executeBulkSigningOperation` at `5581`)**: Downloads PDF (`getDocument` / `getRecord` if missing), sends `pdfBase64` to `/api/dtr-generator/sign-pdf` via `signUploadedPersonnelPdfBytes()` (`src/utils/dtrVectorPdf.ts:4557-4677`), receives `signedPdfBase64`, then persists the signed PDF twice: `signingWorkspaceApi.saveDocument()` (`4805-4822`) and `dtrStorageApi.saveRecord()` (`4824-4826`), or micro-batches of 8 via `saveBatch` (`executeBulkSigningOperation`).
   - **Preview & Download (`handleBatchDownload` at `4295`, `getDocumentFile` at `4215`, `URL.createObjectURL` at `907, 959, 990, 4203, 4349`)**: Lazy-fetches Base64 PDF from `signingWorkspaceApi.getDocument(id)` (fallback `dtrStorageApi.getRecord(id)`), converts to `Blob` for single PDF download or `JSZip` archive download, or uses `generateWorkspaceFallbackPdfBytes()` (which fetches `/fonts/NotoSerif-Regular.ttf` and `/fonts/Roboto-Bold.ttf` at `248-249`).
4. **DTR Upload, Modal & Storage View (`src/components/dtr/`)**:
   - `DtrUploadModal.tsx:111-137, 218, 304`: Reads PDF (`readAsDataURL`), saves to `dtrStorageApi.saveRecord`.
   - `DtrPdfModal.tsx:32-97, 179`: Fetches `dtrStorageApi.getRecord(record.id)` for AR records when `pdfDataUrl` is absent, converts Base64 to `Blob` URL (`URL.createObjectURL`) for iframe/object preview & download.
   - `DtrStorageView.tsx:806-841, 948-1050, 1153`: For AR PDFs, fetches `dtrStorageApi.getRecord(item.id)` and signs via `signUploadedArPdfBytes()` (`src/utils/dtrVectorPdf.ts:2474-2631`, calling `/api/dtr-generator/sign-pdf`); for DTRs, generates vector PDF in-browser (preloading 4 TTF fonts from `/fonts/*` in `src/utils/dtrVectorPdf.ts:106-109`) and calls `/api/dtr-generator/sign-pdf` twice (employee pass `1079`, supervisor pass `1108`).
5. **DTR Generator & System Settings Profiles (`src/pages/DtrGenerator.tsx`, `src/pages/settings/SystemSettings.tsx`)**:
   - `.p12`/`.pfx` (`handleP12Upload` `DtrGenerator.tsx:729-751`; `SystemSettings.tsx:561-574`) and signature images (`handleSignatureImageUpload` `DtrGenerator.tsx:755-765`; `SystemSettings.tsx:631-637`) are read with `FileReader.readAsDataURL` and saved as JSON via `dtrGeneratorApi.saveSignatureProfile()` (`POST /api/dtr-generator`), alongside `handleMoveToPo` (`DtrGenerator.tsx:1676`) and `handleSaveToStorage` (`DtrGenerator.tsx:1836`) -> `POST /api/dtr-storage`.
6. **Ace DTR Combiner & Auto-Sign (`src/pages/AceDtrCombiner.tsx`, `src/utils/reneJaneAutoSign.ts`)**:
   - `AceDtrCombiner.tsx:232, 250` fetches `/DTR_Ace_M._Malto_September_2026.pdf` and `/AR_Ace_M._Malto_September_2026.pdf` from `public/` (`?v=${Date.now()}` cache-busting bypasses CDN cache!).
   - `reneJaneAutoSign.ts:607, 634` signs PDFs via `/api/dtr-generator/sign-pdf` and falls back to fetching `/signatures/rene-jane-r-buena-signature.png`.
7. **Other Browser-Only Exports/Imports (No Backend Binary Storage)**:
   - `ProjectDetail.tsx:155-226` & `ProjectConfig.tsx:780-849` & `RegionalCalendar.tsx:141-170`: Generate client-side XLSX (`xlsx`), PDF (`jspdf`), JSON, CSV, and `.ics` downloads via `Blob` + `URL.createObjectURL`. Project imports parse CSV/JSON/Excel client-side and post structured JSON rows to `/api/projects/*`.

---

### 1.5 Static Assets in `public/` (Served from Vercel Origin)

| Asset Path | File Size (Bytes) | Where Consumed |
|---|---|---|
| `/AR_Ace_M._Malto_September_2026.pdf` | `1,861,104` | `src/pages/AceDtrCombiner.tsx:250` (`fetch` with `?v=Date.now()`) |
| `/DTR_Ace_M._Malto_September_2026.pdf` | `278,963` | `src/pages/AceDtrCombiner.tsx:232` (`fetch` with `?v=Date.now()`) |
| `/DTR_RALPH_DELA_TORRE_September_2026.pdf` | `216,233` | Static sample PDF in `public/` (written by `server/generate-ralph-dtr.ts`) |
| `/fonts/NotoSerif-Italic.ttf` | `657,092` | `src/utils/dtrVectorPdf.ts:109` (`preloadFonts`) |
| `/fonts/NotoSerif-Regular.ttf` | `616,196` | `src/utils/dtrVectorPdf.ts:108`, `SigningWorkspace.tsx:248` |
| `/fonts/Roboto-Bold.ttf` | `514,260` | `src/utils/dtrVectorPdf.ts:107`, `SigningWorkspace.tsx:249` |
| `/fonts/Roboto-Regular.ttf` | `515,100` | `src/utils/dtrVectorPdf.ts:106` |
| `/bagong-pilipinas-logo.png` | `571,376` | `Login.tsx:252`, `UniversalReportModal.tsx:610`, `FreeWifiReportModal.tsx:625` |
| `/dict-logo.png` | `247,354` | `Login.tsx:240`, `Sidebar.tsx:171`, `UniversalReportModal.tsx:586`, `GatePassModule.tsx:1260`, `FreeWifiReportModal.tsx:601` |
| `/favicon.png` | `247,354` | `index.html` favicon |
| `/signatures/rene-jane-r-buena-signature.png` | `13,719` | `src/utils/reneJaneAutoSign.ts:634` |
| **Total `public/` binary footprint** | **~5,738,751 bytes (~5.47 MiB)** | Served from Vercel origin on page loads, PDF generation, and cache-busted fetches |

---

## 2. Logic Chain

1. **All persistent PDFs, `.p12` certificates, and signature images are stored inline in Turso SQLite (`TEXT` columns) and shuttled over Express JSON endpoints (`1.2`, `1.3`)** -> Base64 encoding inflates every binary by ~33%, hitting both Turso DB storage limits and Vercel Serverless Function payload limits (4.5 MB platform cap referenced at `SigningWorkspace.tsx:5275`, masked in local dev by Express's `50mb` limit at `api/index.ts:83`).
2. **Every document lifecycle action routes binary bytes through Vercel Serverless Origin (`api/index.ts`)**:
   - **Upload**: `SigningWorkspace.tsx` (`5318`, `5379`), `DtrUploadModal.tsx`, `DtrGenerator.tsx`, `SystemSettings.tsx` send full Base64 PDFs/`.p12`/PNGs in HTTP `POST` bodies -> **Vercel FOT ingress/compute + Turso write**. Even worse, `SigningWorkspace.tsx` writes every scanned/signed PDF **twice** (`signing_workspace_documents` + `dtr_storage`).
   - **View / Download**: `GET /api/signing-workspace/:id`, `GET /api/dtr-storage/:id`, `GET ...?include_pdf=true`, and `GET /api/dtr-generator` stream full Base64 PDFs and signature PNGs out of Turso through Vercel responses -> **Vercel FOT egress**. Furthermore, unscoped list queries (`GET /api/dtr-storage`, `GET /api/signing-workspace`, `GET /api/dtr-generator`) still return Base64 signature images on every list poll/load.
   - **Signing (`POST /api/dtr-generator/sign-pdf`)**: For each signed document, the browser uploads full Base64 PDF (+ optional `.p12`/signature PNG) to Vercel origin, `pnpkiSigningService.ts` signs it, Vercel returns full `signedPdfBase64` back to the browser (`1.3.C`), and the browser re-uploads the signed PDF to `signing-workspace` and `dtr-storage` (`1.4.3`).
3. **Static assets (`1.5`) add uncached FOT**: `AceDtrCombiner.tsx:232,250` fetches ~2.14 MB of static PDFs with `?v=${Date.now()}`, forcing origin re-fetches instead of CDN caching, alongside ~2.3 MB of `.ttf` fonts fetched on DTR/SigningWorkspace initialization.
4. **Auth & Security implications for R2 migration (`1.3`)**: Backend routes (`dtrStorage.ts`, `signingWorkspace.ts`, `dtrGenerator.ts` GET/DELETE) currently lack session/JWT verification, and `dtr_generator.p12` holds sensitive PNPKI private keys (decrypted server-side in `pnpkiSigningService.ts`). Moving `.p12` files to a public R2 bucket would expose private signing keys; official DTR/AR PDFs and `.p12` files require a **private R2 bucket** with short-lived presigned URLs (for PDFs) and backend-only R2 SDK reads/writes (for `.p12` and server-side PDF signing).

---

## 3. Caveats

- **Test files excluded**: Per mandatory exploration rules, all test files (`*.test.*`, `*.spec.*`, `__tests__/`, etc.) were strictly ignored.
- **Sibling peer project (`../dict-dtr-generator`)**: Referenced in `package.json:7` and `.env.example:16-21` (`VITE_SECONDARY_API_URL` / `VITE_PEER_VERCEL_URL`). It shares the same Turso endpoints (`SHARED_API_PREFIXES` in `src/services/api.ts:111-123`) and lives outside this workspace root, so its deployment must use compatible R2 schema/fallback logic (`pdf_data` / `pdf_r2_key`) if load-balanced.
- **External `avatar_url`**: Google OAuth photo URLs (`lh3.googleusercontent.com`) are stored as plain HTTPS strings in `users`, `administration`, and `user_presence`; there is no local avatar binary upload feature unless planned later.
- **Server-side R2 signing choice**: Since `pnpkiSigningService.ts` runs `@signpdf/signpdf` + `node-forge` on the server (`POST /api/dtr-generator/sign-pdf`), migrating PDFs to R2 without eliminating the signing roundtrip still sends Base64 PDFs through `/api/index.ts` unless `sign-pdf` optionally accepts/writes an R2 object key (`pdfR2Key` -> fetch from R2 on server -> write signed PDF directly back to R2 -> return key/URL to client).

---

## 4. Conclusion

There is currently **no R2/S3/blob object storage anywhere in `dict-monitoring`**. All binary persistence (`pdf_data`, `signature_image`, `employee_signature_image`, `supervisor_signature_image`, `p12`, `image_digiSigned`) lives inside Turso SQLite `TEXT` columns as Base64 data URLs and transits Vercel Serverless Functions (`api/index.ts`) on every upload, list, preview, download, and PDF signing operation.

### Primary Vercel Fast Origin Transfer (FOT) Reduction Targets for Cloudflare R2

| Priority | Target Data / Asset | Current Path & Columns | R2 Integration Strategy |
|---|---|---|---|
| **P0 (Highest FOT)** | Signing Workspace & DTR/AR PDFs | `signing_workspace_documents.pdf_data`, `dtr_storage.pdf_data` via JSON `POST`/`GET` Base64 + duplicate `SigningWorkspace.tsx` writes | Direct browser -> R2 via **presigned PUT URL**; view/download via **presigned GET URL** (or private custom domain). Add `pdf_r2_key TEXT` (+ `r2_bucket` / `storage_provider`) with read fallback to legacy `pdf_data`. Deduplicate dual `SigningWorkspace` + `dtr_storage` binary uploads by referencing the same R2 key. |
| **P0 (Signing Roundtrip)** | PDF Cryptographic Signing | `POST /api/dtr-generator/sign-pdf` accepts `pdfBase64` & returns `signedPdfBase64` | Support `sourceR2Key` / `targetR2Key` (or upload-back to R2 server-side) so Vercel does not serialize/return multi-MB Base64 JSON PDFs for bulk signing. |
| **P1 (List Payloads & Images)** | Signature Stroke Images | `dtr_generator.image_digiSigned`, `signing_workspace_documents.signature_image`, `dtr_storage.{signature_image,employee_signature_image,supervisor_signature_image}` returned on every `GET` list | Store PNG/JPG signature strokes in R2 (`sig_r2_key`), stop returning inline Base64 blobs in list endpoints (`DTR_STORAGE_LEAN_FIELDS`, `GET /api/signing-workspace`, `GET /api/dtr-generator`). |
| **P1 (Security Sensitive)** | PNPKI `.p12` Keystores | `dtr_generator.p12` (up to 10 MB Base64) | Store in **private R2 bucket only** (never public URLs); `dtrGenerator.ts` uploads/reads bytes via `@aws-sdk/client-s3` server-side only (`getSignerIdentityFromP12`, `signPdfBuffer`), or enforces auth before issuing access. |
| **P2 (Static Origin Assets)** | `public/` PDFs, Fonts, Logos (~5.47 MiB) | `public/*.pdf`, `public/fonts/*.ttf`, `public/*.png` (`AceDtrCombiner.tsx` `?v=Date.now()`) | Host immutable static PDFs/fonts/logos in a public CDN-cached R2 bucket (`r2.dev` / custom domain) and remove `?v=${Date.now()}` cache-busting on static sample PDFs. |

---

## 5. Verification Method

All observations above can be independently verified by inspecting the cited files and running grep checks:

1. **Confirm absence of existing S3/R2/multer/Blob storage**:
   - Inspect `package.json` (lines `22-62`) and `.env.example` (lines `1-23`).
   - Run ripgrep search across `server/`, `api/`, and `src/`:
     `rg -n "S3Client|PutObjectCommand|GetObjectCommand|getSignedUrl|multer|vercel/blob" server api src` -> expects zero matches.
2. **Confirm Turso binary columns**:
   - Inspect `server/schema.ts` lines `365`, `404`, `500-512` (`dtr_generator`), `534-605` (`dtr_storage`), `671-691` (`signing_workspace_documents`), `706` (`user_presence`).
3. **Confirm Express/Vercel limits & CSP**:
   - Inspect `api/index.ts` lines `32-35`, `83-84`; `server/index.ts` lines `36`, `89-90`; `vercel.json.bak` lines `32-47`.
4. **Confirm Base64 JSON routes & client dual-persistence**:
   - Inspect `server/routes/dtrStorage.ts` (`9+`, `134-196`, `199-278`, `281-735`), `server/routes/signingWorkspace.ts` (`102-320`), `server/routes/dtrGenerator.ts` (`60-134`, `156-264`, `364-425`, `428-742`), and `src/pages/SigningWorkspace.tsx` (`4804-4826`, `5318-5380`).
5. **Confirm `public/` asset footprint**:
   - List `public/`, `public/fonts/`, `public/signatures/` sizes and inspect `src/pages/AceDtrCombiner.tsx:232,250`, `src/utils/dtrVectorPdf.ts:106-109`, `src/pages/SigningWorkspace.tsx:248-249`, `src/utils/reneJaneAutoSign.ts:634`.
6. **Invalidation conditions**:
   - Any migration adding `@aws-sdk/client-s3` to `package.json`, R2 columns to `server/schema.ts`, R2 env vars to `.env.example`, or removing `pdf_data` Base64 reads/writes in `server/routes/{dtrStorage,signingWorkspace,dtrGenerator}.ts` invalidates the "no object storage" baseline.
