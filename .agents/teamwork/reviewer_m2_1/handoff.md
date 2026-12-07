# Handoff Report: Milestone M2 Feature F5 Code & Security Review

**Reviewer**: `reviewer_m2_1` (`teamwork_reviewer` — reviewer + critic)  
**Parent**: `0ea75b70-8188-46ed-85a2-1ce856e6262d`  
**Status**: Complete (Hard Handoff)  
**Verdict**: **APPROVE**

---

## Review Summary

**Verdict**: `APPROVE`  
**Overall Risk Assessment**: `LOW`

Both `server/routes/dtrStorage.ts` and `server/routes/signingWorkspace.ts` cleanly implement Milestone M2 Feature F5 against `PROJECT.md` §4 and M1's `server/services/r2Storage.ts` / `server/schema.ts` contracts. Security controls (key validation ordering, `p12/` `403` rejection, fail-closed `503` + `missingVars`, MIME/data-URL validation, reference-safe R2 object cleanup across all three tables) and backwards compatibility (legacy `'turso'` reads, metadata-only updates without R2 configured, `signingWorkspace` `dtr_storage` fallback/self-heal, and `database-capacity` field preservation) are verified. Four minor non-blocking observations are documented below for awareness.

---

## 1. Observation

### 1.1 Files Inspected (Read-Only)
- `server/routes/dtrStorage.ts` (1,752 lines)
- `server/routes/signingWorkspace.ts` (1,304 lines)
- `server/services/r2Storage.ts` (853 lines), `server/routes/r2Storage.ts` (162 lines), `server/schema.ts`, `server/index.ts`, `api/index.ts`, `src/services/api.ts`, `package.json`, `tsconfig.json`
- Integrity constraint verified: did NOT read `tests/**` or `.env`, and did NOT modify any repository source files.

### 1.2 Direct Verification of Scope Requirements (`PROJECT.md` §4)
1. **Write Endpoints (`POST /`, `POST /batch`, `PUT /:id`, `PATCH /:id`)**:
   - **`dtrStorage.ts`**:
     - `resolveDtrR2WriteFields` (`:217-373`) calls `parseIncomingR2Key` (`:70-78`) and `parseOptionalR2Url` (`:80-91`) and `parseStorageProvider` (`:93-102`) **before** `requireR2Config()` (`:265`), returning `400` on invalid keys/URLs/providers and `403` on `p12/` keys.
     - `needsR2` (`:252-262`) triggers `requireR2Config()` (`503` with `missingVars` via `handleDtrRouteError` at `:55-68`) whenever R2 keys, `storageProvider: "r2"`, or binary `pdfDataUrl`/signature payloads are supplied.
     - Incoming `pdfDataUrl`/signature payloads are offloaded via `putObjectBuffer` (`:273-323`) and Turso binary columns (`pdf_data`, `signature_image`, `employee_signature_image`, `supervisor_signature_image`) are stored as `NULL` (`:325-349`, `:962-985`, `:1312-1335`, `:1605-1627`).
     - Metadata-only updates (`PATCH /:id` at `:1528-1700`, and `POST /` / `POST /batch` without binaries/R2 keys) keep `needsR2 = false` and succeed when R2 is unconfigured. `PATCH /:id` checks `404` (`:1538-1540`) before any R2 operation.
   - **`signingWorkspace.ts`**:
     - `POST /` (`:662-665`), `POST /batch` (`:856-859`), and `handleUpdateSigningDoc` (`PUT /:id` & `PATCH /:id` at `:1026-1032`, `:1218-1219`) validate `pdfR2Key`, `signatureR2Key` (`400` invalid, `403` `p12/` via `validateSigningR2Key` at `:63-75`), `pdfR2Url` (`400`), and `storageProvider` (`400`) **before** `requireR2Config()` (`:296`, `:1049`).
     - `.pdf` validation in `POST /` (`:674-683`) and `POST /batch` (`:868-876`) accepts either `pdfR2Key`, incoming `pdfDataUrl`, or existing DB PDF data/key.
     - `offloadPdfAndSignatureToR2` (`:253-360`) and `handleUpdateSigningDoc` (`:1064-1100`) fail closed (`503` + `missingVars`) when R2 is unconfigured, offload `pdfDataUrl` (`signing-workspace/`) and `signatureImage` (`signatures/`) via `putObjectBuffer`, store `NULL` in `pdf_data` and `signature_image` (`:719-728`, `:912-921`, `:1156, 1164`), and allow metadata-only `PUT`/`PATCH`/`POST` updates without R2 configured.

2. **Read Endpoints (`GET /` lean, `GET /:id`, `GET /?include_pdf=true`)**:
   - **`dtrStorage.ts`**:
     - `DTR_STORAGE_LEAN_FIELDS` (`:21-33`) omits `pdf_data`; `GET /` (`:571-627`) only selects `pdf_data` when `include_pdf=true` AND row is not R2-backed (`CASE WHEN LOWER(COALESCE(storage_provider, '')) IN ('r2', 'cloudflare-r2') OR (pdf_r2_key IS NOT NULL AND pdf_r2_key != '') THEN NULL ELSE pdf_data END`).
     - `formatDtrStorageRow` (`:473-568`) returns presigned `pdfUrl`, `signatureUrl`, `employeeSignatureUrl`, `supervisorSignatureUrl`, normalizes `storageProvider` (`"r2"` vs `"turso"`), omits `pdfDataUrl` when `isR2Row || pdfR2Key` (`:556`), omits inline base64 signatures when corresponding `*_r2_key` exists (`:524, 529, 558`), and preserves legacy `'turso'` `pdf_data` on `GET /:id` (`:769`) and `GET /?include_pdf=true`.
   - **`signingWorkspace.ts`**:
     - `GET /` (`:456-509`) omits `pdf_data` by default and suppresses it via SQL `CASE` when `include_pdf=true` for R2-backed rows (`:460-462`).
     - `formatSigningDocRowAsync` (`:388-453`) returns `pdfR2Key`, `pdfR2Url`, presigned `pdfUrl`, `signatureR2Key`, presigned `signatureUrl`, `storageProvider` (`"r2"` vs `"turso"`), omits `pdfDataUrl` for R2-backed rows (`:441`), omits `signatureImage` when `signatureR2Key` exists (`:448`), and preserves legacy `'turso'` `pdf_data`.
     - `GET /:id` (`:512-627`) falls back to `dtr_storage` if missing from `signing_workspace_documents` (`:520-579`), and if present without `pdfR2Key` and `pdfDataUrl` (`:584-620`), recovers and self-heals either `pdf_r2_key` (`:593-604`) or legacy `pdf_data` (`:605-612`) from `dtr_storage` (and populates `signatureR2Key`/`signatureUrl` at `:614-617`).

3. **`GET /database-capacity` (`server/routes/dtrStorage.ts:630-752`)**:
   - Preserves all 23 fields defined in `DatabaseCapacity` (`src/services/api.ts:1119-1144`: `success`, `databaseType`, `pageSize`, `pageCount`, `freelistCount`, `allocatedBytes`, `allocatedMb`, `allocatedGb`, `activeDataBytes`, `activeDataMb`, `freelistBytes`, `freelistMb`, `maxStorageGb`, `maxStorageMb`, `maxStorageBytes`, `remainingBytes`, `remainingMb`, `remainingGb`, `usagePercent`, `dtrStorageRecordCount`, `dtrStoragePdfBytes`, `dtrStoragePdfMb`, `timestamp`).
   - Adds `dtrStorageR2RecordCount`, `dtrStorageTursoRecordCount`, `r2Storage`, and `storageBreakdown` (`turso` and `r2` sub-objects).

4. **Deletion & Key-Replacement Cleanup**:
   - `dtrStorage.ts`: `DELETE /:id` (`:1703-1751`) reads keys -> deletes DB row (`:1727-1730`) -> runs `cleanupUnusedDtrR2Keys` (`:375-442`) checking `dtr_storage`, `signing_workspace_documents`, and `dtr_generator` before calling `deleteObject`. Same helper runs after DB updates on `POST /` (`:1445`), `POST /batch` (`:1139`), and `PATCH /:id` (`:1672`).
   - `signingWorkspace.ts`: `DELETE /:id` (`:1222-1250`) and `POST /bulk-delete` (`:1253-1303`, both `all` and `ids` modes) read candidate keys -> delete DB rows first -> run `cleanupUnreferencedR2Keys` (`:209-251`) using `isR2KeyReferenced` (`:185-207`) across `signing_workspace_documents`, `dtr_storage`, and `dtr_generator` before calling `deleteObject`. Same helper runs after DB updates on `POST /` (`:781`), `POST /batch` (`:974`), and `PUT`/`PATCH /:id` (`:1195`).

5. **Build & Typecheck Results Observed Directly**:
   - `npm run lint`: exited with code `0` (`tsc --noEmit`).
   - `.\node_modules\.bin\tsc --noEmit --target ES2022 --module NodeNext --moduleResolution NodeNext --skipLibCheck --esModuleInterop server/services/r2Storage.ts server/routes/r2Storage.ts server/routes/dtrStorage.ts server/routes/signingWorkspace.ts server/routes/dtrGenerator.ts server/services/pnpkiSigningService.ts`: exited with code `1` solely due to `src/data/userStore.ts(1,26): error TS2307: Cannot find module '@/config/projects'` — **0 errors** in any `server/` file.
   - Ephemeral `%TEMP%\tsconfig.rev_m2.json` `tsc --noEmit` with `@/*` mapped to `src/*.ts` / `src/*` (deleted immediately after run): exited with code `0` (`EXIT_CODE=0`), 0 diagnostics.

### 1.3 Findings & Adversarial Challenges (All Minor / Non-Blocking)
1. **[Minor] Batch partial-failure R2 object orphaning** (`dtrStorage.ts:843-1070`, `signingWorkspace.ts:827-995`): If an earlier batch item offloads a PDF/signature to R2 via `putObjectBuffer` and a subsequent item throws `400`/`403` (or DB insert fails), the already-uploaded R2 object from the failed/aborted request is not rolled back. In `signingWorkspace.ts` `POST /batch`, earlier items in the `for` loop are also persisted individually before a later item throws. Risk: Low (only occurs on malformed partial batches; no DB corruption or data leak).
2. **[Minor] Minimum length `>= 50` on `hasIncomingPdfBinary`** (`signingWorkspace.ts:675, 869`): Pre-existing check `pdfData.trim().length >= 50` rejects synthetic minimal PDF data URLs shorter than 50 chars (e.g., 40-char dummy base64) with `400` in `POST /` or skips them silently in `POST /batch`. All real PDFs exceed 50 chars.
3. **[Minor] `pdf_r2_url` not cleared on `dtrStorage` upsert replacement** (`dtrStorage.ts:961, 1311`): `COALESCE(excluded.pdf_r2_url, dtr_storage.pdf_r2_url)` retains a previous non-null `pdf_r2_url` if a record is re-upserted with a private-folder `pdfDataUrl` (`publicUrl: null`), whereas `signingWorkspace.ts:715-718` and `dtrStorage.ts:1609-1612` clear/overwrite it. Impact is negligible since `dtr-pdfs/` and `signing-workspace/` never populate `pdf_r2_url` and `formatDtrStorageRow` prefers `presignedPdfUrl ?? pdfR2Url`.
4. **[Minor] Fire-and-forget self-heal `UPDATE` in `signingWorkspace.ts:601-617`**: `GET /:id` recovers `pdf_r2_key` / `pdf_data` asynchronously (`.catch(() => {})`) and returns recovered `signatureR2Key` in-memory without persisting `signature_r2_key` to `signing_workspace_documents`.

### 1.4 Integrity Check
- **Integrity violations**: None detected. No hardcoded test results, no dummy/facade implementations, no bypassed logic, and `server/` typechecks pass cleanly.

---

## 2. Logic Chain

1. Key validation (`parseIncomingR2Key` / `validateSigningR2Key` -> `validateObjectKey` + `p12/` check) executes before `requireR2Config()` across all write endpoints (`Observation 1.2.1`), guaranteeing malformed inputs yield `400` and private `p12/` key references yield `403` even when R2 env vars are absent.
2. `requireR2Config()` executes before any R2 SDK call or binary storage fallback (`Observation 1.2.1`), ensuring unconfigured R2 environments fail closed with HTTP `503` and `missingVars` on uploads/offloads while metadata-only updates bypass `requireR2Config()` and continue functioning.
3. Read queries and row formatters suppress `pdf_data` and inline signature base64 on R2-backed records while preserving `pdf_data` fallback for legacy `'turso'` records and `dtr_storage` fallback/self-heal in `signingWorkspace` (`Observation 1.2.2`).
4. Delete and key-replacement paths mutate/delete Turso rows prior to executing 3-table reference checks (`dtr_storage`, `signing_workspace_documents`, `dtr_generator`) (`Observation 1.2.4`), preventing premature deletion of shared R2 objects and avoiding stale DB pointers if R2 deletion fails.
5. `GET /database-capacity` retains every field in `DatabaseCapacity` (`src/services/api.ts:1119-1144`) while adding R2 breakdown metrics (`Observation 1.2.3`), and both `npm run lint` and `NodeNext` `tsc --noEmit` report 0 errors in `server/` (`Observation 1.2.5`).

---

## 3. Caveats

- Integrity mode `demo`: No files under `tests/` or `.env` were read, and no repository source files were modified.
- Verification of runtime HTTP/S3/Turso behavior was performed via static code inspection and TypeScript compilation (`lint` + `NodeNext` `tsc`); live S3/Turso execution was not run by this reviewer (covered by `worker_m2` runtime probe and upcoming M4 E2E suite).
- Review scope covered Milestone M2 Feature F5 (`server/routes/dtrStorage.ts` and `server/routes/signingWorkspace.ts`); Feature F6 (`dtrGenerator.ts` and `pnpkiSigningService.ts`) was not part of this review assignment.

---

## 4. Conclusion

**APPROVE** — Milestone M2 Feature F5 (`server/routes/dtrStorage.ts` and `server/routes/signingWorkspace.ts`) satisfies all `PROJECT.md` §4 requirements, security invariants, backwards-compatibility guarantees, and TypeScript checks with 0 Critical/Major findings.

---

## 5. Verification Method

From `c:\Users\Ace\Desktop\Project\DICT Sys\dict-monitoring`:
1. Run `npm run lint` -> expect exit code `0`.
2. Run `NodeNext` server typecheck:
   ```powershell
   .\node_modules\.bin\tsc --noEmit --target ES2022 --module NodeNext --moduleResolution NodeNext --skipLibCheck --esModuleInterop server/services/r2Storage.ts server/routes/r2Storage.ts server/routes/dtrStorage.ts server/routes/signingWorkspace.ts server/routes/dtrGenerator.ts server/services/pnpkiSigningService.ts
   ```
   -> expect 0 diagnostics in any `server/**/*.ts` file (only `src/data/userStore.ts(1,26): error TS2307` when `@/*` is unmapped; exit code `0` when `@/*` is mapped to `src/*`).
3. **Inspect**:
   - `server/routes/dtrStorage.ts` (`:70-442`, `:473-752`, `:778-1752`)
   - `server/routes/signingWorkspace.ts` (`:48-360`, `:388-627`, `:630-1304`)
4. **Invalidation conditions**:
   - Any `POST`/`PUT`/`PATCH` accepting `p12/` keys (not `403`) or silently writing `pdf_data` to Turso when R2 is unconfigured (not `503`).
   - Any R2-backed row returning inline `pdfDataUrl` or omitting `pdfUrl`/`storageProvider`.
   - Any `DELETE` or key replacement deleting an R2 object still referenced in `dtr_storage`, `signing_workspace_documents`, or `dtr_generator`.
