# Handoff Report — M1 Iteration 2 Worker (`worker_m1_it2_v2`)

**Status:** Complete (Hard Handoff)  
**Scope:** Milestone M1 Iteration 2 remediations for Cloudflare R2 integration (`server/services/r2Storage.ts`, `scripts/upload-assets-to-r2.ts`, `server/schema.ts`, `server/index.ts`).

---

## 1. Observation

### 1.1 Baseline Inspection
- **`scripts/upload-assets-to-r2.ts:137-143`**: Already passed `allowSvgInAssets: true` to `putObjectBuffer`, while `PutObjectBufferInput` in `server/services/r2Storage.ts` lacked `allowSvgInAssets?: boolean`.
- **`server/index.ts:27-54`**: `getR2CspOrigins()` (`lines 27-38`) and `Content-Security-Policy` (`line 51`) already included `${r2CspOrigins}` in `frame-src`:
  `frame-src 'self' blob: data: ${r2CspOrigins} https:; object-src 'self' blob: data: ${r2CspOrigins} https:; child-src 'self' blob: data: ${r2CspOrigins} https:;`
- **`server/services/r2Storage.ts`**:
  - Already defined `R2_ACCOUNT_ID_REGEX`, `ASCII_CONTROL_CHAR_REGEX`, `ENCODED_TRAVERSAL_REGEX`, `R2_BLOCKED_CONTENT_TYPES`, `R2_ALLOWED_CONTENT_TYPES_BY_FOLDER`, and `validateContentType` (`lines 40-149`), **but** had not yet wired `validateContentType` into `createPresignedUploadUrl` or `putObjectBuffer`, lacked `allowSvgInAssets?: boolean` on `PutObjectBufferInput`, and lacked the Explorer 2 hardening edits in `getR2ConfigStatus`, `requireR2Config`, `validateSafeInputString`, `buildObjectKey`, `validateObjectKey`, and `sizeBytes`.
- **`server/schema.ts`**:
  - `dtr_generator`, `dtr_storage`, and `signing_workspace_documents` still used grouped `try { await db.execute(...); ... } catch {}` blocks for `CREATE INDEX IF NOT EXISTS`.

### 1.2 Applied Code Changes
1. **`server/services/r2Storage.ts`**:
   - **`PutObjectBufferInput` (`lines 214-221`)**: Added `allowSvgInAssets?: boolean;`.
   - **`getR2ConfigStatus` (`lines 278-308`) & `requireR2Config` (`lines 314-356`)**: When `R2_ENDPOINT` is unset (`!rawEndpoint` / `!customEndpointUrl`), validates `R2_ACCOUNT_ID` against `R2_ACCOUNT_ID_REGEX` (`/^[a-zA-Z0-9-]+$/`) and `normalizeR2Url(\`https://${accountId}.r2.cloudflarestorage.com\`)`. Invalid `R2_ACCOUNT_ID` yields `configured: false, missingVars: []` in `getR2ConfigStatus()` and throws `503 R2StorageError` in `requireR2Config()`.
   - **`validateSafeInputString` (`lines 460-474`)**: Replaced `value.includes("\0")` with `ASCII_CONTROL_CHAR_REGEX.test(value) || ENCODED_TRAVERSAL_REGEX.test(value)`.
   - **`buildObjectKey` (`lines 476-545`)**:
     - Checks `ASCII_CONTROL_CHAR_REGEX.test(filenameInput)` (and `entityIdInput` when string) *before* `.trim()`.
     - Calls `validateSafeInputString(rawFilename, "filename")`.
     - Rejects leading or trailing `/` (`rawFilename.startsWith("/") || rawFilename.endsWith("/")`) with `400 R2StorageError` instead of stripping slashes.
   - **`validateObjectKey` (`lines 547-596`)**: Replaced `rawKey.includes("\0")` with `ASCII_CONTROL_CHAR_REGEX.test(rawKey) || ENCODED_TRAVERSAL_REGEX.test(rawKey)`.
   - **`createPresignedUploadUrl` (`lines 598-645`)**:
     - Replaced syntax-only `CONTENT_TYPE_REGEX` check with `const contentType = validateContentType(folder, input.contentType);` (never allows `image/svg+xml` on any folder, normalizes to `baseMime`, passes `contentType` to `PutObjectCommand` and `headers["Content-Type"]`).
     - Enforced `Number.isInteger(input.sizeBytes)` when `input.sizeBytes !== undefined && input.sizeBytes !== null` (rejecting floats like `1.5` with `400` while preserving `undefined`/`null` optional semantics).
   - **`putObjectBuffer` (`lines 694-724`)**:
     - Derives `const folder = key.split("/")[0] as R2Folder;` from validated `key`.
     - Enforces `const contentType = validateContentType(folder, input.contentType, { allowSvgInAssets: input.allowSvgInAssets });` and passes normalized `contentType` to `PutObjectCommand`.
   - **`getPublicAssetUrl` (`lines 826-850`)**: Added `ASCII_CONTROL_CHAR_REGEX.test(assetPath)` and `ENCODED_TRAVERSAL_REGEX.test(trimmed)` rejection returning `null`.

2. **`server/schema.ts`**:
   - Added `ensureIndexExists(sql: string): Promise<void>` (`lines 328-334`) immediately after `ensureColumnExists`.
   - Replaced grouped `try/catch` `CREATE INDEX IF NOT EXISTS` blocks with individual `await ensureIndexExists(...)` calls for:
     - `dtr_generator` (`lines 551-553`)
     - `dtr_storage` (`lines 659-662`)
     - `signing_workspace_documents` (`lines 757-761`)

### 1.3 Verification Commands & Exact Results
1. `npm run lint` -> **Exit code `0`** (0 TypeScript errors across `tsconfig.json`).
2. `./node_modules/.bin/tsc --noEmit --target ES2022 --module NodeNext --moduleResolution NodeNext --skipLibCheck --esModuleInterop server/services/r2Storage.ts server/routes/r2Storage.ts scripts/upload-assets-to-r2.ts` -> **Exit code `0`**.
3. `npm run build` -> **Exit code `0`** (`vite v6.4.3`, `2982 modules transformed`, `built in 37.98s`).
4. `npx tsx scripts/upload-assets-to-r2.ts --dry-run` -> **Exit code `0`** (`totalFiles=11, uploaded=0, skipped=0, failed=0, totalBytes=5738751`).
5. Ephemeral `%TEMP%` runtime verification script (deleted automatically after completion; used temp `file:` SQLite DBs and ephemeral local HTTP S3 server, without touching `.env` or Turso) -> **Exit code `0`** (`ALL_RUNTIME_VERIFICATIONS_PASSED`):
   - **Test A**: Verified MIME allowlist & blocklist across all 5 folders via `POST /api/storage/presign-upload`: `400` for executables/HTML/JS/XML/`image/svg+xml` (including `signatures` & `assets`)/cross-folder types/malformed `; evil`/CRLF; `200` with normalized `headers["Content-Type"]` and expected `publicUrl` (`null` for private folders, non-null for `assets`) for `.pdf`, `.docx`, `.doc`, `.png`, `.jpeg`, `.webp`, `.p12`, `.ttf`, `.json`.
   - **Test B**: Verified `putObjectBuffer` rejects `image/svg+xml` by default (`400`), rejects `image/svg+xml` in `signatures/` even with `allowSvgInAssets: true` (`400`), and succeeds for `assets/icon.svg` when `allowSvgInAssets: true`.
   - **Test C**: Verified control chars, encoded traversal (`%2e%2e`, `.%2e`, `%2f`, `%5c`), leading/trailing `/` on `filename` (`400`), `buildObjectKey("assets", "fonts/Roboto-Regular.ttf")` (`"assets/fonts/Roboto-Regular.ttf"`), `GET /api/storage/presign-download?key=p12%2Fcert.p12` returning `403`, `sizeBytes: 1.5` returning `400`, and `1024`/`undefined`/`null` returning `200`.
   - **Test D**: Verified `R2_ACCOUNT_ID="bad/acct"` with `R2_ENDPOINT=""` yields `{ configured: false, missingVars: [] }` on `/api/storage/status` and `503` on `/api/storage/presign-upload`; valid 32-hex `R2_ACCOUNT_ID` succeeds; custom `R2_ENDPOINT` with `R2_ACCOUNT_ID="local_dev"` succeeds.
   - **Test E**: Verified stripped legacy tables (`dtr_generator` missing `user_Id`, `dtr_storage` missing `status`, `signing_workspace_documents` missing `status`/`uploaded_at`/`target_personnel`) run `initDatabase()` twice idempotently and create all R2 indexes (`idx_dtr_generator_p12_r2_key`, `idx_dtr_generator_storage_provider`, `idx_dtr_storage_user_id`, `idx_dtr_storage_pdf_r2_key`, `idx_dtr_storage_storage_provider`, `idx_sw_docs_pdf_r2_key`, `idx_sw_docs_storage_provider`).
   - **Test F**: Spawned `server/index.ts` on an ephemeral port with `R2_PUBLIC_URL=http://127.0.0.1:9000` and temp `file:` DB; verified `GET /api/storage/status` `Content-Security-Policy` `frame-src` includes `https://*.r2.dev`, `https://*.r2.cloudflarestorage.com`, `http://127.0.0.1:9000`, and `https:`.

---

## 2. Logic Chain

1. `server/services/r2Storage.ts` had defined `validateContentType`, `R2_BLOCKED_CONTENT_TYPES`, `R2_ALLOWED_CONTENT_TYPES_BY_FOLDER`, and the regex constants, but `createPresignedUploadUrl` and `putObjectBuffer` still called the old syntax check and `PutObjectBufferInput` lacked `allowSvgInAssets`. Wiring `validateContentType` into both functions and adding `allowSvgInAssets?: boolean` closes the MIME bypass on client presign-upload while allowing `scripts/upload-assets-to-r2.ts` to sync repo assets safely.
2. Hardening `validateSafeInputString`, `buildObjectKey`, `validateObjectKey`, `getPublicAssetUrl`, `sizeBytes`, and `R2_ACCOUNT_ID` inside `server/services/r2Storage.ts` automatically propagates HTTP `400`/`503` via `handleR2RouteError` in `server/routes/r2Storage.ts`, without touching `server/routes/r2Storage.ts` or breaking Express single-decoded `?key=p12%2Fcert.p12` (`403`).
3. Splitting the grouped `CREATE INDEX IF NOT EXISTS` blocks in `server/schema.ts` via `ensureIndexExists` ensures that a missing legacy non-R2 column (e.g., `status` on `dtr_storage`) cannot abort creation of subsequent R2 indexes.
4. `server/index.ts:51` already contained `${r2CspOrigins}` in `frame-src` matching `api/index.ts:49`, verified live via HTTP header inspection.

---

## 3. Caveats

- **Integrity mode (`demo`)**: No files under `tests/` and no `.env` contents were read, printed, or modified.
- **Strict file ownership**: Only `server/services/r2Storage.ts` and `server/schema.ts` were modified (`scripts/upload-assets-to-r2.ts` and `server/index.ts` already contained their target edits and were verified without further modification). No M2 or M3 files were touched.
- **`server/schema.ts:777-781` (`user_presence`)**: Still uses a grouped `try/catch` for its three non-R2 indexes, left unchanged per minimal-change scope (`dtr_generator`, `dtr_storage`, `signing_workspace_documents`).

---

## 4. Conclusion

All M1 Iteration 2 remediations from `explorer_m1_it2_1`, `explorer_m1_it2_2`, and `explorer_m1_it2_3` are implemented and verified end-to-end. Build, lint, targeted TypeScript check, asset dry-run, and isolated runtime security/schema/CSP checks all passed with exit code `0`.

---

## 5. Verification Method

To independently verify:
1. Run `npm run lint` (expect exit code `0`).
2. Run `./node_modules/.bin/tsc --noEmit --target ES2022 --module NodeNext --moduleResolution NodeNext --skipLibCheck --esModuleInterop server/services/r2Storage.ts server/routes/r2Storage.ts scripts/upload-assets-to-r2.ts` (expect exit code `0`).
3. Run `npm run build` (expect exit code `0`).
4. Run `npx tsx scripts/upload-assets-to-r2.ts --dry-run` (expect exit code `0`, `11` files).
5. Inspect `server/services/r2Storage.ts` (`lines 214-356, 460-724, 826-850`), `scripts/upload-assets-to-r2.ts` (`line 142`), `server/schema.ts` (`lines 328-334, 551-553, 659-662, 757-761`), and `server/index.ts` (`line 51`), or run the M1 E2E test suite against the updated code.
- **Invalidation conditions**: Any executable/HTML/JS/SVG MIME type returning `200` from `POST /api/storage/presign-upload`; `putObjectBuffer` accepting `image/svg+xml` without `allowSvgInAssets: true`; control chars, encoded traversal, leading/trailing `/` on `filename`, or float `sizeBytes` returning `200`; `?key=p12%2Fcert.p12` returning `400` instead of `403`; any R2 index missing after `initDatabase()` on stripped legacy tables; or `frame-src` in `server/index.ts` missing `${r2CspOrigins}`.
