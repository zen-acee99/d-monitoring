# Review & Adversarial Handoff Report — Milestone M3 Iteration 1 Gate (`reviewer_m3_1`)

**Type:** Hard Handoff  
**Verdict:** **REQUEST_CHANGES**  
**Overall Risk Assessment:** **MEDIUM**

---

## 1. Observation

### 1.1 Scope Reviewed
- Frontend Core, Services, Data Layer, Utils, and DTR Modals:
  - `src/services/r2Client.ts` (lines 1–641)
  - `src/services/api.ts` (lines 1–420, 700–1720)
  - `src/data/dtrStorage.ts` (lines 1–642)
  - `src/services/dtrRealtime.ts` (lines 1–135)
  - `src/utils/dtrVectorPdf.ts` (lines 1–1600, 2550–2780, 4690–4880, plus targeted search)
  - `src/utils/reneJaneAutoSign.ts` (lines 1–741)
  - `src/components/dtr/DtrUploadModal.tsx` (lines 1–757)
  - `src/components/dtr/DtrPdfModal.tsx` (lines 1–829)
  - `src/components/dtr/DtrStorageView.tsx` (lines 1–1914)
  - `src/components/dtr/DtrSignatureValidationModal.tsx` (lines 1–125)
- Backend Interface Contracts:
  - `PROJECT.md` (lines 1–82)
  - `server/routes/r2Storage.ts` (lines 1–162)
  - `server/routes/dtrStorage.ts` (lines 1–1200)
  - `server/routes/signingWorkspace.ts` (lines 1–500)
  - `server/routes/dtrGenerator.ts` (lines 1–500, 900–1437)

### 1.2 Direct Code Observations
1. **`src/services/r2Client.ts`**:
   - `resolveStaticAssetUrl` (`lines 110–170`) strips leading `/`, `public/`, `assets/`, rejects traversal/encoded traversal/query/hash/control characters (`lines 118–140`), blocks `PRIVATE_STATIC_PREFIXES` (`"p12"`, `"dtr-pdfs"`, `"signing-workspace"`) and non-whitelisted `signatures/*` (`lines 13–14, 157–163`), and maps valid assets to `${baseUrl}/assets/${relPath}` or `/${relPath}`.
   - `requestPresignedDownload` (`lines 451–478`) and `deleteR2Object` (`lines 623–640`) validate `isR2Key(key)` and reject `p12/` keys client-side with `R2StorageClientError(..., 403)` before calling `apiFetch`.
   - `fetchR2PdfBytes` (`lines 541–596`) performs exactly 1 presigned URL refresh via `requestPresignedDownload(trimmedKey)` when the initial `targetUrl` fetch returns HTTP `403` or `401` (`lines 572–583`), throwing `R2StorageClientError` if the retry fails.
   - `uploadBlobToR2` (`lines 358–436`) and `uploadDataUrlToR2` (`lines 440–449`) request presigned `PUT` URLs via `POST /api/storage/presign-upload` and `fetch(presign.uploadUrl, { method: "PUT", ... })` directly to R2.

2. **`src/services/api.ts`**:
   - `dtrGeneratorApi.saveSignatureProfile` (`lines 788–794`) deletes `p12` when `p12R2Key` is set and deletes `image_digiSigned` when `signatureR2Key || clear_signature || clear_image`.
   - `dtrGeneratorApi.signPdfDocument` (`lines 896–902`) deletes `pdfBase64` when `sourceR2Key` is set and deletes `signatureImage` when `signatureR2Key` is set.
   - `sanitizeDtrWritePayload` (`lines 1273–1289`) strips `pdfDataUrl`/`pdf_data` when `pdfR2Key` is truthy, and strips `signatureImage`/`employeeSignatureImage`/`supervisorSignatureImage` when corresponding `*R2Key` fields are truthy. However, it does not normalize `storageProvider: "cloudflare-r2"` -> `"r2"` or force `storageProvider: "r2"` when `pdfR2Key` is set, and does not check snake_case `pdf_r2_key` / `*_signature_image`.
   - `sanitizeSigningWorkspacePayload` (`lines 1499–1509`) strips `pdfDataUrl`/`pdf_data` when `pdfR2Key` is truthy and `signatureImage` when `signatureR2Key` is truthy, without normalizing `storageProvider`.

3. **`src/data/dtrStorage.ts`**:
   - `mergeRemoteRecord` (`line 248`) sets:
     ```ts
     storageProvider: item.storageProvider || (nextPdfR2Key ? "r2" : "turso"),
     ```
     This differs from backend `server/routes/dtrStorage.ts:488–493`, which checks `hasAnyR2Key` across all R2 keys and normalizes `"cloudflare-r2"` -> `"r2"`, forcing `"r2"` whenever any R2 key exists.
   - `prepareDtrR2Payload` (`lines 383–481`) checks `getR2StorageStatus()`, throws `R2StorageClientError(..., 503)` when R2 is unconfigured (`lines 397–405`), uploads PDF/signature data URLs/blobs directly to R2 (`dtr-pdfs/`, `signatures/`), sets `storageProvider = "r2"` when `pdfR2Key` is set (`line 474`), and strips inline base64 fields (`lines 472–478`). However, if only signature R2 keys exist without `pdfR2Key` and no new upload occurred, `prepared.storageProvider` is not normalized to `"r2"`.
   - `saveDtrStorage` (`lines 320–327`) only calls `inMemoryUrlCache.set(...)` when at least one URL is truthy; when a record's URLs become `null` (e.g. `pdfR2Key` changes and backend omits `pdfUrl`), `inMemoryUrlCache` is not cleared or updated. `deleteDtrRecord` (`lines 633–641`) does not clear `inMemoryUrlCache` or `inMemoryPdfCache`.
   - `updateDtrRecordAsync` (`lines 585–603`) returns `null` without throwing if `patchRecord` fails (`!res.success`) and `current` is absent from `localStorage`.

4. **`src/utils/dtrVectorPdf.ts` & `src/utils/reneJaneAutoSign.ts`**:
   - `preloadFonts` (`src/utils/dtrVectorPdf.ts:123–126`) wraps all 4 `.ttf` font paths in `resolveStaticAssetUrl(...)`.
   - `reneJaneAutoSign.ts:622–627` handles `signedPdfBase64` and `signedPdfUrl`/`signedR2Key` via `fetchR2PdfBytes`, and `line 638` wraps `/signatures/rene-jane-r-buena-signature.png` in `resolveStaticAssetUrl(...)`.
   - `signUploadedArPdfBytes` (`src/utils/dtrVectorPdf.ts:2600–2649, 2725–2762`): When `hasP12Credentials` is true and `dtrGeneratorApi.signPdfDocument` returns `{ success: false }` (e.g., wrong `.p12` password, identity mismatch, 400/503 error), `lines 2633–2645` do not throw; execution falls through to visual-only stamping (`lines 2651–2722`), retries `signPdfDocument` with `pdfBase64` (`line 2728`), and if that also fails returns `{ bytes: finalUint8, signedR2Key: undefined }`. By contrast, `signUploadedPersonnelPdfBytes` (`lines 4845–4852`) explicitly throws when `!signResult.success`.
   - `getSignedDtrVectorPdfBytes` (`src/utils/dtrVectorPdf.ts:1167–1169, 1203–1214`) similarly catches/ignores failed Pass 2 supervisor signing and returns unsigned bytes (`signedR2Key: undefined`).

5. **`src/components/dtr/*`**:
   - `DtrUploadModal.tsx:160–206, 265–313` uploads PDFs directly to R2 (`folder: "dtr-pdfs"`) and saves via `saveDtrRecord`, displaying errors explicitly via `setErrorMsg(...)` (`line 324`).
   - `DtrPdfModal.tsx:89–118` loads R2 PDFs via `fetchR2PdfBytes` and surfaces R2 errors via `setPdfLoadError(...)` (`lines 104–107`). In `handleDownloadPdf` (`lines 244–314`), errors are caught at `line 309` and logged to `console.error` without UI feedback.
   - `DtrStorageView.tsx:1001–1010` checks `getR2StorageStatus()` in `signSingleItem` and throws `503 R2StorageClientError` if unconfigured. When `signUploadedArPdfBytes` or `getSignedDtrVectorPdfBytes` returns `signedR2Key: undefined` (`lines 1056, 1142`), `DtrStorageView.tsx` uploads `signedRes.bytes` via `uploadBlobToR2` and updates status to `"Verified"` (`lines 1228–1256, 1342–1370`).
   - `DtrStorageView.tsx:1394` has `prev.filter((item) => item !== id)` (pre-existing object-vs-string comparison).

6. **Verification Command Outputs (Verbatim)**:
   - **`npm run lint`**:
     ```text
     > react-example@0.0.0 lint
     > node --max-old-space-size=4096 ./node_modules/typescript/bin/tsc --noEmit
     ```
     Exit code: `0`.
   - **`npm run build`**:
     ```text
     > react-example@0.0.0 build
     > node --max-old-space-size=4096 ./node_modules/vite/bin/vite.js build

     vite v6.4.3 building for production...
     transforming...

     /image.png referenced in /image.png didn't resolve at build time, it will remain unchanged to be resolved at runtime

     ... referenced in ... didn't resolve at build time, it will remain unchanged to be resolved at runtime
     ✓ 2983 modules transformed.
     rendering chunks...
     [plugin vite:reporter] 
     (!)  C:/Users/Ace/Desktop/Project/DICT Sys/dict-monitoring/node_modules/node-forge/lib/index.js?commonjs-es-import is dynamically imported by C:/Users/Ace/Desktop/Project/DICT Sys/dict-monitoring/src/services/api.ts but also statically imported by C:/Users/Ace/Desktop/Project/DICT Sys/dict-monitoring/src/services/pnpkiCertificateService.ts, dynamic import will not move module into another chunk.

     computing gzip size...
     dist/index.html                        0.75 kB │ gzip:     0.38 kB
     dist/assets/index-puqfouSq.css       229.29 kB │ gzip:    33.97 kB
     dist/assets/purify.es-CAi2OJFm.js     30.47 kB │ gzip:    11.73 kB
     dist/assets/index.es-B9o_bLXp.js     159.72 kB │ gzip:    53.54 kB
     dist/assets/index-CNROax88.js      5,659.53 kB │ gzip: 1,696.19 kB

     (!) Some chunks are larger than 500 kB after minification. Consider:
     - Using dynamic import() to code-split the application
     - Use build.rollupOptions.output.manualChunks to improve chunking: https://rollupjs.org/configuration-options/#output-manualchunks
     - Adjust chunk size limit for this warning via build.chunkSizeWarningLimit.
     ✓ built in 5m 45s
     ```
     Exit code: `0`.
   - **Bundle Secret Scan (`dist\assets\*.js`)**:
     ```text
     CLEAN: 0 secret matches in dist/assets/*.js
     ```
     Exit code: `0`.
   - **Write-Ownership Timestamp Audit**:
     Most recent non-metadata edits (11/26 2:29 PM – 3:36 PM) are exclusively under `src/**` (matching M3 ownership in `PROJECT.md`); M1 (`server/services/r2Storage.ts`, `scripts/upload-assets-to-r2.ts`, `server/schema.ts`, `api/index.ts`, `server/index.ts`, `.env.example`, `src/vite-env.d.ts`, `package.json`, `netlify.toml`, `vercel.json.bak`) and M2 (`server/routes/{dtrStorage,dtrGenerator,signingWorkspace}.ts`, `server/services/pnpkiSigningService.ts`) files were untouched after 2:06 PM.

---

## 2. Review Findings

**Verdict:** **REQUEST_CHANGES**

### [Major] Finding 1: `storageProvider` normalization and fallback masking when `pdfR2Key` (or signature R2 keys) is present
- **What**: `mergeRemoteRecord` in `src/data/dtrStorage.ts` computes `storageProvider` as `item.storageProvider || (nextPdfR2Key ? "r2" : "turso")`. If `item.storageProvider` is `"turso"` while `nextPdfR2Key` (or a signature R2 key) is present, `"turso"` is truthy and masks `"r2"`. Additionally, `"cloudflare-r2"` is not normalized to `"r2"`, and signature-only R2 keys without `pdfR2Key` default to `"turso"`. Relatedly, `prepareDtrR2Payload` (`src/data/dtrStorage.ts:472–478`) and payload sanitizers in `src/services/api.ts:1273–1289, 1499–1509` do not normalize `storageProvider` (`"cloudflare-r2"` -> `"r2"` or `"r2"` when R2 keys exist).
- **Where**: `src/data/dtrStorage.ts:248`, `src/data/dtrStorage.ts:472-478`, `src/services/api.ts:1273-1289`, `src/services/api.ts:1499-1509`
- **Why**: Directly violates the M3 contract requiring `storage_provider` to normalize cleanly (`"r2"`, accepting `"cloudflare-r2"` -> `"r2"`) and never be masked by fallback when `pdfR2Key` is present (and diverges from `server/routes/dtrStorage.ts:488-493`).
- **Suggestion**: Add a shared `normalizeStorageProvider(raw, hasAnyR2Key)` helper in `src/data/dtrStorage.ts` (and in `src/services/api.ts` sanitizers) that returns `"r2"` whenever any R2 key (`pdfR2Key`, `signatureR2Key`, `employeeSignatureR2Key`, `supervisorSignatureR2Key`) is truthy or `String(raw).trim().toLowerCase()` is `"r2"` / `"cloudflare-r2"`, and otherwise `"turso"` (or preserves `undefined` on partial patch payloads with no R2 fields).

### [Major] Finding 2: `signUploadedArPdfBytes` silently swallows failed cryptographic signing, retries with `pdfBase64`, and allows unsigned R2 upload as `"Verified"`
- **What**: In `signUploadedArPdfBytes`, when `hasP12Credentials` is true and `dtrGeneratorApi.signPdfDocument` returns `{ success: false }` (e.g., invalid `.p12` password, identity mismatch `400`, or backend error), `src/utils/dtrVectorPdf.ts:2633-2645` does not throw. It falls through to client-side visual drawing (`lines 2651-2722`), makes a second `signPdfDocument` call sending `pdfBase64` instead of `sourceR2Key` (`line 2728`), and if that also fails returns `{ bytes: visualOnlyBytes, signedR2Key: undefined }`. `DtrStorageView.tsx:1056-1065` then uploads the unsigned visual-only PDF to R2 and marks the record `"Verified"` with `supervisorHasP12: true`. (`getSignedDtrVectorPdfBytes` at `src/utils/dtrVectorPdf.ts:1203-1214` has the same silent fallback on Pass 2 supervisor failure when called from `DtrStorageView.tsx:1101-1152`).
- **Where**: `src/utils/dtrVectorPdf.ts:2632-2650`, `src/utils/dtrVectorPdf.ts:2725-2762`, `src/utils/dtrVectorPdf.ts:1203-1214`, `src/components/dtr/DtrStorageView.tsx:1056-1065`, `src/components/dtr/DtrStorageView.tsx:1142-1151`
- **Why**: Masks cryptographic signing errors, leaks a second oversized `pdfBase64` request through the API route, and can persist an un-cryptographically-signed PDF into R2 labeled as `"Verified"` with `supervisorHasP12: true`.
- **Suggestion**: Match `signUploadedPersonnelPdfBytes` (`src/utils/dtrVectorPdf.ts:4850-4852`): when `hasP12Credentials` is true in `signUploadedArPdfBytes` (and when `uploadToR2` / `supProfile` cryptographic signing is required in `getSignedDtrVectorPdfBytes`), throw `new Error(signResult.error || ...)` on `!signResult.success` instead of falling back to visual-only stamping and `pdfBase64` retry.

### [Minor] Finding 3: `inMemoryUrlCache` retains stale presigned URLs across R2 key changes and deletes
- **What**: `saveDtrStorage` only updates `inMemoryUrlCache` when at least one URL is truthy (`src/data/dtrStorage.ts:320-327`), and `deleteDtrRecord` (`src/data/dtrStorage.ts:633-641`) never deletes from `inMemoryUrlCache` or `inMemoryPdfCache`.
- **Where**: `src/data/dtrStorage.ts:320-327`, `src/data/dtrStorage.ts:633-641`
- **Why**: If `pdfR2Key` changes and the incoming merged record has `pdfUrl: null`, `inMemoryUrlCache` keeps the previous key's presigned URL and `getDtrStorage()` (`lines 185-194`) re-attaches the stale `pdfUrl`.
- **Suggestion**: Update `inMemoryUrlCache.set(r.id, ...)` unconditionally (or `inMemoryUrlCache.delete(r.id)` when all 4 URLs are falsy) inside `saveDtrStorage`, and clear both caches in `deleteDtrRecord(id)`.

### [Minor] Finding 4: Silent error handling in `DtrPdfModal.tsx` download and `updateDtrRecordAsync` missing-record error swallowing
- **What**: (a) `DtrPdfModal.tsx:309-310` logs download errors only to `console.error` without surfacing `pdfLoadError` or a UI notification; (b) `src/data/dtrStorage.ts:585-603` swallows `res.error` and returns `null` if `patchRecord` fails and `current` is not in `localStorage`.
- **Where**: `src/components/dtr/DtrPdfModal.tsx:309-310`, `src/data/dtrStorage.ts:585-603`
- **Why**: In `DtrPdfModal`, if R2 download fails with `503` or `404` when `blobUrl` wasn't cached, the user sees no error message. In `updateDtrRecordAsync`, a failed `PATCH` on a non-cached record fails silently.
- **Suggestion**: Surface download errors via `setPdfLoadError(err?.message || ...)` in `DtrPdfModal.tsx:310`, and throw `new Error(res.error || ...)` when `!res.success` and `!current` in `updateDtrRecordAsync`.

### [Minor] Finding 5: Case-sensitive private prefix check in `resolveStaticAssetUrl` & pre-existing filter typo in `DtrStorageView.tsx`
- **What**: (a) `src/services/r2Client.ts:157-163` checks `firstSeg` (`p12`, `dtr-pdfs`, `signing-workspace`, `signatures`) case-sensitively; (b) `src/components/dtr/DtrStorageView.tsx:1394` has `prev.filter((item) => item !== id)` (comparing `DtrStorageItem` to `string`).
- **Where**: `src/services/r2Client.ts:157-163`, `src/components/dtr/DtrStorageView.tsx:1394`
- **Why**: Lowercasing `firstSeg` in `resolveStaticAssetUrl` prevents case-variant bypasses (`P12/...`), and `item.id !== id` fixes optimistic deletion state prior to `loadData()`.
- **Suggestion**: Check `firstSeg.toLowerCase()` in `resolveStaticAssetUrl` and change `item !== id` to `item.id !== id` in `DtrStorageView.tsx:1394`.

---

## 3. Verified Claims & Adversarial Challenge Summary

### Verified Claims (Pass)
- `resolveStaticAssetUrl` blocks `p12/`, `dtr-pdfs/`, `signing-workspace/`, non-whitelisted `signatures/<user>/`, and path traversal; maps public assets to `${VITE_R2_PUBLIC_URL}/assets/...` or `/...` → verified via code inspection (`src/services/r2Client.ts:110–170`) → **PASS**.
- `requestPresignedDownload` and `deleteR2Object` block `p12/` keys client-side with 403 `R2StorageClientError` → verified via code inspection (`src/services/r2Client.ts:451–478, 623–640`) → **PASS**.
- `fetchR2PdfBytes` performs 1x presigned refresh on `403`/`401` without infinite loops → verified via code inspection (`src/services/r2Client.ts:541–596`) → **PASS**.
- Direct-to-R2 uploads (`DtrUploadModal.tsx:160–165, 265–274`, `dtrStorage.ts:396–452`) & payload sanitizers (`api.ts:789–794, 897–902, 1273–1289, 1499–1509`) strip binary blobs when R2 keys exist and surface `503` R2 unconfigured errors → verified via code inspection → **PASS** (except `signUploadedArPdfBytes` fallback noted in Finding 2).
- `preloadFonts` (`src/utils/dtrVectorPdf.ts:123–126`) and static signature (`src/utils/reneJaneAutoSign.ts:638`) use `resolveStaticAssetUrl(...)` → **PASS**.
- Write ownership (`PROJECT.md` M3 `src/**` only) → verified via workspace file timestamp audit → **PASS**.
- `npm run lint` (`tsc --noEmit`) → exit `0` → **PASS**.
- `npm run build` (`vite build`) → exit `0` → **PASS**.
- Bundle secret scan (`dist/assets/*.js`) → 0 matches → **PASS**.

### Adversarial Stress Test Results
- `item = { pdfR2Key: "dtr-pdfs/1.pdf", storageProvider: "turso" }` in `mergeRemoteRecord` (`src/data/dtrStorage.ts:248`) → expected `"r2"` → actual `"turso"` → **FAIL** (Finding 1).
- `item = { pdfR2Key: "dtr-pdfs/1.pdf", storageProvider: "cloudflare-r2" }` in `mergeRemoteRecord` (`src/data/dtrStorage.ts:248`) → expected `"r2"` → actual `"cloudflare-r2"` → **FAIL** (Finding 1).
- `signUploadedArPdfBytes` with `hasP12Credentials = true` and backend `signPdfDocument` returning `{ success: false, error: "Invalid password" }` → expected thrown error → actual visual-only stamp + `pdfBase64` retry + unsigned R2 upload marked `"Verified"` → **FAIL** (Finding 2).
- `fetchR2PdfBytes(expiredUrl, "dtr-pdfs/doc.pdf")` returning `403` then `403` on refresh → expected 1 refresh then `R2StorageClientError` → predicted 1 refresh then throw → **PASS**.
- `requestPresignedDownload("p12/usr-1/cert.p12")` and `deleteR2Object("p12/usr-1/cert.p12")` → expected 403 client-side throw before `apiFetch` → predicted 403 throw → **PASS**.

### Coverage Gaps / Unverified Items
- Live browser E2E against real Cloudflare R2 bucket and `tests/` suite (excluded from M3 review per `ORIGINAL_REQUEST.md` / dispatch constraints; scheduled for Milestone M4).
- M3 UI pages outside this reviewer's scope (`SigningWorkspace.tsx`, `DtrGenerator.tsx`, `SystemSettings.tsx`, `AceDtrCombiner.tsx`, `Login.tsx`, `Dashboard.tsx`, `Sidebar.tsx`, `GatePassModule.tsx`, `FreeWifiReportModal.tsx`, `UniversalReportModal.tsx`) — covered by peer M3 review.

---

## 4. Logic Chain & Conclusion

1. **Logic Chain**:
   - `npm run lint`, `npm run build`, bundle secret hygiene, write-ownership boundaries, `r2Client.ts` security/URL resolution/1x-refresh logic, static asset wrapping in `dtrVectorPdf.ts` & `reneJaneAutoSign.ts`, and `DtrUploadModal.tsx` direct R2 uploads all pass verification.
   - However, `src/data/dtrStorage.ts:248` (`mergeRemoteRecord`) violates the explicit `storage_provider` normalization/non-masking requirement when `item.storageProvider` is `"turso"` or `"cloudflare-r2"` alongside `pdfR2Key` or signature R2 keys.
   - Additionally, `src/utils/dtrVectorPdf.ts:2632-2650, 2725-2762` (`signUploadedArPdfBytes`) silently ignores failed cryptographic signing responses from `dtrGeneratorApi.signPdfDocument`, falls back to `pdfBase64`, and allows `DtrStorageView.tsx:1056-1065` to upload an unsigned visual-only PDF to R2 and mark it `"Verified"`.
2. **Conclusion**:
   - Issue **REQUEST_CHANGES**. Fix Major Findings 1–2 (and Minor Findings 3–5) in `src/data/dtrStorage.ts`, `src/services/api.ts`, `src/utils/dtrVectorPdf.ts`, `src/components/dtr/DtrPdfModal.tsx`, `src/components/dtr/DtrStorageView.tsx`, and `src/services/r2Client.ts`, then re-run `npm run lint` and `npm run build`.

---

## 5. Verification Method

1. Inspect fixed lines in:
   - `src/data/dtrStorage.ts` (`mergeRemoteRecord`, `prepareDtrR2Payload`, `saveDtrStorage`, `updateDtrRecordAsync`, `deleteDtrRecord`)
   - `src/services/api.ts` (`sanitizeDtrWritePayload`, `sanitizeSigningWorkspacePayload`)
   - `src/utils/dtrVectorPdf.ts` (`signUploadedArPdfBytes`, `getSignedDtrVectorPdfBytes`)
   - `src/components/dtr/DtrPdfModal.tsx`, `src/components/dtr/DtrStorageView.tsx`, `src/services/r2Client.ts`
2. Re-run:
   ```powershell
   npm run lint
   npm run build
   ```
   Both must exit with code `0`.
3. **Invalidation Conditions**: Any remaining `"turso"` masking when `pdfR2Key` is set, un-normalized `"cloudflare-r2"` provider values, or silent fallback to unsigned PDFs on cryptographic signing errors invalidates approval.
