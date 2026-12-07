# Handoff Report — Milestone M3 Iteration 1 Gate (`challenger_m3_2`)

**Type:** Hard Handoff  
**Verdict:** **REQUEST_CHANGES**  
**Overall Risk Assessment:** **MEDIUM** (Build/Bundle hygiene and F8 static asset offloading are clean, but F7 has a confirmed `localStorage` expiring `signatureUrl` persistence + stale URL shadowing bug in `src/pages/SigningWorkspace.tsx`)

---

## 1. Observation

### 1.1 Lint & Production Build Verification
- **`npm run lint`** (`node --max-old-space-size=4096 ./node_modules/typescript/bin/tsc --noEmit`):
  - Exited with code `0` (0 TypeScript errors).
- **`npm run build`** (`node --max-old-space-size=4096 ./node_modules/vite/bin/vite.js build`):
  - Exited with code `0` (`✓ built in 55.59s`).
  - Generated:
    - `dist/index.html` (`0.75 kB`)
    - `dist/assets/index-puqfouSq.css` (`229.29 kB`)
    - `dist/assets/purify.es-CAi2OJFm.js` (`30,469 B`)
    - `dist/assets/index.es-B9o_bLXp.js` (`159,715 B`)
    - `dist/assets/index-CNROax88.js` (`5,659,534 B`)

### 1.2 Bundle Secret Scan & `VITE_R2_PUBLIC_URL` Compilation Verification
- **Secret Scan across all 3 `dist/assets/*.js` bundles**:
  ```powershell
  Select-String -Path "dist\assets\*.js" -Pattern "R2_ACCESS_KEY_ID|R2_SECRET_ACCESS_KEY|R2_ACCOUNT_ID|R2_BUCKET_NAME|R2_ENDPOINT|TURSO_AUTH_TOKEN|TURSO_DATABASE_URL|r2\.cloudflarestorage\.com"
  ```
  Verbatim output:
  ```
  JS_BUNDLE_COUNT=3
  BUNDLE=index-CNROax88.js SIZE=5659534
  BUNDLE=index.es-B9o_bLXp.js SIZE=159715
  BUNDLE=purify.es-CAi2OJFm.js SIZE=30469
  SECRET_SCAN=CLEAN (0 matches)
  VITE_R2_PUBLIC_URL_MATCHES=1
  ASSET_STRING_FILES=7
  ```
- **`VITE_R2_PUBLIC_URL` Compiled Bundle Probe** (ephemeral Vite build to `%TEMP%\vite-r2-probe-*` with `VITE_R2_PUBLIC_URL="https://pub-test-99999.r2.dev"`, removed in `finally`):
  - Verbatim output:
    ```
    COMPILED_VITE_R2_PUBLIC_URL_HITS=1
    SNIPPET=.location.pathname)};return window.addEventListener("focus",r),()=>{clearInterval(t),window.removeEventListener("focus",r)}},[e.pathname])}const GEe={VITE_R2_PUBLIC_URL:"https://pub-test-99999.r2.dev"};var Ij={};const VEe=["dtr-pdfs","signing-workspace","signatures","p12","assets"],QEe=["p12","dtr-pdfs","signing-workspace"],KEe=new Set(["signatures
    ```
  - Confirms `readViteR2PublicUrl()` in `src/services/r2Client.ts:77-86` (`const metaEnv = (import.meta as any)?.env`) receives the Vite-inlined `VITE_R2_PUBLIC_URL` value (`GEe={VITE_R2_PUBLIC_URL:"https://pub-test-99999.r2.dev"}`) when set at build time, and falls back to `GEe={}` (local `/<relPath>`) when unset.

### 1.3 Source Audit Across `src/**`
- **`image/svg+xml` in `src/**`**: `0` matches (`grep_search` exact check).
- **`?v=` in `src/**`**: `0` matches (`grep_search` exact check).
- **Static `public/` Asset Offloading (`src/**`)**:
  - `grep_search` regex `["'`]/[^/"'`][^"'`]*\.(png|jpg|jpeg|webp|svg|ttf|woff2?|pdf|ico)` returned `17` matches across `src/`, all `17/17` wrapped in `resolveStaticAssetUrl(...)`:
    - `src/utils/reneJaneAutoSign.ts:638` (`/signatures/rene-jane-r-buena-signature.png`)
    - `src/utils/dtrVectorPdf.ts:123–126` (`/fonts/Roboto-Regular.ttf`, `/fonts/Roboto-Bold.ttf`, `/fonts/NotoSerif-Regular.ttf`, `/fonts/NotoSerif-Italic.ttf`)
    - `src/pages/SigningWorkspace.tsx:273–274` (`/fonts/NotoSerif-Regular.ttf`, `/fonts/Roboto-Bold.ttf`)
    - `src/pages/Login.tsx:227,242,254` (`/image.png`, `/dict-logo.png`, `/bagong-pilipinas-logo.png`)
    - `src/pages/Dashboard.tsx:183` (`/image.png`)
    - `src/components/layout/Sidebar.tsx:172` (`/dict-logo.png`)
    - `src/components/gatepass/GatePassModule.tsx:1269` (`/dict-logo.png`)
    - `src/components/freewifi/FreeWifiReportModal.tsx:602,626` (`/dict-logo.png`, `/bagong-pilipinas-logo.png`)
    - `src/components/reports/UniversalReportModal.tsx:587,611` (`/dict-logo.png`, `/bagong-pilipinas-logo.png`)
  - `src/pages/AceDtrCombiner.tsx:187–188,202–203,236,254`: `DTR_Ace_M._Malto_September_2026.pdf` and `AR_Ace_M._Malto_September_2026.pdf` resolve through `resolveStaticAssetUrl(...)` with React `pdfRefreshKey` replacing `?v=`.
- **`GatePassModule.tsx` `crossOrigin="anonymous"`**:
  - Verified on all 3 `<img>` tags inside the `html2canvas` sheet (`sheetRef`):
    - Line `1271` (`/dict-logo.png`)
    - Line `1665` (`effectiveSignatureImage` with P12 badge)
    - Line `1678` (`effectiveSignatureImage` without P12 badge)
- **Silent Turso Base64 Fallback on R2 `503` Check (`SigningWorkspace.tsx`, `DtrGenerator.tsx`, `SystemSettings.tsx`)**:
  - `DtrGenerator.tsx:837–847` (`proceedSaveSignatureProfile`) and `1789–1798` (`generateAndUploadDtrPdf`): check `getR2StorageStatus().configured` and throw `R2StorageClientError(..., 503)` without falling back to Turso base64 writes.
  - `SystemSettings.tsx:760–770` (`handleSavePersonnelProfile`): checks `getR2StorageStatus().configured` when `pendingP12File` or `pendingSignatureFile` is present and throws `R2StorageClientError(..., 503)` without falling back to Turso base64 writes.
  - `SigningWorkspace.tsx:929–934, 3417–3442, 4778–4834, 5519–5564, 5712–5762`: uploads directly to R2 via `uploadFileToR2`/`uploadBlobToR2` and surfaces errors without falling back to Turso base64 writes.
- **Confirmed Bug — Unstripped Expiring `signatureUrl` Persisted to `localStorage` in `src/pages/SigningWorkspace.tsx`**:
  - `serializeDocsForLocalStorage` (`src/pages/SigningWorkspace.tsx:3700–3703`) strips `{ fileObj, pdfDataUrl, pdfUrl, signatureUrl, ...rest }` for `dict_r5_signing_workspace_docs_v1`, and `saveDtrStorage` (`src/data/dtrStorage.ts:331–343`) strips `{ pdfDataUrl, pdfUrl, signatureUrl, employeeSignatureUrl, supervisorSignatureUrl }` for `dict_r5_dtr_storage_records_v1`.
  - **HOWEVER**, `P12KeystoreModal` (`src/pages/SigningWorkspace.tsx:3389–3406`, `handleActivateSelected`) sets:
    ```ts
    onKeystoreActivated({
      profileId: target.id,
      userId: target.user_Id,
      signerName: target.Name,
      p12Base64: target.p12,
      p12R2Key: target.p12R2Key || null,
      p12Password: target.p12_password,
      isUnlocked: true,
      hasP12: true,
      signatureImage: target.signatureUrl || target.image_digiSigned || null,
      signatureR2Key: target.signatureR2Key || null,
    });
    ```
  - And `SigningWorkspace` (`src/pages/SigningWorkspace.tsx:7579–7585`) writes that object unstripped directly to `localStorage`:
    ```ts
    localStorage.setItem("dict_active_p12_keystore", JSON.stringify(ks));
    ```
  - Subsequently, `resolveUserSignerContext` (`src/pages/SigningWorkspace.tsx:4481, 4521–4546`) hydrates `activeKeystore` from `localStorage.getItem("dict_active_p12_keystore")` and prefers `activeKeystore?.signatureImage` **ahead of** the freshly fetched `userSigProfile?.signatureUrl`:
    ```ts
    let signatureImage =
      activeKeystore?.signatureImage ||
      userSigProfile?.signatureUrl ||
      userSigProfile?.image_digiSigned ||
      null;
    ...
    const resolvedSigDataUrl = isDataUrl(signatureImage)
      ? signatureImage
      : await resolveImageToDataUrl(signatureImage).catch(() => null);
    ```

### 1.4 Isolated `%TEMP%` Runtime Probes (`npx tsx --tsconfig tsconfig.json`, cleaned up in `finally`)
- **Probe 1 (`ALL_PROBES_PASSED=6`, exit `0`)**:
  ```
  PASS: resolveStaticAssetUrl R2 + local + security
  PASS: dtrVectorPdf.preloadFonts URL construction
  PASS: r2Client.resolveImageToDataUrl
  PASS: dtrVectorPdf extractSignedPdfBytes & fetchR2PdfBytes 403 refresh
  PASS: reneJaneAutoSign signature asset resolution + R2 signedPdfUrl
  PASS: dtrStorage.saveDtrStorage sanitizes expiring URLs & pdfDataUrl
  ALL_PROBES_PASSED=6
  ```
- **Probe 2 (Reproducing expired `signatureUrl` failure & confirming `SigningWorkspace.tsx` defect, exit `0`)**:
  ```
  REPRODUCED: resolveImageToDataUrl throws HTTP 403 on expired presigned signatureUrl without signatureR2Key refresh
  VERIFIED: serializeDocsForLocalStorage strips: fileObj, pdfDataUrl, pdfUrl, signatureUrl, ...rest
  BUG_CONFIRMED: dict_active_p12_keystore persists unstripped target.signatureUrl (as signatureImage) and resolveUserSignerContext prefers it over fresh userSigProfile.signatureUrl
  ```

---

## 2. Logic Chain

1. **Build, Bundle & Static Asset Offloading (F8) Are Verified Clean**:
   - `tsc --noEmit` and `vite build` succeed with exit code `0`, `dist/assets/*.js` contains zero server-side R2/Turso credentials, and the isolated Vite build probe with `VITE_R2_PUBLIC_URL` confirms the environment variable is compiled into the production bundle and resolved to `${VITE_R2_PUBLIC_URL}/assets/<relPath>`.
   - All `public/` asset references in `src/**` route through `resolveStaticAssetUrl(...)`, zero `image/svg+xml` accepts or `?v=` query parameters exist, and `GatePassModule.tsx` attaches `crossOrigin="anonymous"` on all images inside the `html2canvas` capture area.
2. **Confirmed F7 Defect in `SigningWorkspace.tsx` (`dict_active_p12_keystore`)**:
   - When an authorized Super Admin selects a registered keystore in `P12KeystoreModal`, `target.signatureUrl` is a short-lived presigned R2 GET URL (default 900s TTL).
   - Persisting `ks` verbatim under `localStorage["dict_active_p12_keystore"]` (`SigningWorkspace.tsx:7582`) stores an expiring presigned `signatureUrl` (inside `signatureImage`) across browser reloads.
   - Because `resolveUserSignerContext` (`SigningWorkspace.tsx:4521–4546`) prioritizes `activeKeystore?.signatureImage` over the freshly fetched `userSigProfile?.signatureUrl`, once the 15-minute presigned URL expires, `resolveImageToDataUrl(signatureImage)` throws HTTP `403` (empirically reproduced in Probe 2) and `.catch(() => null)` silently drops `signatureImageBytes` to `null` (and leaves `signatureImage` pointing to the expired URL).
   - Note also a secondary resilience observation: `resolveImageToDataUrl(urlOrDataUrl)` in `src/services/r2Client.ts:598` does not accept an optional `r2Key` for `403` presigned URL refresh (unlike `fetchR2PdfBytes(url, r2Key)`), so long-lived sessions in `DtrGenerator.tsx:1800` or `dtrVectorPdf.ts:913` that hold a `signatureUrl` past 900s without reloading also cannot auto-refresh on `403`.

---

## 3. Caveats

1. **No `tests/` or `.env` Inspected**: Per mandate, zero files under `tests/` or `.env` were read or executed.
2. **Live Browser / Network E2E**: Runtime probes mocked `globalThis.fetch` and `localStorage`; live browser E2E verification against an active Cloudflare R2 bucket and Express/Vercel API belongs to Milestone M4.
3. **`index.html` Favicon**: `index.html:6-7` still references `/dict-logo.png` in `<link rel="icon">` / `<link rel="apple-touch-icon">` (outside `src/**`, standard static HTML head).

---

## 4. Conclusion

**Verdict: REQUEST_CHANGES**

Milestone M3 passes all build, TypeScript lint, bundle secret scan, `VITE_R2_PUBLIC_URL` compilation, F8 static asset offloading, and runtime `r2Client` / `dtrVectorPdf` / `reneJaneAutoSign` / `dtrStorage` probes, **but fails one F7 `localStorage` sanitization check**:

1. **[Medium — Blocking for M3 Gate] `src/pages/SigningWorkspace.tsx` (`lines 3392–3403`, `4521–4557`, `7579–7585`)**:
   - **Defect**: `P12KeystoreModal.handleActivateSelected` stores `signatureImage: target.signatureUrl || target.image_digiSigned || null` on the keystore object `ks`, and `onKeystoreActivated` persists `ks` unstripped to `localStorage.setItem("dict_active_p12_keystore", JSON.stringify(ks))`. `resolveUserSignerContext` then prioritizes `activeKeystore?.signatureImage` over fresh `userSigProfile?.signatureUrl`, causing expired presigned URLs (`403`) to break client-side signature image resolution.
   - **Required Fix**:
     1. Strip expiring presigned URLs (specifically HTTP/HTTPS `signatureImage` when `signatureR2Key` is present, and avoid persisting raw `p12Base64`/`p12Password` if unnecessary) before writing `dict_active_p12_keystore` to `localStorage`.
     2. In `resolveUserSignerContext` (`SigningWorkspace.tsx:4521–4557`), prefer fresh `userSigProfile?.signatureUrl` over cached `activeKeystore?.signatureImage` when `signatureR2Key` matches (or refresh via `requestPresignedDownload(signatureR2Key)` / `resolveImageToDataUrl(signatureR2Key)` if fetching `signatureImage` returns `403`).

---

## 5. Verification Method

After applying the fix in `src/pages/SigningWorkspace.tsx`:
1. Re-run `npm run lint` and `npm run build` (must exit `0`).
2. Re-run the `dist/assets/*.js` secret scan (`0` matches).
3. Inspect `src/pages/SigningWorkspace.tsx` around `dict_active_p12_keystore` (`lines 3389–3457`, `4478–4560`, `7574–7588`) to confirm no expiring presigned `signatureUrl` is written to `localStorage` and `resolveUserSignerContext` hydrates fresh `signatureUrl` / refreshes via `signatureR2Key`.
4. Re-run an isolated `%TEMP%` `tsx` probe verifying `ALL_PROBES_PASSED=6` and confirming expired `signatureUrl` recovery/non-persistence.
5. **Invalidation Conditions**: Any TypeScript/Vite error, leaked credential in `dist/assets/*.js`, unwrapped static asset / `?v=` / `image/svg+xml` in `src/**`, or persisting/preferring expired presigned URLs in `localStorage` invalidates approval.
