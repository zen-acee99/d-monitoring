# Handoff Report — M3 Iteration 1 Gate Empirical Challenge (`challenger_m3_1`)

**Type:** Hard Handoff  
**Verdict:** **REQUEST_CHANGES**

---

## 1. Observation

### 1.1 Empirical Harness Execution Summary
Executed three isolated `%TEMP%` verification harnesses via `npx tsx --tsconfig tsconfig.json` with mocked `fetch`, `window`/`localStorage`/`Event`, `process.env`, `overrideBaseUrl`, and `esbuild`-transformed `import.meta.env` (all `%TEMP%` harness directories deleted in PowerShell `finally` blocks; confirmed zero `challenger_m3*` directories remain in `$env:TEMP`).

- **Harness 1 (`verify_m3_f7.mts`)**: `total: 23`, `passed: 19`, `failed: 4` (exit code `0`)
- **Harness 2 (`verify_m3_f7_ext.mts`)**: `total: 9`, `passed: 7`, `failed: 2` (`1` real bug + `1` `%TEMP%` `esbuild` resolution error resolved in Harness 3)
- **Harness 3 (`verify_meta_env.mts`)**: `total: 1`, `passed: 1`, `failed: 0` (`META_ENV_PASS: import.meta.env.VITE_R2_PUBLIC_URL verified`)
- **Combined valid empirical assertions**: **32 executed — 27 passed, 5 failed** (exposing 4 concrete defects / edge-case failures).

### 1.2 Verbatim Harness Outputs

#### Harness 1 Output (`verify_m3_f7.mts`):
```json
{
  "total": 23,
  "passed": 19,
  "failed": 4,
  "results": [
    { "group": "G1", "name": "getR2AssetUrl is alias of resolveStaticAssetUrl", "passed": true },
    { "group": "G1", "name": "configured VITE_R2_PUBLIC_URL via overrideBaseUrl maps public assets", "passed": true },
    { "group": "G1", "name": "configured VITE_R2_PUBLIC_URL via process.env maps public assets", "passed": true },
    { "group": "G1", "name": "unset or invalid VITE_R2_PUBLIC_URL falls back to local /... paths", "passed": true },
    { "group": "G1", "name": "query/hash handling on static asset path (throws vs strips)", "passed": true },
    { "group": "G1", "name": "blocks private prefixes & path traversal (no R2 URL leak)", "passed": true },
    {
      "group": "G1-ADV",
      "name": "adversarial case-variant and percent-encoded private prefix checks",
      "passed": false,
      "detail": "Leaked R2 URLs for adversarial variants: P12/user.p12 => https://pub-test.r2.dev/assets/P12/user.p12; DTR-PDFS/a.pdf => https://pub-test.r2.dev/assets/DTR-PDFS/a.pdf; SIGNING-WORKSPACE/doc.pdf => https://pub-test.r2.dev/assets/SIGNING-WORKSPACE/doc.pdf; Signatures/other-user/sig.png => https://pub-test.r2.dev/assets/Signatures/other-user/sig.png; %7012/user.p12 => https://pub-test.r2.dev/assets/%7012/user.p12; assets/assets/p12/user.p12 => https://pub-test.r2.dev/assets/assets/p12/user.p12\n\n6 !== 0\n"
    },
    { "group": "G2", "name": "requestPresignedDownload rejects p12/ with R2StorageClientError(403) without fetch", "passed": true },
    { "group": "G2", "name": "requestPresignedDownload rejects invalid keys with 400", "passed": true },
    { "group": "G2", "name": "requestPresignedDownload propagates backend 503 with R2StorageClientError", "passed": true },
    { "group": "G2", "name": "deleteR2Object rejects p12/ with R2StorageClientError(403) without fetch", "passed": true },
    {
      "group": "G2",
      "name": "deleteR2Object propagates backend 503 unconfigured error with R2StorageClientError",
      "passed": false,
      "detail": "Expected R2StorageClientError(503), but deleteR2Object returned=false caught=null"
    },
    { "group": "G3", "name": "fetchR2PdfBytes succeeds on 200", "passed": true },
    { "group": "G3", "name": "fetchR2PdfBytes refreshes presigned URL once on 403 and succeeds", "passed": true },
    { "group": "G3", "name": "fetchR2PdfBytes refreshes presigned URL once on 401 and succeeds", "passed": true },
    { "group": "G3", "name": "fetchR2PdfBytes does NOT loop if refreshed URL also returns 403", "passed": true },
    { "group": "G3", "name": "fetchR2PdfBytes rejects text/html SPA fallback responses", "passed": true },
    { "group": "G4", "name": "api.ts strips pdfDataUrl/pdf_data/signatureImage/p12/image_digiSigned when R2 keys exist", "passed": true },
    {
      "group": "G4",
      "name": "api.ts & dtrStorage.ts normalize storage_provider 'cloudflare-r2' -> 'r2'",
      "passed": false,
      "detail": "Expected sent2.storageProvider normalized to 'r2', got cloudflare-r2\n+ actual - expected\n\n+ 'cloudflare-r2'\n- 'r2'\n"
    },
    { "group": "G4", "name": "dtrStorage.ts invalidates inMemoryPdfCache when pdfR2Key changes", "passed": true },
    {
      "group": "G4-ADV",
      "name": "dtrStorage.ts invalidates inMemoryUrlCache when pdfR2Key changes and new pdfUrl is null",
      "passed": false,
      "detail": "Stale v1 pdfUrl leaked onto v2 pdfR2Key from inMemoryUrlCache! Got: https://r2.example.com/v1-presigned.pdf\n+ actual - expected\n\n+ 'https://r2.example.com/v1-presigned.pdf'\n- null\n"
    },
    { "group": "G4", "name": "dtrStorage.ts fails explicitly (no fallback) on R2 failure when R2 keys or R2 upload exist", "passed": true },
    { "group": "G4", "name": "saveDtrStorage strips expiring URLs and inline pdfDataUrl from localStorage", "passed": true }
  ]
}
```

#### Harness 2 Output (`verify_m3_f7_ext.mts` — excluding infra `esbuild` path test re-verified in Harness 3):
```json
{
  "total": 9,
  "passed": 7,
  "failed": 2,
  "results": [
    { "group": "G1-EXT", "name": "import.meta.env.VITE_R2_PUBLIC_URL works when bundled/defined", "passed": false, "detail": "Cannot find package 'esbuild' imported from C:\\Users\\Ace\\AppData\\Local\\Temp\\..." },
    { "group": "G3-EXT", "name": "fetchR2PdfBytes blocks p12/ when url is null", "passed": true },
    { "group": "G3-EXT", "name": "fetchR2PdfBytes blocks private /dtr-pdfs/ path passed as url", "passed": true },
    { "group": "G3-EXT", "name": "fetchR2PdfBytes does not refresh on 404", "passed": true },
    { "group": "G3-EXT", "name": "fetchR2PdfBytes refuses 403 refresh if r2Key is p12/", "passed": true },
    { "group": "G4-EXT", "name": "api.ts saveBatch, patchRecord, updateDocument, patchDocument, clear_signature sanitizers", "passed": true },
    { "group": "G4-EXT", "name": "saveDtrRecord uploads pdfBlob directly to R2 and omits pdfDataUrl from backend POST", "passed": true },
    { "group": "G4-EXT", "name": "saveDtrRecord fails explicitly when R2 PUT returns 403 (no backend write)", "passed": true },
    {
      "group": "G4-EXT",
      "name": "resolveDtrPdfSource ignores inMemoryPdfCache when pdfR2Key is present and pdfUrl is null",
      "passed": false,
      "detail": "Expected undefined when pdfR2Key is set and pdfUrl is null, got: data:application/pdf;base64,STALE\n+ actual - expected\n\n+ 'data:application/pdf;base64,STALE'\n- undefined\n"
    }
  ]
}
```

#### Harness 3 Output (`verify_meta_env.mts`):
```
META_ENV_PASS: import.meta.env.VITE_R2_PUBLIC_URL verified
```

### 1.3 Direct Code Locations Observed
- `src/services/r2Client.ts:633`:
  ```ts
  if (!res.ok) return false;
  ```
  (Contrast with `requestPresignedUpload` at `src/services/r2Client.ts:348-350` and `requestPresignedDownload` at `src/services/r2Client.ts:470-472`, which call `throw await parseR2ApiError(res, ...)`.)
- `server/routes/r2Storage.ts:139-161`: `DELETE /api/storage/object` returns HTTP `503` `{ success: false, error, missingVars }` via `handleR2RouteError` when R2 is unconfigured.
- `src/data/dtrStorage.ts:320-328`:
  ```ts
  if (r.pdfUrl || r.signatureUrl || r.employeeSignatureUrl || r.supervisorSignatureUrl) {
    inMemoryUrlCache.set(r.id, { ... });
  }
  ```
  Combined with `src/data/dtrStorage.ts:185,190` (`getDtrStorage` reads `inMemoryUrlCache.get(r.id)`) and `src/data/dtrStorage.ts:145` (`ensureFreshDtrPdfUrl` returns `item.pdfUrl` if truthy).
- `src/data/dtrStorage.ts:113-122` (`resolveDtrPdfSource`): returns `getCachedPdfDataUrl(item.id)` without checking `!item.pdfR2Key`.
- `src/services/api.ts:782, 788-794, 1273-1289, 1499-1509` and `src/data/dtrStorage.ts:248`: `"cloudflare-r2"` / `storage_provider` is not normalized to `"r2"`.
- `src/services/r2Client.ts:127-163`: `resolveStaticAssetUrl` throws on `?`/`#` (`lines 131-132`), only strips one leading `assets/` segment (`lines 149-152`), only blocks `%2e%2e`, `.%2e`, `%2e.`, `%2f`, `%5c` (`line 128`), and checks `PRIVATE_STATIC_PREFIXES` and `"signatures"` case-sensitively (`lines 157-161`).

---

## 2. Logic Chain

### Challenge 1 — [HIGH] `deleteR2Object` silently swallows backend `503` (and `4xx`/`5xx`) errors
- **Observation**: `deleteR2Object` (`src/services/r2Client.ts:633`) returns `false` whenever `!res.ok`, whereas `DELETE /api/storage/object` (`server/routes/r2Storage.ts:139-161`) returns `503` with `missingVars` when R2 is unconfigured and `requestPresignedDownload` (`src/services/r2Client.ts:471`) throws `R2StorageClientError`.
- **Empirical Result**: Calling `deleteR2Object("dtr-pdfs/test.pdf")` against a mocked `503` `{ success: false, error: "Cloudflare R2 is not configured", missingVars: ["R2_ACCOUNT_ID"] }` returned `false` with `caught=null`.
- **Blast Radius**: Callers cannot distinguish an unconfigured R2 environment (`503`) or authorization/server failure (`403`/`500`) from a benign `false` delete; contradicts F7 contract requiring `503` unconfigured R2 propagation via `R2StorageClientError`.
- **Mitigation**: Replace `if (!res.ok) return false;` at `src/services/r2Client.ts:633` with `if (!res.ok) { throw await parseR2ApiError(res, "Failed to delete R2 object"); }`.

### Challenge 2 — [HIGH] `dtrStorage.ts` `inMemoryUrlCache` leaks stale `pdfUrl` after `pdfR2Key` changes (plus `resolveDtrPdfSource` stale `inMemoryPdfCache` bypass)
- **Observation**:
  1. When record `DTR-URL-CACHE-1` is saved with `pdfR2Key: "dtr-pdfs/v1.pdf"` and `pdfUrl: "https://r2.example.com/v1-presigned.pdf"`, `saveDtrStorage` (`src/data/dtrStorage.ts:320-327`) writes the `v1` URL to `inMemoryUrlCache`.
  2. When `loadDtrRecords()` syncs `{ id: "DTR-URL-CACHE-1", pdfR2Key: "dtr-pdfs/v2.pdf", pdfUrl: null }`, `mergeRemoteRecord` (`src/data/dtrStorage.ts:238`) sets `pdfUrl: null`, but `saveDtrStorage` skips updating `inMemoryUrlCache` when all URL fields are `null`.
  3. Subsequent `getDtrStorage()` (`src/data/dtrStorage.ts:185,190`) re-attaches the stale `v1` `pdfUrl` to the `v2` record, and `ensureFreshDtrPdfUrl` (`src/data/dtrStorage.ts:145`) returns the stale `v1` URL instead of presigning `v2`.
  4. Independently, `resolveDtrPdfSource` (`src/data/dtrStorage.ts:113-122`) falls back to `getCachedPdfDataUrl(item.id)` even when `item.pdfR2Key` is set.
- **Empirical Result**: Reproduced in `G4-ADV` (`getDtrStorage()[0].pdfUrl === "https://r2.example.com/v1-presigned.pdf"` on `v2` record) and `G4-EXT` (`resolveDtrPdfSource` returned `"data:application/pdf;base64,STALE"` for item with `pdfR2Key: "dtr-pdfs/new.pdf"`).
- **Blast Radius**: After replacing/re-signing a DTR PDF in R2, UI preview/download via `getDtrStorage()` + `ensureFreshDtrPdfUrl()` can serve the outdated `v1` PDF instead of `v2`.
- **Mitigation**:
  - In `saveDtrStorage` (`src/data/dtrStorage.ts:320-328`), always clear/update `inMemoryUrlCache` for each record (delete when all URLs are null, and invalidate in `mergeRemoteRecord` when `pdfR2Key` or signature R2 keys change, or key `inMemoryUrlCache` entries by `r2Key`).
  - In `resolveDtrPdfSource` (`src/data/dtrStorage.ts:117`), guard cache lookup with `!item.pdfR2Key`.

### Challenge 3 — [MEDIUM] Missing `storage_provider` / `storageProvider` `'cloudflare-r2'` -> `'r2'` normalization in `api.ts` and `dtrStorage.ts`
- **Observation**:
  - `src/services/api.ts:782` explicitly accepts `storageProvider?: "r2" | "cloudflare-r2" | "turso"`, yet `dtrGeneratorApi.saveSignatureProfile` (`lines 788-794`), `sanitizeDtrWritePayload` (`lines 1273-1289`), and `sanitizeSigningWorkspacePayload` (`lines 1499-1509`) do not normalize `"cloudflare-r2"` or snake_case `storage_provider` to `storageProvider: "r2"`.
  - `src/data/dtrStorage.ts:248` (`mergeRemoteRecord`) uses `item.storageProvider || (nextPdfR2Key ? "r2" : "turso")`, leaving `storageProvider: "cloudflare-r2"` unnormalized and ignoring `storage_provider` when `pdfR2Key` is absent.
- **Empirical Result**: `dtrGeneratorApi.saveSignatureProfile` sent `"storageProvider": "cloudflare-r2"` verbatim (`G4` failed).
- **Mitigation**: Add `normalizeStorageProvider(val)` mapping `"cloudflare-r2"` / `"r2"` (case-insensitive) to `"r2"` in `api.ts` sanitizers and `dtrStorage.ts:mergeRemoteRecord`.

### Challenge 4 — [LOW/MEDIUM] `resolveStaticAssetUrl` private-prefix hardening & query/hash handling
- **Observation**: `resolveStaticAssetUrl` (`src/services/r2Client.ts:110-170`) properly blocks standard private prefixes (`p12/...`, `/p12/...`, `dtr-pdfs/...`, `signing-workspace/...`, `signatures/other-user/...`, `../`, `%2e%2e`, `%2f`, `%5c`) and maps `/dict-logo.png`, `fonts/NotoSerif-Regular.ttf`, `/signatures/rene-jane-r-buena-signature.png` cleanly. However:
  1. Case-variants (`P12/user.p12`, `DTR-PDFS/a.pdf`, `SIGNING-WORKSPACE/doc.pdf`, `Signatures/other-user/sig.png`), percent-encoded characters (`%7012/user.p12`), and double `assets/` (`assets/assets/p12/user.p12`) are not blocked and emit `https://.../assets/...` URLs. (Impact is partially mitigated because R2 bucket keys for private files live at root rather than `assets/`, and S3 keys are case-sensitive, though HTTP edge URLs decode `%70`).
  2. Query/hash suffixes on relative paths (`"/dict-logo.png?v=123"`, `"/dict-logo.png#frag"`) throw `Invalid static asset path` (`lines 131-132`) rather than stripping `?`/`#`.
- **Mitigation**: Lowercase `firstSeg` (and check decoded path segments via `decodeURIComponent` in a `try/catch`, plus loop-strip `assets/` prefixes) before checking `PRIVATE_STATIC_PREFIXES` and `STATIC_SIGNATURE_WHITELIST`. Confirm whether `?`/`#` on static paths should throw (strict) or strip before resolving.

---

## 3. Caveats

1. **Test Suite & `.env` Untouched**: Per mandatory rules, `tests/` and `.env` were never read or executed.
2. **Mocked Browser Environment**: All empirical tests ran under Node 24 (`npx tsx`) with mocked `fetch`, `window`/`localStorage`, and `esbuild`-defined `import.meta.env` rather than a live browser + live R2 bucket.
3. **Scope Boundary**: Empirical testing focused specifically on F7 modules (`src/services/r2Client.ts`, `src/services/api.ts`, `src/data/dtrStorage.ts`); page/component integrations (`SigningWorkspace.tsx`, `DtrGenerator.tsx`, `SystemSettings.tsx`, `DtrStorageView.tsx`) were not exercised in this runtime harness.
4. **No Project Files Modified**: Verified zero changes to `src/`, `server/`, or repo root, and zero remaining `%TEMP%` harness files.

---

## 4. Conclusion

**Verdict: REQUEST_CHANGES**

While core `r2Client.ts` URL mapping, `requestPresignedDownload` (`p12/` `403` + backend `503` propagation), `fetchR2PdfBytes` (`200`, single `403`/`401` refresh, bounded retry on double `403`, HTML rejection), `api.ts` binary stripping (`pdfDataUrl`/`pdf_data`/`p12`/`image_digiSigned`), and `dtrStorage.ts` explicit R2 failure (no Turso fallback) passed 27 of 32 empirical assertions, **three real functional bugs** and **one defense-in-depth hardening gap** were empirically reproduced:

1. **`src/services/r2Client.ts:633`** (`deleteR2Object`): Swallows backend `503` unconfigured R2 errors and returns `false` instead of throwing `R2StorageClientError`.
2. **`src/data/dtrStorage.ts:320-328` & `113-122`** (`inMemoryUrlCache` & `resolveDtrPdfSource`): Leaks stale `v1` `pdfUrl` onto `v2` records when `pdfR2Key` changes and `pdfUrl` is `null`; `resolveDtrPdfSource` does not guard `inMemoryPdfCache` against records with `pdfR2Key`.
3. **`src/services/api.ts` & `src/data/dtrStorage.ts:248`**: Fails to normalize `storage_provider` / `storageProvider` `'cloudflare-r2'` -> `'r2'`.
4. **`src/services/r2Client.ts:127-163`** (`resolveStaticAssetUrl`): Case-variant (`P12/...`), percent-encoded (`%7012/...`), and `assets/assets/p12/...` paths bypass private-prefix blocking; query/hash paths throw rather than strip.

---

## 5. Verification Method

Re-run an isolated `%TEMP%` `npx tsx --tsconfig tsconfig.json` harness (cleaning up `%TEMP%` in `finally`) asserting:
1. `deleteR2Object("dtr-pdfs/test.pdf")` against a mocked HTTP `503` JSON response throws `R2StorageClientError` with `statusCode === 503`.
2. `saveDtrStorage` + `loadDtrRecords()` updating `pdfR2Key` from `"dtr-pdfs/v1.pdf"` (`pdfUrl: "https://.../v1"`) to `"dtr-pdfs/v2.pdf"` (`pdfUrl: null`) yields `getDtrStorage()[0].pdfUrl == null`, and `resolveDtrPdfSource({ id, pdfR2Key: "dtr-pdfs/v2.pdf", pdfUrl: null })` returns `undefined` even if `setCachedPdfDataUrl(id, ...)` was called earlier.
3. `dtrGeneratorApi.saveSignatureProfile`, `dtrStorageApi.saveRecord`, `signingWorkspaceApi.saveDocument`, and `dtrStorage.loadDtrRecords` normalize `"cloudflare-r2"` / `storage_provider: "cloudflare-r2"` to `storageProvider: "r2"`.
4. `resolveStaticAssetUrl` rejects `P12/user.p12`, `DTR-PDFS/a.pdf`, `Signatures/other/sig.png`, `%7012/user.p12`, and `assets/assets/p12/user.p12`.

**Invalidation Conditions**: Any remaining `false` return on `503` in `deleteR2Object`, any stale `pdfUrl` surviving `pdfR2Key` change in `dtrStorage.ts`, or unnormalized `'cloudflare-r2'` payloads.
