# Handoff Report — M1 Reviewer 1 (`reviewer_m1_1`)

## Verdict: `REQUEST_CHANGES`

Milestone M1 delivers solid foundational structure (`package.json`, `.env.example`, `src/vite-env.d.ts`, `server/schema.ts`, `server/index.ts`, `api/index.ts`, `netlify.toml`, `vercel.json.bak`, `scripts/upload-assets-to-r2.ts`, `S3Client` checksum config, `p12/` `403` guards, path traversal `400` guards, and `503` unconfigured handling), and TypeScript/Vite build checks pass. However, `server/services/r2Storage.ts` fails a mandatory security and contract requirement: **`createPresignedUploadUrl` only validates MIME syntax via regex instead of enforcing an allowed content-type allowlist**, allowing dangerous types such as executables (`application/x-msdownload`) and active HTML (`text/html`) to receive presigned `PUT` URLs (including public `assets/` URLs) instead of being rejected with `400`.

---

## 1. Observation

### 1.1 Environment Variables & Vite Types (`.env.example`, `src/vite-env.d.ts`, `package.json`)
- `.env.example:26-40`: Documents all 8 required/optional R2 variables: `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME`, `R2_PUBLIC_URL`, `R2_ENDPOINT`, `R2_PRESIGN_EXPIRES_SECONDS="900"`, and `VITE_R2_PUBLIC_URL`.
- `src/vite-env.d.ts:12`: Declares `readonly VITE_R2_PUBLIC_URL?: string;` on `ImportMetaEnv`.
- `package.json:21,24-25`: Includes `"r2:sync-assets": "tsx scripts/upload-assets-to-r2.ts"`, `"@aws-sdk/client-s3": "^3.1177.0"`, and `"@aws-sdk/s3-request-presigner": "^3.1177.0"`.

### 1.2 Core R2 Service (`server/services/r2Storage.ts`)
- **Missing content-type allowlist (`server/services/r2Storage.ts:40-41, 461-467`)**:
  - Lines 40-41 define only a syntax regex:
    ```ts
    const CONTENT_TYPE_REGEX =
      /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+(?:\s*;.*)?$/i;
    ```
  - Lines 461-467 only check `CONTENT_TYPE_REGEX.test(contentType)` and do not restrict MIME types to an allowlist (per-folder or global) or reject executable/script/HTML content types.
  - Observed via `npx tsx -e ...` runtime test:
    - `createPresignedUploadUrl({ filename: 'evil.exe', contentType: 'application/x-msdownload', folder: 'dtr-pdfs' })` resolved with `key: "dtr-pdfs/1795595269437-ffdeb009-evil.exe"` and `headers: {"Content-Type":"application/x-msdownload"}` instead of throwing `400`.
    - `createPresignedUploadUrl({ filename: 'xss.html', contentType: 'text/html', folder: 'assets' })` resolved with `key: "assets/xss.html"` and `publicUrl: "https://pub-test.r2.dev/assets/xss.html"` instead of throwing `400`.
- **S3Client configuration (`server/services/r2Storage.ts:259-269`)**:
  - Configured with `region: "auto"`, `endpoint: config.endpoint`, `forcePathStyle: config.customEndpoint`, `requestChecksumCalculation: "WHEN_REQUIRED"`, and `responseChecksumValidation: "WHEN_REQUIRED"`.
  - Runtime test verified `pdf.uploadUrl.includes("x-amz-checksum-crc32")` is `false`.
- **Folders, `publicUrl`, traversal, `p12/`, and `503` checks (`server/services/r2Storage.ts:169-214, 288-557`)**:
  - `validateFolder` enforces `["dtr-pdfs", "signing-workspace", "signatures", "p12", "assets"]` (default `"dtr-pdfs"`).
  - `createPresignedUploadUrl` returns `publicUrl: null` for `"dtr-pdfs"` (verified at runtime) and for `"signing-workspace"`, `"signatures"`, `"p12"` (`line 498: folder === "assets" ? ... : null`).
  - `validateObjectKey` rejects `..`, `\0`, `\`, `?`, `#`, leading `/`, `//`, `.`, whitespace padding, >1024 chars, and disallowed folder prefixes with `400` before R2 config lookup (`TRAV_UNCONFIG 400`).
  - `createPresignedDownloadUrl` (`line 517`) rejects `p12/` keys with `403` before R2 config lookup (`P12_UNCONFIG 403`).
  - Missing env vars trigger `503` (`UP_UNCONFIG 503`) and `getR2ConfigStatus()` reports `missingVars` without credential values.
- **Account ID URL construction (`server/services/r2Storage.ts:169-192, 229`)**:
  - `requireR2Config` constructs `https://${accountId}.r2.cloudflarestorage.com` when `R2_ENDPOINT` is unset without validating that `R2_ACCOUNT_ID` is hostname-safe (e.g., alphanumeric/hex/dash).

### 1.3 R2 Routes, Mounting, CSP, Schema & Asset Script
- `server/routes/r2Storage.ts:31-161`:
  - `GET /status`, `POST /presign-upload`, `POST /presign-download`, `GET /presign-download`, `GET /object`, `DELETE /object`.
  - Both `GET /object` (`line 114`) and `DELETE /object` (`line 146`) enforce `validateObjectKey` (`400`) and `key.startsWith("p12/")` (`403`) before calling `headObject` / `deleteObject`.
  - `handleR2RouteError` (`lines 22-27`) returns `err?.message` on non-`R2StorageError` `500` errors.
- `server/index.ts:27-52, 277-278` and `api/index.ts:25-50, 269-270`:
  - `r2StorageRouter` is mounted at `/api/storage` (`server/index.ts:277`) and `/storage` on `apiRouter` (`api/index.ts:269`) **before** `projectsRouter`.
  - `getR2CspOrigins()` dynamically adds `R2_PUBLIC_URL` origin alongside `https://*.r2.dev` and `https://*.r2.cloudflarestorage.com` to CSP headers; `netlify.toml:30` and `vercel.json.bak:33` include the wildcard R2 origins.
- `server/schema.ts:304-326, 533-547, 606-658, 741-759`:
  - `ensureColumnExists` and `CREATE TABLE IF NOT EXISTS` define all 13 contract columns across `dtr_generator`, `dtr_storage`, and `signing_workspace_documents` matching `PROJECT.md § Interface Contracts (3)`.
- `scripts/upload-assets-to-r2.ts`:
  - Walks `public/`, skips dotfiles, maps to `assets/<relPath>`, sets `Cache-Control` and MIME types, and supports `--dry-run` / `--skip-existing`.

### 1.4 Build, Lint, Typecheck & Script Execution (Independently Verified)
1. `npm run lint` -> Exit code `0` (`tsc --noEmit` on `src/`).
2. `./node_modules/.bin/tsc --noEmit --target ES2022 --module NodeNext --moduleResolution NodeNext --skipLibCheck --esModuleInterop server/services/r2Storage.ts server/routes/r2Storage.ts scripts/upload-assets-to-r2.ts` -> Exit code `0`.
3. `./node_modules/.bin/tsc --noEmit --target ES2022 --module NodeNext --moduleResolution NodeNext --skipLibCheck --esModuleInterop server/index.ts api/index.ts server/schema.ts` -> Exit code `1` due to pre-existing non-M1 errors in `server/services/pnpkiSigningService.ts(1269,3)` and `src/data/userStore.ts(1,26)`; zero errors in M1 files (`server/index.ts`, `api/index.ts`, `server/schema.ts`).
4. `npx tsx scripts/upload-assets-to-r2.ts --dry-run` -> Exit code `0` (`totalFiles=11, uploaded=0, skipped=0, failed=0, totalBytes=5738751`).
5. `npm run build` -> First attempt failed while running concurrently with other commands (`RangeError: [plugin vite:build-import-analysis] ... WebAssembly.Memory.grow(): Unable to grow instance memory`); re-run standalone succeeded with exit code `0` (`✓ 2982 modules transformed.`, `✓ built in 1m 39s`).

---

## 2. Logic Chain

1. `PROJECT.md § Interface Contracts (2)` and the M1 security review scope require `createPresignedUploadUrl` to enforce valid/allowed content types (rejecting executables and disallowed types with `400`), rather than accepting arbitrary MIME syntax.
2. Observation 1.2 demonstrates directly from `server/services/r2Storage.ts:40-41, 461-467` and runtime execution that `createPresignedUploadUrl` accepts `"application/x-msdownload"` (for `evil.exe` in `dtr-pdfs`) and `"text/html"` (for `xss.html` in `assets`, producing a public URL) with `200`-equivalent success.
3. Because `/api/storage/presign-upload` is publicly exposed on the backend API, allowing arbitrary MIME types enables uploading executables into document folders and serving active HTML/JS payloads from the `R2_PUBLIC_URL` origin.
4. All other M1 requirements (`.env.example`, `src/vite-env.d.ts`, `package.json`, `S3Client` checksum settings, `p12/` `403` enforcement, path traversal `400` enforcement, `503` missing-config handling, `server/schema.ts` migrations, router ordering, CSP headers, `upload-assets-to-r2.ts`, lint, and build) pass verification.
5. Therefore, M1 cannot be approved until the content-type allowlist defect in `server/services/r2Storage.ts` is fixed and re-verified.

---

## 3. Review Summary & Findings

### [Major] Finding 1: `createPresignedUploadUrl` accepts arbitrary MIME types (including executables and `text/html`)
- **What**: `createPresignedUploadUrl` only validates `contentType` against `CONTENT_TYPE_REGEX` (syntax check), not an allowlist of permitted content types.
- **Where**: `server/services/r2Storage.ts:40-41` and `server/services/r2Storage.ts:461-467` (and `putObjectBuffer` at `line 566`).
- **Why**: Disallowed and dangerous MIME types — including executables (`application/x-msdownload`, `application/x-dosexec`, `application/x-executable`, `application/x-sh`, `application/vnd.microsoft.portable-executable`) and active web content (`text/html`, `application/javascript`, `image/svg+xml` in private folders) — pass validation and receive valid presigned `PUT` URLs. For `assets`, `text/html` even receives a `publicUrl`, creating a stored XSS / malware hosting vector on the R2 public domain.
- **Suggestion**:
  - Normalize the base MIME type (`const baseMime = contentType.split(";")[0].trim().toLowerCase()`) and reject malformed or unexpected MIME parameters.
  - Enforce an explicit per-folder allowlist in `createPresignedUploadUrl` (throwing `400 R2StorageError` when not allowed):
    - `"dtr-pdfs"`, `"signing-workspace"`: `["application/pdf"]`
    - `"signatures"`: `["image/png", "image/jpeg", "image/webp"]`
    - `"p12"`: `["application/x-pkcs12", "application/pkcs12", "application/octet-stream"]`
    - `"assets"`: `["application/pdf", "image/png", "image/jpeg", "image/webp", "image/svg+xml", "image/x-icon", "image/vnd.microsoft.icon", "font/ttf", "font/woff", "font/woff2", "font/otf", "application/font-woff", "application/x-font-ttf", "application/json"]`
  - Also explicitly block dangerous executable/script/HTML MIME types (`application/x-msdownload`, `application/x-dosexec`, `application/x-executable`, `application/x-sh`, `text/html`, `application/javascript`, `text/javascript`, etc.) across all folders.

### [Minor] Finding 2: `validateObjectKey` does not reject URL-encoded traversal sequences or ASCII control characters
- **What**: `validateObjectKey` (`server/services/r2Storage.ts:406-454`) blocks literal `..`, `\`, `\0`, `?`, `#`, `//`, and leading `/`, but allows ASCII control characters (`0x01–0x1F`, `0x7F`) and URL-encoded traversal tokens (`%2e%2e`, `%2f`, `%5c`).
- **Where**: `server/services/r2Storage.ts:416-429`.
- **Why**: While S3 treats `%` literally, downstream proxies or double-decoding URL consumers could interpret encoded segments unexpectedly, and control characters have no place in R2 object keys.
- **Suggestion**: Reject control characters (`[\x00-\x1f\x7f]`) and case-insensitive `%2e%2e`, `%2f`, `%5c` in `validateObjectKey` with `400`.

### [Minor] Finding 3: `R2_ACCOUNT_ID` format is not validated when constructing default endpoint
- **What**: `requireR2Config` (`server/services/r2Storage.ts:229`) interpolates `accountId` into `https://${accountId}.r2.cloudflarestorage.com` without verifying hostname safety, and `getR2ConfigStatus` (`lines 169-192`) marks `configured: true` for any non-empty `R2_ACCOUNT_ID`.
- **Where**: `server/services/r2Storage.ts:169-192, 229`.
- **Why**: Malformed `R2_ACCOUNT_ID` values (e.g., spaces, slashes, `@`, `#`) produce invalid or misleading endpoint URLs.
- **Suggestion**: Validate `R2_ACCOUNT_ID` against `/^[a-zA-Z0-9-]+$/` (or verify `normalizeR2Url(\`https://${accountId}.r2.cloudflarestorage.com\`)`) when `R2_ENDPOINT` is unset.

---

## 4. Adversarial Challenge Report

**Overall risk assessment**: **HIGH** (due to Missing Content-Type Allowlist on an unauthenticated presign endpoint)

### [High] Challenge 1: Malware / Stored-XSS upload via unvalidated `contentType`
- **Assumption challenged**: `CONTENT_TYPE_REGEX` in `r2Storage.ts` sufficiently protects `createPresignedUploadUrl`.
- **Attack scenario**: An attacker sends `POST /api/storage/presign-upload` with `{"filename":"login.html","contentType":"text/html","folder":"assets"}` or `{"filename":"dropper.exe","contentType":"application/x-msdownload","folder":"dtr-pdfs"}`. Both succeed and yield valid signed `PUT` URLs (`publicUrl: "https://<pub>/assets/login.html"` for the HTML payload).
- **Blast radius**: Arbitrary HTML/JS hosting on `R2_PUBLIC_URL` (phishing/XSS) and arbitrary executable storage in R2 buckets.
- **Mitigation**: Enforce strict per-folder MIME allowlist in `createPresignedUploadUrl` and reject all non-allowlisted types with `400`.

### [Medium] Challenge 2: Deterministic overwrite of `assets/` via unauthenticated `presign-upload`
- **Assumption challenged**: Clients only upload unique files via `presign-upload`.
- **Attack scenario**: Unlike private folders (`buildObjectKey` lines 398-403), `folder === "assets"` (`lines 390-394`) omits the timestamp/random token (`assets/${relPath}`). Calling `POST /api/storage/presign-upload` with `folder: "assets"`, `filename: "dict-logo.png"` overwrites the production logo.
- **Blast radius**: Defacement or replacement of static public assets if `/api/storage/presign-upload` remains unauthenticated.
- **Mitigation**: Restrict `folder: "assets"` uploads in `POST /api/storage/presign-upload` (either require admin auth or restrict public presign-upload to private upload folders, leaving `assets/` syncing to `scripts/upload-assets-to-r2.ts`). Note: documented as medium/advisory since route auth across the wider app is outside M1 scope.

### [Low] Challenge 3: `sizeBytes` is validated on request metadata but not enforced in the signed S3 `PUT` URL
- **Assumption challenged**: Passing `sizeBytes` in `POST /api/storage/presign-upload` caps the actual bytes uploaded to R2.
- **Attack scenario**: Caller requests presign with `sizeBytes: 1024`, then `PUT`s a 500 MB payload directly to R2 because `PutObjectCommand` (`lines 491-495`) does not sign `ContentLength`.
- **Blast radius**: Storage quota consumption beyond `MAX_PRESIGN_UPLOAD_BYTES` (100 MB).
- **Mitigation**: Accept as documented tradeoff if browser `fetch` compatibility is preferred, or optionally bind `ContentLength` when `sizeBytes` is explicitly supplied (note: requires client `PUT` to match byte-for-byte).

---

## 5. Caveats

- **Integrity rules honored**: Did NOT read any file under `tests/` and did NOT read `.env`.
- **Live Cloudflare R2**: No real Cloudflare R2 credentials or live bucket were tested; `S3Client` behavior was verified using dummy credentials and `worker_m1_r2`'s local HTTP S3 smoke summary.
- **Remote Turso**: `server/schema.ts` migrations were verified by code inspection and TypeScript check (`server/schema.ts` has zero TS errors); live Turso execution was not re-run by this reviewer.

---

## 6. Conclusion

**Verdict: `REQUEST_CHANGES`**

Fix Finding 1 (`server/services/r2Storage.ts`: enforce strict allowed content-type allowlist in `createPresignedUploadUrl` so executables, scripts, HTML, and disallowed MIME types are rejected with `400`), and optionally address Minor Findings 2 & 3, then re-verify.

---

## 7. Verification Method

After the M1 worker updates `server/services/r2Storage.ts`:
1. Run `npm run lint` -> expect exit code `0`.
2. Run `npm run build` (standalone to avoid WASM OOM) -> expect exit code `0`.
3. Run `./node_modules/.bin/tsc --noEmit --target ES2022 --module NodeNext --moduleResolution NodeNext --skipLibCheck --esModuleInterop server/services/r2Storage.ts server/routes/r2Storage.ts scripts/upload-assets-to-r2.ts` -> expect exit code `0`.
4. Run a runtime check verifying:
   - `createPresignedUploadUrl({ filename: "evil.exe", contentType: "application/x-msdownload", folder: "dtr-pdfs" })` throws `R2StorageError` with `statusCode === 400`.
   - `createPresignedUploadUrl({ filename: "xss.html", contentType: "text/html", folder: "assets" })` throws `R2StorageError` with `statusCode === 400`.
   - `createPresignedUploadUrl({ filename: "doc.pdf", contentType: "application/pdf", folder: "dtr-pdfs" })` succeeds with `publicUrl === null` and no `x-amz-checksum-crc32`.
   - `createPresignedDownloadUrl({ key: "p12/test.p12" })` throws `403`, path traversal throws `400`, missing env throws `503`.
5. **Invalidation conditions**: Any executable/HTML content type returning `200` from `createPresignedUploadUrl`, or any regression in `lint` / `build` / `tsc`.
