# Empirical Challenge Report: Milestone M2 Feature F5 (`dtrStorage` & `signingWorkspace`)

**Agent**: `challenger_m2_1` (`teamwork_challenger`)  
**Parent**: `0ea75b70-8188-46ed-85a2-1ce856e6262d`  
**Verdict**: **APPROVE**

---

## 1. Observation

### 1.1 Inspected Files (Read-Only; Integrity Mode `demo`)
- `api/index.ts` (`:263-280`) mounts `dtrStorageRouter` on `/api/dtr-storage` (and `/dtr-storage`) and `signingWorkspaceRouter` on `/api/signing-workspace` (and `/signing-workspace`), calling `initDatabase()` lazily.
- `server/db.ts` (`:19-21`) evaluates `isRemoteTurso` from `process.env.TURSO_DATABASE_URL`; with `TURSO_DATABASE_URL=file:<temp>`, `isRemoteTurso === false`.
- `server/services/r2Storage.ts` (`:314-400`, `:547-596`, `:647-824`) implements `requireR2Config()` (`503` with `missingVars`), `validateObjectKey()` (`400`), `createPresignedDownloadUrl()` (`403` for `p12/`), `putObjectBuffer()`, and `deleteObject()` with `forcePathStyle: true` when `R2_ENDPOINT` is set.
- `server/routes/dtrStorage.ts` (`:1-1752`) and `server/routes/signingWorkspace.ts` (`:1-1304`) implement the Feature F5 R2 offloading, presigned URL generation, legacy `'turso'` fallback, `database-capacity` metrics, `dtr_storage` self-heal, and 3-table reference-checked R2 cleanup.
- No files under `tests/` or `.env` were read, and no repository source files were modified.

### 1.2 Empirical Harness Execution (`%TEMP%\challenger_m2_f5_probe.ts`, cleaned up after run)
Mounted `api/index.ts` on `127.0.0.1:54412` against an isolated `%TEMP%` SQLite DB (`isRemoteTurso === false`, `initDatabase()`) and an ephemeral path-style local HTTP S3 server (`127.0.0.1:54411`), running `.\node_modules\.bin\tsx.cmd "$env:TEMP\challenger_m2_f5_probe.ts"`:
- **Exit code**: `0` (`SUMMARY: 25/25 passed, 0 failed.`)
- **S3 traffic observed**: `38` total S3 requests, including `9` AWS SigV4 presigned `GET` requests verified byte-for-byte via `fetch(presignedUrl)`.

Observed test outcomes verbatim from task output:
1. **Unconfigured R2 (`1.1`–`1.6`)**:
   - `POST /api/dtr-storage` with `pdfDataUrl` or `pdfR2Key` -> `503` with all 5 `REQUIRED_R2_ENV_VARS` in `missingVars`; 0 rows inserted into `dtr_storage`.
   - `POST /api/dtr-storage/batch` with `pdfDataUrl` or `pdfR2Key` -> `503` with `missingVars`; 0 rows inserted.
   - `PATCH /api/dtr-storage/:id` metadata-only (`status`, `remarks`) on seeded legacy `'turso'` row -> `200`, `storageProvider === "turso"`, `GET /api/dtr-storage?include_pdf=true` and `GET /api/dtr-storage/:id` return `200` with preserved `pdfDataUrl` and `signatureImage`.
   - `POST /api/signing-workspace` (with `pdfDataUrl` or `pdfR2Key`) & `POST /api/signing-workspace/batch` -> `503` with `missingVars`.
   - `PATCH /api/signing-workspace/:id` metadata-only & `GET /api/signing-workspace/:id` on seeded legacy `'turso'` row -> `200` with preserved `pdfDataUrl`.
2. **Key & Payload Validation (`1.5`, `1.6`, `4.3`)**:
   - `pdfR2Key: "p12/secret.p12"` -> `403` on both `/api/dtr-storage` (`POST /`, `POST /batch`) and `/api/signing-workspace` (`POST /`).
   - `pdfR2Key: "../bad.pdf"` -> `400` on both `/api/dtr-storage` and `/api/signing-workspace` (evaluated before `requireR2Config()`).
   - `POST /api/signing-workspace` with `.pdf` `fileName` and neither `pdfR2Key` nor `pdfDataUrl` -> `400`.
   - `POST /api/dtr-storage` with invalid base64 `pdfDataUrl`, `javascript:alert(1)` `pdfR2Url`, and `data:text/html;base64,...` -> `400`.
3. **`dtrStorage` Offloading, Reads & Capacity (`2.1`–`2.5`, `4.1`–`4.3`)**:
   - `POST /api/dtr-storage` with `pdfDataUrl` + `signatureImage` + `employeeSignatureImage` + `supervisorSignatureImage` -> offloaded to local S3 (`dtr-pdfs/` and `signatures/`), SQLite `pdf_data`, `signature_image`, `employee_signature_image`, `supervisor_signature_image` all `NULL`, `storage_provider = 'r2'`; presigned `pdfUrl`, `signatureUrl`, `employeeSignatureUrl`, `supervisorSignatureUrl` all return `200` with exact uploaded bytes via HTTP `GET`.
   - `POST /api/dtr-storage/batch` offloads `pdfDataUrl` + `signatureImage` and normalizes `storageProvider: "cloudflare-r2"` -> `'r2'`.
   - `GET /api/dtr-storage`, `GET /api/dtr-storage?include_pdf=true`, `GET /api/dtr-storage/:id` omit `pdfDataUrl` on R2 rows while returning presigned URLs, and preserve `pdfDataUrl` on seeded `'turso'` rows for `include_pdf=true` and `GET /:id` (while omitting on lean `GET /`).
   - `GET /api/dtr-storage/database-capacity` returns `200` with all 23 legacy fields (`success`, `databaseType`, `pageSize`, `pageCount`, `freelistCount`, `allocatedBytes`, `allocatedMb`, `allocatedGb`, `activeDataBytes`, `activeDataMb`, `freelistBytes`, `freelistMb`, `maxStorageGb`, `maxStorageMb`, `maxStorageBytes`, `remainingBytes`, `remainingMb`, `remainingGb`, `usagePercent`, `dtrStorageRecordCount`, `dtrStoragePdfBytes`, `dtrStoragePdfMb`, `timestamp`) plus `dtrStorageR2RecordCount`, `dtrStorageTursoRecordCount`, `r2Storage`, and `storageBreakdown`.
   - `PATCH /api/dtr-storage/:id` returns `404` for missing ID, uploads new `pdfDataUrl` to R2, deletes unreferenced prior S3 key, retains shared prior S3 key when referenced by `signing_workspace_documents` (`4.2`), and `DELETE /api/dtr-storage/:id` deletes the PDF key and all 3 signature keys when unreferenced (`4.1`).
4. **`signingWorkspace` Offloading, Reads, Updates, Self-Heal & Shared-Key Cleanup (`3.1`–`3.7`, `4.4`–`4.7`)**:
   - `POST /api/signing-workspace` with `pdfDataUrl` + `signatureImage` offloads to `signing-workspace/` & `signatures/`, stores `pdf_data = NULL`, `signature_image = NULL`, `storage_provider = 'r2'`; `POST /` & `POST /batch` accept `pdfR2Key` without `pdfDataUrl` (satisfying the `.pdf` requirement).
   - `GET /api/signing-workspace?include_pdf=true` & `GET /api/signing-workspace/:id` omit `pdfDataUrl` on R2 rows, return fetchable presigned `pdfUrl`, and preserve `pdfDataUrl` on legacy `'turso'` rows.
   - `GET /api/signing-workspace/:id` falls back to `dtr_storage` when absent from `signing_workspace_documents`, and recovers + self-heals `pdf_r2_key` and `storage_provider = 'r2'` in `signing_workspace_documents` when `pdf_r2_key` and `pdf_data` are `NULL` (`3.4`, `4.5`).
   - `PUT /:id` & `PATCH /:id` return `404` on missing ID, `200` on updates (including `pdfDataUrl` replacement + old-key deletion, `pdfR2Key: ""` clearing + S3 deletion, and `pdfR2Key: null` non-destructive preservation in `4.6`).
   - Shared-key `DELETE` safety (`3.6`, `3.7`) verified in both directions between `dtr_storage` and `signing_workspace_documents` (`DELETE` and `POST /bulk-delete` with `ids` and `all: true`): deleting one retains the shared R2 key in S3 (`r2Cleanup.retained`); deleting the last removes it from S3 (`r2Cleanup.deleted`).
   - Mixed `'r2'` + legacy `'turso'` `GET` reads survive without error when R2 becomes unconfigured (`4.7`).

### 1.3 Typecheck Verification
- `npm run lint` (`tsc --noEmit`): exited with code `0`.
- `%TEMP%` harness and temporary SQLite files were removed and verified absent.

---

## 2. Logic Chain

1. Observation `1.2` confirms that when R2 environment variables are unset, `dtrStorage` and `signingWorkspace` fail closed with `503` and `missingVars` for binary/R2 writes (preventing silent Turso fallback) while keeping metadata-only `PATCH` and legacy `'turso'` `GET` reads operational.
2. Observation `1.2` (`1.5`, `1.6`, `4.3`) confirms key validation (`403` for `p12/`, `400` for path traversal and disallowed MIME/URL payloads) runs before `requireR2Config()`, preventing invalid keys from reaching S3 or leaking `503` masks.
3. Observation `1.2` (`2.1`–`3.5`, `4.1`–`4.7`) confirms both routes offload incoming binaries to S3, store `NULL` in Turso binary columns, normalize `storage_provider` to `'r2'`, omit `pdfDataUrl` on R2 reads while serving working SigV4 presigned URLs, preserve `database-capacity` legacy compatibility, self-heal missing `signing_workspace_documents` keys from `dtr_storage`, and enforce cross-table reference counting before calling `deleteObject`.
4. Observation `1.3` confirms TypeScript compilation passes cleanly (`npm run lint` exit `0`).

---

## 3. Caveats

- **Non-blocking implementation observations**:
  1. `server/routes/signingWorkspace.ts:601-604` executes the `dtr_storage` self-heal `UPDATE signing_workspace_documents SET pdf_r2_key = ...` without `await` (`.catch(() => {})`), and `:614-617` recovers `signatureR2Key` in the response without persisting `signature_r2_key` in that `UPDATE`. Immediate post-response reads succeeded locally (`4.5`), though `await` would eliminate any async timing window on slower remote connections.
  2. `server/routes/signingWorkspace.ts:1019` and `server/routes/dtrStorage.ts:226` use `body.pdfR2Key ?? body.pdf_r2_key`, so passing explicit `pdfR2Key: null` leaves the existing key untouched whereas `pdfR2Key: ""` clears `pdf_r2_key = NULL` and triggers cleanup (`4.6`).
  3. `server/routes/dtrStorage.ts:1311` uses `COALESCE(excluded.pdf_r2_url, dtr_storage.pdf_r2_url)` on `ON CONFLICT(id) DO UPDATE`, which would leave a stale `pdf_r2_url` if an `assets/` public-URL row were ever upserted with a private `pdfDataUrl` (not triggered for private folders, where `pdfUrl` prefers presigned URLs).
  4. `server/routes/signingWorkspace.ts:827-995` processes `POST /batch` items sequentially, so a validation error on a later item does not roll back earlier items in the same batch.
- **Environment scope**: Verified against an isolated `%TEMP%` SQLite DB and ephemeral local HTTP S3 server rather than live remote Turso or Cloudflare R2. Feature F6 (`dtrGenerator.ts` / `pnpkiSigningService.ts`) was outside this F5 challenge scope.

---

## 4. Conclusion

**Verdict: APPROVE**

Milestone M2 Feature F5 (`server/routes/dtrStorage.ts` and `server/routes/signingWorkspace.ts`) passes all 25 empirical functional and adversarial stress tests across unconfigured `503` behavior, `400`/`403` validation, S3 offloading and SigV4 presigned retrieval, legacy `'turso'` compatibility, `database-capacity` metrics, `PUT`/`PATCH` updates, `dtr_storage` self-heal, and cross-table shared-key cleanup safety.

---

## 5. Verification Method

From `c:\Users\Ace\Desktop\Project\DICT Sys\dict-monitoring`:
1. Run `npm run lint` -> expect exit code `0`.
2. Inspect `server/routes/dtrStorage.ts` and `server/routes/signingWorkspace.ts` for the F5 route handlers and `cleanupUnusedDtrR2Keys` / `cleanupUnreferencedR2Keys` 3-table reference checks.
3. Re-run an isolated `%TEMP%` harness mounting `api/index.ts` with `TURSO_DATABASE_URL=file:<temp>` (`isRemoteTurso === false`) and a local HTTP S3 server exercising unconfigured R2 (`503`), `400`/`403` key checks, offloading + presigned HTTP `GET`, `database-capacity`, `PUT`/`PATCH`, `dtr_storage` self-heal, and shared-key `DELETE` / `bulk-delete`.
4. **Invalidation conditions**: Any binary upload silently falling back to Turso when R2 is unconfigured, any R2-backed row leaking `pdfDataUrl`, any `p12/` key accepted (`!= 403`), or any shared R2 object deleted while still referenced in `dtr_storage`, `signing_workspace_documents`, or `dtr_generator`.
