# Handoff Report: Milestone M2 (Features F5 & F6 — Backend API & Signing R2 Migration)

**Agent**: `worker_m2` (`teamwork_worker`)  
**Parent**: `0ea75b70-8188-46ed-85a2-1ce856e6262d`  
**Status**: Complete (Hard Handoff)

---

## 1. Observation

### 1.1 Files Modified (Strict M2 Write Ownership)
Only the 4 M2-owned files (+ metadata under `.agents/teamwork/worker_m2/`) were modified; no M1, M3, `.env`, or `tests/` files were modified or read (except read-only inspection of `server/services/r2Storage.ts`, `server/schema.ts`, `server/db.ts`, and `PROJECT.md`):

1. **`server/services/pnpkiSigningService.ts`**
   - Added `p12InputToBuffer(p12Input: string | Buffer): Buffer` (`:122-134`) and updated `getSignerIdentityFromP12` (`:136-143`), `parseP12Certificate` (`:248-250`), and `signPdfBuffer` (`:1617-1637`, `:2005-2007`) to accept `string | Buffer` for `.p12` inputs.
   - Fixed `TS2448` / runtime TDZ `ReferenceError` in `appendSignatureIncremental` by moving `seenRectKeys`, `uniqueRects`, and the `rawList` deduplication loop (`:1281-1292`) immediately above `// 1. Signature Dictionary Objects` (`:1294`) and removing the duplicate declaration that previously lived after `newWidgetRefs` (`:1340`).

2. **`server/routes/dtrStorage.ts`**
   - Extended `DTR_STORAGE_LEAN_FIELDS` (`:21-33`) with `pdf_r2_key`, `pdf_r2_url`, `signature_r2_key`, `employee_signature_r2_key`, `supervisor_signature_r2_key`, and `storage_provider`.
   - Added R2 validation/offloading/presigning/cleanup helpers (`handleDtrRouteError`, `parseIncomingR2Key`, `parseOptionalR2Url`, `parseStorageProvider`, `parseDataUrlOrBase64`, `formatBytesReadable`, `parseReadableFileSizeToBytes`, `safePresignUrl`, `resolveDtrR2WriteFields`, `cleanupUnusedDtrR2Keys` at `:52-442`).
   - Updated `formatDtrStorageRow` (`:474-573`) to `async`, returning presigned inline URLs (`pdfUrl`, `signatureUrl`, `employeeSignatureUrl`, `supervisorSignatureUrl`), normalizing `storageProvider` (`"r2"` vs `"turso"`), omitting `pdfDataUrl` for R2-backed records, omitting raw signature base64 when `*_r2_key` is present, and keeping legacy `'turso'` `pdf_data` read fallback.
   - Updated `GET /` (`:576-633`) to suppress `pdf_data` via SQL `CASE` when R2-backed (`LOWER(COALESCE(storage_provider, '')) IN ('r2', 'cloudflare-r2') OR (pdf_r2_key IS NOT NULL AND pdf_r2_key != '')`).
   - Updated `GET /database-capacity` (`:636-740`) preserving all 23 existing fields while adding `dtrStorageR2RecordCount`, `dtrStorageTursoRecordCount`, `r2Storage`, and `storageBreakdown`.
   - Updated `GET /:id` (`:743-762`) to use `await formatDtrStorageRow(..., { includePdf: true })`.
   - Updated `POST /batch` (`:765-1102`) and `POST /` (`:1105-1467`) to validate keys (`400`/`403`) before `requireR2Config()` (`503`), offload `pdfDataUrl` and signature images to R2 via `putObjectBuffer`, store `NULL` in Turso binary columns, normalize `storage_provider` to `'r2'`, and clean up replaced R2 keys.
   - Updated `PATCH /:id` (`:1470-1699`) with `404` pre-check, R2 key/offload support, metadata-only compatibility when R2 is unconfigured, and replaced-key cleanup.
   - Updated `DELETE /:id` (`:1702-1752`) to delete the DB row first, then run `cleanupUnusedDtrR2Keys` checking `dtr_storage`, `signing_workspace_documents`, and `dtr_generator` before calling `deleteObject`.

3. **`server/routes/signingWorkspace.ts`**
   - Added `handleSigningWorkspaceError`, `validateSigningR2Key` (rejecting `p12/` with `403`), `validateOptionalR2Url`, `normalizeStorageProvider` (normalizing `"cloudflare-r2"` -> `"r2"`), `parseDataUrlToBuffer`, `extensionForMime`, `tryPresignDownloadUrl`, `isR2KeyReferenced` (3-table check), `cleanupUnreferencedR2Keys`, and `offloadPdfAndSignatureToR2` (`:42-345`).
   - Updated `formatSigningDocRowAsync` (`:377-446`), `GET /` (`:449-504`), and `GET /:id` (`:507-609`) to return `pdfR2Key`, `pdfR2Url`, presigned `pdfUrl`, `signatureR2Key`, `signatureUrl`, `storageProvider` (`"r2"` | `"turso"`), omit `pdfDataUrl` on R2-backed rows, and fall back / self-heal `pdf_r2_key` & `signature_r2_key` from `dtr_storage`.
   - Updated `POST /` (`:612-772`) and `POST /batch` (`:775-971`) so `.pdf` requirement is satisfied by `pdfR2Key` or `pdfDataUrl` (offloaded to `signing-workspace/`), fail `503` if R2 unconfigured, store `pdf_data = NULL` and `storage_provider = 'r2'`, and clean up displaced keys.
   - Unified `PUT /:id` and `PATCH /:id` via `handleUpdateSigningDoc` (`:974-1174`) with `404` on missing docs, R2 offloading/key updates, metadata-only compatibility, and displaced-key cleanup.
   - Updated `DELETE /:id` (`:1177-1208`) and `POST /bulk-delete` (`:1211-1267`) to delete DB row(s) first and invoke `cleanupUnreferencedR2Keys` across `signing_workspace_documents`, `dtr_storage`, and `dtr_generator`.

4. **`server/routes/dtrGenerator.ts`**
   - Added `handleDtrGeneratorError`, `parseBase64DataUrl`, `bufferToImageDataUrl`, `validateScopedR2Key`, `parseGeneratorStorageProvider`, `resolveRowSigningAssets`, `safeDeleteP12R2Key`, and `safeDeleteSignatureR2Key` (`:27-214`).
   - Updated `formatDtrGeneratorRow` (`:217-259`) so `p12: null` ALWAYS (never returning raw bytes or presigned `.p12` URLs), `hasP12: Boolean(row.p12_r2_key || row.p12)`, `signatureR2Key`, presigned `signatureUrl`, and `storageProvider` (`"r2"` | `"turso"`).
   - Updated `GET /` (`:287-332`) (`includeP12R2Key: false`) and `GET /:id` (`:335-374`) (`includeP12R2Key: true`, `p12: null`).
   - Updated `POST /` (`:377-722`) to validate inputs (`400`), fail `503` via `requireR2Config()` when `.p12`/signature/R2 keys are supplied, upload `.p12` under `p12/` and signature image under `signatures/`, store `NULL` in Turso `p12` & `image_digiSigned` columns (`storage_provider = 'r2'`), and safely clean up replaced/cleared R2 keys.
   - Updated `POST /p12-identity` (`:725-800`) to resolve `.p12` from `p12_r2_key` via `getObjectBuffer` with legacy `row.p12` fallback.
   - Updated `POST /sign-pdf` (`:803-1178`) to accept `sourceR2Key`, `targetR2Key`, `uploadToR2`, `targetFolder`, `targetFilename`, `outputFilename`, `signatureR2Key`, `includeBase64`, `returnBase64`; updated all 3 `p12 IS NOT NULL` queries (`:993`, `:1014`, `:1037`) to `(p12 IS NOT NULL OR p12_r2_key IS NOT NULL)`; read `.p12`, signature PNG, and source PDF from R2; write signed PDF to R2 and return `{ signedR2Key, signedPdfUrl, expiresIn, sizeBytes, ... }` omitting `signedPdfBase64` by default while preserving legacy `pdfBase64` / `'turso'` fallback.
   - Updated `DELETE /:id` (`:1181-1211`) to delete DB row first and run `safeDeleteP12R2Key` / `safeDeleteSignatureR2Key` across all 3 tables.

### 1.2 Verification Results Observed Directly
1. **`npm run lint`**: Exited with code `0` (`tsc --noEmit`).
2. **Server `tsc --noEmit` (with `@/*` path mapping to `src/*.ts` via ephemeral `%TEMP%\tsconfig.m2check.json`, deleted after check)**: Exited with code `0`, 0 errors across `server/services/r2Storage.ts`, `server/routes/r2Storage.ts`, `server/routes/dtrStorage.ts`, `server/routes/signingWorkspace.ts`, `server/routes/dtrGenerator.ts`, and `server/services/pnpkiSigningService.ts` (confirming `TS2448` at `pnpkiSigningService.ts` is resolved; also caught and fixed `TS2339` on `dtrStat.rows[0] || {}` in `dtrStorage.ts:672`).
3. **`npm run build`**: Exited with code `0` (`vite v6.4.3 building for production... ✓ built in 29.73s`).
4. **Ephemeral `%TEMP%` runtime probe (`tsx`, deleted after run)**: Exited with code `0` (`ALL_M2_RUNTIME_PROBE_ASSERTIONS_PASSED`), verifying every required F5 & F6 behavior against an isolated SQLite DB (`TURSO_DATABASE_URL=file:<temp>`) and local HTTP S3 server with real 2048-bit `node-forge` `.p12` cert, PNG, and `pdf-lib` PDFs (including two-pass incremental PDF signing exercising `appendSignatureIncremental` / `uniqueRects`).

---

## 2. Logic Chain

1. All 4 M2 files adhere to the M1 interface contracts in `PROJECT.md` (`server/schema.ts` columns and `server/services/r2Storage.ts` error/validation/presign/object primitives) and the 4 Cross-Blueprint Harmonization Rules:
   - `storage_provider` is stored as `'r2'` (or `'turso'`) consistently across all 3 tables, while `'cloudflare-r2'` inputs and legacy rows are normalized and recognized identically on both JS formatting and SQL queries.
   - Every `POST`, `PUT`, `PATCH` validates incoming R2 keys (`400` invalid, `403` `p12/` in `dtrStorage`/`signingWorkspace` and non-scoped keys in `dtrGenerator`) BEFORE calling `requireR2Config()` (`503` with `missingVars`).
   - Binary uploads and R2 writes fail closed (`503`) when R2 env vars are missing, while legacy `'turso'` reads and metadata-only updates without binary/R2 fields continue to succeed.
   - All `DELETE` and key-replacement cleanups delete/update the DB row first and check reference counts across `dtr_storage`, `signing_workspace_documents`, and `dtr_generator` before calling `deleteObject(key)`.
2. Moving `seenRectKeys`/`uniqueRects` above `sigDictObjNums` in `pnpkiSigningService.ts` eliminates both the compile-time `TS2448` error and runtime TDZ `ReferenceError` on incremental signing, verified directly by the two-pass `sign-pdf` runtime probe producing 2 `/Type /Sig` dictionaries.

---

## 3. Caveats

- Integrity mode `demo`: No files under `tests/` or `.env` were read or modified.
- `server/routes/dtrGenerator.ts` imports `DEFAULT_USERS` from `../../src/data/userStore.js`, which uses Vite's `@/*` alias (`@/config/projects`). Standard `npm run lint` (`tsconfig.json` with `moduleResolution: "bundler"`) passes with exit code `0`, and `tsc --noEmit` under `NodeNext` passes with exit code `0` when `@/*` path mapping is provided (`tsconfig` `paths`). Without `paths`, `tsc` under `NodeNext` reports only `src/data/userStore.ts(1,26): error TS2307` (an existing M3-adjacent file outside M2 write scope) and 0 errors in any `server/` file.
- All runtime assertions were executed against an ephemeral `%TEMP%` SQLite database and ephemeral local HTTP S3 server (both deleted after run) rather than live remote Turso or Cloudflare R2.

---

## 4. Conclusion

Milestone M2 (Features F5 & F6) is complete and verified across `server/routes/dtrStorage.ts`, `server/routes/signingWorkspace.ts`, `server/routes/dtrGenerator.ts`, and `server/services/pnpkiSigningService.ts`. The backend is ready for Milestone M3 frontend migration and M4 E2E testing.

---

## 5. Verification Method

Re-run from `c:\Users\Ace\Desktop\Project\DICT Sys\dict-monitoring`:
1. `npm run lint` -> expect exit code `0`.
2. `npm run build` -> expect exit code `0`.
3. Server `NodeNext` typecheck (verifying 0 errors in all `server/` R2 & M2 files):
   ```powershell
   .\node_modules\.bin\tsc --noEmit --target ES2022 --module NodeNext --moduleResolution NodeNext --skipLibCheck --esModuleInterop server/services/r2Storage.ts server/routes/r2Storage.ts server/routes/dtrStorage.ts server/routes/signingWorkspace.ts server/routes/dtrGenerator.ts server/services/pnpkiSigningService.ts
   ```
   (Confirm 0 diagnostics in any `server/**/*.ts` file; or run with a temporary tsconfig mapping `@/*` -> `src/*.ts` for exit code `0`.)
4. **Invalidation conditions**:
   - Any `GET /api/dtr-generator` or `GET /api/dtr-generator/:id` response returning non-null `p12` or a presigned `p12/` URL.
   - Any R2-backed `dtr_storage` or `signing_workspace_documents` row storing inline `pdf_data` or returning `pdfDataUrl`.
   - Any unconfigured-R2 binary upload silently falling back to Turso instead of returning HTTP `503` with `missingVars`.
   - Any `DELETE` deleting an R2 object still referenced by any of the three tables (`dtr_storage`, `signing_workspace_documents`, `dtr_generator`).
