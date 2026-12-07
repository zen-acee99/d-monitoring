# Handoff Report — M1 Iteration 2 Review (`reviewer_m1_it2_1`)

**Verdict:** `APPROVE`  
**Overall Risk Assessment:** `LOW`  
**Handoff Type:** Hard Handoff  
**Integrity Assessment:** Clean (no hardcoded test results, no facade/dummy implementations, no `tests/` or `.env` inspection).

---

## 1. Observation

### 1.1 Code & Contract Inspection
- **`server/services/r2Storage.ts`**:
  - `validateContentType` (`lines 107-149`): Validates `rawContentType` against `CONTENT_TYPE_REGEX` and `/[\r\n\0]/`, extracts normalized `baseMime = trimmed.split(";")[0].trim().toLowerCase()`, explicitly rejects `R2_BLOCKED_CONTENT_TYPES` (`lines 46-71`, covering `text/html`, `application/xhtml+xml`, JS/ECMAScript, executables/scripts, PHP, Python, `application/xml`, `text/xml`), blocks `image/svg+xml` unless `folder === "assets" && options.allowSvgInAssets === true`, and checks `R2_ALLOWED_CONTENT_TYPES_BY_FOLDER` (`lines 73-101`).
  - `createPresignedUploadUrl` (`lines 598-645`): Calls `validateContentType(folder, input.contentType)` (`line 602`, no `allowSvgInAssets` option), validates `sizeBytes` as a positive integer `<= MAX_PRESIGN_UPLOAD_BYTES` (`lines 604-616`), builds key via `buildObjectKey` (`line 618`), signs `PutObjectCommand` with normalized `ContentType: contentType`, sets `publicUrl` to `${config.publicUrl}/${key}` only for `"assets"` and `null` otherwise (`line 633`), and returns `headers: { "Content-Type": contentType }`.
  - `putObjectBuffer` (`lines 694-724`): Validates `input.key` (`line 697`), derives `folder = key.split("/")[0] as R2Folder` (`line 698`), enforces `validateContentType(folder, input.contentType, { allowSvgInAssets: input.allowSvgInAssets })` (`lines 702-704`), and returns `publicUrl: null` for all non-`assets/` keys (`line 722`).
  - `scripts/upload-assets-to-r2.ts` (`line 142`): Passes `allowSvgInAssets: true` exclusively when syncing `public/` files under `assets/`. All 11 files currently under `public/` (`.pdf`, `.png`, `.ttf`) map to allowed `assets` MIME types.
  - `validateSafeInputString`, `buildObjectKey`, `validateObjectKey`, `getPublicAssetUrl`:
    - `ASCII_CONTROL_CHAR_REGEX` (`/[\x00-\x1f\x7f]/`) and `ENCODED_TRAVERSAL_REGEX` (`/(%2e%2e|\.%2e|%2e\.|%2f|%5c)/i`) are enforced in `validateSafeInputString` (`lines 460-474`), `validateObjectKey` (`lines 558-559`), and `getPublicAssetUrl` (`lines 828-837`).
    - `buildObjectKey` checks `ASCII_CONTROL_CHAR_REGEX` on `filenameInput` (`line 486`) and `entityIdInput` (`line 508`) **before** `.trim()`, and rejects leading/trailing `/` on `rawFilename` (`lines 496-501`) with `400`.
    - `getPublicAssetUrl` rejects private folders (`R2_PRIVATE_FOLDERS`, `lines 839-843`), control chars, encoded traversal, `..`, and `\\` returning `null`.
  - `getR2ConfigStatus` (`lines 278-308`) & `requireR2Config` (`lines 314-367`): When `R2_ENDPOINT` is unset, validates `R2_ACCOUNT_ID` against `R2_ACCOUNT_ID_REGEX` (`/^[a-zA-Z0-9-]+$/`) and `normalizeR2Url(\`https://${accountId}.r2.cloudflarestorage.com\`)`. Invalid `R2_ACCOUNT_ID` returns `configured: false, missingVars: []` in `getR2ConfigStatus` and throws `503 R2StorageError` in `requireR2Config`. Neither function exposes `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, or raw env values.
  - `createPresignedDownloadUrl` (`lines 652-657`) and `server/routes/r2Storage.ts` (`GET /object` `lines 114-119`, `DELETE /object` `lines 146-151`): Reject `p12/` keys with HTTP `403`.
- **`server/schema.ts`**:
  - Added `ensureIndexExists(sql)` (`lines 328-334`) and replaced grouped `try/catch` index blocks with per-index `ensureIndexExists(...)` calls for `dtr_generator` (`lines 551-553`), `dtr_storage` (`lines 659-662`), and `signing_workspace_documents` (`lines 757-761`).
- **`server/index.ts` & `api/index.ts` & `.env.example`**:
  - `server/index.ts:27-53, 277` and `api/index.ts:25-51, 269` mount `r2StorageRouter` at `/api/storage` and include `getR2CspOrigins()` (`https://*.r2.dev`, `https://*.r2.cloudflarestorage.com`, and `R2_PUBLIC_URL` origin) in `frame-src`, `object-src`, and `child-src`.
  - `.env.example:23-41` documents all required and optional R2 environment variables per `PROJECT.md` §1.

### 1.2 Independent Build, Typecheck & Runtime Verification Results
1. `npm run lint` -> **Exit code `0`** (0 errors).
2. `./node_modules/.bin/tsc --noEmit --target ES2022 --module NodeNext --moduleResolution NodeNext --skipLibCheck --esModuleInterop server/services/r2Storage.ts server/routes/r2Storage.ts scripts/upload-assets-to-r2.ts` -> **Exit code `0`**.
3. `npm run build` -> **Exit code `0`** (`vite v6.4.3`, `2982 modules transformed`).
4. Independent Express + service runtime test (temporary `%TEMP%` script with isolated fake R2 env vars, deleted via `finally`):
   - `POST /api/storage/presign-upload` returned `400` for `application/x-msdownload`, `text/html`, `text/html; charset=utf-8`, `application/javascript`, `text/javascript`, `application/xml`, `text/xml`, `image/svg+xml` (both `assets` and `signatures`), `application/x-sh`, cross-folder `image/png` in `signing-workspace`, and CRLF-injected `application/pdf\r\nX-Test: 1`.
   - `POST /api/storage/presign-upload` returned `200` with normalized `headers["Content-Type"]` and expected `publicUrl` (`null` for `dtr-pdfs`, `signing-workspace`, `signatures`, `p12`; `${R2_PUBLIC_URL}/assets/...` for `assets`) across `.pdf`, `.docx`, `.doc`, `.png`, `.jpeg`, `.webp`, `.p12`, `.ttf`, `.json`.
   - `putObjectBuffer` rejected `image/svg+xml` by default (`400`), rejected `image/svg+xml` in `signatures/` even with `allowSvgInAssets: true` (`400`), and `validateContentType("assets", "image/svg+xml", { allowSvgInAssets: true })` returned `"image/svg+xml"`.
   - `POST /api/storage/presign-upload` returned `400` for `/etc/passwd`, `dir/`, `a\nb.pdf`, `a\0b.pdf`, `%2e%2e/x.pdf`, `a%2fb.pdf`, `a%5cb.pdf`, and `sizeBytes: 1.5`.
   - `GET /presign-download?key=p12%2Fcert.p12`, `POST /presign-download` `{ key: "p12/cert.p12" }`, `GET /object?key=p12%2Fcert.p12`, and `DELETE /object?key=p12%2Fcert.p12` all returned `403`.
   - `buildObjectKey("assets", "fonts/Roboto-Regular.ttf")` returned `"assets/fonts/Roboto-Regular.ttf"`; `getPublicAssetUrl` returned `null` for `p12/cert.p12`, `%2e%2e/foo.png`, `a\nb.png` and returned `https://pub-test.r2.dev/assets/fonts/Roboto-Regular.ttf` for `fonts/Roboto-Regular.ttf`.
   - Setting `R2_ACCOUNT_ID="bad/acct"` with `R2_ENDPOINT` unset produced `200 { configured: false, missingVars: [] }` on `/status` and `503` on `/presign-upload`, with zero credential values leaked in JSON payloads.
   - Output: `INDEPENDENT_VERIFICATION_OK` (exit code `0`).

---

## 2. Logic Chain

1. The Iteration 1 blocker (`GATE_STATUS.md`) was that `createPresignedUploadUrl` only performed syntax validation on `contentType` instead of folder-scoped allowlist/blocklist enforcement. Because `createPresignedUploadUrl` now calls `validateContentType(folder, input.contentType)` (`server/services/r2Storage.ts:602`) and `putObjectBuffer` calls `validateContentType(folder, input.contentType, { allowSvgInAssets: input.allowSvgInAssets })` (`lines 702-704`), untrusted client presign requests cannot obtain upload signatures for executables, HTML, JS, XML, `image/svg+xml`, or cross-folder MIME types, while `scripts/upload-assets-to-r2.ts` can still sync `assets/` cleanly.
2. All Iteration 1 secondary hardening notes (`validateObjectKey` & `validateSafeInputString` control chars / encoded traversal, `buildObjectKey` pre-trim control-char checks and leading/trailing `/` rejection, integer `sizeBytes` check, `R2_ACCOUNT_ID` validation when `R2_ENDPOINT` is unset, `getPublicAssetUrl` traversal/control-char guards, and `server/schema.ts` per-index `ensureIndexExists`) are implemented in the exact code paths inspected and confirmed via independent execution.
3. All `PROJECT.md` Interface Contracts §1–2 requirements (`status`, `presign-upload`, `presign-download`, `object` head/delete, `p12/` `403` isolation, `503` on missing/invalid config, `400` on invalid inputs, credential redaction) hold both statically and at runtime.

---

## 3. Quality Review & Adversarial Challenge Summary

### Review Summary
- **Verdict:** `APPROVE`
- **Verified Claims:**
  - `npm run lint` exit 0 -> **pass**
  - Targeted NodeNext `tsc --noEmit` on `r2Storage.ts` (service + route) and `upload-assets-to-r2.ts` exit 0 -> **pass**
  - `npm run build` exit 0 -> **pass**
  - `validateContentType` / `createPresignedUploadUrl` / `putObjectBuffer` MIME allowlist, blocklist, and SVG policy -> **pass**
  - `validateSafeInputString` / `buildObjectKey` / `validateObjectKey` / `getPublicAssetUrl` / `sizeBytes` / `R2_ACCOUNT_ID` / `p12/` `403` / credential redaction -> **pass**
- **Minor Findings (Non-Blocking):**
  1. **[Minor] `getPublicAssetUrl` does not strip/reject `?` or `#` characters (`server/services/r2Storage.ts:826-837`)**: Unlike `validateSafeInputString`, `getPublicAssetUrl` does not check `trimmed.includes("?") || trimmed.includes("#")`. Risk is negligible because `getPublicAssetUrl` is only used internally for static asset paths (`scripts/upload-assets-to-r2.ts:114`), and all HTTP upload/download routes invoke `buildObjectKey`/`validateObjectKey`.
  2. **[Minor] `validateContentType` parameter control-char check (`server/services/r2Storage.ts:117`)**: Checks `/[\r\n\0]/` rather than `ASCII_CONTROL_CHAR_REGEX`, allowing e.g. `\x07` inside a quoted MIME parameter (`application/pdf; name="a\x07b"`). Risk is negligible because `CONTENT_TYPE_REGEX` strictly constrains the base type/subtype to RFC token chars `[a-z0-9!#$&^_.+-]` and `baseMime` strips all parameters before validation and S3 signing.
  3. **[Minor] `server/schema.ts:781-785` (`user_presence`)**: Still uses a grouped `try/catch` for its three non-R2 indexes (outside M1 R2 schema scope).
- **Coverage Gaps:**
  - Live network calls against a real Cloudflare R2 bucket and remote Turso database were not executed (no `.env` read per `demo` integrity mode) — risk level: **low** (accept risk for M1 code gate; covered in M4 E2E track).

### Adversarial Challenge Summary
- **Overall Risk Assessment:** `LOW`
- **Stress Test Scenarios Executed:**
  - MIME parameter smuggling (`text/html; charset=utf-8`, `application/json; charset=utf-8`) -> `baseMime` extracted before blocklist/allowlist -> **pass** (`400` for `text/html`, `200` normalized `application/json` for `assets`).
  - Header injection via `contentType` (`application/pdf\r\nX-Test: 1`) -> rejected with `400` -> **pass**.
  - `allowSvgInAssets: true` privilege escalation into non-`assets` folder (`signatures/icon.svg`) -> rejected with `400` -> **pass**.
  - Express URL-encoded `p12` bypass (`?key=p12%2Fcert.p12`) -> decoded by Express to `p12/cert.p12`, rejected with `403` across `presign-download`, `GET /object`, and `DELETE /object` -> **pass**.
  - Hostname injection via `R2_ACCOUNT_ID="bad/acct"` with `R2_ENDPOINT` unset -> `/status` reports `configured: false`, `/presign-upload` fails closed with `503` -> **pass**.

---

## 4. Caveats

- **Integrity mode (`demo`)**: Zero files under `tests/` and zero `.env` files were read or modified.
- **Read-only review**: Zero repository files were modified.
- `server/schema.ts` per-index `ensureIndexExists` behavior on stripped legacy SQLite tables was verified by code inspection (`server/schema.ts:328-334, 551-553, 659-662, 757-761`) rather than re-running `initDatabase()` in our own temp script (the worker's Test E documented that check).

---

## 5. Conclusion

Milestone M1 Iteration 2 (`server/services/r2Storage.ts`, `server/routes/r2Storage.ts`, `scripts/upload-assets-to-r2.ts`, `server/schema.ts`, `server/index.ts`, `api/index.ts`, `.env.example`) satisfies all functional, contract (`PROJECT.md` §1–2), type-safety, and security requirements. **Verdict: `APPROVE`.**

---

## 6. Verification Method

1. Run `npm run lint` -> expect exit code `0`.
2. Run `./node_modules/.bin/tsc --noEmit --target ES2022 --module NodeNext --moduleResolution NodeNext --skipLibCheck --esModuleInterop server/services/r2Storage.ts server/routes/r2Storage.ts scripts/upload-assets-to-r2.ts` -> expect exit code `0`.
3. Run `npm run build` -> expect exit code `0`.
4. Inspect `server/services/r2Storage.ts:40-149, 214-367, 460-724, 826-850`, `server/routes/r2Storage.ts:14-161`, `scripts/upload-assets-to-r2.ts:137-143`, and `server/schema.ts:328-334, 551-553, 659-662, 757-761`.
- **Invalidation conditions**: Any blocked MIME type or `image/svg+xml` returning `200` from `POST /api/storage/presign-upload`; `putObjectBuffer` permitting `image/svg+xml` in private folders or without `allowSvgInAssets: true`; path traversal, control chars, leading/trailing `/` filenames, or float `sizeBytes` returning `200`; `p12/` keys returning anything other than `403` on download/head/delete endpoints; or credentials appearing in `/api/storage/*` responses.
