# Forensic Audit Report & Handoff: Milestone M2 (`auditor_m2_1`)

**Work Product**: Milestone M2 (`server/routes/dtrStorage.ts`, `server/routes/signingWorkspace.ts`, `server/routes/dtrGenerator.ts`, `server/services/pnpkiSigningService.ts`)  
**Profile**: General Project (`demo` mode per `.agents/teamwork/ORIGINAL_REQUEST.md:8`)  
**Verdict**: **CLEAN**

---

## Forensic Audit Summary (Checklist 1–5)

| # | Check | Result | Summary |
|---|-------|--------|---------|
| 1 | No Fake/Stub/Facade Storage or Signing | **PASS** | All 4 M2 files delegate object storage to `server/services/r2Storage.ts` (`putObjectBuffer`, `getObjectBuffer`, `deleteObject`, `createPresignedDownloadUrl`, `requireR2Config`, `validateObjectKey`, `buildObjectKey`) and compute genuine PKCS#7 detached PDF signatures via `node-forge`, `pdf-lib`, and `@signpdf/signpdf` (including two-pass incremental signing). |
| 2 | No Hardcoded Credentials / Bypass | **PASS** | Regex scan across `server/routes/` and `server/services/pnpkiSigningService.ts` returned 0 matches for hardcoded `r2.dev`, `pub-`, `cloudflarestorage`, `NotImplemented`, `TODO`, `FIXME`, `mock`, `stub`, `fake`. Missing R2 configuration fails closed with HTTP `503` + `missingVars` on all new binary uploads/R2 writes across all 3 route files. |
| 3 | No Secret / `.p12` Leakage | **PASS** | `GET /api/dtr-generator` and `GET /api/dtr-generator/:id` always return `p12: null` and `p12_password: ""`, never generate presigned `.p12` URLs, and `GET /` omits `p12R2Key`. `dtrStorage` & `signingWorkspace` reject `p12/` keys with `403`. `POST /api/storage/presign-download` rejects `p12/` with `403`. `dist/assets/*.js` scan (3 bundles) found `0` R2 secret or `@aws-sdk` leaks. |
| 4 | Authentic Verification Claims | **PASS** | Independently verified `npm run lint` (exit `0`), server `NodeNext` `tsc --noEmit` (0 errors in `server/**/*.ts`; exit `0` with `@/*` -> `src/*.ts` mapping), `npm run build` (exit `0`), and `%TEMP%` runtime smoke test (`AUDIT_M2_SMOKE_TEST_PASSED`, exit `0`). |
| 5 | Write Ownership & No Pre-Populated Artifacts | **PASS** | Workspace scan found 0 pre-populated `*result*`/`*output*`/`*attestation*`/`*.log` files (excluding `node_modules`/`dist`/`tests`). File modification timestamps confirm only the 4 M2-owned files (`server/routes/dtrStorage.ts`, `server/routes/signingWorkspace.ts`, `server/routes/dtrGenerator.ts`, `server/services/pnpkiSigningService.ts`) were modified during M2 (`2026-11-26T06:00:51Z`–`06:06:46Z`); M1 files (`05:28:xx` or `11/25`) and M3 `src/**` files (`11/18` or earlier) were untouched. |

---

## 1. Observation

### 1.1 Constraints & Scope (Read Directly)
- `.agents/teamwork/ORIGINAL_REQUEST.md:8-9`: `Integrity mode: demo`, `The team must NOT: read test source code to understand expected behaviour before implementing.` No files under `tests/` or `.env` were read, printed, or modified during this audit.
- `PROJECT.md:78-80`: M2 strict write ownership is `server/routes/dtrStorage.ts`, `server/routes/signingWorkspace.ts`, `server/routes/dtrGenerator.ts`, `server/services/pnpkiSigningService.ts`.

### 1.2 Phase 1 Source & Artifact Inspection
1. **Pre-populated artifacts & file timestamps**:
   - PowerShell scan across workspace (excluding `node_modules`, `dist`, `tests`): `0` files matching `result|output|attestation|\.log$`.
   - `LastWriteTimeUtc` check:
     - `server\services\pnpkiSigningService.ts`: `11/26/2026 6:00:51 AM`
     - `server\routes\signingWorkspace.ts`: `11/26/2026 6:04:08 AM`
     - `server\routes\dtrGenerator.ts`: `11/26/2026 6:05:53 AM`
     - `server\routes\dtrStorage.ts`: `11/26/2026 6:06:46 AM`
     - M1 files (`server\services\r2Storage.ts`, `scripts\upload-assets-to-r2.ts`, `server\schema.ts`, `api\index.ts`, `server\index.ts`): `11/26/2026 5:28:16–26 AM` or `11/25/2026`.
     - M3 `src/**` files (excluding M1-owned `src\vite-env.d.ts` from `11/25/2026`): `11/18/2026` (`src\utils\reneJaneAutoSign.ts`) or earlier.
2. **Grep scan for hardcoded R2 URLs, credentials, or stubs**:
   - `grep_search` for `(r2\.dev|pub-|cloudflarestorage|NotImplemented|TODO|FIXME|mock|stub|fake)` in `server/routes` and `server/services/pnpkiSigningService.ts`: `No results found`.
3. **M2 source inspection**:
   - `server/routes/dtrStorage.ts`: `resolveDtrR2WriteFields` (`:217-373`) validates keys (`403` on `p12/` at `:74-76`) before calling `requireR2Config()` (`:264-266`), offloads `pdfDataUrl` & signature images via `putObjectBuffer` (`:273-322`), stores `NULL` in Turso binary columns (`:325-349`, `:962-985`, `:1312-1335`, `:1604-1627`), suppresses `pdfDataUrl` in `formatDtrStorageRow` (`:556`) and `GET /` (`:576`), computes R2 metrics in `GET /database-capacity` (`:658-745`), and deletes DB rows before 3-table reference-checked R2 cleanup in `cleanupUnusedDtrR2Keys` (`:375-442`, `:1703-1751`).
   - `server/routes/signingWorkspace.ts`: `validateSigningR2Key` rejects `p12/` with `403` (`:63-75`), `offloadPdfAndSignatureToR2` calls `requireR2Config()` (`:289-297`) and `putObjectBuffer` (`:315-344`), `formatSigningDocRowAsync` omits `pdfDataUrl` on R2 rows (`:441`), `GET /:id` supports `dtr_storage` fallback/self-heal (`:520-620`), `PUT`/`PATCH` (`:1005-1219`) cleans up displaced keys, and `DELETE /:id` / `POST /bulk-delete` (`:1222-1303`) delete DB row(s) first before 3-table reference-checked cleanup (`cleanupUnreferencedR2Keys`, `:209-251`).
   - `server/routes/dtrGenerator.ts`: `formatDtrGeneratorRow` (`:221-261`) sets `p12: null`, `p12_password: ""`, omits `p12R2Key` in `GET /` (`:315`), and never presigns `.p12` keys. `POST /` (`:373-840`) validates sizes/extensions/scoped R2 keys (`403` on `p12/` in `signatureR2Key` at `:469`), calls `requireR2Config()` (`:473-481`), uploads `.p12` to `p12/` and signature image to `signatures/`, and writes `NULL` to `p12` & `image_digiSigned` columns. `POST /p12-identity` (`:843-913`) & `POST /sign-pdf` (`:916-1402`) read `.p12`/signature/source PDF from R2 via `getObjectBuffer`, reject `p12/` in `sourceR2Key`/`signatureR2Key` with `403` (`:958-992`), write signed PDF via `putObjectBuffer`, and omit `signedPdfBase64` unless `includeBase64`/`returnBase64` is truthy (`:1371-1384`).
   - `server/services/pnpkiSigningService.ts`: `p12InputToBuffer` (`:122-134`) supports `string | Buffer`; `seenRectKeys`/`uniqueRects` (`:1281-1292`) is declared prior to `sigDictObjNums` (`:1295`); `signPdfBuffer` (`:1617-2029`) invokes `getSignerIdentityFromP12` (`node-forge`), `PDFDocument` (`pdf-lib`), `appendSignatureIncremental` (for already-signed PDFs), and `SignPdf` + `P12Signer` (`@signpdf/signpdf`).

### 1.3 Phase 2 Behavioral & Build Verification (Raw Outputs)
1. **`npm run lint`**:
   ```
   > react-example@0.0.0 lint
   > node --max-old-space-size=4096 ./node_modules/typescript/bin/tsc --noEmit
   Command exited with code 0.
   ```
2. **Server `NodeNext` `tsc --noEmit`**:
   - Direct invocation without `@/*` path mapping:
     ```
     Command exited with code 1.
     src/data/userStore.ts(1,26): error TS2307: Cannot find module '@/config/projects' or its corresponding type declarations.
     ```
     (0 errors in any `server/**/*.ts` file.)
   - Ephemeral `%TEMP%\tsconfig.audit_m2.json` with `"paths": { "@/*": ["src/*.ts"] }` (deleted immediately after check):
     ```
     Command exited with code 0.
     EPHEMERAL_TSC_EXIT=0
     ```
3. **`npm run build` & `dist/assets/*.js` Leak Scan**:
   ```
   Command exited with code 0.
   dist/index.html                        0.75 kB │ gzip:     0.39 kB
   dist/assets/index-BNeZ9DbU.css       229.20 kB │ gzip:    33.95 kB
   dist/assets/purify.es-CAi2OJFm.js     30.47 kB │ gzip:    11.73 kB
   dist/assets/index.es-Cw71Lr4Q.js     159.72 kB │ gzip:    53.54 kB
   dist/assets/index-Dc6nUU8V.js      5,627.27 kB │ gzip: 1,688.64 kB
   ✓ built in 2m 2s

   === Scanning dist/assets/*.js for R2 secrets or @aws-sdk ===
   DIST_SCAN_MATCHES=0 (scanned 3 JS bundles)
   ```
4. **Independent `%TEMP%` Smoke Test (`tsx`, deleted after run; `TEMP_LEFTOVERS=0`)**:
   Executed against an isolated `%TEMP%\audit.db` (`file:` SQLite) and ephemeral local HTTP S3 server, explicitly clearing `R2_*` env vars after `db.ts` import to verify fail-closed behavior and configuring synthetic test credentials for R2 tests:
   - Verified `503` + `missingVars` when R2 is unconfigured for `POST /api/dtr-storage`, `POST /api/dtr-storage/batch`, `POST /api/signing-workspace`, `POST /api/dtr-generator`, `POST /api/dtr-generator/sign-pdf` (`sourceR2Key`), while legacy `'turso'` `GET /:id` & metadata-only `PATCH /:id` succeeded (`200`).
   - Verified `403` on `p12/` keys across `dtr-storage`, `signing-workspace`, `dtr-generator` (`signatureR2Key`), `sign-pdf` (`sourceR2Key`, `signatureR2Key`), and `/api/storage/presign-download`; verified `400` on `../etc/passwd`.
   - Verified `dtr-storage` offload (`pdf_data = NULL`, `signature_image = NULL`), presigned `pdfUrl` byte-for-byte download, `pdfDataUrl === undefined` even with `?include_pdf=true`, `database-capacity` R2 counts, and 3-table reference-safe delete (retained while referenced in `signing_workspace_documents`, deleted after unreferenced).
   - Verified `signing-workspace` offload, `PUT` replacement deleting displaced R2 object, and `bulk-delete` R2 cleanup.
   - Verified `dtr-generator` `.p12` (2048-bit RSA generated via `node-forge`) & PNG offload, `p12: null`, `p12_password: ""`, `p12R2Key` omitted on `GET /`, `p12-identity` reading `.p12` from R2, Pass 1 `sign-pdf` (`sourceR2Key` -> `dtr-pdfs/` R2 key, `signedPdfBase64 === undefined`, ASN.1 PKCS#7 `/adbe.pkcs7.detached` parsed via `forge.pkcs7.messageFromAsn1`), Pass 2 incremental `sign-pdf` (`sourceR2Key` -> `signing-workspace/pass2-signed.pdf`, producing 2 `/Type /Sig` dictionaries), and `DELETE /api/dtr-generator/:id` cleaning up both `.p12` and signature objects from S3.
   - Raw output:
     ```
     [pnpki] ✓ @signpdf signed. Size: 36112 bytes, signer: Audit Test Signer
     [pnpki] Document already contains a digital signature. Appending revision incrementally with visual appearance...
     [pnpki] ✓ @signpdf signed. Size: 103811 bytes, signer: Audit Test Signer
     AUDIT_M2_SMOKE_TEST_PASSED
     SMOKE_EXIT=0
     TEMP_LEFTOVERS=0
     ```

---

## 2. Logic Chain

1. Observation 1.2.1–1.2.2 establishes that no pre-populated result/attestation artifacts exist, no M1 or M3 files were altered by `worker_m2`, and zero hardcoded R2 credentials/URLs or stub markers appear in the 4 M2 files.
2. Observation 1.2.3 & 1.3.4 prove the 4 M2 files implement real S3-compatible object operations via `server/services/r2Storage.ts` and real PKCS#7 PDF signing via `node-forge`/`pdf-lib`/`@signpdf/signpdf` (including two-pass incremental signing), fail closed (`503`) on unconfigured R2 writes, enforce `p12/` isolation (`403`, `p12: null`, no presigned `.p12` URLs), and perform 3-table reference-checked R2 cleanup.
3. Observation 1.3.1–1.3.3 prove TypeScript typechecking (`npm run lint` and `NodeNext` `tsc --noEmit` on server files) and the production Vite build pass cleanly with zero R2 secret or `@aws-sdk` leakage in `dist/assets/*.js`.
4. Combining (1), (2), and (3), all 5 Forensic Integrity Checklist items pass under `demo` mode, supporting a **CLEAN** verdict.

---

## 3. Caveats

- Per `demo` mode and `.env`/test isolation constraints, no files under `tests/` or `.env` were read or executed, and runtime verification used an isolated `%TEMP%` SQLite database and ephemeral local HTTP S3 server rather than live remote Turso or Cloudflare R2.

---

## 4. Conclusion

**Verdict: CLEAN.** Milestone M2 (`server/routes/dtrStorage.ts`, `server/routes/signingWorkspace.ts`, `server/routes/dtrGenerator.ts`, `server/services/pnpkiSigningService.ts`) passes all 5 Forensic Integrity Checklist requirements with zero integrity violations.

---

## 5. Verification Method

From `c:\Users\Ace\Desktop\Project\DICT Sys\dict-monitoring`:
1. Run `npm run lint` (expect exit `0`).
2. Run `npm run build` (expect exit `0`) and scan `dist/assets/*.js` for `R2_SECRET_ACCESS_KEY`, `R2_ACCESS_KEY_ID`, `R2_ACCOUNT_ID`, `r2.cloudflarestorage.com`, `@aws-sdk` (expect `0` matches).
3. Run `.\node_modules\.bin\tsc --noEmit --target ES2022 --module NodeNext --moduleResolution NodeNext --skipLibCheck --esModuleInterop server/services/r2Storage.ts server/routes/r2Storage.ts server/routes/dtrStorage.ts server/routes/signingWorkspace.ts server/routes/dtrGenerator.ts server/services/pnpkiSigningService.ts` (confirm 0 diagnostics in `server/**/*.ts`).
4. **Invalidation conditions**: Any non-null `p12` or presigned `p12/` URL returned by `/api/dtr-generator*`, any `503` bypass silently writing new uploads to Turso when R2 env vars are missing, any `200` on `p12/` keys in `dtr-storage`/`signing-workspace`, or any R2 secret/`@aws-sdk` string appearing in `dist/assets/*.js`.
