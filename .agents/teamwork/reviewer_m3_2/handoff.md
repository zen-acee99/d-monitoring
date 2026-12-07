# Handoff Report — Milestone M3 Iteration 1 Gate (`reviewer_m3_2`)

**Type:** Hard Handoff (Quality Review & Adversarial Challenge — F7 Pages & F8 Static Asset Offloading)  
**Verdict:** **APPROVE**

---

## Review Summary

**Verdict**: **APPROVE**

All 10 target files (`SigningWorkspace.tsx`, `DtrGenerator.tsx`, `SystemSettings.tsx`, `AceDtrCombiner.tsx`, `Login.tsx`, `Dashboard.tsx`, `Sidebar.tsx`, `GatePassModule.tsx`, `FreeWifiReportModal.tsx`, and `UniversalReportModal.tsx`) satisfy the Milestone M3 Features F7 and F8 contracts defined in `PROJECT.md`, `explorer_m3_2/handoff.md`, and `explorer_m3_3/handoff.md`. Source audits across `src/` show zero `image/svg+xml` accepts, zero `?v=` cache-busters, and 100% `resolveStaticAssetUrl(...)` coverage for static `public/` assets. `npm run lint`, `npm run build`, and the `dist/assets/*.js` secret scan all passed cleanly with zero integrity violations.

---

## 1. Observation

### 1.1 `src/pages/SigningWorkspace.tsx` (F7 + F8 Fonts)
- **Static Fonts (F8):** `generateWorkspaceFallbackPdfBytes` (`lines 273–274`) wraps `/fonts/NotoSerif-Regular.ttf` and `/fonts/Roboto-Bold.ttf` in `resolveStaticAssetUrl(...)`.
- **Direct R2 Uploads & Shared Key (`signing-workspace/`):**
  - `handleUploadScanned` (`lines 5519–5598`): uploads each file once via `uploadFileToR2(item.file, { folder: "signing-workspace", filename: originalFileName, contentType: resolveWorkspaceMimeType(item.file), entityId: item.doc.id })`, then saves the exact same `pdfR2Key: uploadedKey`, `pdfR2Url: uploadedPublicUrl`, `storageProvider: "r2"` (without `pdfDataUrl`) to both `signingWorkspaceApi.saveDocument` (`5530–5546`) and `dtrStorageApi.saveRecord` (`5568–5598`).
  - `handleRetryFailedUploads` (`lines 5711–5795`): reuses `item.doc.pdfR2Key` if already uploaded, otherwise uploads once to `"signing-workspace"` and passes the shared `uploadedKey` to both `signingWorkspaceApi.saveDocument` and `dtrStorageApi.saveRecord`.
  - `DocumentPreviewModal.handleAttachPdfFile` (`lines 929–964`): uploads directly to `"signing-workspace"` via `uploadFileToR2` and saves `pdfR2Key` / `pdfR2Url` / `storageProvider: "r2"` without base64.
  - `P12KeystoreModal.handleActivateUploaded` (`lines 3417–3433`): uploads `.p12` to `folder: "p12"` via `uploadFileToR2` and persists `p12R2Key` + `storageProvider: "r2"` (omitting `p12` base64).
- **`sourceR2Key` & `uploadToR2: true` Signing:**
  - `signDocumentItem` (`lines 4766–5004`): loads PDF bytes from `fileObj`, `fetchR2PdfBytes(sourcePdfUrl, sourceR2Key)`, or legacy `pdfDataUrl`; ensures `sourceR2Key` exists in R2 (`4778–4786`); invokes `signUploadedPersonnelPdfBytes` (`4789–4811`) with `{ sourceR2Key, uploadToR2: true, targetFolder: "signing-workspace", outputFilename: originalFileName, signatureR2Key }` (verified in `src/utils/dtrVectorPdf.ts:4813–4861`, which sends `includeBase64: false` and fetches `signedPdfUrl` via `fetchR2PdfBytes` when returned); clears `fileObj` and `pdfDataUrl` when `signedR2Key` is set (`4917, 4926`); and passes the same `signedR2Key` and `effectiveSigR2Key` to `signingWorkspaceApi.saveDocument` (`4982–4985`), `dtrStorageApi.saveRecord` (`4950–4953`), and `executeBulkSigningOperation` (`5954–5979`).
- **Hydration, Presigned Refresh & `localStorage` Hygiene:**
  - `WorkspaceDocument` (`122–128`) & `mapDtrRecordToWorkspaceDoc` (`2430–2437`) map `pdfR2Key`, `pdfR2Url`, `pdfUrl`, `signatureR2Key`, `signatureUrl`, `storageProvider` and strip `pdfDataUrl` when `pdfR2Key` exists.
  - `serializeDocsForLocalStorage` (`3700–3703`) strips `fileObj`, `pdfDataUrl`, `pdfUrl`, and `signatureUrl`, preserving `pdfR2Key` and `signatureR2Key`.
  - `syncFromRemoteStorage` (`3924–4016`) compares `pdfR2Key`, `pdfUrl`, and `signatureR2Key` in `hasDiff` and clears stale `pdfDataUrl` on R2 records.
  - `resolveUserSignerContext` (`4519–4557`) hydrates `signatureUrl ?? image_digiSigned` + `signatureR2Key` and resolves non-`data:` URLs via `resolveImageToDataUrl` before `base64ToUint8Array`.
- **Error Handling (No Silent Transmittal Fallback):**
  - `DocumentPreviewModal` (`1110–1117, 1740–1751`) sets `pdfLoadError` when `rawDoc.pdfR2Key` is present and displays `"Cloudflare R2 Storage Unavailable"`.
  - `resolveWorkspaceDocPdfBlob` (`4295–4300`) + `handleDownload` (`4350–4356`) throw and surface R2 errors in `showNotif` without falling back to `generateWorkspaceFallbackPdfBytes` when `targetUrl || targetKey` is set.
  - `handleUploadScanned` (`5654–5659`) and `handleRetryFailedUploads` (`5835`) surface R2 errors without falling back to Turso base64.

### 1.2 `src/pages/DtrGenerator.tsx` & `src/pages/settings/SystemSettings.tsx` (F7)
- **MIME Validation (PNG/JPEG/WEBP Only):**
  - `DtrGenerator.tsx:776–786` rejects MIME types outside `["image/png", "image/jpeg", "image/webp"]` and sizes `> 5 MB`; `DtrGenerator.tsx:3112` sets `accept="image/png,image/jpeg,image/webp"`.
  - `SystemSettings.tsx:640–650` rejects MIME types outside `["image/png", "image/jpeg", "image/webp"]` and sizes `> 5 MB`; `SystemSettings.tsx:2926, 2952` set `accept="image/png,image/jpeg,image/webp"`.
- **Direct R2 Uploads (`p12/`, `signatures/`, `dtr-pdfs/`):**
  - `DtrGenerator.tsx:849–869` uploads pending `.p12` to `"p12"` and signature image to `"signatures"`; `generateAndUploadDtrPdf` (`1807–1906`) signs via `getSignedDtrVectorPdfBytes(..., { uploadToR2: true, targetFolder: "dtr-pdfs", signatureR2Key })` or uploads bytes via `uploadBlobToR2(..., { folder: "dtr-pdfs" })` and passes `pdfR2Key`/`signatureR2Key`/`storageProvider: "r2"` to `saveDtrRecord` (`1973–2018`, `2099–2144`) without `pdfDataUrl`.
  - `SystemSettings.tsx:772–792` uploads pending `.p12` to `"p12"` and signature image to `"signatures"` via `uploadFileToR2`, sending `p12R2Key`, `signatureR2Key`, and `storageProvider: "r2"` (`796–825`).
- **`signatureUrl` Hydration:**
  - `DtrGenerator.tsx:518–524, 1170–1175` hydrate `signatureUrl || image_digiSigned`, `signatureR2Key`, and `p12R2Key`.
  - `SystemSettings.tsx:516–521` hydrates `signatureUrl || image_digiSigned`, `signatureR2Key`, and `p12R2Key`.
- **`clear_signature: true` on Deletion:**
  - `DtrGenerator.tsx:3144–3149` sets `signatureCleared = true`; `proceedSaveSignatureProfile` (`882–883`) and `handleDeleteP12Certificate` (`1243–1244`) send `{ clear_signature: true, signatureR2Key: null }`.
  - `SystemSettings.tsx:697–729` (`handleClearSignatureImage`) sends `{ clear_signature: true, signatureR2Key: null, image_digiSigned: null }` (preserving `p12R2Key`) and checks `res.success`; `handleSavePersonnelProfile` (`803–805`) and `handleClearP12Keystore` (`684–685`) also propagate `clear_signature: true`.
- **`503` Unconfigured R2 Surfacing (No Turso Base64 Fallback):**
  - `DtrGenerator.tsx:837–847, 903–905` and `1789–1798, 2043–2045, 2201–2203` call `getR2StorageStatus()`, throw `R2StorageClientError(..., 503)` when unconfigured, and surface the error in `showNotification` without Turso base64 fallback.
  - `SystemSettings.tsx:760–770, 865–867` perform the same `503` guard for pending `.p12`/signature uploads and surface via `showToast(..., "error")`.

### 1.3 F8 Static Asset Offloading Across All 10 Files
- `src/pages/Login.tsx`: `resolveStaticAssetUrl` on `/image.png` (`227`), `/dict-logo.png` (`242`), `/bagong-pilipinas-logo.png` (`254`).
- `src/pages/Dashboard.tsx`: `resolveStaticAssetUrl("/image.png")` (`183`).
- `src/components/layout/Sidebar.tsx`: `resolveStaticAssetUrl("/dict-logo.png")` (`172`).
- `src/components/freewifi/FreeWifiReportModal.tsx`: `resolveStaticAssetUrl` on `/dict-logo.png` (`602`) and `/bagong-pilipinas-logo.png` (`626`).
- `src/components/reports/UniversalReportModal.tsx`: `resolveStaticAssetUrl` on `/dict-logo.png` (`587`) and `/bagong-pilipinas-logo.png` (`611`).
- `src/components/gatepass/GatePassModule.tsx`: `resolveStaticAssetUrl("/dict-logo.png")` (`1269`), `crossOrigin="anonymous"` on logo (`1271`) and signature images (`1665, 1678`), and `p12R2Key`/`signatureUrl`/`signatureR2Key` support (`477–485, 523, 539`).
- `src/pages/AceDtrCombiner.tsx`: `resolveStaticAssetUrl(dtrPdfFilename)` / `resolveStaticAssetUrl(arPdfFilename)` (`202–203, 236, 254`); `?v=` removed; `pdfTimestamp` replaced with React `pdfRefreshKey` on `<iframe key={`${selectedDoc}-${pdfRefreshKey}`}>` (`84, 221, 304, 1033`).
- `src/pages/SigningWorkspace.tsx`: `resolveStaticAssetUrl` on `/fonts/NotoSerif-Regular.ttf` (`273`) and `/fonts/Roboto-Bold.ttf` (`274`).

### 1.4 Independent Audits, Build, & Secret Scan
- `grep_search` across `src/` for `image/svg+xml`: **0 matches**.
- `grep_search` across `src/` for `?v=`: **0 matches**.
- `grep_search` across `src/` for static assets (`/dict-logo.png`, `/bagong-pilipinas-logo.png`, `/image.png`, `/fonts/`, `/signatures/`, `*.pdf`, `*.png`, `*.ttf`): **all wrapped in `resolveStaticAssetUrl(...)`**.
- `npm run lint` (`node --max-old-space-size=4096 ./node_modules/typescript/bin/tsc --noEmit`): **exited with code 0**.
- `npm run build` (`node --max-old-space-size=4096 ./node_modules/vite/bin/vite.js build`): **exited with code 0** (`dist/index.html`, `dist/assets/*.css`, `dist/assets/*.js` produced; non-fatal warning on pre-existing `/image.png` missing from `public/`).
- `dist/assets/*.js` secret scan (`Select-String -Path "dist\assets\*.js" -Pattern "R2_ACCESS_KEY_ID|R2_SECRET_ACCESS_KEY|R2_ACCOUNT_ID|R2_BUCKET_NAME|R2_ENDPOINT|TURSO_AUTH_TOKEN|TURSO_DATABASE_URL|r2\.cloudflarestorage\.com"`): **exited with code 0 — CLEAN (0 matches)**.

---

## Findings

No Critical or Major findings. Minor/non-blocking observations:

1. **[Minor] `DocumentPreviewModal` `catch` checks `rawDoc.pdfR2Key` instead of `targetKey`** (`src/pages/SigningWorkspace.tsx:1112`)
   - *What:* If `rawDoc.pdfR2Key` was initially unset and `targetKey` was retrieved inside `loadPdfOnDemand` (`lines 1065, 1077`), a subsequent `fetchR2PdfBytes` failure skips `setPdfLoadError` because `line 1112` checks `rawDoc.pdfR2Key` instead of `targetKey`.
   - *Blast radius:* Low — synced workspace records already carry `pdfR2Key`; only affects stale pre-migration `localStorage` entries on first load if R2 is simultaneously down.
2. **[Minor] `dict_active_p12_keystore` `localStorage` entry may hold a presigned `signatureImage` URL** (`src/pages/SigningWorkspace.tsx:4521, 7582`)
   - *What:* `P12KeystoreModal.handleActivateSelected` (`3401`) stores `signatureUrl || image_digiSigned` in `ks.signatureImage`, which `onKeystoreActivated` (`7582`) saves to `dict_active_p12_keystore`. In `resolveUserSignerContext` (`4521–4525`), `activeKeystore?.signatureImage` is checked before `userSigProfile?.signatureUrl`.
   - *Blast radius:* Low — `signatureR2Key` is persisted and passed to the server (`4588`) for cryptographic signing, so server-side signing still uses the fresh R2 object; only client-side unsigned visual stamp fallback across expired sessions could miss the image.
3. **[Minor] Cross-origin `<a download>` on unsigned static PDFs in `AceDtrCombiner.tsx`** (`src/pages/AceDtrCombiner.tsx:655–657`)
   - *What:* `<a href={currentDownloadUrl} download={currentFilename}>` relies on the HTML5 `download` attribute, which browsers ignore on cross-origin `VITE_R2_PUBLIC_URL` links (opening/streaming instead of saving), as noted in `explorer_m3_3/handoff.md:451`.
4. **[Minor] Pre-existing missing `/image.png` asset in `public/`** (`src/pages/Login.tsx:227`, `src/pages/Dashboard.tsx:183`)
   - *What:* `vite build` emits `/image.png referenced in /image.png didn't resolve at build time`; both usages are properly wrapped in `resolveStaticAssetUrl("/image.png")` for local/R2 parity.

---

## Verified Claims

- `SigningWorkspace.tsx` direct R2 uploads, shared `pdfR2Key`, `sourceR2Key` signing, `localStorage` presigned URL stripping, R2 error handling, and `/fonts/` offloading → verified via line-by-line inspection → **pass**
- `DtrGenerator.tsx` & `SystemSettings.tsx` PNG/JPEG/WEBP-only validation, `p12/` & `signatures/` R2 uploads, `signatureUrl` hydration, `clear_signature: true`, and `503` error surfacing → verified via line-by-line inspection + `server/routes/dtrGenerator.ts` contract cross-check → **pass**
- F8 `resolveStaticAssetUrl(...)`, `?v=` removal, `crossOrigin="anonymous"`, and `GatePassModule.tsx` R2 signature support → verified via inspection of all 10 files + regex `grep_search` across `src/` → **pass**
- `npm run lint` → verified via direct execution → **pass** (exit 0)
- `npm run build` → verified via direct execution → **pass** (exit 0)
- `dist/assets/*.js` secret scan → verified via `Select-String` → **pass** (0 matches)

---

## Adversarial Challenge Report

### Challenge Summary
**Overall risk assessment:** **LOW**

| # | Severity | Assumption Challenged | Attack Scenario & Blast Radius | Mitigation / Status |
|---|---|---|---|---|
| 1 | Low | `rawDoc` already holds `pdfR2Key` before preview (`SigningWorkspace.tsx:1112`) | Stale cached doc lacks `pdfR2Key`; `loadPdfOnDemand` discovers `targetKey` from API, then R2 503 throws, `rawDoc.pdfR2Key` is falsy, falls back to transmittal view. | In future polish, check `targetKey \|\| rawDoc.pdfR2Key` in `catch` (`1112`). |
| 2 | Low | `dict_active_p12_keystore` `signatureImage` stays valid across sessions (`SigningWorkspace.tsx:4521, 7582`) | Super Admin activates keystore in session 1 (caching presigned `signatureUrl`), signs unsigned PDF in session 2 >15 min later -> `resolveImageToDataUrl` gets `403`. | `signatureR2Key` (`4588`) still works for server-side cryptographic signing; prefer `userSigProfile?.signatureUrl` over cached `activeKeystore?.signatureImage` if stale. |
| 3 | Low | Browser `<a download>` triggers file save for `VITE_R2_PUBLIC_URL` (`AceDtrCombiner.tsx:655`) | Cross-origin R2 URL opens in browser tab instead of downloading when unsigned static PDF is selected. | Signed PDFs use same-origin `blob:` URLs; add Blob fetch helper later if needed for unsigned static PDFs. |
| 4 | Info | Client MIME check (`file.type`) enforces PNG/JPEG/WEBP (`DtrGenerator.tsx:777`, `SystemSettings.tsx:641`) | Crafted file with spoofed extension/MIME could pass client check. | Server `r2Storage.ts` & `dtrGenerator.ts` independently enforce `signatures/` MIME whitelist and reject `image/svg+xml` with `400`. |

---

## 2. Logic Chain

1. **Direct-to-R2 & Zero Duplicate Storage:** Inspecting `SigningWorkspace.tsx` (`5519–5598`), `DtrGenerator.tsx` (`1807–2144`), and `SystemSettings.tsx` (`772–825`) confirms binary PDFs, `.p12` keystores, and signature images upload directly via presigned `PUT` (`uploadFileToR2` / `uploadBlobToR2`), and metadata calls share the single `pdfR2Key`/`signatureR2Key`/`p12R2Key` across `signingWorkspaceApi`, `dtrStorageApi`, and `dtrGeneratorApi` without multi-MB base64 payloads.
2. **Server-to-R2 Signing & Presigned Read Resilience:** `signDocumentItem` (`SigningWorkspace.tsx:4789–4820`), `signUploadedPersonnelPdfBytes` (`dtrVectorPdf.ts:4813–4861`), and `generateAndUploadDtrPdf` (`DtrGenerator.tsx:1854–1906`) pass `sourceR2Key`/`uploadToR2: true`, clear stale `fileObj`/`pdfDataUrl`, and use `fetchR2PdfBytes` (with `403`/`401` presigned URL refresh) and `resolveImageToDataUrl` for read paths.
3. **Explicit `503` Error Handling & Clean Deletion:** When R2 is unconfigured (`503`), `DtrGenerator.tsx`, `SystemSettings.tsx`, and `SigningWorkspace.tsx` throw `R2StorageClientError` and display explicit notifications/banners without falling back to Turso base64. Signature removal propagates `clear_signature: true`, matching `server/routes/dtrGenerator.ts:681, 725, 748`.
4. **F8 Offloading & Bundle Hygiene:** Regex `grep_search` confirms all `public/` asset paths use `resolveStaticAssetUrl(...)`, `?v=` cache-busters and `image/svg+xml` accepts are completely absent from `src/`, `GatePassModule.tsx` sets `crossOrigin="anonymous"` for `html2canvas`, `npm run lint` and `npm run build` pass with exit `0`, and `dist/assets/*.js` contains zero server-side R2/Turso secrets.

---

## 3. Caveats

1. Per task constraints, `tests/` and `.env` were not read or executed.
2. Live browser E2E verification against a deployed Cloudflare R2 bucket (CORS preflight, live presigned PUT/GET, live `html2canvas` export with `VITE_R2_PUBLIC_URL` set) is scoped to Milestone M4 (`PROJECT.md`).

---

## 4. Conclusion

**Verdict: APPROVE.** Milestone M3 Features F7 (Pages) and F8 (Static Asset Offloading) across all 10 reviewed files meet all `PROJECT.md` and M1/M2 interface contracts, pass TypeScript lint, Vite production build, source audits, and production bundle secret scanning with zero Critical or Major issues.

---

## 5. Verification Method

1. **Typecheck (`npm run lint`):** Exited with code `0` (`tsc --noEmit`).
2. **Production Build (`npm run build`):** Exited with code `0` (`dist/index.html`, `dist/assets/*.css`, `dist/assets/index-CNROax88.js`).
3. **Bundle Secret Scan:**
   ```powershell
   $matches = Select-String -Path "dist\assets\*.js" -Pattern "R2_ACCESS_KEY_ID|R2_SECRET_ACCESS_KEY|R2_ACCOUNT_ID|R2_BUCKET_NAME|R2_ENDPOINT|TURSO_AUTH_TOKEN|TURSO_DATABASE_URL|r2\.cloudflarestorage\.com"; if ($matches) { $matches; exit 1 } else { Write-Output "CLEAN: No R2 secrets or server-only env vars in dist/assets/*.js"; exit 0 }
   ```
   Output: `CLEAN: No R2 secrets or server-only env vars in dist/assets/*.js` (exit `0`).
4. **Source Audits (`grep_search` on `src/`):** `image/svg+xml` -> 0 matches; `?v=` -> 0 matches; all static `public/` asset paths wrapped in `resolveStaticAssetUrl(...)`.
5. **Invalidation Conditions:** Any `tsc` or `vite build` failure, any leaked secret in `dist/assets/*.js`, any raw `public/` asset URL or `?v=` in `src/`, or any runtime failure against a live R2 bucket in M4 E2E testing invalidates this approval.
