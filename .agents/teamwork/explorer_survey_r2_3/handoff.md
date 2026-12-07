# Survey Explorer 3 Handoff Report: Frontend, Static Assets, Config & Docs Inventory for Cloudflare R2 Integration

**Summary**: `dict-monitoring` is a **Vite 6 + React 19 SPA** (not Next.js — there is no `next.config.*` or `/_next/image`). Static assets in `public/` total **5,461,751 bytes (~5.21 MiB)** across 11 files (including a 1.86 MB sample AR PDF, 2.30 MB of TTF fonts, and 1.07 MB of PNG logos), while **all dynamic document/PDF/signature/`.p12` uploads and downloads currently serialize base64 data URLs inside JSON bodies over `/api/*` (`SigningWorkspace`, `DtrUploadModal`, `DtrStorageView`, `DtrPdfModal`, `DtrGenerator`, `SystemSettings`, `AceDtrCombiner`), with zero `FormData` or presigned-URL flows yet.

---

## 1. Observation

### 1.1 Framework, Build & Deployment Configuration (No Next.js)
- **Framework**: `package.json:2-74` and `vite.config.ts:1-28` confirm a **Vite 6.2.3 + React 19.0.1 + React Router 7.18.2** client SPA (`index.html:18` loads `/src/main.tsx`). No `next.config.*`, `next/image`, or `/_next/image` exists anywhere in the repository.
- **Deployment Configs**:
  - `vercel.json.bak:1-48` — Vercel v2 config with SPA rewrite `/(.*) -> /index.html` (line 46), `/api/(.*) -> /api/index` (line 45), `api/index.ts` function (`maxDuration: 60`, `memory: 1024`, lines 39-42), and security headers.
  - `netlify.toml:1-30` — Netlify build (`npm run build`, publish `dist`), `/api/* -> /.netlify/functions/index`, and identical CSP header.
  - **Content-Security-Policy** (`vercel.json.bak:33`, `netlify.toml:30`):
    - `img-src 'self' data: blob: https:;`
    - `font-src 'self' data: https:;`
    - `connect-src 'self' https: wss: ws:;`
    - `frame-src 'self' blob: data: https://accounts.google.com https://*.firebaseapp.com;`
    - `object-src 'self' blob: data:;`
    - `child-src 'self' blob: data:;`
    - Note: `https:` is allowed for `img-src`, `font-src`, and `connect-src`, **but NOT for `frame-src`, `object-src`, or `child-src`**.
- **Built Bundle Sizes (`dist/`, gitignored via `.gitignore:3`)**:
  - `dist/assets/index-3Gzis6wI.js`: **5,627,265 bytes** (~5.37 MiB)
  - `dist/assets/index-CRc27OGL.css`: **229,120 bytes** (~223.8 KiB)
  - `dist/assets/index.es--XNETTWO.js`: **159,715 bytes** (~156.0 KiB)
  - `dist/assets/purify.es-CAi2OJFm.js`: **30,469 bytes** (~29.8 KiB)
  - Plus copies of all 11 files from `public/`.
- **Firebase Config (`src/config/firebase.ts:10`)**: Declares `storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET || "monitoring-56cf1.firebasestorage.app"`, but only initializes `getAuth(app)` (line 19); Firebase Storage SDK is never imported or used.
- **`.env.example:1-22`**: Documents `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`, `PORT`, `GEMINI_API_KEY`, `APP_URL`, `VITE_SECONDARY_API_URL`, `VITE_PEER_VERCEL_URL`, `VITE_API_LOAD_BALANCE`. No R2/S3 environment variables exist yet.

---

### 1.2 Static Asset Inventory (`public/` & `assets/` & Embedded Assets)

`public/` contains **11 files totaling 5,461,751 bytes (~5.21 MiB)**. `assets/` contains only `assets/.aistudio/.gitignore` (2 bytes).

| Asset Path | Size (Bytes) | Human Size | Referenced By (File & Line) | Bandwidth / Migration Notes |
|---|---:|---:|---|---|
| `public/AR_Ace_M._Malto_September_2026.pdf` | 1,861,104 | 1.77 MiB | `src/pages/AceDtrCombiner.tsx:187,205,211,250` | Largest static asset; loaded via `<iframe>` and `fetch()` for re-signing |
| `public/fonts/NotoSerif-Italic.ttf` | 657,092 | 641.7 KiB | `src/utils/dtrVectorPdf.ts:109` | Preloaded on DTR Generator mount (`DtrGenerator.tsx:725`) |
| `public/fonts/NotoSerif-Regular.ttf` | 616,196 | 601.8 KiB | `src/utils/dtrVectorPdf.ts:108`, `src/pages/SigningWorkspace.tsx:248` | Preloaded on DTR Generator mount & fallback PDF generation |
| `public/bagong-pilipinas-logo.png` | 571,376 | 558.0 KiB | `src/pages/Login.tsx:252`, `src/components/freewifi/FreeWifiReportModal.tsx:625`, `src/components/reports/UniversalReportModal.tsx:610` | Uncompressed/high-res PNG rendered on Login & printable reports |
| `public/fonts/Roboto-Regular.ttf` | 515,100 | 503.0 KiB | `src/utils/dtrVectorPdf.ts:106` | Preloaded on DTR Generator mount |
| `public/fonts/Roboto-Bold.ttf` | 514,260 | 502.2 KiB | `src/utils/dtrVectorPdf.ts:107`, `src/pages/SigningWorkspace.tsx:249` | Preloaded on DTR Generator mount & fallback PDF generation |
| `public/DTR_Ace_M._Malto_September_2026.pdf` | 278,963 | 272.4 KiB | `src/pages/AceDtrCombiner.tsx:186,204,210,232` | Loaded via `<iframe>` and `fetch()` for re-signing |
| `public/dict-logo.png` | 247,354 | 241.6 KiB | `index.html:6-7`, `src/pages/Login.tsx:240`, `src/components/layout/Sidebar.tsx:171`, `src/components/gatepass/GatePassModule.tsx:1260`, `src/components/freewifi/FreeWifiReportModal.tsx:601`, `src/components/reports/UniversalReportModal.tsx:586` | Rendered on every authenticated page (Sidebar) and Login |
| `public/favicon.png` | 247,354 | 241.6 KiB | *Unreferenced in `index.html` or `src/`* (byte-identical size to `dict-logo.png`) | Dead/duplicate static asset |
| `public/DTR_RALPH_DELA_TORRE_September_2026.pdf` | 216,233 | 211.2 KiB | *Unreferenced in `src/`* (0 grep hits) | Unused sample PDF in `public/` |
| `public/signatures/rene-jane-r-buena-signature.png` | 13,719 | 13.4 KiB | `src/utils/reneJaneAutoSign.ts:634` | Fallback `fetch()` in client-side auto-sign; also duplicated inline as `RENE_JANE_SIGNATURE_BASE64` (`src/utils/reneJaneAutoSign.ts:16`) |
| **Missing Asset**: `/image.png` | N/A | N/A | `src/pages/Login.tsx:225` (`bg-[url('/image.png')]`), `src/pages/Dashboard.tsx:182` (`imgSrc="/image.png"`) | **Does not exist in `public/`** (404 / SPA fallback to `index.html`) |

*(Note: `DICT_Monitoring_System_User_Manual.docx` (1,161,551 bytes) sits at repo root, not in `public/`, so it is not served by Vite/Vercel.)*

---

### 1.3 Frontend Upload UIs (`<input type="file">`, Drag-and-Drop, `FileReader`)

There are **14 `<input type="file">` elements** and **2 drag-and-drop (`onDrop`) zones** in `src/`. **Zero** use `FormData` or presigned URLs; all read files client-side via `FileReader` (`readAsDataURL` / `readAsText`) or `file.arrayBuffer()`.

| Component / Page | Line(s) | Accepted Types & Mode | Processing & Persistence Path |
|---|---|---|---|
| `src/pages/SigningWorkspace.tsx` (`UploadModal`) | `2001` (`onDrop`), `2022` (`<input type="file" multiple>`), `1797-1804` (`fileToDataUrl`), `5288-5380` | `.pdf,.docx,.doc` (batch 100–200 files) | Scans PDF via `arrayBuffer()`, converts via `FileReader.readAsDataURL`, streams base64 JSON sequentially/2-workers to `POST /api/signing-workspace` (`signingWorkspaceApi.saveDocument`) & `POST /api/dtr-storage` (`dtrStorageApi.saveRecord`). Explicit comment at line `5275`: `// Uploading individually keeps each HTTP payload lean (<2MB, well within Vercel's 4.5MB ceiling)`. |
| `src/pages/SigningWorkspace.tsx` (`Attach Real PDF`) | `1669` (`<input type="file">`), `896-936` | `application/pdf` (single) | `fileToDataUrl` -> `signingWorkspaceApi.saveDocument` (`POST /api/signing-workspace` with `pdfDataUrl`). |
| `src/pages/SigningWorkspace.tsx` (`KeystoreManagerModal`) | `3473` (`<input type="file">`), `3254-3340` | `.p12,.pfx` (single) | `FileReader.readAsDataURL` -> `dtrGeneratorApi.getP12Identity` (`POST /api/dtr-generator/p12-identity`) -> `dtrGeneratorApi.saveSignatureProfile` (`POST /api/dtr-generator`). |
| `src/components/dtr/DtrUploadModal.tsx` (AR Quick Upload) | `385` (`<input type="file">`), `109-139`, `159-227` | `.pdf,application/pdf` (single) | `FileReader.readAsDataURL` -> `addDtrRecord` + `dtrStorageApi.saveRecord` (`POST /api/dtr-storage` with `pdfDataUrl`). |
| `src/components/dtr/DtrUploadModal.tsx` (DTR Upload) | `646` (`<input type="file">`), `109-139`, `229-318` | `.pdf,application/pdf` (single, optional) | `FileReader.readAsDataURL` -> `addDtrRecord` + `dtrStorageApi.saveRecord` (`POST /api/dtr-storage` with `pdfDataUrl`). |
| `src/pages/AceDtrCombiner.tsx` | `612` (`<input type="file" multiple>`), `739` (`onDrop`), `315-457` | `.pdf,application/pdf` (multi) | Calls `autoSignPdfWithReneJane(item.file)` -> `POST /api/dtr-generator/sign-pdf` (base64 PDF in JSON); keeps signed bytes & `URL.createObjectURL` **in-memory only** (not saved to DB). |
| `src/pages/DtrGenerator.tsx` (PNPKI `.p12`) | `2807` (`<input type="file">`), `729-752`, `793-810` | `.p12,.pfx,application/x-pkcs12` | `FileReader.readAsDataURL` -> `dtrGeneratorApi.saveSignatureProfile` (`POST /api/dtr-generator`). |
| `src/pages/DtrGenerator.tsx` (Signature Image) | `2933` (`<input type="file">`), `755-765`, `793-810` | `image/png,image/jpeg,image/webp,image/svg+xml` | `FileReader.readAsDataURL` -> stored in state & saved as `image_digiSigned` base64 via `POST /api/dtr-generator`. |
| `src/pages/settings/SystemSettings.tsx` (PNPKI `.p12`) | `2643` (Replace), `2669` (Upload), `551-575`, `712-730` | `.p12,.pfx` | `FileReader.readAsDataURL` -> client/server `getP12Identity` -> `dtrGeneratorApi.saveSignatureProfile`. |
| `src/pages/settings/SystemSettings.tsx` (Signature Image) | `2824` (Replace), `2850` (Upload), `622-638`, `712-730` | `image/png,image/jpeg` | `FileReader.readAsDataURL` -> `dtrGeneratorApi.saveSignatureProfile` (`image_digiSigned`). |
| `src/pages/ProjectDetail.tsx` (Project Data Import) | `655` (`<input type="file">`), `228-288` | `.pdf,.csv,.xlsx,.xls,.json` | Client-side parse only (`parsePdfFileToRecords`, `XLSX.read`, `file.text()`); sends parsed JSON rows to `projectApi.bulkImport`. |
| `src/pages/settings/ProjectConfig.tsx` (Config Import) | `2574` (`<input type="file">`), `974-985` | `.pdf,.csv,.json` | Client-side parse (`parsePdfFileToRecords` or `FileReader.readAsText`); sends JSON rows to backend. |

---

### 1.4 Document Viewers, PDF Generation, Downloads & E-Signatures

1. **PDF Viewers (`<iframe>` / `<object>` + Blob URLs)**:
   - `src/pages/SigningWorkspace.tsx:1624-1636` — Renders `<object data={`${blobUrl}#view=FitH&toolbar=1`} type="application/pdf">` wrapping `<iframe src={`${blobUrl}#view=FitH&toolbar=1`}>`. Fetches base64 `pdfDataUrl` on-demand via `signingWorkspaceApi.getDocument(id)` (`GET /api/signing-workspace/:id`) or `dtrStorageApi.getRecord(id)` (`GET /api/dtr-storage/:id`) at lines `1008-1018`, decodes `atob`, creates `Blob` URL (`lines 945-997`).
   - `src/components/dtr/DtrPdfModal.tsx:398-403` — Renders `<iframe src={`${blobUrl}#page=1&toolbar=1`}>` for AR PDFs fetched via `dtrStorageApi.getRecord(id)` (`line 77`, cached in `inMemoryPdfCache` in `src/data/dtrStorage.ts:74-84`), or renders HTML Form 48 preview (`lines 430-712`).
   - `src/pages/AceDtrCombiner.tsx:1028-1032, 1444-1448` — Renders `<iframe src={currentPdfUrl}>` pointing either to `/${dtrPdfFilename}?v=...` / `/${arPdfFilename}?v=...` in `public/` or to an in-memory `blob:` URL.

2. **PDF Generation & Cryptographic Signing Flows**:
   - `src/utils/dtrVectorPdf.ts:1,102-123,149,1079,1108,1150-1175,2513,2618,4677` — Uses `jsPDF` + `pdf-lib` + `/fonts/*.ttf` (`preloadFonts()`), then sends base64 PDF to `dtrGeneratorApi.signPdfDocument` (`POST /api/dtr-generator/sign-pdf`) and triggers `<a download>` from `URL.createObjectURL(blob)`.
   - `src/pages/DtrGenerator.tsx:1760-1966` — Generates Form 48 PDF (with optional `signPdfDocument` call), converts to `data:application/pdf;base64,...`, and persists via `addDtrRecord` -> `POST /api/dtr-storage`.
   - `src/pages/SigningWorkspace.tsx:244-278,4126-4365,4620-4837,5580-5710` — Fetches remote PDFs (`getDocument`/`getRecord`), signs via `dtrGeneratorApi.signPdfDocument`, saves base64 `pdfDataUrl` back via `signingWorkspaceApi.saveDocument` / `saveBatch` and `dtrStorageApi.saveRecord` / `saveBatch`. Supports single download (`handleDownload`) and ZIP batch download via `JSZip` (`handleBatchDownload`, line `4315`).
   - `src/utils/reneJaneAutoSign.ts:16,607-698` — Calls `dtrGeneratorApi.signPdfDocument` with `RENE_JANE_SIGNATURE_BASE64`; falls back to client-side `pdf-lib` fetching `/signatures/rene-jane-r-buena-signature.png` (line `634`).
   - `src/components/gatepass/GatePassModule.tsx:50-51,632-667` — Renders HTML sheet to PNG via `html2canvas` (`toDataURL("image/png")`) and exports A4 PDF via `jsPDF.save(...)` locally.
   - `src/utils/projectPdfExportImport.ts:1,39,189` — Exports/parses project records using `jsPDF` locally (`doc.save(filename)`).

3. **Non-PDF Downloads (All Client-Side Generated)**:
   - Excel (`.xlsx`) via `XLSX.writeFile`: `src/pages/ProjectDetail.tsx:157,210`, `src/utils/freewifiReportGenerator.ts:259`, `src/utils/dtrUtils.ts:969`, `src/utils/universalReportGenerator.ts:180`.
   - CSV / JSON / ICS / QR PNG (`URL.createObjectURL` or `data:` URI `<a download>`): `src/pages/ProjectDetail.tsx:160-183,217-225`, `src/pages/settings/ProjectConfig.tsx:798-849`, `src/pages/RegionalCalendar.tsx:162-169`, `src/pages/UrlShortener.tsx:90-122,188-196` (QR `<canvas>` `toDataURL("image/png")`).

4. **All `<img>` Rendering & E-Signature Capture/Rendering**:
   - **Static Logos (`public/`)**:
     - `/dict-logo.png`: `Sidebar.tsx:171`, `Login.tsx:240`, `GatePassModule.tsx:1260`, `FreeWifiReportModal.tsx:601`, `UniversalReportModal.tsx:586` (plus `index.html:6-7`).
     - `/bagong-pilipinas-logo.png`: `Login.tsx:252`, `FreeWifiReportModal.tsx:625`, `UniversalReportModal.tsx:610`.
   - **Broken Image Ref**: `/image.png` in `Login.tsx:225` and `Dashboard.tsx:182`.
   - **Signature Images (Base64 from Turso `dtr_generator.image_digiSigned` / `dtr_storage`)**:
     - `src/pages/DtrGenerator.tsx:2958,3795,3814`
     - `src/pages/settings/SystemSettings.tsx:2809,2867`
     - `src/components/dtr/DtrPdfModal.tsx:651,685`
     - `src/components/gatepass/GatePassModule.tsx:1652,1664`
     - Note: There is **no** freehand drawing `<canvas>` signature pad (`SignaturePad`); e-signatures are uploaded PNG/JPG files stored as base64 in `dtr_generator.image_digiSigned` and paired with `.p12` keystores.
   - **Other `<img>`**: `src/pages/UrlShortener.tsx:365` (client-generated QR data URL). External map tiles in `src/components/maps/GeoMap.tsx:15,19` load directly from `server.arcgisonline.com` (never hit Vercel origin).

5. **Frontend API Client Endpoints Carrying Binary/Base64 Payloads (`src/services/api.ts`)**:
   - `dtrGeneratorApi` (`lines 734-892`): `GET/POST /api/dtr-generator`, `POST /api/dtr-generator/p12-identity`, `POST /api/dtr-generator/sign-pdf` (accepts `pdfBase64`, returns `signedPdfBase64`).
   - `dtrStorageApi` (`lines 1147-1300`): `GET /api/dtr-storage`, `GET /api/dtr-storage/:id` (returns `pdfDataUrl`), `POST /api/dtr-storage`, `POST /api/dtr-storage/batch` (accepts `pdfDataUrl` and signature images).
   - `signingWorkspaceApi` (`lines 1303-1428`): `GET /api/signing-workspace` (`include_pdf` optional), `GET /api/signing-workspace/:id` (returns `pdfDataUrl`/`pdf_data`), `POST /api/signing-workspace`, `POST /api/signing-workspace/batch`, `PUT /api/signing-workspace/:id`.
   - Cross-Vercel load balancer (`src/services/api.ts:111-372`): Routes `SHARED_API_PREFIXES` (including `/api/dtr-generator`, `/api/dtr-storage`, `/api/signing-workspace`) across `VITE_SECONDARY_API_URL` / `VITE_PEER_VERCEL_URL`!

---

### 1.5 Documentation & Prior Project Summaries
- `DICT_Monitoring_System_User_Manual.md:47,63` — Architecture Mermaid diagram already depicts `P["Cloudflare R2 / S3 Object Storage"]` in the Data Layer (not yet implemented in code) and references `https://r5-monitoring.vercel.app`.
- `PROJECT.md:1-25` & `.agents/teamwork/handoff.md:1-62` — Document prior M1/M2 work on PDF Signing Failure Resolution (`pnpkiSigningService.ts`, `dtrVectorPdf.ts`, `SigningWorkspace.tsx`, Section D disbursement voucher targeting, widget deduplication). No `README.md` or `docs/` directory exists.

---

## 2. Logic Chain

1. **Why Vercel Fast Origin Transfer is currently consumed (Frontend & Static side)**:
   - **Static Origin Hits (`public/` + `dist/`)**: Every cold load of the SPA serves a **5.63 MB** main JS bundle (`dist/assets/index-3Gzis6wI.js`), **247 KB** `dict-logo.png` on every page (`Sidebar.tsx:171`), **571 KB** `bagong-pilipinas-logo.png` on Login/Reports, **2.30 MB** of TTF fonts (`NotoSerif-*`, `Roboto-*`) on DTR Generator / fallback PDFs (`dtrVectorPdf.ts:106-109`, `SigningWorkspace.tsx:248-249`), and **2.36 MB** of static sample PDFs in `public/` (`AR_Ace_M._Malto_September_2026.pdf` = 1.86 MB, `DTR_Ace_M._Malto_September_2026.pdf` = 279 KB, `DTR_RALPH_DELA_TORRE_September_2026.pdf` = 216 KB).
   - **Dynamic API Origin Hits (Biggest Bandwidth & Payload Risk)**: `SigningWorkspace.tsx`, `DtrUploadModal.tsx`, `DtrStorageView.tsx`, `DtrPdfModal.tsx`, `DtrGenerator.tsx`, and `SystemSettings.tsx` encode uploaded PDFs, signed PDFs, signature PNGs, and `.p12` keystores as base64 data URLs and send/receive them through Vercel Serverless Functions (`/api/signing-workspace*`, `/api/dtr-storage*`, `/api/dtr-generator*`), forcing every upload and every view/download through Vercel Origin (and hitting Vercel's 4.5 MB request/response limit, as noted at `SigningWorkspace.tsx:5275`).
2. **No Next.js Image Proxy**: Confirmed from `package.json`, `vite.config.ts`, and `index.html` that there is no `next.config.*` or `/_next/image`; offloading static assets to R2 means serving via an R2 custom domain / public URL (e.g., `VITE_R2_PUBLIC_URL`) instead of relative `/...` paths from Vercel's `dist/` output, plus replacing base64 JSON PDF/file transfers with R2 presigned URLs (direct browser-to-R2 PUT/GET) or R2-backed URLs.
3. **CSP Constraint for Direct R2 PDF Viewing**: From `vercel.json.bak:33` and `netlify.toml:30`, `img-src`, `font-src`, and `connect-src` allow `https:`, so R2-hosted images, fonts, and `fetch()` calls (including presigned PUT/GET) are permitted by CSP. However, `frame-src`, `object-src`, and `child-src` omit `https:` (`'self' blob: data:` only). Therefore, if `<iframe src>` (`DtrPdfModal.tsx:400`, `AceDtrCombiner.tsx:1029,1445`) or `<object data>` (`SigningWorkspace.tsx:1626`) is pointed directly at an `https://` R2 URL, CSP will block it unless either (a) the frontend fetches the R2 URL via `fetch()` (using `connect-src https:`) and wraps it in a `blob:` URL (matching existing `createObjectURL` viewer logic), or (b) the R2 public domain / `https:` is added to `frame-src`/`object-src`/`child-src` in `vercel.json.bak`/`netlify.toml`.
4. **Cross-Vercel Load Balancing Interaction**: `src/services/api.ts:111-372` distributes `/api/dtr-generator`, `/api/dtr-storage`, and `/api/signing-workspace` calls across peer Vercel deployments. Once objects live in a shared Cloudflare R2 bucket and metadata/keys live in shared Turso DB, any peer Vercel node can read/sign/presign the exact same R2 object keys seamlessly — whereas previously base64 payloads had to fit inside serverless JSON bodies.

---

## 3. Caveats

- **Test files excluded**: Per mandatory instructions, `tests/` and all `*.test.*`/`*.spec.*` files were not read.
- **Backend route internals out of scope**: Exact Turso column schemas and server-side implementations of `/api/dtr-storage`, `/api/signing-workspace`, and `/api/dtr-generator` (e.g., how `sign-pdf` reads `pdfBase64` or `profileId`) are assumed to be mapped by Survey Explorers 1 & 2.
- **`vercel.json` vs `vercel.json.bak`**: Only `vercel.json.bak` and `netlify.toml` exist at repo root; active Vercel project settings may also be configured in the Vercel dashboard.
- **Dual-repo peer (`dict-dtr-generator`)**: `package.json:7` and `.env.example:16-21` reference a sibling `../dict-dtr-generator` repo that shares `/api/*` endpoints; changes to `/api/*` contracts or R2 storage keys should stay compatible if cross-Vercel failover is used.

---

## 4. Conclusion

To eliminate Vercel Fast Origin Transfer consumption from the frontend and static layer:

1. **Dynamic Document Storage & Transfer (Primary Win)**:
   - Migrate base64 `pdfDataUrl` payloads in `SigningWorkspace.tsx` (`UploadModal`, `Attach Real PDF`, `handleDownload`, `handleBatchDownload`, `PdfPreview`, `signDocumentItem`), `DtrUploadModal.tsx`, `DtrStorageView.tsx`, `DtrPdfModal.tsx`, and `DtrGenerator.tsx` to store/retrieve PDFs in **Cloudflare R2** via presigned `PUT` (upload) and R2 public/signed `GET` URLs (download/view), storing only the R2 object key / URL in Turso (`dtr_storage`, `signing_workspace_documents`) instead of multi-MB base64 strings.
   - Update `DtrPdfModal.tsx:400`, `SigningWorkspace.tsx:967-1018`, and `DtrStorageView.tsx:811-840` to fetch PDF bytes directly from the R2 URL (`fetch(r2Url)` -> `Blob` URL, preserving CSP `frame-src`/`object-src 'self' blob: data:` compatibility and `JSZip` batch ZIP packaging).
   - Consider R2 storage or R2-key handoff for `dtrGeneratorApi.signPdfDocument` (or keeping upload-to-R2 + server fetch from R2 by key) and `.p12` / signature image assets in `dtr_generator` (`DtrGenerator.tsx`, `SystemSettings.tsx`, `SigningWorkspace.tsx`).
2. **Large Static Assets in `public/` (~5.21 MiB)**:
   - Offload `public/AR_Ace_M._Malto_September_2026.pdf` (1.86 MB), `public/DTR_Ace_M._Malto_September_2026.pdf` (279 KB), `public/fonts/*.ttf` (2.30 MB), `public/bagong-pilipinas-logo.png` (571 KB), `public/dict-logo.png` (247 KB), and `public/signatures/rene-jane-r-buena-signature.png` (13.7 KB) to Cloudflare R2 (e.g. configured via `VITE_R2_PUBLIC_URL` helper), and clean up unused `public/DTR_RALPH_DELA_TORRE_September_2026.pdf`, duplicate `public/favicon.png`, and broken `/image.png` references (`Login.tsx:225`, `Dashboard.tsx:182`).
3. **CSP & `.env.example`**:
   - Ensure R2 bucket CORS allows browser `PUT`/`GET` from app origins, and update `vercel.json.bak` / `netlify.toml` CSP if R2 URLs are ever embedded directly in `<iframe>`/`<object>`. Document `VITE_R2_PUBLIC_URL` (and backend R2 env vars) in `.env.example`.

---

## 5. Verification Method

Independently verify all observations in this report using:

1. **Static asset sizes & `public/` inventory**:
   ```powershell
   Get-ChildItem -Path "public" -Recurse -File | Select-Object FullName, Length | Format-Table -AutoSize
   ```
   Verify total = 11 files, 5,461,751 bytes; verify `public/image.png` does not exist.
2. **Verify no Next.js config**:
   Confirm absence of `next.config.*` at root and verify `package.json` (`vite: ^6.2.3`) and `vite.config.ts`.
3. **Verify frontend file upload, viewer, image, and PDF references**:
   - Inspect `<input type="file"` locations: `src/pages/AceDtrCombiner.tsx:612`, `src/pages/DtrGenerator.tsx:2807,2933`, `src/pages/ProjectDetail.tsx:655`, `src/pages/SigningWorkspace.tsx:1669,2022,3473`, `src/pages/settings/ProjectConfig.tsx:2574`, `src/pages/settings/SystemSettings.tsx:2643,2669,2824,2850`, `src/components/dtr/DtrUploadModal.tsx:385,646`.
   - Inspect static asset consumers: `index.html:6-7`, `src/utils/dtrVectorPdf.ts:106-109`, `src/pages/SigningWorkspace.tsx:248-249`, `src/utils/reneJaneAutoSign.ts:16,634`, `src/pages/AceDtrCombiner.tsx:186-211,232,250`, `src/pages/Login.tsx:225,240,252`, `src/pages/Dashboard.tsx:182`, `src/components/layout/Sidebar.tsx:171`, `src/components/gatepass/GatePassModule.tsx:1260`, `src/components/freewifi/FreeWifiReportModal.tsx:601,625`, `src/components/reports/UniversalReportModal.tsx:586,610`.
   - Inspect CSP headers: `vercel.json.bak:33`, `netlify.toml:30`.
4. **Typecheck / Build Verification (post-implementation)**:
   ```powershell
   npm run lint
   npm run build
   ```
   **Invalidation conditions**: Any addition of `public/` assets, new `fetch('/api/...')` endpoints, or changes to `vercel.json.bak`/`netlify.toml` CSP rules after `2026-11-25` invalidates the corresponding inventory entries.
