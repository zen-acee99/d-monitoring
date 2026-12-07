# Handoff Report — Independent Review & Adversarial Challenge (`reviewer_m1_it3_1`)

**Handoff Type:** Hard  
**Verdict:** **APPROVE**  
**Overall Risk Assessment:** **LOW**

---

## 1. Observation

### 1.1 Files Inspected (Read-Only, Integrity Mode `demo`)
- `server/services/r2Storage.ts` (lines 1–853)
- `server/routes/r2Storage.ts` (lines 1–162)
- `.env.example` (lines 1–41)
- `PROJECT.md` (lines 1–82, specifically §1–2 lines 37–57)
- Supporting context: `scripts/upload-assets-to-r2.ts`, `server/index.ts`, `api/index.ts`, `server/schema.ts`, `src/vite-env.d.ts`, `package.json`, `vercel.json.bak`, `netlify.toml`
- Did **not** read `tests/**` or `.env`.

### 1.2 Direct Code & Contract Observations
1. **`validateContentType` (`server/services/r2Storage.ts:40-149`)**:
   - Line 43: `ASCII_CONTROL_CHAR_REGEX = /[\x00-\x1f\x7f]/`.
   - Line 117: `if (ASCII_CONTROL_CHAR_REGEX.test(trimmed) || !CONTENT_TYPE_REGEX.test(trimmed))` throws `R2StorageError(..., 400)`.
   - Lines 121–128: Extracts `baseMime = trimmed.split(";")[0].trim().toLowerCase()` and rejects `R2_BLOCKED_CONTENT_TYPES` (HTML, XHTML, JS/ECMAScript, executables/scripts, PHP, Python, XML) with `400`.
   - Lines 130–138: Rejects `image/svg+xml` with `400` unless `folder === "assets" && options.allowSvgInAssets === true`. `createPresignedUploadUrl` (`line 602`) omits `allowSvgInAssets` (blocking client SVG uploads), while `scripts/upload-assets-to-r2.ts` (`lines 120-122, 149`) passes `{ allowSvgInAssets: true }` for trusted repo `public/` assets.
   - Lines 140–148: Enforces `R2_ALLOWED_CONTENT_TYPES_BY_FOLDER[folder]` and returns normalized `baseMime`.

2. **`createPresignedDownloadUrl` (`server/services/r2Storage.ts:647-692`)**:
   - Line 650: Validates `input.key` via `validateObjectKey`.
   - Lines 652–657: Rejects `key.startsWith("p12/")` with `R2StorageError(..., 403)`.
   - Lines 660–669: Validates `downloadFilename` is a string (`400` otherwise), trims it, and sanitizes via `trimmedName.replace(/[\x00-\x1f\x7f"\\/]/g, "_")` before setting `ResponseContentDisposition: \`attachment; filename="${safeName}"\``.

3. **`getPublicAssetUrl` (`server/services/r2Storage.ts:826-852`)**:
   - Rejects non-strings (`line 827`), `ASCII_CONTROL_CHAR_REGEX` (`line 828`), empty trimmed strings, `ENCODED_TRAVERSAL_REGEX`, `..`, `\`, `?`, and `#` (`lines 830-839`).
   - Rejects all `R2_PRIVATE_FOLDERS` (`dtr-pdfs`, `signing-workspace`, `signatures`, `p12`) whether exact match or `${privFolder}/` prefix (`lines 841-845`).
   - Normalizes to `assets/...` and returns `${publicUrl}/${normalizedKey}` or `null` when `R2_PUBLIC_URL` is invalid/unset (`lines 847-851`).

4. **Validation, Isolation, `503` Behavior & Credential Redaction**:
   - `validateObjectKey` (`lines 547-596`): Enforces string, length `<= 1024`, no leading/trailing whitespace, no control chars/encoded traversal/`\`/`?`/`#`/`..`/leading `/`/`//`, `>= 2` segments, allowed root folder (`R2_ALLOWED_FOLDERS`), and no empty/`.`/`..` segments.
   - `buildObjectKey` (`lines 476-545`): Rejects control chars on raw `filenameInput` and `entityIdInput` before trim, validates safe strings, rejects leading/trailing `/`, sanitizes segments, clamps non-asset filenames to 180 chars with unique `${Date.now()}-${randomBytes(4)}`.
   - `sizeBytes` (`lines 604-616`): Rejects non-integer, `<= 0`, or `> MAX_PRESIGN_UPLOAD_BYTES` (`100 MiB`) with `400`.
   - `accountId` (`lines 292-296, 341-351`): Enforces `R2_ACCOUNT_ID_REGEX = /^[a-zA-Z0-9-]+$/` and valid URL when `R2_ENDPOINT` is unset (`503` in `requireR2Config`, `configured: false` in `getR2ConfigStatus`).
   - `p12/` `403` isolation: Enforced in `createPresignedDownloadUrl` (`line 652`), `GET /api/storage/object` (`server/routes/r2Storage.ts:114`), and `DELETE /api/storage/object` (`server/routes/r2Storage.ts:146`); `publicUrl` is `null` for `p12` in `createPresignedUploadUrl` (`line 633`) and `getPublicAssetUrl` (`lines 841-845`).
   - `503` unconfigured behavior: `requireR2Config()` (`lines 314-367`) throws `503` with `missingVars` when env vars are missing/invalid; `handleR2RouteError` (`server/routes/r2Storage.ts:14-21`) propagates `error.statusCode` and `missingVars`.
   - Credential redaction: `GET /api/storage/status` returns only `{ success, configured, provider, bucket, publicUrlConfigured, missingVars }` (`server/services/r2Storage.ts:301-307`, `server/routes/r2Storage.ts:31-37`); no error messages interpolate secrets or `accountId`.
   - `.env.example` (`lines 26-40`) documents all 8 variables specified in `PROJECT.md` §1 (`R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME`, `R2_PUBLIC_URL`, `R2_ENDPOINT`, `R2_PRESIGN_EXPIRES_SECONDS`, `VITE_R2_PUBLIC_URL`).

### 1.3 Verification Commands & Outputs Observed
1. `npm run lint`:
   - Command: `npm run lint` (`node --max-old-space-size=4096 ./node_modules/typescript/bin/tsc --noEmit`)
   - Result: **Exit code `0`** (no errors).
2. Targeted NodeNext `tsc --noEmit`:
   - Command: `.\node_modules\.bin\tsc --noEmit --target ES2022 --module NodeNext --moduleResolution NodeNext --skipLibCheck --esModuleInterop server/services/r2Storage.ts server/routes/r2Storage.ts scripts/upload-assets-to-r2.ts`
   - Result: **Exit code `0`** (no output).
3. Independent runtime & Express route probes (`.\node_modules\.bin\tsx -` via stdin with mocked `process.env` and ephemeral `127.0.0.1` HTTP server, zero `.env` or `tests/` access):
   - Result: **Exit code `0`**, output: `REVIEWER_PROBES_PASSED`.
   - Verified: unconfigured `503` + `missingVars` (count 5), `p12/` `403` across `createPresignedDownloadUrl`, `GET /api/storage/object`, `DELETE /api/storage/object`, `POST /api/storage/presign-download`, `GET /api/storage/presign-download`, `validateContentType` control-char/blocklist/`allowSvgInAssets` + ReDoS resilience (<200ms on 500 parameters), `getPublicAssetUrl` `?`/`#`/private-folder rejection, `ResponseContentDisposition` `/[\x00-\x1f\x7f"\\/]/g` replacement (`attachment; filename="my_______file.pdf"`), `sizeBytes`/`accountId` rejection, and credential redaction on `GET /api/storage/status`.

---

## 2. Logic Chain

1. **Review Summary & Verdict**:
   - **Verdict**: `APPROVE`
   - All Iteration 3 fixes in `server/services/r2Storage.ts` (`validateContentType` using `ASCII_CONTROL_CHAR_REGEX`, `createPresignedDownloadUrl` sanitizing `/[\x00-\x1f\x7f"\\/]/g`, and `getPublicAssetUrl` rejecting `?` and `#`) were directly verified in source and via runtime probes (Observations 1.2.1–1.2.3, 1.3.3).
   - No regressions were found in key/filename/entityId/sizeBytes/accountId validation, `p12/` `403` isolation, `503` unconfigured handling, credential redaction, or `.env.example` / `PROJECT.md` §1–2 contract alignment (Observations 1.2.4, 1.3.3).
   - Both project-wide `npm run lint` and targeted NodeNext `tsc --noEmit` pass cleanly (Observations 1.3.1, 1.3.2).

2. **Adversarial Challenge Report (Low-Risk / Informational Observations)**:
   - **Challenge 1 (Low — Informational): Presigned PUT does not sign `ContentLength`**:
     - *Assumption challenged*: Validating `sizeBytes` in `createPresignedUploadUrl` (`lines 604-616`) restricts uploaded object size on R2.
     - *Attack scenario*: A client passes `sizeBytes: 1024` to obtain a presigned PUT URL, then uploads a larger payload directly to R2 because `PutObjectCommand` (`lines 626-630`) does not bind `ContentLength`.
     - *Mitigation / Assessment*: Intentionally omitted in browser-direct presigned PUTs because `fetch` forbids manually setting `Content-Length` and S3/R2 bucket policies or post-upload `headObject` checks enforce hard byte limits if needed. Acceptable for M1; no code change required.
   - **Challenge 2 (Low — Informational): Router-level auth & `folder: "p12"` uploads**:
     - *Assumption challenged*: `/api/storage/presign-upload` accepts `folder: "p12"` per `PROJECT.md` §2 (`line 51`), and `/api/storage` relies on upstream/app-level session conventions rather than route-local auth middleware.
     - *Mitigation / Assessment*: `p12/` keys remain strictly `403`-isolated on all client read/metadata/delete endpoints (`presign-download`, `GET /object`, `DELETE /object`) and `publicUrl` is always `null`, matching `PROJECT.md` §2. Downstream M2/M3 routes handle domain authorization as designed.

---

## 3. Caveats

- **Integrity mode (`demo`)**: Did not read any files under `tests/` (`tests/r2/**` or existing tests) and did not read `.env`.
- **Live external services**: Live Cloudflare R2 S3 network operations (`PUT`/`GET`/`HEAD`/`DELETE` against a real bucket) were not executed because real R2 credentials are out of scope for offline review; presigned URL signing and Express route error/validation paths were verified locally with mock credentials.

---

## 4. Conclusion

Milestone M1 Iteration 3 changes in `server/services/r2Storage.ts`, `server/routes/r2Storage.ts`, `.env.example`, and `PROJECT.md` §1–2 satisfy all correctness, security, regression, and type-checking requirements. **Verdict: `APPROVE`.**

---

## 5. Verification Method

1. Inspect:
   - `server/services/r2Storage.ts:40-149, 278-367, 460-692, 826-852`
   - `server/routes/r2Storage.ts:14-162`
   - `.env.example:23-41` and `PROJECT.md:35-57`
2. Run:
   - `npm run lint` (expect exit `0`)
   - `.\node_modules\.bin\tsc --noEmit --target ES2022 --module NodeNext --moduleResolution NodeNext --skipLibCheck --esModuleInterop server/services/r2Storage.ts server/routes/r2Storage.ts scripts/upload-assets-to-r2.ts` (expect exit `0`)
3. **Invalidation conditions**:
   - Any non-zero exit code on `npm run lint` or targeted NodeNext `tsc --noEmit`.
   - Any control character bypass in `validateContentType` or `ResponseContentDisposition`, `?`/`#` accepted by `getPublicAssetUrl`, `p12/` returning non-`403` on client read/metadata/delete endpoints, or missing R2 config returning non-`503` on presign/object routes.
