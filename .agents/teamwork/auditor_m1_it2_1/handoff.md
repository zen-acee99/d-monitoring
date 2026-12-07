# Forensic Audit Report & Handoff — Milestone M1 Iteration 2 (`auditor_m1_it2_1`)

**Work Product**: Milestone M1 Iteration 2 (`server/services/r2Storage.ts`, `server/routes/r2Storage.ts`, `server/schema.ts`, `server/index.ts`, `api/index.ts`, `scripts/upload-assets-to-r2.ts`, `.env.example`, `src/vite-env.d.ts`, `package.json`, `netlify.toml`, `vercel.json.bak`)  
**Profile**: General Project (2-Phase Investigation, `demo` mode)  
**Verdict**: **CLEAN**

---

## 1. Observation

### 1.1 Phase Results Summary
- **Check 1 — No Fake/Stub/Facade Storage**: **PASS**
- **Check 2 — No Hardcoded Credentials / Bypass**: **PASS**
- **Check 3 — No Secret Leakage**: **PASS**
- **Check 4 — Authentic Verification Claims**: **PASS**
- **Check 5 — Write Ownership & No Pre-Populated Artifacts**: **PASS**

### 1.2 Direct Source Observations
1. **`server/services/r2Storage.ts`**:
   - Imports `S3Client, PutObjectCommand, GetObjectCommand, HeadObjectCommand, DeleteObjectCommand` from `@aws-sdk/client-s3` (`lines 2-8`) and `getSignedUrl` from `@aws-sdk/s3-request-presigner` (`line 9`).
   - `getR2Client()` (`lines 372-400`) instantiates `new S3Client({ region: "auto", endpoint: config.endpoint, forcePathStyle, ... })` with `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY`.
   - `validateContentType()` (`lines 107-149`) enforces `R2_BLOCKED_CONTENT_TYPES` (`lines 46-71`), `R2_ALLOWED_CONTENT_TYPES_BY_FOLDER` (`lines 73-101`), CRLF/NUL/syntax rejection, and SVG blocking (`image/svg+xml` allowed only when `folder === "assets" && options.allowSvgInAssets === true`).
   - `createPresignedUploadUrl()` (`lines 598-645`) calls `validateContentType(folder, input.contentType)` (without `allowSvgInAssets`), enforces `Number.isInteger(input.sizeBytes)` (`lines 604-616`), sets `publicUrl = folder === "assets" ? ... : null` (`line 633`), and presigns `PutObjectCommand`.
   - `putObjectBuffer()` (`lines 694-724`) validates key via `validateObjectKey`, derives `folder`, enforces `validateContentType(folder, input.contentType, { allowSvgInAssets: input.allowSvgInAssets })`, and executes `client.send(new PutObjectCommand(...))`.
   - `buildObjectKey()` (`lines 476-545`) checks `ASCII_CONTROL_CHAR_REGEX` before `.trim()`, calls `validateSafeInputString()` (blocking control chars, `%2e%2e`, `.%2e`, `%2e.`, `%2f`, `%5c`, `\`, `?`, `#`, `..`), and rejects leading/trailing `/` (`lines 496-501`).
   - `validateObjectKey()` (`lines 547-596`) enforces length <= 1024, no whitespace padding, control chars / encoded traversal checks, allowed folder prefix, and non-empty/non-relative segments.
   - `getR2ConfigStatus()` (`lines 278-308`) & `requireR2Config()` (`lines 314-367`) require all 5 `REQUIRED_R2_ENV_VARS` (`R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME`, `R2_PUBLIC_URL`), validate `R2_PUBLIC_URL` and optional `R2_ENDPOINT` via `normalizeR2Url`, and validate `R2_ACCOUNT_ID` against `R2_ACCOUNT_ID_REGEX` (`/^[a-zA-Z0-9-]+$/`) when `R2_ENDPOINT` is unset, throwing `503 R2StorageError`.
   - `createPresignedDownloadUrl()` (`lines 647-692`) and `server/routes/r2Storage.ts` (`lines 114-119`, `146-151`) reject `p12/` keys with HTTP `403`.
   - `getPublicAssetUrl()` (`lines 826-850`) rejects control chars, encoded traversal, `..`, `\`, and all `R2_PRIVATE_FOLDERS` (`dtr-pdfs`, `signing-workspace`, `signatures`, `p12`), returning `null`.
2. **`server/schema.ts`**:
   - `ensureIndexExists()` (`lines 328-334`) executes each `CREATE INDEX IF NOT EXISTS` independently; used for `dtr_generator` (`lines 551-553`), `dtr_storage` (`lines 659-662`), and `signing_workspace_documents` (`lines 757-761`).
3. **`server/index.ts` & `api/index.ts`**:
   - Both mount `r2StorageRouter` at `/api/storage` (`server/index.ts:277`, `api/index.ts:269`) and include `${r2CspOrigins}` (`https://*.r2.dev`, `https://*.r2.cloudflarestorage.com`, and `R2_PUBLIC_URL` origin) in `frame-src`, `object-src`, and `child-src` (`server/index.ts:51`, `api/index.ts:49`).

### 1.3 Forensic Search & Write-Ownership Observations
1. **Hardcoded credential / URL grep**:
   - `grep_search` for `(r2\.dev|pub-[a-z0-9]+|r2\.cloudflarestorage\.com|R2_SECRET_ACCESS_KEY|R2_ACCESS_KEY_ID)` across `server/`, `src/`, `scripts/`, `api/`:
     - `src/` and `scripts/`: `0` matches (`@aws-sdk` also `0` matches in `src/`).
     - `server/` and `api/`: only CSP wildcards (`https://*.r2.dev`, `https://*.r2.cloudflarestorage.com`), env var names in `server/services/r2Storage.ts`, and template `https://${accountId}.r2.cloudflarestorage.com`.
   - `grep_search` for `(R2_BUCKET_NAME|R2_ACCOUNT_ID|AKIA|ASIA|[0-9a-f]{32}\.r2\.cloudflarestorage\.com)` across `server/`: only env var lookups and regex checks in `server/services/r2Storage.ts`.
2. **Compiled bundle secret scan (`dist/assets/`)**:
   - `grep_search` for `(R2_ACCESS_KEY_ID|R2_SECRET_ACCESS_KEY|@aws-sdk|r2\.cloudflarestorage\.com|pub-[a-z0-9]+|r2\.dev)` in `dist/assets/`: `0` matches.
3. **Pre-populated artifact scan**:
   - `find_by_name` for `*{result,output,attestation}*` and `*.log` (excluding `node_modules/**`, `.agents/**`, `tests/**`): `0` matches.
4. **Write-ownership verification**:
   - `grep_search` for R2 symbols across `server/routes/` (excluding `r2Storage.ts`), `server/services/pnpkiSigningService.ts`, and `src/` (excluding `src/vite-env.d.ts`): `0` matches.
   - File `LastWriteTimeUtc` check:
     - M2 files (`server/routes/dtrStorage.ts`: `11/11/2026`, `server/routes/signingWorkspace.ts`: `11/15/2026`, `server/routes/dtrGenerator.ts`: `11/14/2026`, `server/services/pnpkiSigningService.ts`: `11/18/2026`) — untouched during M1 (`11/25/2026`–`11/26/2026`).
     - M3 files (`src/**` excluding `src/vite-env.d.ts`): most recent `LastWriteTimeUtc` is `11/18/2026` (`src/utils/reneJaneAutoSign.ts`) — untouched during M1.

### 1.4 Independent Command & Smoke Test Evidence
1. `npm run lint` -> **Exit code `0`**:
   ```
   > react-example@0.0.0 lint
   > node --max-old-space-size=4096 ./node_modules/typescript/bin/tsc --noEmit
   ```
2. `.\node_modules\.bin\tsc --noEmit --target ES2022 --module NodeNext --moduleResolution NodeNext --skipLibCheck --esModuleInterop server/services/r2Storage.ts server/routes/r2Storage.ts scripts/upload-assets-to-r2.ts` -> **Exit code `0`**.
3. `npm run build` -> **Exit code `0`** (`vite v6.4.3`, `2982 modules transformed`, `built in 45.31s`). *(Note: an earlier run hit a transient Windows `EPERM` during `emptyDir(dist/fonts)`; clean standalone re-run succeeded with exit code `0`.)*
4. `npx tsx scripts/upload-assets-to-r2.ts --dry-run` -> **Exit code `0`**:
   ```
   [R2 Asset Sync] Summary: totalFiles=11, uploaded=0, skipped=0, failed=0, totalBytes=5738751
   ```
5. **Independent `%TEMP%` smoke test** (temp `file:` SQLite DB + ephemeral local HTTP S3 server, cleaned up in `finally` block) -> **Exit code `0`**:
   - Output: `AUDITOR_SMOKE_ALL_PASSED`
   - Verified:
     - Missing R2 config -> `/api/storage/status` returns `200` with `configured: false` and all 5 `missingVars`; `POST /api/storage/presign-upload` returns `503`.
     - Invalid `R2_ACCOUNT_ID="bad/acct"` with `R2_ENDPOINT=""` -> `configured: false, missingVars: []` and `503` on presign-upload without secret leakage.
     - Valid config -> `/api/storage/status` returns `200`, `configured: true`, `provider: "cloudflare-r2"`, `bucket`, `publicUrlConfigured: true`, zero secret values leaked.
     - MIME blocklist/allowlist across all 5 folders (`text/html`, `application/javascript`, `application/x-msdownload`, `application/xml`, `image/svg+xml`, cross-folder types, malformed `; evil`, CRLF -> `400`).
     - Control chars, `../`, `%2e%2e`, leading/trailing `/`, float `sizeBytes: 1.5`, `sizeBytes: 0` -> `400`.
     - Private folders (`dtr-pdfs`, `signing-workspace`, `signatures`, `p12`) return `publicUrl: null`; `buildObjectKey("assets", "fonts/Roboto-Regular.ttf")` returns `"assets/fonts/Roboto-Regular.ttf"`.
     - Real SigV4 presigned `PUT` -> `HEAD` (`/api/storage/object`) -> presigned `GET` (byte-for-byte match) -> `DELETE` -> `404` verified against ephemeral S3 server (`AWS4-HMAC-SHA256` verified on all 4 HTTP methods).
     - `p12/` returns `403` on `GET /api/storage/presign-download?key=p12%2Fcert.p12`, `GET /api/storage/object?key=p12%2Fcert.p12`, and `DELETE /api/storage/object?key=p12%2Fcert.p12`; `getPublicAssetUrl("p12/cert.p12")` returns `null`.
     - `putObjectBuffer` rejects `image/svg+xml` without `allowSvgInAssets: true` (`400`), rejects `signatures/` even with `allowSvgInAssets: true` (`400`), and allows `assets/icon.svg` when `allowSvgInAssets: true`.
     - `initDatabase()` runs idempotently twice on stripped legacy tables (`dtr_generator` missing `user_Id`, `dtr_storage` missing `status`, `signing_workspace_documents` missing `status`/`uploaded_at`/`target_personnel`) and creates all 13 R2 columns and all 7 expected indexes.
6. **Live `server/index.ts` CSP & status check** (ephemeral port `39873`, temp `file:` SQLite DB, `R2_PUBLIC_URL=http://127.0.0.1:9000`, cleaned up in `finally` block) -> **Exit code `0`**:
   - `LIVE_CSP_OK` confirmed `frame-src`, `object-src`, and `child-src` include `https://*.r2.dev`, `https://*.r2.cloudflarestorage.com`, and `http://127.0.0.1:9000`.
   - `LIVE_STATUS_OK` confirmed `{"success":true,"configured":false,"provider":"cloudflare-r2","bucket":null,"publicUrlConfigured":true,"missingVars":["R2_ACCOUNT_ID","R2_ACCESS_KEY_ID","R2_SECRET_ACCESS_KEY","R2_BUCKET_NAME"]}`.

---

## 2. Logic Chain

1. Under `demo` integrity mode (`ORIGINAL_REQUEST.md:8-9`), third-party SDK usage (`@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`) is standard infrastructure for S3-compatible R2 storage, while fake/stub/facade implementations, hardcoded credentials, secret leakage, unauthenticated/bypassable validation, fabricated verification claims, or cross-milestone write-ownership violations are prohibited.
2. Source inspection (`1.2`) and ephemeral S3 + SQLite execution (`1.4`) prove `server/services/r2Storage.ts` and `server/routes/r2Storage.ts` genuinely sign and execute S3v4 operations, enforce strict MIME/key/size/account validation, fail closed with `503` on missing/invalid config, and block `p12/` client access with `403`.
3. Static greps across source and `dist/assets/*.js` (`1.3`) confirm zero hardcoded R2 credentials/URLs, zero secret leakage to frontend bundles or API responses, zero pre-populated result/log artifacts, and strict M1 write ownership (M2 and M3 files untouched).
4. Independent execution of `npm run lint`, NodeNext `tsc --noEmit`, `npm run build`, `upload-assets-to-r2.ts --dry-run`, and live CSP verification (`1.4`) matches all claims in `worker_m1_it2_v2/handoff.md`.
5. Therefore, every item on the Forensic Integrity Checklist passes and the verdict is **CLEAN**.

---

## 3. Caveats

- Per `demo` mode constraints, no files under `tests/` and no `.env` contents were read, printed, or modified.
- Live Cloudflare R2 network endpoints were not called (no live credentials read from `.env`); S3 protocol behavior and SigV4 presigning/headers were verified empirically against an ephemeral local HTTP S3 server in `%TEMP%`.
- `npm run build` experienced one transient Windows `EPERM` on `emptyDir(dist/fonts)` on first attempt while running concurrently with other commands; a clean standalone `npm run build` exited `0` (`built in 45.31s`).

---

## 4. Conclusion

**Verdict: CLEAN.** Milestone M1 Iteration 2 passes all five Forensic Integrity Checklist checks (`No Fake/Stub/Facade Storage`, `No Hardcoded Credentials / Bypass`, `No Secret Leakage`, `Authentic Verification Claims`, `Write Ownership & No Pre-Populated Artifacts`) and is approved to proceed.

---

## 5. Verification Method

To independently reproduce:
1. Run `npm run lint` (expect exit `0`).
2. Run `.\node_modules\.bin\tsc --noEmit --target ES2022 --module NodeNext --moduleResolution NodeNext --skipLibCheck --esModuleInterop server/services/r2Storage.ts server/routes/r2Storage.ts scripts/upload-assets-to-r2.ts` (expect exit `0`).
3. Run `npm run build` (expect exit `0`) and scan `dist/assets/` for `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, and `@aws-sdk` (expect `0` matches).
4. Run `npx tsx scripts/upload-assets-to-r2.ts --dry-run` (expect exit `0`, `11` files, `5738751` bytes).
5. **Invalidation conditions**: Any non-zero exit from lint/tsc/build/dry-run; any match for R2 secrets or `@aws-sdk` in `dist/assets/*.js`; any `200` on blocked MIME types, path traversal, `p12/` presign-download/object/delete, or invalid `R2_ACCOUNT_ID`; or any modification to M2 (`server/routes/dtrStorage.ts`, `server/routes/signingWorkspace.ts`, `server/routes/dtrGenerator.ts`, `server/services/pnpkiSigningService.ts`) or M3 (`src/**` excluding `src/vite-env.d.ts`) files.
