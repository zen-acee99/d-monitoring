# M3 Part 2 Handoff Report — Direct-to-R2 Upload, Key Sharing, Signing & Graceful Fallback

**Core Summary:** All M3 Part 2 frontend modules (`SigningWorkspace.tsx`, `src/components/dtr/*`, `DtrGenerator.tsx`, `SystemSettings.tsx`) currently serialize multi-MB PDFs, `.p12` keystores, and signature images as Base64 data URLs through Vercel Serverless routes and fail to read M2's `pdfUrl` / `signatureUrl` / `*_r2_key` fields (where M2 omits `pdfDataUrl` and `image_digiSigned` whenever R2 keys exist). Migrating these components to presigned `PUT` uploads, shared `pdfR2Key`/`signatureR2Key` references, server-to-R2 `sourceR2Key -> uploadToR2: true` signing, `pdfUrl`-first preview/ZIP download (with `pdfDataUrl` legacy fallback), and explicit `503`/unconfigured R2 error surfacing eliminates Vercel Origin bandwidth usage and duplicate R2 object creation.

---

## 1. Observation

### 1.1 Locked Backend M1/M2 Contracts (Verified)
- `server/services/r2Storage.ts:73-101, 130-149`:
  - Allowed folders: `"dtr-pdfs" | "signing-workspace" | "signatures" | "p12" | "assets"`.
  - Allowed MIME types per folder:
    - `"dtr-pdfs"`: `application/pdf`
    - `"signing-workspace"`: `application/pdf`, `application/vnd.openxmlformats-officedocument.wordprocessingml.document`, `application/msword`
    - `"signatures"`: `image/png`, `image/jpeg`, `image/webp` (`image/svg+xml` is explicitly rejected with `400` in non-`assets` folders at `lines 130-138`)
    - `"p12"`: `application/x-pkcs12`, `application/pkcs12`, `application/octet-stream`
  - `createPresignedUploadUrl` (`598-645`): returns `{ uploadUrl, key, publicUrl, expiresIn, method: "PUT", headers: { "Content-Type": contentType } }` (`publicUrl` is `null` for private folders).
  - `createPresignedDownloadUrl` (`647-692`): returns `{ downloadUrl, key, expiresIn }`; rejects `p12/` keys with `403`.
- `server/routes/r2Storage.ts:31-161`:
  - `GET /api/storage/status` -> `{ success: true, configured, provider: "cloudflare-r2", bucket, publicUrlConfigured, missingVars }`.
  - `POST /api/storage/presign-upload`, `POST /api/storage/presign-download`, `GET /api/storage/presign-download?key=...`, `GET /api/storage/object?key=...`, `DELETE /api/storage/object?key=...`. Missing R2 config returns `503` with `missingVars`.
- `server/routes/dtrStorage.ts:21-33, 473-568, 755-1550`:
  - When `pdf_r2_key` / `*_signature_r2_key` exist, `formatDtrStorageRow` returns `pdfR2Key`, `pdfR2Url`, `pdfUrl` (presigned GET), `signatureR2Key`, `signatureUrl`, `employeeSignatureR2Key`, `employeeSignatureUrl`, `supervisorSignatureR2Key`, `supervisorSignatureUrl`, `storageProvider: "r2"`, and sets `pdfDataUrl: undefined` and `signatureImage` / `employeeSignatureImage` / `supervisorSignatureImage: undefined` (`lines 524-561`).
  - `POST /`, `POST /batch`, `PATCH /:id` accept `pdfR2Key`, `pdfR2Url`, `signatureR2Key`, `employeeSignatureR2Key`, `supervisorSignatureR2Key`, `storageProvider` (`lines 226-237`).
- `server/routes/signingWorkspace.ts:388-453, 512-1216`:
  - Returns `pdfR2Key`, `pdfR2Url`, `pdfUrl` (presigned GET), `signatureR2Key`, `signatureUrl`, `storageProvider` (`lines 438-450`), omitting `pdfDataUrl` and `signatureImage` when R2 keys exist.
  - `POST /`, `POST /batch`, `PUT /:id`, `PATCH /:id` accept `pdfR2Key`, `pdfR2Url`, `signatureR2Key`, `storageProvider` (`lines 656-683, 851-876, 1019-1050`).
  - `cleanupUnreferencedR2Keys` (`185-251`) checks `signing_workspace_documents`, `dtr_storage`, and `dtr_generator` before deleting displaced/deleted R2 keys.
- `server/routes/dtrGenerator.ts:221-261, 373-840, 916-1402`:
  - `formatDtrGeneratorRow` (`242-260`) ALWAYS returns `p12: null`, `hasP12: boolean`, `signatureR2Key`, `signatureUrl`, `storageProvider`, and `image_digiSigned: signatureR2Key ? null : (row.image_digiSigned || null)`. `GET /:id` adds `p12R2Key`, while `GET /` omits `p12R2Key`.
  - `POST /` accepts `p12R2Key`, `signatureR2Key`, `storageProvider`, `clear_p12`, and `clear_signature` / `clear_image` (`lines 407-413`). Crucially, at `lines 681, 725, 748-751`, `existingRecord.signature_r2_key` is RETAINED on update unless `clear_signature: true` (or `clear_image: true`) or a new `signatureR2Key`/`image_digiSigned` is provided!
  - `POST /sign-pdf` (`916-1402`) accepts `sourceR2Key` (`dtr-pdfs/`, `signing-workspace/`, `assets/`), `targetR2Key`, `uploadToR2`, `targetFolder` (`"dtr-pdfs" | "signing-workspace"`), `targetFilename`, `outputFilename`, `signatureR2Key` (`signatures/`, `assets/`), and `includeBase64`. When `shouldUploadToR2` is true (`line 954`: `uploadToR2 !== false && Boolean(uploadToR2 || hasSourceKey || hasTargetKey)`), it signs server-side, writes to R2, and returns `{ success: true, signedR2Key, signedPdfUrl, expiresIn, sizeBytes, signerName, targetSignatory, certificateInfo, signerIdentity }` (omitting `signedPdfBase64` unless `includeBase64: true`).

### 1.2 Target File Observations

#### A. `src/pages/SigningWorkspace.tsx` (7356 lines)
- **Static assets (`lines 248-249`):** `generateWorkspaceFallbackPdfBytes` fetches `'/fonts/NotoSerif-Regular.ttf'` and `'/fonts/Roboto-Bold.ttf'` directly instead of `resolveStaticAssetUrl(...)`. Line `60` & `4428` use `RENE_JANE_SIGNATURE_BASE64` (inline base64 fallback; no `/signatures/` fetch inside `SigningWorkspace.tsx`).
- **Types & Mapper (`lines 99-118, 2323-2344, 3583-3587`):**
  - `WorkspaceDocument` lacks `pdfR2Key`, `pdfR2Url`, `pdfUrl`, `signatureR2Key`, `signatureUrl`, `storageProvider`.
  - `mapDtrRecordToWorkspaceDoc` (`2323-2343`) only maps `pdfDataUrl: record.pdfDataUrl || record.pdf_data`.
  - `serializeDocsForLocalStorage` (`3583-3587`) strips `fileObj` and `pdfDataUrl` (should also strip transient presigned `pdfUrl` / `signatureUrl` so expired URLs aren't cached across sessions, while keeping `pdfR2Key` / `signatureR2Key`).
- **Upload Flows (`lines 896-936, 1848-2172, 5183-5434, 5437-5578`):**
  - `UploadModal` (`2024`) accepts `.pdf,.docx,.doc`. For `.docx`/`.doc`, `scanPdfForSigners` (`1889`) throws and falls back cleanly (`1892-1908`), so `entry.file` reaches `handleUploadScanned`.
  - `handleUploadScanned` (`5288-5403`) converts every file via `fileToDataUrl(item.file)` (`5291`) and sends `pdfDataUrl: dataUrl` to `signingWorkspaceApi.saveDocument(...)` (`5329`) AND AGAIN to `dtrStorageApi.saveRecord(uploadPayload)` (`5367, 5379`). Under M2, this uploads TWO duplicate R2 objects and sends multi-MB base64 payloads through Vercel.
  - `handleRetryFailedUploads` (`5454-5565`) repeats the exact same duplicate `pdfDataUrl` pattern (`5495, 5532`).
  - `DocumentPreviewModal.handleAttachPdfFile` (`896-936`) converts `file` via `fileToDataUrl(file)` (`901`) and sends `pdfDataUrl: dataUrl` to `signingWorkspaceApi.saveDocument` (`922`).
- **Signing Flow (`lines 4369-4490, 4493-4847, 4883-4996, 5581-5804`):**
  - `resolveUserSignerContext` (`4421, 4440`): reads `userSigProfile?.image_digiSigned` (ignoring `userSigProfile?.signatureUrl` and `userSigProfile?.signatureR2Key`) and calls `base64ToUint8Array(signatureImage)` at `line 4440` — which fails if `signatureImage` is an `https://` presigned URL!
  - `P12KeystoreModal` (`3294-3337`): `handleActivateSelected` (`3302`) reads `target.image_digiSigned` (missing `target.signatureUrl` and `target.signatureR2Key`); `handleActivateUploaded` (`3315-3323`) sends raw `p12: p12File.base64` instead of uploading to `p12/` R2 first.
  - `signDocumentItem` (`4613-4837`):
    - Fetches `swDoc.pdfDataUrl || swDoc.pdf_data` (`4620-4624`) or `fullRec.pdfDataUrl` (`4628-4632`); ignores `pdfR2Key` and `pdfUrl`.
    - Calls `signUploadedPersonnelPdfBytes` (`4652`, defined in `src/utils/dtrVectorPdf.ts:4557-4706`), which calls `dtrGeneratorApi.signPdfDocument({ pdfBase64: rawPdfBase64, ... })` (`dtrVectorPdf.ts:4677`), then converts `signedPdfBase64` back to `Uint8Array` -> `signedPdfDataUrl` (`4670`), and sends `pdfDataUrl: signedPdfDataUrl` to BOTH `signingWorkspaceApi.saveDocument` (`4816`) and `dtrStorageApi.saveRecord` (`4787, 4825`).
  - `executeBulkSigningOperation` (`5628-5701`): pre-fetch (`5628-5650`) ignores `pdfUrl`/`pdfR2Key`, and `chunkForSigningWorkspace` (`5666-5684`) passes `pdfDataUrl: rec.pdfDataUrl` to `signingWorkspaceApi.saveBatch` and `dtrStorageApi.saveBatch`.
  - `persistDocSignatoryUpdate` (`4883-4937`) passes `pdfDataUrl: doc.pdfDataUrl` (`4906`).
  - `handleOpenSingleCounterSign` (`4956-4982`) only checks `swDoc.pdfDataUrl || swDoc.pdf_data` and `full?.pdfDataUrl` before `base64ToUint8Array`.
- **Preview & Download / ZIP Flows (`lines 938-1047, 4126-4292`):**
  - `DocumentPreviewModal` `useEffect` (`938-1047`) checks `rawDoc.pdfDataUrl`, `rawDoc.fileObj`, then fetches `getDocument` / `getRecord` for `pdfDataUrl || pdf_data` and passes it to `safeCreateBlobUrl` (`atob(...)`). It never handles `pdfUrl` (presigned R2 GET URL).
  - `handleDownload` (`4126-4212`) and `getDocumentFile` (`4215-4292`, used by `handleBatchDownload` ZIP packer at `4321`) only handle `blob:` URLs and base64 strings (`atob`), crashing or falling back to transmittal PDF if `pdfUrl` is an `https://` presigned R2 URL.
- **Sync / SSE (`lines 3758-4061`):**
  - `syncFromRemoteStorage` (`3813, 3847, 3875, 3881`) compares `(m.pdfDataUrl?.length || 0)` for diff detection; for R2 docs `pdfDataUrl` is `undefined` while `pdfR2Key` changes on re-sign! Diff check must include `m.pdfR2Key !== p.pdfR2Key` (and `m.signatureR2Key !== p.signatureR2Key`)!

#### B. `src/components/dtr/*`
- **`DtrUploadModal.tsx` (747 lines):**
  - `handleFileChange` (`119-139`) reads PDF via `FileReader.readAsDataURL`.
  - `handleSave` (`141-318`):
    - AR flow (`159-227`) & DTR flow (`229-317`) construct `newRecord` with `pdfDataUrl: currentDataUrl`, then call BOTH `addDtrRecord(newRecord)` (`187` / `273`, which internally calls `dtrStorageApi.saveRecord(newRecord)` at `src/data/dtrStorage.ts:241`) AND `await dtrStorageApi.saveRecord(newRecord)` (`218` / `304`), causing duplicate API writes and sending raw PDF base64 through `/api/dtr-storage`.
- **`DtrPdfModal.tsx` (713 lines):**
  - `useEffect` (`63-105`) only loads `record.pdfDataUrl || getCachedPdfDataUrl(record.id)` or `fullRec.pdfDataUrl`, passing to `createPdfBlobUrl` (`32-50`, `atob`). Does not read `record.pdfUrl` or `record.pdfR2Key`.
  - `Form48Strip` (`643-690`) renders `<img src={record.employeeSignatureImage || record.signatureImage} />` (`652`) and `<img src={record.supervisorSignatureImage} />` (`686`), ignoring `employeeSignatureUrl`, `supervisorSignatureUrl`, and `signatureUrl` (which are the ONLY fields populated when M2 stores signatures in R2).
  - Error fallback (`409-420`) always says `"No embedded PDF byte stream was attached..."` even if `record.pdfR2Key` exists and R2 failed/is unconfigured.
- **`DtrStorageView.tsx` (1782 lines):**
  - `hasDigiSignedImg` (`657`): checks `userSigProfile?.hasImageDigiSigned || userSigProfile?.image_digiSigned` (should also accept `userSigProfile?.signatureUrl`).
  - `handleDownloadRecord` (`806-945`):
    - For AR (`810-841`): checks `pdfDataUrl` (`startsWith("data:application/pdf;base64,")` -> `atob`), ignoring `item.pdfUrl` / `item.pdfR2Key`.
    - For DTR (`923-935`): passes `item.supervisorSignatureImage`, `supProf?.image_digiSigned`, `item.signatureImage` without `signatureUrl` / `supervisorSignatureUrl` / `employeeSignatureUrl`; for already-signed R2 DTRs (`isSigned && item.pdfR2Key`), does not fetch `item.pdfUrl` directly.
  - `signSingleItem` (`948-1059`):
    - For AR (`957-994`): fetches `arDataUrl` base64 and passes `pdfBytes` to `signUploadedArPdfBytes` (`src/utils/dtrVectorPdf.ts:2474-2647`, which calls `dtrGeneratorApi.signPdfDocument({ pdfBase64 })`), then base64-encodes `bytes` into `signedPdfDataUrl`.
    - For DTR (`1020-1058`): calls `getSignedDtrVectorPdfBytes` (`src/utils/dtrVectorPdf.ts:873-1148`) using `userSigProfile?.image_digiSigned` (null for R2 profiles!) and returns `pdfDataUrl` base64.
  - `handleSignRecord` (`1125-1143`) & `handleBulkSignExecute` (`1224-1242`): write `pdfDataUrl` and `signatureImage` base64 into `updateDtrRecord(item.id, updatedFields)` instead of `pdfR2Key`, `pdfUrl`, `signatureR2Key`, `supervisorSignatureR2Key`, `storageProvider: "r2"`.
- **`DtrSignatureValidationModal.tsx` (125 lines):** Presentational modal only; no R2 binary/URL usage.

#### C. `src/pages/DtrGenerator.tsx` (3848 lines)
- **Line `2934`:** `<input type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" ... />` still includes `image/svg+xml`, which is rejected by backend `signatures` folder (`server/services/r2Storage.ts:80, 134`) and `dtrGenerator.ts:453` (`400 Bad Request`).
- `loadSignatureProfiles` (`479-535`) & `handleApplySavedProfile` (`1070-1125`): read `activeProfile.image_digiSigned` (`506, 1085`) and ignore `activeProfile.signatureUrl`, `activeProfile.signatureR2Key`, and `activeProfile.p12R2Key`.
- `handleP12Upload` (`729-752`) & `handleSignatureImageUpload` (`755-765`): store only `base64` data URLs in `p12File` / `signatureImage`; no MIME validation in `handleSignatureImageUpload` and no direct R2 presigned PUT upload.
- Trash button on signature image (`2963-2970`): calls `setSignatureImage(null)` locally without clearing `signatureR2Key` or sending `clear_signature: true` on save.
- `proceedSaveSignatureProfile` (`793-823`) & `handleDeleteP12Certificate` (`1128-1159`): send `p12: p12File?.base64` and `image_digiSigned: signatureImage` rather than `p12R2Key`, `signatureR2Key`, `storageProvider: "r2"`, `clear_signature`.
- `handleMoveToPo` (`1676-1833`) & `handleSaveToStorage` (`1836-2026`): generate `pdfDataUrl` and pass multi-MB `pdfDataUrl` + `signatureImage` + hardcoded `pdfFileSize: "325 KB"` to `addDtrRecord` instead of uploading/signing directly to R2 (`dtr-pdfs/`) and saving `pdfR2Key`, `pdfR2Url`, `signatureR2Key`, `employeeSignatureR2Key`, `storageProvider: "r2"`.

#### D. `src/pages/settings/SystemSettings.tsx` (3103 lines)
- `loadPersonnelProfileAndP12` (`472-549`): line `510` reads `fullRecord.image_digiSigned` and ignores `fullRecord.signatureUrl`, `fullRecord.signatureR2Key`, `fullRecord.p12R2Key`.
- `handleSignatureImageUpload` (`622-638`): checks `!file.type.startsWith("image/")` (allows SVG/GIF/BMP) and reads base64 without direct R2 presigned `PUT` to `signatures/`. `accept="image/png,image/jpeg"` at `2825, 2851` can be `image/png,image/jpeg,image/webp`.
- `handleClearSignatureImage` (`667-685`): sends `image_digiSigned: null` WITHOUT `clear_signature: true` (`671-679`), so M2 backend retains `existingRecord.signature_r2_key`! Also passes `p12: p12File?.base64` (empty string `""` for server-stored `.p12`) without `p12R2Key`.
- `handleSavePersonnelProfile` (`687-771`): sends `image_digiSigned: signatureImage` and `p12: p12File.base64` (`713-729`) instead of `p12R2Key`, `signatureR2Key`, `storageProvider: "r2"`.
- Preview rendering (`2796-2889`): `<img src={signatureImage} />` at `2810` & `2867` works once `signatureImage` is hydrated from `signatureUrl ?? image_digiSigned`.

---

## 2. Logic Chain & Exact Modification Blueprint

> **Cross-cutting prerequisite (M3 Part 1 `src/services/r2Client.ts` & `src/services/api.ts`):**
> All M3 Part 2 edits assume `r2Client.ts` provides:
> - `getR2StorageStatus()` (`GET /api/storage/status`)
> - `uploadFileToR2(fileOrBlob, { folder, entityId?, filename?, contentType? })` (calls `POST /api/storage/presign-upload` -> direct browser `fetch(uploadUrl, { method: "PUT", headers, body })`, throws typed `R2StorageClientError` with `statusCode: 503` & `missingVars` when R2 is unconfigured)
> - `presignR2Download(key, downloadFilename?)` (`POST /api/storage/presign-download`)
> - `fetchR2PdfBytes(url, r2Key?)` (fetches `url`; on `403` expired presigned URL + `r2Key`, refreshes via `presignR2Download(r2Key)` and retries once)
> - `resolveImageToDataUrl(urlOrDataUrl)` (if `data:` returns directly; if `https://` or `blob:`, `fetch()` -> `FileReader.readAsDataURL`, used ONLY when client-side jsPDF/pdf-lib needs image bytes)
> - `resolveStaticAssetUrl(path)` (from F8, resolves `VITE_R2_PUBLIC_URL` + `/assets/...` or local `/...`).
> And `dtrGeneratorApi.signPdfDocument` (`src/services/api.ts:836`) + `dtrGeneratorApi.saveSignatureProfile` (`766`) + `DtrGeneratorSignatureRecord` (`718`) accept/expose `sourceR2Key`, `targetR2Key`, `uploadToR2`, `targetFolder`, `outputFilename`, `signatureR2Key`, `signatureUrl`, `p12R2Key`, `clear_signature`, `storageProvider`, `signedR2Key`, `signedPdfUrl`, `sizeBytes`.

### 2.1 `src/pages/SigningWorkspace.tsx` (F7 + Static Font F8)
1. **Interfaces & Mappers (`lines 99-118, 2323-2344, 3583-3587`):**
   - Add `pdfR2Key?: string | null; pdfR2Url?: string | null; pdfUrl?: string | null; signatureR2Key?: string | null; signatureUrl?: string | null; storageProvider?: "r2" | "turso";` to `WorkspaceDocument` (`99-118`) and `UserSignerContext` (`67-75`, add `signatureR2Key?: string | null`).
   - Update `mapDtrRecordToWorkspaceDoc` (`2323-2344`) to map `pdfR2Key`, `pdfR2Url`, `pdfUrl`, `signatureR2Key`, `signatureUrl`, `storageProvider`.
   - Update `serializeDocsForLocalStorage` (`3583-3587`) to strip `fileObj`, `pdfDataUrl`, `pdfUrl`, `signatureUrl` (preserving `pdfR2Key` & `signatureR2Key` without caching expiring presigned URLs).
   - Update `syncFromRemoteStorage` diff check (`3847, 3875`) and merge (`3813, 3881`) to track `pdfR2Key`, `pdfUrl`, `signatureR2Key`, `storageProvider` (clearing stale `pdfDataUrl` if `rDoc.pdfR2Key` exists).
2. **Static Fonts (`lines 248-249`):**
   - Replace `fetch('/fonts/NotoSerif-Regular.ttf')` and `fetch('/fonts/Roboto-Bold.ttf')` with `fetch(resolveStaticAssetUrl('/fonts/NotoSerif-Regular.ttf'))` and `fetch(resolveStaticAssetUrl('/fonts/Roboto-Bold.ttf'))`.
3. **Upload & Key Sharing (`lines 896-936, 5288-5403, 5454-5565`):**
   - Add helper `resolveWorkspaceMimeType(file: File): string` returning `"application/pdf"` for `.pdf`, `"application/vnd.openxmlformats-officedocument.wordprocessingml.document"` for `.docx`, `"application/msword"` for `.doc` (fallback `file.type`).
   - In `handleUploadScanned` (`5288-5403`) and `handleRetryFailedUploads` (`5454-5565`):
     - Remove `fileToDataUrl(item.file)` (`5291, 5458`)!
     - Upload `item.file` directly to R2 once: `const put = await uploadFileToR2(item.file, { folder: "signing-workspace", entityId: item.doc.id, contentType: resolveWorkspaceMimeType(item.file) })`.
     - Pass `pdfR2Key: put.key, pdfR2Url: put.publicUrl, storageProvider: "r2"` (NO `pdfDataUrl`) to `signingWorkspaceApi.saveDocument(...)` (`5318, 5484`).
     - Pass the **exact same** `pdfR2Key: put.key, pdfR2Url: put.publicUrl, storageProvider: "r2"` (NO `pdfDataUrl`) to `dtrStorageApi.saveRecord(uploadPayload)` (`5351, 5516`).
     - Update state doc with `{ pdfR2Key: put.key, pdfUrl: res.document?.pdfUrl, fileObj: item.file, storageProvider: "r2", isPendingSync: false }`.
     - If `uploadFileToR2` fails with `503` (R2 unconfigured), surface explicit error message in `failedCollector` and notification (`"Cloudflare R2 storage is not configured..."`) — do NOT fall back to stuffing base64 into Turso.
   - In `DocumentPreviewModal.handleAttachPdfFile` (`896-936`):
     - Replace `fileToDataUrl(file)` (`901`) + `pdfDataUrl: dataUrl` (`922`) with `uploadFileToR2(file, { folder: "signing-workspace", entityId: rawDoc.id, contentType: "application/pdf" })` and save `{ ..., pdfR2Key: put.key, pdfR2Url: put.publicUrl, storageProvider: "r2" }`.
4. **Signing & Bulk Signing (`lines 3291-3340, 4369-4490, 4493-4847, 4883-4996, 5581-5804`):**
   - `P12KeystoreModal` (`3302, 3315-3323`): set `signatureImage: target.signatureUrl || target.image_digiSigned || null`, `signatureR2Key: target.signatureR2Key || null`; in `handleActivateUploaded`, upload `.p12` `File` via `uploadFileToR2(rawFile, { folder: "p12", entityId: userId })` and send `p12R2Key`, `storageProvider: "r2"` (omitting `p12` base64).
   - `resolveUserSignerContext` (`4420-4484`):
     - Read `const signatureR2Key = activeKeystore?.signatureR2Key || userSigProfile?.signatureR2Key || null;`
     - Read `let signatureImage = activeKeystore?.signatureImage || userSigProfile?.signatureUrl || userSigProfile?.image_digiSigned || null;`
     - Guard `base64ToUint8Array` (`4440`) with `if (signatureImage && signatureImage.startsWith("data:"))` so `https://` presigned `signatureUrl` never throws (or resolve via `resolveImageToDataUrl` lazily only if client-side visual stamp fallback is needed).
   - `signDocumentItem` (`4613-4837`) & `src/utils/dtrVectorPdf.ts:4557-4706` (`signUploadedPersonnelPdfBytes`):
     - Resolve `sourceR2Key = doc.pdfR2Key` (fetching `signingWorkspaceApi.getDocument(doc.id)` / `dtrStorageApi.getRecord(doc.id)` if missing; if only `doc.fileObj` or legacy `pdfDataUrl` exists and R2 is configured, upload once to `"signing-workspace"` to obtain `sourceR2Key`).
     - Obtain `pdfBytes` for `findPersonnelSignatureCoordinates` from `doc.fileObj` -> `fetchR2PdfBytes(doc.pdfUrl, sourceR2Key)` -> `pdfDataUrl` fallback.
     - In `signUploadedPersonnelPdfBytes` (`dtrVectorPdf.ts:4677`), pass `{ sourceR2Key, uploadToR2: true, targetFolder: "signing-workspace", outputFilename: doc.fileName, signatureR2Key, includeBase64: false }` to `dtrGeneratorApi.signPdfDocument(...)`.
     - When `signResult.signedR2Key` is returned, DO NOT convert to `signedPdfDataUrl`; set `updatedDoc.pdfR2Key = signResult.signedR2Key`, `updatedDoc.pdfUrl = signResult.signedPdfUrl`, `updatedDoc.signatureR2Key = signerCtx.signatureR2Key`, `updatedDoc.storageProvider = "r2"`, `updatedDoc.fileSize = signResult.sizeBytes ? formatFileSize(signResult.sizeBytes) : doc.fileSize`, `updatedDoc.pdfDataUrl = undefined`, `updatedDoc.fileObj = undefined`.
     - If pure unsigned visual stamp fallback produces `bytes` client-side (`dtrVectorPdf.ts:4708+`), upload `bytes` to R2 (`folder: "signing-workspace"`, `entityId: doc.id`) via `uploadFileToR2` to get `signedR2Key`.
     - Share the **exact same** `pdfR2Key` and `signatureR2Key` in `signingWorkspaceApi.saveDocument(...)` (`4805-4822`) and `dtrStorageApi.saveRecord(signStoragePayload)` (`4771-4800, 4824-4826`), and in `executeBulkSigningOperation`'s `chunkForSigningWorkspace` & `dtrStorageApi.saveBatch` (`5666-5698`), and in `persistDocSignatoryUpdate` (`4895-4921`).
   - `handleOpenSingleCounterSign` (`4956-4982`): fetch `pdfBytes` from `pdfUrl` (via `fetchR2PdfBytes`) before falling back to `pdfDataUrl`.
5. **Preview, Download & ZIP Batch Download (`lines 938-1047, 4126-4292`):**
   - `DocumentPreviewModal` `useEffect` (`966-1037`), `handleDownload` (`4126-4212`), and `getDocumentFile` (`4215-4292`):
     - Priority order: (1) `doc.pdfUrl` (presigned R2 GET via `fetchR2PdfBytes(doc.pdfUrl, doc.pdfR2Key)` -> `Blob`), (2) fetch `signingWorkspaceApi.getDocument(doc.id)` / `dtrStorageApi.getRecord(doc.id)` to get fresh `pdfUrl` / `pdfR2Key` / legacy `pdfDataUrl`, (3) `blob:` / base64 `pdfDataUrl` (legacy rows), (4) `doc.fileObj`, (5) `generateWorkspaceFallbackPdfBytes(doc)` (only when no `pdfR2Key` and no `pdfDataUrl` exist — if `pdfR2Key` exists and R2 returns `503`/unconfigured, show explicit R2 unavailable error instead of a misleading missing-file or transmittal fallback!).

### 2.2 `src/components/dtr/*`
1. **`DtrUploadModal.tsx`:**
   - Remove unnecessary eager `FileReader.readAsDataURL` in `handleFileChange` (`132-137`) — store `pdfFile` (`File`) directly.
   - In `handleSave` (`141-318`):
     - Pre-compute `recordId` (`AR-${module}-...` or `DTR-${module}-...`).
     - If `pdfFile` is present (required for AR at `160`, optional for DTR), call `const put = await uploadFileToR2(pdfFile, { folder: "dtr-pdfs", entityId: recordId, contentType: "application/pdf" })` directly to R2 BEFORE saving metadata.
     - Build `recordPayload` with `id: recordId`, `pdfR2Key: put?.key`, `pdfR2Url: put?.publicUrl`, `pdfFileSize: formatFileSize(pdfFile.size)`, `storageProvider: put ? "r2" : "turso"` — NEVER attach `pdfDataUrl` for R2-uploaded PDFs!
     - Eliminate the duplicate save (`addDtrRecord` at `187`/`273` already calls `dtrStorageApi.saveRecord` at `src/data/dtrStorage.ts:241`, followed by `await dtrStorageApi.saveRecord` at `218`/`304`): call `await dtrStorageApi.saveRecord(recordPayload)` once, then update local storage/state cleanly (via `syncDtrStorageWithBackend()` or `addDtrRecord(..., { skipRemoteSync: true })`).
     - If R2 is unconfigured (`503`), catch in `try/catch` (`312-315`) and display the explicit R2 configuration error in `errorMsg` without calling `addDtrRecord` or closing the modal.
2. **`DtrPdfModal.tsx`:**
   - `useEffect` (`63-105`): Check `record.pdfUrl` / `record.pdfR2Key` first (`fetchR2PdfBytes` -> `Blob` -> `URL.createObjectURL(blob)`). If `!record.pdfUrl` and `(record.pdfR2Key || record.docType === "AR" || record.pdfFileName?.toUpperCase().startsWith("AR_"))`, call `dtrStorageApi.getRecord(record.id)`: use `fullRec.pdfUrl` if present, else fall back to `fullRec.pdfDataUrl` (`createPdfBlobUrl`). Track `pdfLoadError` state so if `record.pdfR2Key` is set but `pdfUrl` cannot be fetched (e.g. R2 unconfigured `503`), the viewer (`409-421`) displays a clear R2 storage error rather than `"No embedded PDF byte stream was attached..."`.
   - `handleDownloadPdf` (`179-219`): For AR documents with `record.pdfUrl` / `record.pdfR2Key` / `blobUrl`, download the R2/blob PDF directly; for CS Form 48 DTRs, pass resolved `signatureUrl ?? signatureImage` (via `resolveImageToDataUrl` if `https://`) to `downloadDtrVectorPdf`.
   - `Form48Strip` (`643-690`): Update employee image (`644, 650-652`) to `record.employeeSignatureUrl || record.employeeSignatureImage || (record.status === "Submitted" ? (record.signatureUrl || record.signatureImage) : undefined)` and supervisor image (`678, 684-686`) to `record.supervisorSignatureUrl || record.supervisorSignatureImage`.
3. **`DtrStorageView.tsx`:**
   - `hasDigiSignedImg` (`657`): `Boolean(userSigProfile?.hasImageDigiSigned || userSigProfile?.signatureUrl || userSigProfile?.image_digiSigned)`.
   - `handleDownloadRecord` (`806-945`):
     - For `isAR` (`810-841`): Check `item.pdfUrl` (presigned R2 GET) -> `dtrStorageApi.getRecord(item.id)` (`full.pdfUrl` / `full.pdfR2Key`) -> `fetchR2PdfBytes` -> `Blob` download, with `data:application/pdf;base64,...` fallback for legacy rows.
     - For already-signed DTRs with `item.pdfR2Key` (`isSigned && (item.pdfUrl || item.pdfR2Key)`): prefer direct R2 download via `fetchR2PdfBytes(item.pdfUrl, item.pdfR2Key)` instead of regenerating client-side (or when regenerating via `downloadDtrVectorPdf`, resolve `signatureUrl ?? image_digiSigned` via `resolveImageToDataUrl`).
   - `signSingleItem` (`948-1059`):
     - For `isAR` (`957-994`): Fetch `sourceR2Key` / `pdfUrl` from `item` or `dtrStorageApi.getRecord(item.id)`. Fetch `pdfBytes` from `pdfUrl` for coordinate detection, then call `signUploadedArPdfBytes` with `{ sourceR2Key, uploadToR2: true, targetFolder: "dtr-pdfs", signatureR2Key: userSigProfile?.signatureR2Key }` -> `dtrGeneratorApi.signPdfDocument` returns `{ signedR2Key, signedPdfUrl, sizeBytes }`. Fallback to `arDataUrl` only for legacy rows without `pdfR2Key`.
     - For standard DTR (`1020-1058`): Resolve supervisor/employee signature preview (`signatureUrl ?? image_digiSigned`) via `resolveImageToDataUrl` for `generateDtrVectorPdf` vector rendering, then either upload generated bytes to `dtr-pdfs/` + call `signPdfDocument({ sourceR2Key, uploadToR2: true, targetFolder: "dtr-pdfs" })` or pass `uploadToR2: true, targetFolder: "dtr-pdfs"` to `signPdfDocument` so the signed PDF is written directly to R2 and returns `signedR2Key` + `signedPdfUrl`!
   - `handleSignRecord` (`1125-1143`) & `handleBulkSignExecute` (`1224-1242`): Persist `{ status: "Verified", pdfR2Key, pdfUrl, storageProvider: "r2", supervisorSignatureR2Key: userSigProfile?.signatureR2Key, supervisorSignatureUrl: userSigProfile?.signatureUrl, signatureR2Key: userSigProfile?.signatureR2Key, signatureUrl: userSigProfile?.signatureUrl }` (omitting `pdfDataUrl` / base64 `signatureImage` when R2 keys exist!).

### 2.3 `src/pages/DtrGenerator.tsx` & `src/pages/settings/SystemSettings.tsx`
1. **`DtrGenerator.tsx`:**
   - **Line `2934` (Required fix):** Remove `image/svg+xml` from `accept`:
     `accept="image/png,image/jpeg,image/webp"` (matching `server/services/r2Storage.ts:80` & `server/routes/dtrGenerator.ts:453`).
   - Add state: `p12R2Key`, `signatureR2Key`, `pendingSignatureFile`, `pendingP12File`, `signatureCleared`.
   - `loadSignatureProfiles` (`506-515`) & `handleApplySavedProfile` (`1085-1094`): hydrate `signatureImage` from `profile.signatureUrl ?? profile.image_digiSigned`, `signatureR2Key` from `profile.signatureR2Key ?? null`, and `p12R2Key` from `profile.p12R2Key ?? null`.
   - `handleSignatureImageUpload` (`755-765`): reject non-`image/png,image/jpeg,image/webp` files and files > 5 MB; upload directly to R2 (`folder: "signatures"`, `entityId: userId`) via `uploadFileToR2` (or stage `File` for upload on save) and store `signatureR2Key` + local object/data URL for instant `DtrFormCopy` (`3794-3819`) preview.
   - Signature clear button (`2963-2970`): clear `signatureImage`, `signatureR2Key`, `pendingSignatureFile`, and set `signatureCleared = true`.
   - `handleP12Upload` (`729-752`): keep local read for password unlock/inspection, stage `File` for direct presigned `PUT` to `folder: "p12"`.
   - `proceedSaveSignatureProfile` (`793-823`): upload pending `.p12` to `p12/` and pending signature image to `signatures/` via `uploadFileToR2`, then send `{ id, user_Id, Name, p12R2Key, p12_filename, p12_filesize, p12_password, signatureR2Key, clear_signature: signatureCleared, storageProvider: "r2" }` (omitting raw `p12` / `image_digiSigned` base64).
   - `handleDeleteP12Certificate` (`1141-1151`): pass `signatureR2Key` instead of `image_digiSigned: signatureImage` when `signatureR2Key` exists.
   - `handleMoveToPo` (`1676-1833`) & `handleSaveToStorage` (`1836-2026`):
     - Resolve `signatureImage` via `resolveImageToDataUrl` before calling `getSignedDtrVectorPdfBytes` / `generateDtrVectorPdf`.
     - Upload resulting PDF bytes directly to R2 (`folder: "dtr-pdfs"`) via `uploadFileToR2` (or receive `signedR2Key` directly from `signPdfDocument({ uploadToR2: true, targetFolder: "dtr-pdfs" })`).
     - Pass `pdfR2Key`, `pdfR2Url`, `pdfFileSize: formatFileSize(bytes.byteLength)`, `signatureR2Key`, `employeeSignatureR2Key`, `storageProvider: "r2"` (NO `pdfDataUrl`) to `addDtrRecord`.
2. **`SystemSettings.tsx`:**
   - Add state: `signatureR2Key`, `p12R2Key`, `pendingP12File`, `pendingSignatureFile`.
   - `loadPersonnelProfileAndP12` (`510-520`): hydrate `signatureImage` from `fullRecord.signatureUrl ?? fullRecord.image_digiSigned`, `signatureR2Key` from `fullRecord.signatureR2Key ?? null`, `p12R2Key` from `fullRecord.p12R2Key ?? null`.
   - `handleSignatureImageUpload` (`622-638`) & `accept` at `2825, 2851`: validate `["image/png", "image/jpeg", "image/webp"].includes(file.type)` (rejecting SVG/GIF) and `accept="image/png,image/jpeg,image/webp"`; upload directly to R2 (`folder: "signatures"`, `entityId: currentUser?.id`) via `uploadFileToR2` (or stage for `handleSavePersonnelProfile`) and set `signatureR2Key` + preview URL (renders at `2810, 2867`).
   - `handleClearSignatureImage` (`667-685`): MUST pass `clear_signature: true` (and `p12R2Key` if present, avoiding empty `p12: p12File?.base64`), so `dtrGenerator.ts:681, 725, 748` actually clears `signature_r2_key` and deletes the R2 object!
   - `handleClearP12Keystore` (`640-665`): pass `signatureR2Key` (not `https://` URL in `image_digiSigned`) alongside `clear_p12: true`.
   - `handleSavePersonnelProfile` (`687-771`): upload any pending `.p12` (`folder: "p12"`) and signature image (`folder: "signatures"`) via `uploadFileToR2`, then send `p12R2Key`, `signatureR2Key`, `storageProvider: "r2"` to `dtrGeneratorApi.saveSignatureProfile(sigPayload)` without raw `p12` / `image_digiSigned` base64.

### 2.4 Graceful Fallback & Unconfigured R2 Error Handling
- **R2 Configured (`GET /api/storage/status` -> `configured: true`):**
  - All new PDFs (`dtr-pdfs`, `signing-workspace`), signature images (`signatures`), and `.p12` keystores (`p12`) upload directly browser -> R2 via presigned `PUT`, and all reads use presigned `pdfUrl` / `signatureUrl` directly from R2 (zero Vercel Origin payload/egress).
- **R2 Unconfigured (`503` from `/api/storage/presign-upload`, `/api/dtr-generator/sign-pdf`, `/api/dtr-storage`, `/api/signing-workspace`):**
  - **Writes/Uploads/Signing:** Do NOT fall back to writing multi-MB base64 blobs into Turso, and do NOT emit false success notifications. Surface the `503` message (`error.message` / `missingVars`) in component error banners/toasts (`DtrUploadModal` `errorMsg`, `SigningWorkspace` `failedCollector` + `showNotif`, `DtrStorageView` `showNotification`, `DtrGenerator` `showNotification`, `SystemSettings` `showToast(..., "error")`).
  - **Reads/Previews/Downloads:**
    - Legacy rows (`storageProvider === "turso"` with `pdfDataUrl` / `image_digiSigned`) continue rendering and downloading normally via `pdfDataUrl` / `image_digiSigned` fallback.
    - R2-backed rows (`pdfR2Key` present, `pdfUrl === null`) surface an explicit `"Cloudflare R2 storage is not configured or temporarily unavailable to serve <key>"` error in `DtrPdfModal`, `DocumentPreviewModal`, `handleDownload`, and `getDocumentFile`.
    - Expired presigned URLs (`403` from R2 on `fetch(pdfUrl)`) automatically refresh once via `presignR2Download(pdfR2Key)` / `getDocument` / `getRecord` before surfacing an error.

---

## 3. Caveats
- `src/services/r2Client.ts` does not exist yet (being designed concurrently by `explorer_m3_1`); exact helper function names (`uploadFileToR2`, `presignR2Download`, `fetchR2PdfBytes`, `resolveImageToDataUrl`, `resolveStaticAssetUrl`) should be aligned with `explorer_m3_1`'s and `explorer_m3_3`'s final interfaces during implementation.
- `src/utils/dtrVectorPdf.ts` (`signUploadedPersonnelPdfBytes`, `signUploadedArPdfBytes`, `getSignedDtrVectorPdfBytes`, `generateDtrVectorPdf`) is listed under `explorer_m3_3`'s static-asset scope, but its `dtrGeneratorApi.signPdfDocument` call sites (`lines 1079, 1108, 2513, 2618, 4677`) and `doc.addImage(empSignatureImg, ...)` (`lines 593, 686`) directly couple to `SigningWorkspace.tsx`, `DtrStorageView.tsx`, and `DtrGenerator.tsx`; coordinate updates there so `sourceR2Key` + `uploadToR2: true` and `https://` `signatureUrl` resolution work end-to-end.
- No `tests/` files or `.env` were read (`demo` integrity mode).

---

## 4. Conclusion
Updating `SigningWorkspace.tsx`, `src/components/dtr/*` (`DtrUploadModal.tsx`, `DtrPdfModal.tsx`, `DtrStorageView.tsx`), `DtrGenerator.tsx`, and `SystemSettings.tsx` (plus the `dtrVectorPdf.ts` signing bridge) per Section 2 completes Feature F7 (and `SigningWorkspace.tsx` font F8 offloading), eliminates duplicate R2 uploads and base64 Vercel round-trips, fixes the `DtrGenerator.tsx:2934` SVG `accept` mismatch and `clear_signature: true` deletion bug, and ensures clean legacy fallback and explicit `503` error surfacing when R2 is unconfigured.

---

## 5. Verification Method
1. **Typecheck & Build:**
   - Run `npm run typecheck` (or `npx tsc --noEmit`) and `npm run build` in `c:\Users\Ace\Desktop\Project\DICT Sys\dict-monitoring` and verify zero TypeScript or Vite bundling errors.
2. **Code Inspection Checks:**
   - `grep_search` `DtrGenerator.tsx` for `image/svg+xml` -> must return 0 matches.
   - `grep_search` `SigningWorkspace.tsx` for `/fonts/` -> must be wrapped in `resolveStaticAssetUrl(...)`.
   - Inspect `SigningWorkspace.tsx` `handleUploadScanned`, `signDocumentItem`, `DtrUploadModal.tsx` `handleSave`, `DtrGenerator.tsx` `handleMoveToPo`/`handleSaveToStorage`/`proceedSaveSignatureProfile`, and `SystemSettings.tsx` `handleSavePersonnelProfile`/`handleClearSignatureImage` to confirm:
     - Zero `pdfDataUrl` / `p12` / `image_digiSigned` base64 payloads sent when R2 is active.
     - Single shared `pdfR2Key` & `signatureR2Key` passed to both `signingWorkspaceApi` and `dtrStorageApi`.
     - `signPdfDocument` called with `sourceR2Key` + `uploadToR2: true` + `targetFolder`.
     - `clear_signature: true` sent when removing a signature image.
     - `signatureUrl ?? image_digiSigned` and `pdfUrl` -> `pdfDataUrl` fallback used across all preview/download/ZIP paths.
3. **Runtime / Network Verification (R2 Configured & Unconfigured):**
   - With R2 configured: upload PDF/DOCX in `SigningWorkspace` and AR PDF in `DtrUploadModal` -> confirm browser `PUT` goes directly to `*.r2.cloudflarestorage.com`, `POST /api/signing-workspace` and `POST /api/dtr-storage` contain only `pdfR2Key` (no `pdfDataUrl`), sign document -> confirm `POST /api/dtr-generator/sign-pdf` returns `signedR2Key` + `signedPdfUrl` without `signedPdfBase64`, and preview/ZIP download fetch directly from R2 presigned URLs.
   - With R2 unconfigured: verify `503` errors are surfaced visibly in UI banners/toasts and legacy `turso` rows with `pdfDataUrl`/`image_digiSigned` still preview and download.
