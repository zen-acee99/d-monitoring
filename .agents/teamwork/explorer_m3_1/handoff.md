# M3 Part 1 Investigation & Blueprint: `src/services/r2Client.ts`, `src/services/api.ts`, `src/data/dtrStorage.ts`

**Core Summary:** Backend M1/M2 Cloudflare R2 routes (`/api/storage/*`, `/api/dtr-storage/*`, `/api/signing-workspace/*`, `/api/dtr-generator/*`) and `scripts/upload-assets-to-r2.ts` are implemented and verified. M3 Part 1 requires creating `src/services/r2Client.ts` (static asset URL resolution matching `scripts/upload-assets-to-r2.ts` keys, direct browser-to-R2 presigned `PUT`/`GET`, and URL/key classification), extending `src/services/api.ts` types and methods for R2 keys/URLs and `sourceR2Key`/`targetR2Key` signing, and updating `src/data/dtrStorage.ts` to preserve R2 metadata, upload binaries directly to R2 when active, and prevent multi-MB `pdfDataUrl` payloads from transiting Vercel API routes while keeping existing synchronous callers intact.

---

## 1. Observation

### 1.1 Environment & Vite Types
- `src/vite-env.d.ts:3-19`: `ImportMetaEnv` already declares `readonly VITE_R2_PUBLIC_URL?: string;` at line 12 (alongside `VITE_API_BASE_URL`, `VITE_SECONDARY_API_URL`, etc.).
- `vite.config.ts:9-20`: Path alias `@` maps to `./src`; dev server proxies `/api` to `http://localhost:3001`.
- `package.json:17,20`: Typecheck command is `npm run lint` (`tsc --noEmit`), build command is `npm run build` (`vite build`).
- `server/index.ts:56-59,284` and `api/index.ts:54-57,276`: `/api/storage` is mounted on both Express (`server/index.ts:284`) and Vercel Serverless (`api/index.ts:276`), and CSP allows `img-src`, `font-src`, `connect-src`, `frame-src`, `object-src`, `child-src` for `https://*.r2.dev`, `https://*.r2.cloudflarestorage.com`, and `R2_PUBLIC_URL`.

### 1.2 Static Asset Sync Script & `public/` Layout
- `public/` contains:
  - `AR_Ace_M._Malto_September_2026.pdf` (1,861,104 B)
  - `DTR_Ace_M._Malto_September_2026.pdf` (278,963 B)
  - `DTR_RALPH_DELA_TORRE_September_2026.pdf` (216,233 B)
  - `bagong-pilipinas-logo.png` (571,376 B)
  - `dict-logo.png` (247,354 B)
  - `favicon.png` (247,354 B)
  - `fonts/NotoSerif-Italic.ttf`, `fonts/NotoSerif-Regular.ttf`, `fonts/Roboto-Bold.ttf`, `fonts/Roboto-Regular.ttf`
  - `signatures/rene-jane-r-buena-signature.png` (13,719 B)
- `scripts/upload-assets-to-r2.ts:109-120`:
  ```ts
  const relPosix = path.relative(publicDir, absPath).split(path.sep).join("/");
  const key = `assets/${relPosix}`;
  const validatedKey = validateObjectKey(key);
  ```
  It uses `validateObjectKey(key)` (not `buildObjectKey`), preserving exact filenames and subpaths (e.g., `assets/AR_Ace_M._Malto_September_2026.pdf`, `assets/fonts/Roboto-Regular.ttf`, `assets/signatures/rene-jane-r-buena-signature.png`).
- `server/services/r2Storage.ts:826-852`: Server-side `getPublicAssetUrl(assetPath)` blocks `R2_PRIVATE_FOLDERS` (`dtr-pdfs`, `signing-workspace`, `signatures`, `p12` at lines 29-34, 841-845).
- Frontend callers reference static assets with leading `/`:
  - `src/utils/reneJaneAutoSign.ts:634`: `fetch("/signatures/rene-jane-r-buena-signature.png")`
  - `src/utils/dtrVectorPdf.ts:106-109`: `fetch("/fonts/Roboto-Regular.ttf")` (etc.)
  - `src/pages/AceDtrCombiner.tsx:186-211`: `/${dtrPdfFilename}?v=${pdfTimestamp}` and `/${arPdfFilename}?v=${pdfTimestamp}`
  - `src/pages/Login.tsx:240`, `src/components/layout/Sidebar.tsx:171`, `src/components/gatepass/GatePassModule.tsx:1260`, `src/components/freewifi/FreeWifiReportModal.tsx:601`, `src/components/reports/UniversalReportModal.tsx:586`: `src="/dict-logo.png"`

### 1.3 Backend R2 Storage & Presign Routes (`server/routes/r2Storage.ts`, `server/services/r2Storage.ts`)
- `GET /api/storage/status` (`server/routes/r2Storage.ts:31-41`, `server/services/r2Storage.ts:278-308`):
  Returns `200`: `{ success: true, configured: boolean, provider: "cloudflare-r2", bucket: string | null, publicUrlConfigured: boolean, missingVars: string[] }`.
- `POST /api/storage/presign-upload` (`server/routes/r2Storage.ts:44-61`, `server/services/r2Storage.ts:182-200,598-645`):
  - Body: `{ filename, contentType, folder?, sizeBytes?, entityId? }`.
  - Allowed folders (`server/services/r2Storage.ts:19-25`): `"dtr-pdfs" | "signing-workspace" | "signatures" | "p12" | "assets"` (defaults to `"dtr-pdfs"`).
  - Allowed content types per folder (`server/services/r2Storage.ts:73-101`):
    - `"dtr-pdfs"`: `"application/pdf"`
    - `"signing-workspace"`: `"application/pdf"`, `"application/vnd.openxmlformats-officedocument.wordprocessingml.document"`, `"application/msword"`
    - `"signatures"`: `"image/png"`, `"image/jpeg"`, `"image/webp"`
    - `"p12"`: `"application/x-pkcs12"`, `"application/pkcs12"`, `"application/octet-stream"`
    - `"assets"`: PDF, PNG, JPEG, WEBP, ICO, TTF/WOFF/WOFF2/OTF, JSON
  - `sizeBytes` if provided must be positive integer `<= 100 * 1024 * 1024` (`MAX_PRESIGN_UPLOAD_BYTES` at line 38).
  - Returns `200`: `{ success: true, uploadUrl: string, key: string, publicUrl: string | null, expiresIn: number, method: "PUT", headers: { "Content-Type": string } }`. (`publicUrl` is `null` for all private folders).
- `POST /api/storage/presign-download` & `GET /api/storage/presign-download?key=...&downloadFilename=...` (`server/routes/r2Storage.ts:64-104`, `server/services/r2Storage.ts:647-692`):
  - Rejects `p12/` keys with `403`.
  - Returns `200`: `{ success: true, downloadUrl: string, key: string, expiresIn: number }`.
- `GET /api/storage/object?key=...` (`server/routes/r2Storage.ts:107-136`): Head metadata (`403` on `p12/`, `404` if missing).
- `DELETE /api/storage/object?key=...` (`server/routes/r2Storage.ts:139-161`): Deletes object (`403` on `p12/`).

### 1.4 Existing `src/services/api.ts` vs Backend Domain Routes
- **API Failover & Shared Prefixes (`src/services/api.ts:111-123,199-372`)**:
  - `apiFetch` routes `/api/*` via `resolveApiCandidateOrigins`. `/api/storage` is NOT in `SHARED_API_PREFIXES` (`lines 111-123`), so `resolveApiCandidateOrigins("/api/storage/...")` returns `[primaryBase]` (empty string `""` in browser dev via Vite proxy, `VITE_API_BASE_URL` if configured, or `"http://localhost:3001"` in Node/test when `window` is undefined).
- **`dtrGeneratorApi` (`src/services/api.ts:718-892`) vs `server/routes/dtrGenerator.ts`**:
  - `formatDtrGeneratorRow` (`server/routes/dtrGenerator.ts:221-261`) returns:
    - `p12: null`, `hasP12: boolean`, `p12_password: ""`, `hasP12Password: boolean`
    - `p12R2Key?: string | null` (present on `GET /:id` and `POST /`, omitted on list `GET /` per lines 252, 315, 348)
    - `signatureR2Key: string | null`, `signatureUrl: string | null`, `storageProvider: "r2" | "turso"`
    - `image_digiSigned: signatureR2Key ? null : (row.image_digiSigned || null)`
  - `POST /api/dtr-generator` (`server/routes/dtrGenerator.ts:373-840`) also accepts `p12R2Key`, `signatureR2Key`, `storageProvider`, `clear_signature`, `clear_image`, `email`.
  - `POST /api/dtr-generator/sign-pdf` (`server/routes/dtrGenerator.ts:916-1402`) accepts:
    - `sourceR2Key` (prefixes `dtr-pdfs/`, `signing-workspace/`, `assets/`) OR `pdfBase64` (line 949)
    - `targetR2Key`, `uploadToR2`, `targetFolder` (`"dtr-pdfs" | "signing-workspace"`), `targetFilename`, `outputFilename`, `signatureR2Key` (`signatures/`, `assets/`), `includeBase64`, `returnBase64`, `targetSignatory`
    - When `shouldUploadToR2` is true (`uploadToR2 !== false && Boolean(uploadToR2 || hasSourceKey || hasTargetKey)`, line 954), returns:
      `{ success: true, signedR2Key, signedPdfUrl, expiresIn, sizeBytes, signedPdfBase64? (only if includeBase64/returnBase64), signerName, targetSignatory?, certificateInfo, signerIdentity }` (lines 1373-1384).
  - **Gap in `src/services/api.ts:718-877`**: `DtrGeneratorSignatureRecord` lacks `p12R2Key`, `signatureR2Key`, `signatureUrl`, `storageProvider`; `signPdfDocument` requires `pdfBase64: string` (not optional) and lacks R2 request/response fields.
- **`dtrStorageApi` (`src/services/api.ts:1119-1300`) vs `server/routes/dtrStorage.ts`**:
  - `GET /api/dtr-storage/database-capacity` (`server/routes/dtrStorage.ts:692-747`) returns additive fields `dtrStorageR2RecordCount`, `dtrStorageTursoRecordCount`, `r2Storage`, and `storageBreakdown`.
  - `formatDtrStorageRow` (`server/routes/dtrStorage.ts:473-568`) returns:
    `pdfR2Key`, `pdfR2Url`, `pdfUrl`, `signatureR2Key`, `signatureUrl`, `employeeSignatureR2Key`, `employeeSignatureUrl`, `supervisorSignatureR2Key`, `supervisorSignatureUrl`, `storageProvider` (`"r2" | "turso"`), and omits `pdfDataUrl` when `isR2Row || pdfR2Key`.
  - `GET /api/dtr-storage` (`server/routes/dtrStorage.ts:574`) supports `include_pdf=true` for legacy non-R2 rows.
  - `POST /`, `POST /batch`, and `PATCH /:id` (`server/routes/dtrStorage.ts:217-373,778-1700`) accept `pdfR2Key`, `pdfR2Url`, `signatureR2Key`, `employeeSignatureR2Key`, `supervisorSignatureR2Key`, `storageProvider`.
  - **Gap in `src/services/api.ts:1119-1300`**: `DatabaseCapacity` lacks `dtrStorageR2RecordCount`, `dtrStorageTursoRecordCount`, `r2Storage`, `storageBreakdown`; `dtrStorageApi` lacks typed `DtrStorageRecord`, `include_pdf` query option, `patchRecord(id, updates)` for `PATCH /api/dtr-storage/:id`, and payload sanitization when `pdfR2Key` / `*SignatureR2Key` already exist.
- **`signingWorkspaceApi` (`src/services/api.ts:1303-1428`) vs `server/routes/signingWorkspace.ts`**:
  - `formatSigningDocRowAsync` (`server/routes/signingWorkspace.ts:388-453`) returns `pdfR2Key`, `pdfR2Url`, `pdfUrl`, `signatureR2Key`, `signatureUrl`, `storageProvider` (`"r2" | "turso"`), and omits `pdfDataUrl` when `isR2Row || pdfR2Key`.
  - `PUT /:id` and `PATCH /:id` (`server/routes/signingWorkspace.ts:1218-1219`) both map to `handleUpdateSigningDoc`.
  - **Gap in `src/services/api.ts:1303-1428`**: lacks `SigningWorkspaceDocument` interface, `patchDocument` method, and payload sanitization when `pdfR2Key`/`signatureR2Key` is already set.

### 1.5 Existing `src/data/dtrStorage.ts` & Callers
- `src/data/dtrStorage.ts:25-66`: `DtrStorageItem` has no R2 key/URL/provider fields.
- `src/data/dtrStorage.ts:122-164` (`syncDtrStorageWithBackend`):
  - Line 149-153 merges `signatureImage`, `employeeSignatureImage`, `supervisorSignatureImage`, and `pdfDataUrl: item.pdfDataUrl || existing?.pdfDataUrl || inMemoryPdfCache.get(item.id)` without preserving R2 keys/URLs or invalidating stale `inMemoryPdfCache` when `item.pdfR2Key` changes.
- `src/data/dtrStorage.ts:166-215` (`saveDtrStorage`):
  - Strips `pdfDataUrl` before writing to `localStorage` (`lines 176-179`). The emergency prune fallback (`lines 187-207`) drops R2 keys if `QuotaExceededError` occurs.
- `src/data/dtrStorage.ts:217-265` (`addDtrRecord`, `updateDtrRecord`):
  - Existing callers invoke `addDtrRecord` synchronously (`DtrGenerator.tsx:1773,1934`; `DtrUploadModal.tsx:187,273`) and `updateDtrRecord` synchronously (`DtrStorageView.tsx:1142,1241,1275`).
  - `DtrUploadModal.tsx:187-219,273-305` calls `addDtrRecord(...)` and then immediately calls `await dtrStorageApi.saveRecord(newRecord)` (double-POSTing and currently sending multi-MB `pdfDataUrl` over JSON).
  - `src/services/dtrRealtime.ts:1,46-57` imports `DtrStorageItem`, `getDtrStorage`, `saveDtrStorage`, `setCachedPdfDataUrl`, and merges SSE events (`server/routes/dtrStorage.ts:40-44` strips `pdfDataUrl` from SSE broadcasts).
  - `src/components/dtr/DtrPdfModal.tsx:69-87` checks `record.pdfDataUrl || getCachedPdfDataUrl(record.id)` and falls back to `dtrStorageApi.getRecord(record.id)`.

---

## 2. Logic Chain

1. **Dependency Direction (Preventing Circular Imports)**:
   - `api.ts` exports `apiFetch` and domain REST clients (`dtrGeneratorApi`, `dtrStorageApi`, `signingWorkspaceApi`).
   - `r2Client.ts` imports `apiFetch` from `./api` to call `/api/storage/*`, and performs direct `fetch(...)` to presigned R2 URLs and public R2 asset URLs (never routing R2 object bytes through `apiFetch` / Vercel origin).
   - `dtrStorage.ts` imports from `@/services/api` and `@/services/r2Client`.
   - `api.ts` does NOT need runtime imports from `r2Client.ts`, keeping the module graph strictly acyclic: `api.ts` -> `r2Client.ts` -> `dtrStorage.ts`.

2. **Static Asset URL Resolution Edge Case (`public/signatures/...` vs Private `signatures/...`)**:
   - From Observation 1.2, `scripts/upload-assets-to-r2.ts:111` uploads `public/signatures/rene-jane-r-buena-signature.png` to R2 key `assets/signatures/rene-jane-r-buena-signature.png`, and `src/utils/reneJaneAutoSign.ts:634` requests `"/signatures/rene-jane-r-buena-signature.png"`.
   - Unlike server-side `getPublicAssetUrl` (`server/services/r2Storage.ts:841-845`), which blocks `signatures/` because server-side callers may pass raw DB keys (`signatures/<userId>/...`), frontend `resolveStaticAssetUrl("/signatures/rene-jane-r-buena-signature.png")` MUST map static `public/` paths (including `signatures/...` and `public/...`) to `${baseUrl}/assets/...` when `VITE_R2_PUBLIC_URL` is configured, while still rejecting private/upload-only folders (`p12/`, `dtr-pdfs/`, `signing-workspace/`).
   - Additionally, if `assetPath` already begins with `assets/` or `/assets/`, `resolveStaticAssetUrl` must NOT double-prefix `assets/assets/...` (R2 URL uses `${baseUrl}/assets/...`; local fallback strips `assets/` to `/...` because Vite serves `public/*` at `/`, and `public/assets` does not exist).
   - Unsafe inputs in `assetPath` (non-string, empty, ASCII control chars `[\x00-\x1f\x7f]`, `..`, `?`, `#`, `\`, `//`, encoded traversal `/(%2e%2e|\.%2e|%2e\.|%2f|%5c)/i`) must be rejected by throwing an `Error`.
   - Invalid or unset `VITE_R2_PUBLIC_URL` / `overrideBaseUrl` (empty, malformed URL, non-`http:`/`https:`, or containing `?`/`#`) must NOT throw; it falls back cleanly to the local `/...` path.

3. **Direct-to-R2 Transfers & Bypassing Vercel Origin**:
   - From Observation 1.3, `POST /api/storage/presign-upload` returns `{ uploadUrl, key, publicUrl, expiresIn, method: "PUT", headers: { "Content-Type" } }`.
   - `uploadBlobToR2` must execute `fetch(presign.uploadUrl, { method: "PUT", headers: { "Content-Type": presign.headers["Content-Type"] }, body: blobOrFile })` directly against R2.
   - `fetchBytesFromUrlOrDataUrl` / `fetchArrayBufferFromR2` must:
     - Decode `data:` URLs purely in-memory (`atob` -> `Uint8Array`) without any network call.
     - Fetch `http(s):` / `blob:` URLs directly with `fetch(url)` (bypassing `apiFetch` / Vercel API failover logic).
     - Resolve R2 keys (`isR2Key(val)`) via `requestPresignedDownload(key)` and fetch the returned `downloadUrl` directly from R2 (rejecting `p12/` keys client-side before even calling the API).
     - Reject `text/html` fallback responses (SPA 404 rewrites) when expecting binary PDF/font/image payloads.

4. **Type & Payload Alignment in `src/services/api.ts`**:
   - From Observation 1.4, backend routes return R2 keys and presigned URLs and omit `pdfDataUrl` when `storageProvider === "r2"`. Updating `DtrStorageRecord`, `SigningWorkspaceDocument`, `DtrGeneratorSignatureRecord`, and `DatabaseCapacity` ensures TypeScript compilation passes across all M3 UI migrations.
   - Sanitizing outgoing payloads in `dtrStorageApi.saveRecord`/`saveBatch` and `signingWorkspaceApi.saveDocument`/`saveBatch`/`updateDocument`/`patchDocument` (stripping `pdfDataUrl` when `pdfR2Key` is set, and stripping `*SignatureImage` when `*SignatureR2Key` is set) prevents accidental 4.5 MB Vercel payload limit breaches even if a UI component passes a full `DtrStorageItem`.

5. **Backwards-Compatible & R2-First `src/data/dtrStorage.ts`**:
   - From Observation 1.5, existing callers invoke `addDtrRecord` and `updateDtrRecord` synchronously, while `DtrUploadModal.tsx` awaits `dtrStorageApi.saveRecord`.
   - Keeping synchronous signatures for `addDtrRecord` and `updateDtrRecord` avoids breaking `DtrGenerator.tsx` and `DtrStorageView.tsx` in Part 1, while adding async `saveDtrRecord` (and `updateDtrRecordAsync` / `loadDtrRecords`) + R2-aware background sync inside `persistDtrRecordToBackend` ensures:
     - When R2 is configured (`getR2StorageStatus().configured === true`), any `data:` PDF or `Blob` is uploaded directly to R2 (`dtr-pdfs/`), signatures (`data:`) are uploaded directly to R2 (`signatures/`), and only the lean metadata + `*_r2_key` is sent to `/api/dtr-storage`.
     - If R2 upload fails or R2 is unconfigured, legacy behavior / explicit error handling is preserved without silent data loss locally.
     - `syncDtrStorageWithBackend` / `loadDtrRecords` preserves all `*_r2_key`, `*_url`, and `storageProvider` fields, invalidates `inMemoryPdfCache` when `pdfR2Key` changes, and never overwrites R2 records with stale cached `pdfDataUrl`.
     - `resolveDtrPdfSource(item)` returns `item.pdfUrl ?? cached/pdfDataUrl ?? item.pdfR2Url` cleanly.

---

## 3. Blueprint Specification

### 3.1 New File: `src/services/r2Client.ts`

#### Exported Types & Constants
```ts
export type R2Folder = "dtr-pdfs" | "signing-workspace" | "signatures" | "p12" | "assets";

export const R2_ALLOWED_FOLDERS: readonly R2Folder[] = [
  "dtr-pdfs",
  "signing-workspace",
  "signatures",
  "p12",
  "assets",
] as const;

export interface R2StorageStatus {
  success?: boolean;
  configured: boolean;
  provider: "cloudflare-r2";
  bucket: string | null;
  publicUrlConfigured: boolean;
  missingVars: string[];
}

export interface PresignUploadRequest {
  filename: string;
  contentType: string;
  folder?: R2Folder;
  sizeBytes?: number;
  entityId?: string;
}

export interface PresignUploadResponse {
  success?: boolean;
  uploadUrl: string;
  key: string;
  publicUrl: string | null;
  expiresIn: number;
  method: "PUT";
  headers: { "Content-Type": string };
}

export interface PresignDownloadResponse {
  success?: boolean;
  downloadUrl: string;
  key: string;
  expiresIn: number;
}

export interface UploadBlobToR2Options {
  folder?: R2Folder;
  filename?: string;
  contentType?: string;
  entityId?: string;
}

export interface R2UploadResult {
  key: string;
  publicUrl: string | null;
  sizeBytes: number;
  contentType: string;
  etag?: string | null;
}
```

#### Exact Function Signatures & Behavior
1. **`resolveStaticAssetUrl(assetPath: string, overrideBaseUrl?: string): string`** (and alias **`export const getR2AssetUrl = resolveStaticAssetUrl;`**)
   - Validates `assetPath`:
     - Throw `new Error(...)` if `typeof assetPath !== "string"` or `!assetPath.trim()`.
     - Reject `/[\x00-\x1f\x7f]/`, `/(%2e%2e|\.%2e|%2e\.|%2f|%5c)/i`, `..`, `\`, `?`, `#`, and internal `//`.
   - Path normalization:
     - `let rel = assetPath.trim().replace(/^\/+/, "");`
     - If `!rel` -> throw `Error`.
     - If `rel.startsWith("public/")` -> `rel = rel.slice("public/".length).replace(/^\/+/, "");` (if empty after strip -> throw `Error`).
     - Reject non-asset private prefixes: `p12`, `dtr-pdfs`, `signing-workspace` (exact match or `prefix + "/"` -> throw `Error`). Note: `signatures/...` IS allowed because `public/signatures/rene-jane-r-buena-signature.png` maps to `assets/signatures/rene-jane-r-buena-signature.png`.
     - Compute key & local fallback:
       - If `rel.startsWith("assets/")`: `r2Key = rel`, `localPath = "/" + rel.slice("assets/".length)` (or if `rel === "assets/"` throw `Error`).
       - Else: `r2Key = "assets/" + rel`, `localPath = "/" + rel`.
   - Base URL resolution:
     - `const rawBase = overrideBaseUrl !== undefined ? overrideBaseUrl : readViteR2PublicUrl();` where `readViteR2PublicUrl()` checks `(import.meta as any)?.env?.VITE_R2_PUBLIC_URL` then `typeof process !== "undefined" ? process?.env?.VITE_R2_PUBLIC_URL : undefined`.
     - `normalizeBasePublicUrl(rawBase)`: returns `null` if empty, has control chars, fails `new URL(trimmed)`, protocol is not `http:` or `https:`, or URL contains `search` (`?`) or `hash` (`#`); otherwise returns `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`.
     - If normalized base URL is non-null: return `${normalizedBase}/${r2Key}`.
     - Else: return `localPath`.

2. **Classification & Data-URL Helpers**
   - `isR2Key(val: unknown): val is string` — checks `typeof val === "string"`, `val === val.trim()`, length `1..1024`, no control chars / traversal / `?` / `#` / `\` / leading `/` / `//`, at least 2 `/` segments, first segment in `R2_ALLOWED_FOLDERS`, no empty/`.`/`..` segments.
   - `isHttpOrBlobUrl(val: unknown): val is string` — `typeof val === "string" && /^(https?:\/\/|blob:)/i.test(val.trim())`.
   - `isDataUrl(val: unknown): val is string` — `typeof val === "string" && /^data:/i.test(val.trim())`.
   - `dataUrlToUint8Array(dataUrl: string): { bytes: Uint8Array; contentType: string }` — decodes `;base64,` data URLs via `atob` without `fetch`; throws on invalid/non-base64 data URL.
   - `dataUrlToBlob(dataUrl: string): Blob` — wraps `dataUrlToUint8Array` into `new Blob([bytes], { type: contentType })`.

3. **R2 Status & Presign API Wrappers**
   - `getR2StorageStatus(options?: { forceRefresh?: boolean; cacheTtlMs?: number }): Promise<R2StorageStatus>`
     - Caches result in-memory for `cacheTtlMs` (default `30_000` ms; bypassed when `forceRefresh: true`).
     - Calls `apiFetch("/api/storage/status")`; on `!res.ok` or network error returns safe fallback `{ configured: false, provider: "cloudflare-r2", bucket: null, publicUrlConfigured: false, missingVars: [] }` (does not cache transient failure).
     - Also export `resetR2StatusCache(): void` for deterministic testing.
   - `requestPresignedUpload(input: PresignUploadRequest): Promise<PresignUploadResponse>`
     - Calls `apiFetch("/api/storage/presign-upload", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) })`.
     - Throws descriptive `Error` on non-OK response or missing `uploadUrl`/`key`.
   - `uploadBlobToR2(blobOrFile: Blob | File | Uint8Array | ArrayBuffer, options?: UploadBlobToR2Options): Promise<R2UploadResult>`
     - Infers `filename` (`options?.filename || (blobOrFile instanceof File ? blobOrFile.name : "document.pdf")`), `contentType` (`options?.contentType || (blobOrFile instanceof Blob && blobOrFile.type) || inferMimeFromFilename(filename)`), and `sizeBytes`.
     - Normalizes `Uint8Array` / `ArrayBuffer` into `Blob` (`new Blob([bytes], { type: contentType })`).
     - Calls `requestPresignedUpload({ folder: options?.folder ?? "dtr-pdfs", filename, contentType, sizeBytes, entityId: options?.entityId })`.
     - Direct `fetch(presign.uploadUrl, { method: presign.method || "PUT", headers: { "Content-Type": presign.headers?.["Content-Type"] || contentType }, body })` (NOT `apiFetch`).
     - Throws on `!putRes.ok`; returns `{ key: presign.key, publicUrl: presign.publicUrl ?? null, sizeBytes, contentType: presign.headers?.["Content-Type"] || contentType, etag: putRes.headers?.get?.("etag") ?? null }`.
   - `uploadDataUrlToR2(dataUrl: string, options: UploadBlobToR2Options & { filename: string }): Promise<R2UploadResult>`
     - Converts via `dataUrlToBlob(dataUrl)` and delegates to `uploadBlobToR2`.
   - `requestPresignedDownload(key: string, downloadFilename?: string): Promise<PresignDownloadResponse>`
     - Validates `isR2Key(key)` and rejects `key.startsWith("p12/")` with explicit `Error`.
     - Calls `apiFetch("/api/storage/presign-download", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key, ...(downloadFilename ? { downloadFilename } : {}) }) })`.
   - `fetchBytesFromUrlOrDataUrl(urlOrDataUrl: string): Promise<Uint8Array>`
     - If `isDataUrl(urlOrDataUrl)` -> `dataUrlToUint8Array(urlOrDataUrl).bytes`.
     - If `isR2Key(urlOrDataUrl)` -> `const { downloadUrl } = await requestPresignedDownload(urlOrDataUrl);` then `fetch(downloadUrl)`.
     - Else if `isHttpOrBlobUrl(urlOrDataUrl)` -> direct `fetch(urlOrDataUrl)`.
     - Else (relative asset path like `"/fonts/Roboto-Regular.ttf"`) -> `fetch(resolveStaticAssetUrl(urlOrDataUrl))`.
     - Rejects non-OK responses and `text/html` content-type responses; returns `new Uint8Array(await res.arrayBuffer())`.
   - `fetchArrayBufferFromR2(keyOrUrl: string): Promise<ArrayBuffer>`
     - Uses `fetchBytesFromUrlOrDataUrl(keyOrUrl)` and returns an exact-length `ArrayBuffer` slice (`bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)`).
   - `deleteR2Object(key: string): Promise<boolean>`
     - Validates `isR2Key(key)` and `!key.startsWith("p12/")`; calls `apiFetch(\`/api/storage/object?key=${encodeURIComponent(key)}\`, { method: "DELETE" })`.

---

### 3.2 Updates to `src/services/api.ts`

1. **`DtrGeneratorSignatureRecord` & `dtrGeneratorApi` (`src/services/api.ts:718-892`)**:
   - Extend `DtrGeneratorSignatureRecord`:
     ```ts
     p12R2Key?: string | null;
     signatureR2Key?: string | null;
     signatureUrl?: string | null;
     storageProvider?: "r2" | "turso";
     ```
   - Extend `saveSignatureProfile` payload (`lines 766-776`):
     Add optional `p12R2Key?: string | null; signatureR2Key?: string | null; storageProvider?: "r2" | "cloudflare-r2" | "turso"; clear_signature?: boolean; clear_image?: boolean; email?: string;`.
   - Extend `signPdfDocument` (`lines 836-861`):
     - Make `pdfBase64?: string;` optional.
     - Add request options:
       `sourceR2Key?: string; targetR2Key?: string; uploadToR2?: boolean; targetFolder?: "dtr-pdfs" | "signing-workspace"; targetFilename?: string; outputFilename?: string; signatureR2Key?: string; includeBase64?: boolean; returnBase64?: boolean; targetSignatory?: string;`
     - Extend response type:
       `signedR2Key?: string; signedPdfUrl?: string; expiresIn?: number; sizeBytes?: number; signedPdfBase64?: string; targetSignatory?: string;`

2. **`DatabaseCapacity`, `DtrStorageRecord` & `dtrStorageApi` (`src/services/api.ts:1119-1300`)**:
   - Extend `DatabaseCapacity` (`lines 1119-1144`) with optional fields matching `server/routes/dtrStorage.ts:715-745`:
     `dtrStorageR2RecordCount?: number; dtrStorageTursoRecordCount?: number; r2Storage?: { configured: boolean; provider: string; bucket: string | null; r2RecordCount: number; tursoRecordCount: number; pdfObjectCount: number; signatureObjectCount: number; estimatedBytes: number; estimatedMb: number; }; storageBreakdown?: { turso: { allocatedBytes: number; allocatedMb: number; recordCount: number; inlinePdfBytes: number; inlinePdfMb: number; }; r2: { configured: boolean; bucket: string | null; recordCount: number; pdfObjectCount: number; signatureObjectCount: number; estimatedBytes: number; estimatedMb: number; }; };`
   - Export `DtrStorageRecord` interface (matching `DtrStorageItem` + R2 fields: `pdfR2Key?: string | null; pdfR2Url?: string | null; pdfUrl?: string | null; signatureR2Key?: string | null; signatureUrl?: string | null; employeeSignatureR2Key?: string | null; employeeSignatureUrl?: string | null; supervisorSignatureR2Key?: string | null; supervisorSignatureUrl?: string | null; storageProvider?: "r2" | "turso";`).
   - Add `include_pdf?: boolean` to `getRecords(filters?)` (`lines 1168-1185`).
   - Add helper `sanitizeDtrWritePayload(record)` used in `saveRecord` and `saveBatch`: when `record.pdfR2Key` is truthy, strip `pdfDataUrl` and `pdf_data`; when `signatureR2Key`/`employeeSignatureR2Key`/`supervisorSignatureR2Key` is truthy, strip corresponding inline `*SignatureImage` base64.
   - Add `patchRecord(id: string, updates: Partial<DtrStorageRecord> & Record<string, any>): Promise<{ success: boolean; record?: DtrStorageRecord; error?: string }>` calling `PATCH /api/dtr-storage/:id`.

3. **`SigningWorkspaceDocument` & `signingWorkspaceApi` (`src/services/api.ts:1303-1428`)**:
   - Export `SigningWorkspaceDocument` interface with `pdfR2Key?: string | null; pdfR2Url?: string | null; pdfUrl?: string | null; signatureR2Key?: string | null; signatureUrl?: string | null; storageProvider?: "r2" | "turso";` plus existing fields.
   - Return typed `SigningWorkspaceDocument[]` / `SigningWorkspaceDocument | null` from `getDocuments`, `getDocument`, `saveDocument`, `updateDocument`.
   - Add `patchDocument(id: string, updates: Partial<SigningWorkspaceDocument> & Record<string, any>)` calling `PATCH /api/signing-workspace/:id`.
   - Sanitize `pdfDataUrl`/`pdf_data` when `pdfR2Key` is set (and `signatureImage` when `signatureR2Key` is set) inside `saveDocument`, `saveBatch`, `updateDocument`, and `patchDocument`.

---

### 3.3 Updates to `src/data/dtrStorage.ts`

1. **Extend `DtrStorageItem` (`src/data/dtrStorage.ts:25-66`)**:
   Add `pdfR2Key`, `pdfR2Url`, `pdfUrl`, `signatureR2Key`, `signatureUrl`, `employeeSignatureR2Key`, `employeeSignatureUrl`, `supervisorSignatureR2Key`, `supervisorSignatureUrl`, `storageProvider`.

2. **Add R2 & URL Resolution Helpers**:
   - `resolveDtrPdfSource(item?: Partial<DtrStorageItem> | null): string | undefined` — returns `item?.pdfUrl || (item?.id ? getCachedPdfDataUrl(item.id) : undefined) || item?.pdfDataUrl || item?.pdfR2Url || undefined`.
   - `resolveDtrSignatureSource(item?: Partial<DtrStorageItem> | null, role?: "employee" | "supervisor"): string | undefined` — prefers `employeeSignatureUrl`/`supervisorSignatureUrl`/`signatureUrl`, falling back to inline `*SignatureImage`.
   - `ensureFreshDtrPdfUrl(item: DtrStorageItem): Promise<string | undefined>` — if `item.pdfR2Key` exists and `item.pdfUrl` is missing (or caller requests refresh on 403), calls `requestPresignedDownload(item.pdfR2Key)` and updates local state/storage.

3. **Update `syncDtrStorageWithBackend` (`lines 122-164`) & add `loadDtrRecords(filters?)`**:
   - Preserve R2 keys, presigned URLs, and `storageProvider` from `remoteRecords`.
   - If `item.pdfR2Key` changed vs `existing?.pdfR2Key` (or `item.pdfR2Key` exists without `item.pdfDataUrl`), delete stale `inMemoryPdfCache.delete(item.id)` and avoid re-hydrating old `existing?.pdfDataUrl` over an R2-backed record.
   - Retain existing `pdfUrl` / `signatureUrl` fallback only when the corresponding `*_r2_key` matches `existing` and `item` omitted the URL; otherwise use fresh backend URLs.
   - `loadDtrRecords(filters?)` fetches `dtrStorageApi.getRecords(filters)` and merges/returns `DtrStorageItem[]` (syncing full list when unfiltered).

4. **Update `saveDtrStorage` (`lines 166-215`)**:
   - Keep `pdfR2Key`, `pdfR2Url`, `pdfUrl`, `signatureR2Key`, `signatureUrl`, `employeeSignatureR2Key`, `employeeSignatureUrl`, `supervisorSignatureR2Key`, `supervisorSignatureUrl`, `storageProvider` in `localStorage` (lightweight strings) and also in the emergency `minimal` prune fallback (`lines 187-207`) so R2 references survive `QuotaExceededError`.

5. **Direct-to-R2 Upload & Payload Offloading in `saveDtrRecord`, `addDtrRecord`, `updateDtrRecord`, `updateDtrRecordAsync`**:
   - Internal helper `prepareDtrR2Payload(record, options?: { pdfBlob?: Blob | File })`:
     - Checks `const status = await getR2StorageStatus()`.
     - When `status.configured`:
       - If `!record.pdfR2Key` and (`options?.pdfBlob` or `isDataUrl(record.pdfDataUrl)`): uploads directly to R2 (`folder: "dtr-pdfs"`, `filename: record.pdfFileName || "${record.id}.pdf"`, `entityId: record.id`) via `uploadBlobToR2` / `uploadDataUrlToR2`, sets `pdfR2Key`, `pdfR2Url`, `storageProvider: "r2"`, and strips `pdfDataUrl` from the API payload.
       - If `record.pdfR2Key` already exists: strips `pdfDataUrl` from API payload.
       - Same direct-to-R2 upload (under `folder: "signatures"`) for `signatureImage`, `employeeSignatureImage` (reusing `signatureR2Key` if identical data URL), and `supervisorSignatureImage` when `isDataUrl(...)` and matching `*_r2_key` is absent; strips inline base64 whenever `*_r2_key` is present.
     - Updates local storage with the new `*_r2_key` / `storageProvider` before/after `dtrStorageApi.saveRecord(...)` (or `patchRecord` for partial updates).
   - Export **`saveDtrRecord(record: Omit<DtrStorageItem, "id" | "submittedDate"> | DtrStorageItem, options?: { pdfBlob?: Blob | File }): Promise<DtrStorageItem>`** (async, for callers like `DtrUploadModal` so they do a single R2-first write without double-POSTing).
   - Keep **`addDtrRecord(record)`** synchronous for backward compatibility (`DtrGenerator.tsx`), triggering `persistDtrRecordToBackend(newRecord)` asynchronously in the background.
   - Keep **`updateDtrRecord(id, updates)`** synchronous and add **`updateDtrRecordAsync(id, updates)`**:
     - If `updates` only touches metadata (`status`, `remarks`, `signerName`, etc.) with no binary PDF/signature changes, call `dtrStorageApi.patchRecord(id, updates)` (or `updateStatus`) instead of re-sending full record + `pdfDataUrl`.
     - If `updates` contains new `pdfDataUrl` / `*SignatureImage` or new `pdfR2Key`, run `prepareDtrR2Payload` then `dtrStorageApi.patchRecord(id, leanUpdates)` (falling back to `saveRecord` only if record does not yet exist remotely).

---

## 4. Caveats

1. **Test Suite Not Inspected**: Per `demo` integrity mode, no files under `tests/` or `.env` were read.
2. **Pre-existing `DtrUploadModal.tsx` Double-Save Pattern**: `DtrUploadModal.tsx:218,304` currently calls `addDtrRecord(...)` (which fires `dtrStorageApi.saveRecord` asynchronously) and then immediately calls `await dtrStorageApi.saveRecord(newRecord)` with `pdfDataUrl`. Part 1 (`dtrStorage.ts`) provides `saveDtrRecord(record, { pdfBlob })` so Part 2 (`DtrUploadModal.tsx`) can switch to `await saveDtrRecord(...)` and avoid duplicate calls and `FileReader.readAsDataURL` overhead.
3. **`assets/` Prefix Fallback in `resolveStaticAssetUrl`**: Because Vite serves `public/*` at `/` and there is no `public/assets/` directory in this repository, stripping a leading `assets/` on local fallback (`"assets/dict-logo.png"` -> `"/dict-logo.png"`) matches `public/` layout, whereas callers passing `"/dict-logo.png"` or `"public/dict-logo.png"` also resolve to `"/dict-logo.png"` locally and `"${VITE_R2_PUBLIC_URL}/assets/dict-logo.png"` when R2 is configured.
4. **Presigned URL Expiry in `localStorage`**: Presigned `pdfUrl` / `signatureUrl` values expire after `R2_PRESIGN_EXPIRES_SECONDS` (default 900s). Persisting `pdfR2Key` (and calling `ensureFreshDtrPdfUrl` / `syncDtrStorageWithBackend` when needed) prevents permanent broken links after page reload.

---

## 5. Conclusion

Proceed directly to implementing M3 Part 1 in write order:
1. Create `src/services/r2Client.ts` per Section 3.1.
2. Update `src/services/api.ts` per Section 3.2.
3. Update `src/data/dtrStorage.ts` per Section 3.3.

All backend endpoints (`/api/storage/*`, `/api/dtr-storage/*`, `/api/signing-workspace/*`, `/api/dtr-generator/*`), database columns, CSP headers, and `VITE_R2_PUBLIC_URL` typing are already in place from M1 and M2.

---

## 6. Verification Method

After implementing M3 Part 1:
1. **Typecheck**: Run `npm run lint` (`tsc --noEmit`) — must pass with 0 errors across `src/`.
2. **Production Bundle**: Run `npm run build` (`vite build`) — must succeed without circular-dependency or import errors.
3. **Inspection / Spot Checks**:
   - Verify `resolveStaticAssetUrl` output for `"/dict-logo.png"`, `"public/fonts/Roboto-Regular.ttf"`, `"/signatures/rene-jane-r-buena-signature.png"`, `"assets/dict-logo.png"`, unset/invalid `VITE_R2_PUBLIC_URL`, trailing-slash `VITE_R2_PUBLIC_URL`, and rejection of `"../x"`, `"x?v=1"`, `"x#hash"`, `"\x00"`, `"p12/a.p12"`.
   - Verify `dtrStorageApi.saveRecord` and `signingWorkspaceApi.saveDocument` omit `pdfDataUrl` when `pdfR2Key` is supplied.
   - Verify `src/data/dtrStorage.ts` keeps existing exports (`DtrStorageItem`, `PROVINCIAL_TABS`, `INITIAL_DTR_RECORDS`, `getCachedPdfDataUrl`, `setCachedPdfDataUrl`, `getDtrStorage`, `syncDtrStorageWithBackend`, `saveDtrStorage`, `addDtrRecord`, `updateDtrRecord`, `deleteDtrRecord`) backward-compatible with `dtrRealtime.ts`, `DtrPdfModal.tsx`, `DtrUploadModal.tsx`, `DtrStorageView.tsx`, and `DtrGenerator.tsx`.
4. **Invalidation Conditions**: Any M2 route response shape change or `scripts/upload-assets-to-r2.ts` key prefix change invalidates Sections 1.2–1.4 and 3.1–3.2.
