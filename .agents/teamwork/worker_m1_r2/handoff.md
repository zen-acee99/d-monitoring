# Handoff Report — M1 Worker (`worker_m1_r2`)

**Core Summary:** Completed Milestone M1 (R2 Storage Core, Env Config & Schema). Installed `@aws-sdk/client-s3` and `@aws-sdk/s3-request-presigner`, implemented `server/services/r2Storage.ts` and `server/routes/r2Storage.ts`, added idempotent `ensureColumnExists` R2 schema migrations and indexes in `server/schema.ts`, mounted `/api/storage` (before wildcard `projectsRouter`) and updated CSP headers across `server/index.ts`, `api/index.ts`, `netlify.toml`, and `vercel.json.bak`, updated `.env.example` and `src/vite-env.d.ts`, and implemented `scripts/upload-assets-to-r2.ts`. All five required verification checks passed with exit code `0`.

---

## 1. Observation

### 1.1 Dependencies & Scripts (`package.json`, `package-lock.json`)
- Executed `npm install @aws-sdk/client-s3 @aws-sdk/s3-request-presigner` (`added 26 packages, and audited 510 packages in 33s`, exit code `0`).
- `package.json:20-26`:
  - Added `"r2:sync-assets": "tsx scripts/upload-assets-to-r2.ts"` under `"scripts"`.
  - `"dependencies"` now contains `"@aws-sdk/client-s3": "^3.1177.0"` and `"@aws-sdk/s3-request-presigner": "^3.1177.0"`.

### 1.2 Environment Documentation & Frontend Vite Types (`.env.example`, `src/vite-env.d.ts`)
- `.env.example:23-40`: Documented `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME`, `R2_PUBLIC_URL`, `R2_ENDPOINT`, `R2_PRESIGN_EXPIRES_SECONDS="900"`, and `VITE_R2_PUBLIC_URL`, plus a comment noting Cloudflare R2 bucket CORS must allow `PUT`, `GET`, and `Content-Type` from app origins.
- `src/vite-env.d.ts:12-18`: Added `readonly VITE_R2_PUBLIC_URL?: string;` along with `VITE_API_BASE_URL`, `VITE_SECONDARY_API_URL`, `VITE_PEER_VERCEL_URL`, `VITE_DTR_VERCEL_URL`, `VITE_MONITORING_VERCEL_URL`, and `VITE_API_LOAD_BALANCE`.

### 1.3 Core R2 Service (`server/services/r2Storage.ts`)
- Implemented genuine S3-compatible R2 client & presigner (`server/services/r2Storage.ts:1-493`):
  - Required env list `REQUIRED_R2_ENV_VARS` (`lines 10-16`), allowed folders `["dtr-pdfs", "signing-workspace", "signatures", "p12", "assets"]` (`lines 18-24`), private folder set `R2_PRIVATE_FOLDERS` (`lines 28-33`).
  - Dynamic env evaluation (`getR2ConfigStatus`, `isR2Configured`, `requireR2Config` at `lines 146-214`) throwing explicit `503` `R2StorageError` with `missingVars` when required env vars are absent or URLs are invalid (no hardcoded fallback credentials).
  - Fingerprinted `S3Client` cache (`getR2Client`, `resetR2ClientCache` at `lines 216-256`) configured with `region: "auto"`, `forcePathStyle: config.customEndpoint`, `requestChecksumCalculation: "WHEN_REQUIRED"`, and `responseChecksumValidation: "WHEN_REQUIRED"`.
  - Key & folder validation (`validateFolder`, `buildObjectKey`, `validateObjectKey` at `lines 258-383`) blocking `..`, `\0`, `\`, `?`, `#`, leading `/`, `//`, and non-allowed folders with `400`.
  - Presign & object operations (`createPresignedUploadUrl`, `createPresignedDownloadUrl`, `putObjectBuffer`, `getObjectBuffer`, `headObject`, `deleteObject`, `getPublicAssetUrl` at `lines 385-538`):
    - `createPresignedUploadUrl`: returns `publicUrl: null` for all private folders and `${config.publicUrl}/${key}` only for `"assets"`.
    - `createPresignedDownloadUrl`: rejects `p12/` keys with `403` before checking R2 config.

### 1.4 R2 Routes & Entrypoint Mounts (`server/routes/r2Storage.ts`, `server/index.ts`, `api/index.ts`)
- `server/routes/r2Storage.ts:1-147`: Implemented `r2StorageRouter` with `GET /status`, `POST /presign-upload`, `POST /presign-download`, `GET /presign-download`, `GET /object`, and `DELETE /object`, returning `{ success: true/false, ... }` and mapping `R2StorageError` status codes (`400`, `403`, `404`, `503`). Both `GET /object` and `DELETE /object` reject `p12/` keys with `403`.
- `server/index.ts:18,277`: Imported `r2StorageRouter` and mounted `app.use("/api/storage", r2StorageRouter);` before `app.use("/api", projectsRouter);`.
- `api/index.ts:17,269`: Imported `r2StorageRouter` and mounted `apiRouter.use("/storage", r2StorageRouter);` before `apiRouter.use("/", projectsRouter);` (covering both `/api/storage/*` and `/storage/*`).

### 1.5 Database Schema Migrations (`server/schema.ts`)
- Added `ensureColumnExists(tableName, columnName, columnDefinition)` helper (`server/schema.ts:304-326`) using `PRAGMA table_info(...)` and duplicate-column safety.
- Updated `CREATE TABLE IF NOT EXISTS`, added `ensureColumnExists` calls, and created indexes for:
  - `dtr_generator` (`lines 524-547`): `p12_r2_key`, `signature_r2_key`, `storage_provider` + 3 indexes (`idx_dtr_generator_user_id`, `idx_dtr_generator_p12_r2_key`, `idx_dtr_generator_storage_provider`).
  - `dtr_storage` (`lines 568-651`): `pdf_r2_key`, `pdf_r2_url`, `signature_r2_key`, `employee_signature_r2_key`, `supervisor_signature_r2_key`, `storage_provider` + 4 indexes (`idx_dtr_storage_module_status`, `idx_dtr_storage_user_id`, `idx_dtr_storage_pdf_r2_key`, `idx_dtr_storage_storage_provider`).
  - `signing_workspace_documents` (`lines 724-756`): `pdf_r2_key`, `pdf_r2_url`, `signature_r2_key`, `storage_provider` + 2 new R2 indexes (`idx_sw_docs_pdf_r2_key`, `idx_sw_docs_storage_provider`).

### 1.6 CSP Headers (`server/index.ts`, `api/index.ts`, `netlify.toml`, `vercel.json.bak`)
- `server/index.ts:25-48`: Added `getR2CspOrigins()` and updated `object-src` & `child-src` to include `${r2CspOrigins} https:`.
- `api/index.ts:23-46`: Added `getR2CspOrigins()` and updated `frame-src`, `object-src`, and `child-src` to include `${r2CspOrigins}` (dynamically including `R2_PUBLIC_URL` origin alongside `https://*.r2.dev` and `https://*.r2.cloudflarestorage.com`).
- `netlify.toml:30` & `vercel.json.bak:33`: Updated `frame-src`, `object-src`, and `child-src` to allow `https://*.r2.dev https://*.r2.cloudflarestorage.com https:`. `vercel.json.bak` was NOT renamed.

### 1.7 Static Asset Sync Script (`scripts/upload-assets-to-r2.ts`)
- Implemented `scripts/upload-assets-to-r2.ts:1-155` recursively walking `public/` (skipping hidden dotfiles), mapping `assets/<relPath>` with MIME types, `Cache-Control` (`immutable` for fonts, `max-age=86400, stale-while-revalidate=604800` for other assets), `--dry-run`, `--skip-existing`, and explicit missing-env reporting via `requireR2Config()`.

### 1.8 Verification Results (Verbatim)
1. `npm run lint`: Exited with code `0` (zero TypeScript errors across `src/`).
2. `npm run build`: Exited with code `0` (`✓ 2982 modules transformed.`, `✓ built in 2m 38s`, no `@aws-sdk/*` bundled into `dist/`).
3. `./node_modules/.bin/tsc --noEmit --target ES2022 --module NodeNext --moduleResolution NodeNext --skipLibCheck --esModuleInterop server/services/r2Storage.ts server/routes/r2Storage.ts scripts/upload-assets-to-r2.ts`: Exited with code `0` (no output / zero errors).
4. `npx tsx scripts/upload-assets-to-r2.ts --dry-run`: Exited with code `0`, discovered all 11 files (`totalFiles=11, uploaded=0, skipped=0, failed=0, totalBytes=5738751`) across `application/pdf`, `image/png`, and `font/ttf` mapped to `assets/...`.
5. Temp-DB + Express + ephemeral HTTP S3 smoke script (executed via `npx tsx` in `%TEMP%` and removed cleanly afterward): Exited with code `0`:
   - `PASS: Schema migrations & idempotency verified` (`initDatabase()` run twice on temp SQLite DB; all 13 new columns and indexes confirmed via `PRAGMA table_info` / `PRAGMA index_list`).
   - `PASS: Unconfigured & security gate checks verified` (`/api/storage/status` -> `200` `configured: false` with 5 `missingVars` and R2 CSP headers; `/storage/status` -> `200`; `/api/storage/presign-upload` -> `503`; `/api/storage/presign-download` `p12/` -> `403`; `../` -> `400`).
   - `PASS: Configured presign + HTTP PUT/GET/HEAD/DELETE roundtrip verified` (`/api/storage/status` -> `200` `configured: true`; `presign-upload` `dtr-pdfs` -> `200`, `publicUrl: null`, no `x-amz-checksum-crc32`; `presign-upload` `assets` -> `200` with `publicUrl`; real HTTP `PUT` to presigned URL -> `200`; `GET /api/storage/object` -> `200` `exists: true`; `GET /api/storage/presign-download` + HTTP `GET` -> exact byte-for-byte match; `DELETE /api/storage/object` -> `200`; subsequent `GET /api/storage/object` -> `404`).

---

## 2. Logic Chain

1. Installing `@aws-sdk/client-s3` and `@aws-sdk/s3-request-presigner` into `"dependencies"` while keeping all SDK imports inside `server/` and `scripts/` ensures Vercel/Netlify/Node runtimes have the SDK while Vite's browser bundle excludes Node AWS SDK modules (verified by `npm run build`).
2. Setting `requestChecksumCalculation: "WHEN_REQUIRED"` and `responseChecksumValidation: "WHEN_REQUIRED"` on `S3Client` prevents AWS SDK v3.1177.0 from appending `x-amz-checksum-crc32` to presigned `PUT` URLs, which allows standard `fetch(..., { method: "PUT", headers, body })` uploads to succeed directly (verified in the ephemeral S3 HTTP `PUT` roundtrip).
3. Evaluating `process.env.R2_*` dynamically in `r2Storage.ts` and keying the cached `S3Client` by `(endpoint, accessKeyId, secretAccessKey, forcePathStyle)` avoids stale credentials or missing-env latching across runtime overrides and serverless invocations.
4. Validating input/path-traversal (`400`) and enforcing the `p12/` private keystore block (`403`) prior to `requireR2Config()` (`503`) guarantees security boundaries hold even when R2 is unconfigured.
5. Mounting `r2StorageRouter` ahead of `projectsRouter` in both `server/index.ts` and `api/index.ts` prevents `projectsRouter`'s `/:table` wildcard from intercepting `/api/storage/*` requests (verified by `200` responses on `/api/storage/status` and `/storage/status`).
6. Running `ensureColumnExists` alongside `CREATE TABLE IF NOT EXISTS` in `server/schema.ts` ensures both fresh and existing Turso/SQLite databases gain all R2 columns idempotently without swallowing non-duplicate SQL errors.

---

## 3. Caveats

- **Integrity mode (`demo`)**: Per dispatch rules, no existing `tests/`, `*.test.*`, or `*.spec.*` files were read, and `.env` was never read, printed, or modified.
- **No git repository**: `git status --short` returned `fatal: not a git repository`, so M1 file ownership compliance was verified directly by tracking all created/edited files and confirming no temporary scripts/DBs were written into the workspace.
- **Live Cloudflare R2 bucket**: Because no real R2 credentials were used in verification, the HTTP `PUT`/`GET`/`HEAD`/`DELETE` roundtrip ran against an ephemeral local HTTP S3 server via `R2_ENDPOINT`. Real Cloudflare R2 bucket CORS (`PUT`/`GET` + `Content-Type` header) must be configured in the Cloudflare dashboard for browser direct-to-R2 uploads in production.

---

## 4. Conclusion

Milestone M1 deliverables are complete, strictly scoped to M1-owned files, and verified against `PROJECT.md § Interface Contracts`. M2 (`server/routes/dtrStorage.ts`, `server/routes/signingWorkspace.ts`, `server/routes/dtrGenerator.ts`, `server/services/pnpkiSigningService.ts`) and M3 (`src/*`) can now build directly on `server/services/r2Storage.ts`, `/api/storage/*`, `server/schema.ts` R2 columns, and `VITE_R2_PUBLIC_URL`.

---

## 5. Verification Method

Run in `c:\Users\Ace\Desktop\Project\DICT Sys\dict-monitoring`:

1. `npm run lint` -> expects exit code `0`.
2. `npm run build` -> expects exit code `0` (`dist/` generated with no AWS SDK bundled).
3. `./node_modules/.bin/tsc --noEmit --target ES2022 --module NodeNext --moduleResolution NodeNext --skipLibCheck --esModuleInterop server/services/r2Storage.ts server/routes/r2Storage.ts scripts/upload-assets-to-r2.ts` -> expects exit code `0`.
4. `npx tsx scripts/upload-assets-to-r2.ts --dry-run` -> expects exit code `0` listing all 11 `public/` files mapped to `assets/...`.
5. Inspect `package.json`, `.env.example`, `src/vite-env.d.ts`, `server/services/r2Storage.ts`, `server/routes/r2Storage.ts`, `server/schema.ts`, `server/index.ts`, `api/index.ts`, `netlify.toml`, `vercel.json.bak`, and `scripts/upload-assets-to-r2.ts`.
6. **Invalidation conditions**: Any failure of `tsc` checks, missing `p12/` `403` guard, presence of `x-amz-checksum-crc32` in presigned `PUT` URLs, or `r2StorageRouter` mounted after `projectsRouter`.
