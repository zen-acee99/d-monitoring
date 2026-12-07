# Handoff Report — M1 Challenger 1 (`challenger_m1_1`)

**Verdict: `REJECT`**

---

## 1. Observation

Empirical adversarial probes were executed via `npx tsx` from `c:\Users\Ace\Desktop\Project\DICT Sys\dict-monitoring` against `api/index.ts` and `server/services/r2Storage.ts` using:
- An ephemeral local HTTP S3 server on `127.0.0.1` (`R2_ENDPOINT=http://127.0.0.1:<port>`)
- An isolated temporary SQLite database (`TURSO_DATABASE_URL=file:<os.tmpdir()>/m1-probe-*.db`, `TURSO_AUTH_TOKEN=""`)

### Finding (Confirmed Bug / Security & Contract Violation)
In `server/services/r2Storage.ts:40-41` and `server/services/r2Storage.ts:461-467`, `createPresignedUploadUrl` only checks `CONTENT_TYPE_REGEX` (`/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+(?:\s*;.*)?$/i`) and does NOT enforce an allowlist of safe/allowed MIME types or reject dangerous executable/script/HTML content types:

Observed HTTP responses on `POST /api/storage/presign-upload` (with `{ filename: "doc.pdf", folder: "dtr-pdfs", contentType: ... }`):
1. `contentType: "application/x-msdownload"` -> **HTTP `200`**:
   `{"success":true,"key":"dtr-pdfs/1795594540340-1ad0a47c-doc.pdf","headers":{"Content-Type":"application/x-msdownload"}}`
2. `contentType: "text/html"` -> **HTTP `200`**:
   `{"success":true,"key":"dtr-pdfs/1795594540375-c8d543ba-doc.pdf","headers":{"Content-Type":"text/html"}}`
3. `contentType: "application/javascript"` -> **HTTP `200`**:
   `{"success":true,"key":"dtr-pdfs/1795594540389-c916dc79-doc.pdf","headers":{"Content-Type":"application/javascript"}}`
4. `contentType: "image/svg+xml"` -> **HTTP `200`**:
   `{"success":true,"key":"dtr-pdfs/1795594540399-3584a7e1-doc.pdf","headers":{"Content-Type":"image/svg+xml"}}`
5. `contentType: "application/x-sh"` -> **HTTP `200`**:
   `{"success":true,"key":"dtr-pdfs/1795594540421-d1dab2ed-doc.pdf","headers":{"Content-Type":"application/x-sh"}}`
6. `folder: "assets"`, `filename: "xss.html"`, `contentType: "text/html"` -> **HTTP `200`**:
   `{"success":true,"uploadUrl":"http://127.0.0.1:49749/dict-test-bucket/assets/xss.html?...","key":"assets/xss.html","publicUrl":"https://pub-test.r2.dev/assets/xss.html","expiresIn":900,"method":"PUT","headers":{"Content-Type":"text/html"}}`

### Additional Minor Edge-Case Observations
- `POST /api/storage/presign-upload` with `filename: "/x.pdf"` (leading slash) -> **HTTP `200`** (`{"success":true,"key":"dtr-pdfs/1795594539997-5f12a5f3-x.pdf",...}`), because `buildObjectKey` (`server/services/r2Storage.ts:363`) strips leading/trailing slashes (`rawFilename.replace(/^\/+|\/+$/g, "")`), unlike `validateObjectKey` which rejects leading `/` with `400`.
- `POST /api/storage/presign-upload` with non-integer float `sizeBytes: 1.5` -> **HTTP `200`** (`{"success":true}`), and `sizeBytes: null` -> **HTTP `200`**.

### Full Empirical Test Matrix (All Remaining Cases)

#### Section 1: Missing / Partial / Invalid R2 Env Vars
- `GET /api/storage/status` (all missing) -> `200` `{"success":true,"configured":false,"provider":"cloudflare-r2","bucket":null,"publicUrlConfigured":false,"missingVars":["R2_ACCOUNT_ID","R2_ACCESS_KEY_ID","R2_SECRET_ACCESS_KEY","R2_BUCKET_NAME","R2_PUBLIC_URL"]}`
- `GET /storage/status` (all missing) -> `200` (identical payload)
- `POST /api/storage/presign-upload` (all missing) -> `503` `{"success":false,"error":"Cloudflare R2 storage is not configured. Missing required environment variables: R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET_NAME, R2_PUBLIC_URL","missingVars":[...]}`
- `POST /api/storage/presign-download` (all missing) -> `503` (same `missingVars`)
- `GET /api/storage/presign-download?key=dtr-pdfs/sample.pdf` (all missing) -> `503`
- `GET /api/storage/object?key=dtr-pdfs/sample.pdf` (all missing) -> `503`
- `DELETE /api/storage/object?key=dtr-pdfs/sample.pdf` (all missing) -> `503`
- `POST /api/storage/presign-download` `{key:"p12/secret.p12"}` (all missing) -> `403` `{"success":false,"error":"Direct client download of private p12 keystores is forbidden."}`
- `GET /api/storage/object?key=p12/secret.p12` (all missing) -> `403` `{"success":false,"error":"Direct client access to private p12 keystores is forbidden."}`
- `DELETE /api/storage/object?key=p12/secret.p12` (all missing) -> `403` `{"success":false,"error":"Direct client deletion of private p12 keystores is forbidden."}`
- `GET /api/storage/status` (only `R2_PUBLIC_URL` missing, secrets populated) -> `200` `{"success":true,"configured":false,"provider":"cloudflare-r2","bucket":"partial-bucket","publicUrlConfigured":false,"missingVars":["R2_PUBLIC_URL"]}`, `leaksSecrets=false`
- `POST /api/storage/presign-upload` (only `R2_PUBLIC_URL` missing) -> `503` (`missingVars: ["R2_PUBLIC_URL"]`)
- `GET /api/storage/status` (`R2_PUBLIC_URL="not-a-valid-url"`) -> `200` `{configured:false, publicUrlConfigured:false, missingVars:[]}`
- `POST /api/storage/presign-upload` (`R2_PUBLIC_URL="not-a-valid-url"`) -> `503` `{"success":false,"error":"Invalid R2_PUBLIC_URL: must be a valid http(s) URL."}`
- `GET /api/storage/status` (`R2_ENDPOINT="ftp://invalid-endpoint"`) -> `200` `{configured:false, publicUrlConfigured:true, missingVars:[]}`
- `GET /api/storage/status` (all configured) -> `200` `{"success":true,"configured":true,"provider":"cloudflare-r2","bucket":"dict-test-bucket","publicUrlConfigured":true,"missingVars":[]}` + CSP includes `https://*.r2.dev https://*.r2.cloudflarestorage.com https://pub-test.r2.dev` in `frame-src`, `object-src`, `child-src`.

#### Section 2: Input Validation & Security Boundaries
- `presign-upload` `filename`:
  - `""`, `"   "`, `12345`, `"///"` -> `400` (`filename is required and must be a non-empty string.`)
  - `"../x.pdf"`, `"foo/../x.pdf"`, `"a\\b.pdf"`, `"a\0b.pdf"`, `"a?b.pdf"`, `"a#b.pdf"`, `".."` -> `400` (`Invalid filename: path traversal or disallowed characters are not allowed.`)
  - `"a//b.pdf"`, `"."` -> `400` (`Invalid filename: invalid path segment.`)
  - `"!!!"` -> `400` (`Invalid filename: contains no usable characters.`)
  - `"/x.pdf"` -> `200` (`key: "dtr-pdfs/...-x.pdf"`)
- `presign-upload` `folder`:
  - `"../"`, `"unknown"`, `"P12"`, `"ASSETS"`, `42`, `"dtr-pdfs/sub"` -> all `400`
- `presign-upload` `contentType`:
  - `""`, `"   "`, `999` -> `400` (`contentType is required and must be a valid MIME type.`)
  - `"not-a-mime"`, `"application/pdf\r\nX-Evil: 1"` -> `400` (`Invalid contentType ...`)
  - `"application/pdf"` -> `200`
  - **Dangerous types (`application/x-msdownload`, `text/html`, `application/javascript`, `image/svg+xml`, `application/x-sh`) -> `200` (FAIL)**
- `presign-upload` `sizeBytes`:
  - `-1`, `0`, `"1024"`, `"NaN"`, `104857601` (`100MB + 1`) -> `400`
  - `104857600` (`100MB`), `1.5`, `null` -> `200`
- `presign-upload` `entityId`:
  - `"../evil"`, `"a/b"`, `"a\\b"`, `"a\0b"`, `"a?b"`, `"a#b"`, `{ id: 1 }` -> all `400`
- `presign-upload` `publicUrl` by folder:
  - `dtr-pdfs`, `signing-workspace`, `signatures`, `p12` -> `200`, `publicUrl: null`
  - `assets` -> `200`, `publicUrl: "https://pub-test.r2.dev/assets/file.bin"`
- `p12/` protection across `POST /presign-download`, `GET /presign-download`, `GET /object`, `DELETE /object?key=...`, `DELETE /object` (JSON body):
  - `"p12/cert.p12"`, `"p12/user1/cert.p12"`, `?key=p12%2Fcert.p12` -> all `403`
  - `"P12/cert.p12"` -> all `400` (`Invalid key folder "P12"`)
  - `"p12%2Fcert.p12"` (JSON/double-encoded `?key=p12%252Fcert.p12`) -> all `400` (`Invalid key: must include an allowed folder prefix and object name.`)
  - `"dtr-pdfs/../p12/cert.p12"` -> all `400` (`Invalid key: path traversal or disallowed characters are not allowed.`)
- `validateObjectKey` across `POST /presign-download`, `GET /object`, `DELETE /object`:
  - `""`, `"file.pdf"`, `"unknown/file.pdf"`, `"/dtr-pdfs/file.pdf"`, `"dtr-pdfs//file.pdf"`, `"dtr-pdfs/../file.pdf"`, `"dtr-pdfs\\file.pdf"`, `"dtr-pdfs/a\0b.pdf"`, `"dtr-pdfs/a?b.pdf"`, `"dtr-pdfs/a#b.pdf"`, `"dtr-pdfs/"`, `" dtr-pdfs/file.pdf"`, `dtr-pdfs/${"a".repeat(1020)}.pdf`, duplicate `?key=a&key=b` -> all `400`

#### Section 3: Presigned PUT -> HEAD -> Presigned GET -> DELETE Roundtrip & Direct Service/Schema Checks
- `POST /api/storage/presign-upload` (`dtr-pdfs`, 32,796-byte binary PDF payload, `entityId: "emp-001"`) -> `200`, `publicUrl: null`, query keys: `["X-Amz-Algorithm","X-Amz-Content-Sha256","X-Amz-Credential","X-Amz-Date","X-Amz-Expires","X-Amz-Signature","X-Amz-SignedHeaders","x-id"]`, `hasCrc32OnUpload: false`
- Direct `PUT` to `uploadUrl` -> `200`, `etag: "\"fc5278cbb7fdf135526dccb183b2c15c\""`
- `GET /api/storage/object?key=...` -> `200`, `exists: true`, `contentType: "application/pdf"`, `contentLength: 32796`
- `POST /api/storage/presign-download` (`downloadFilename: "custom-download.pdf"`) -> `200`, query keys include `response-content-disposition`, `hasCrc32OnDl: false`
- Direct `GET` from `downloadUrl` -> `200`, `contentType: "application/pdf"`, `contentDisposition: "attachment; filename=\"custom-download.pdf\""`, `byteLength: 32796`, `exactByteMatch: true`, `sha256Match: true`
- `DELETE /api/storage/object?key=...` -> `200` `{"success":true,"deleted":true,...}`
- `GET /api/storage/object?key=...` after delete -> `404` `{"success":false,"exists":false,...}`
- Direct `GET` from `downloadUrl` after delete -> `404`
- Direct `r2Storage.ts` helpers (`putObjectBuffer`, `headObject`, `getObjectBuffer`, `deleteObject`, `getPublicAssetUrl`) -> byte-for-byte match; `getPublicAssetUrl("p12/secret.p12") === null`, `getPublicAssetUrl("dtr-pdfs/file.pdf") === null`, `getPublicAssetUrl("logo.png") === "https://pub-test.r2.dev/assets/logo.png"`.
- SQLite schema R2 columns (`PRAGMA table_info`):
  - `dtr_storage`: `["pdf_r2_key","pdf_r2_url","signature_r2_key","employee_signature_r2_key","supervisor_signature_r2_key","storage_provider"]`
  - `signing_workspace_documents`: `["pdf_r2_key","pdf_r2_url","signature_r2_key","storage_provider"]`
  - `dtr_generator`: `["p12_r2_key","signature_r2_key","storage_provider"]`

---

## 2. Logic Chain

1. `PROJECT.md § Interface Contracts (2)` and the M1 validation contract require `POST /api/storage/presign-upload` to reject invalid filenames and disallowed content types with HTTP `400`.
2. In `server/services/r2Storage.ts:40-41,465`, `CONTENT_TYPE_REGEX` only checks syntactic `type/subtype` structure, without enforcing an allowlist of safe document/image/font/keystore MIME types or blocking dangerous executable/script types.
3. Empirically, `POST /api/storage/presign-upload` returns HTTP `200` with signed `PUT` URLs for `application/x-msdownload`, `text/html`, `application/javascript`, `image/svg+xml`, and `application/x-sh`, and for `folder: "assets"` even returns a live `publicUrl` (`https://pub-test.r2.dev/assets/xss.html`), creating a stored XSS / malware hosting vector on the configured public R2 origin.
4. Because a core security & interface contract check on `POST /api/storage/presign-upload` empirically failed, M1 cannot be approved until `r2Storage.ts` enforces a safe `contentType` allowlist (or rejects dangerous/disallowed content types with `400`).

---

## 3. Caveats

- Probe ran against an ephemeral in-memory Node `http` S3 server (`R2_ENDPOINT`) and a local temp SQLite file rather than live Cloudflare R2 or remote Turso Cloud.
- Live `scripts/upload-assets-to-r2.ts` execution and `npm run build` / `npm run lint` were not executed as part of this runtime API probe.
- Test files under `tests/` and `.env` were strictly excluded from inspection per mandatory rules.

---

## 4. Conclusion

**Verdict: `REJECT`**

- **Must fix before approval (`server/services/r2Storage.ts`)**: Enforce an explicit MIME allowlist (and/or reject dangerous types such as `application/x-msdownload`, `text/html`, `application/javascript`, `image/svg+xml`, `application/x-sh`, etc.) in `createPresignedUploadUrl` (and `putObjectBuffer` if appropriate, noting `assets/` may use `image/svg+xml` only if intentionally needed or restricted — check `scripts/upload-assets-to-r2.ts:20` which lists `.svg`: `"image/svg+xml"` for server-side static asset sync, while client-uploaded `presign-upload` should strictly allow only safe upload types like `application/pdf`, `image/png`, `image/jpeg`, `image/webp`, `application/x-pkcs12`, `application/octet-stream` for `.p12`, etc. — never `text/html`, `application/javascript`, `application/x-msdownload`, `application/x-sh`).
- **Recommended hardening (low priority)**:
  - Reject leading `/` on `filename` in `buildObjectKey` (or document normalization) and validate `Number.isInteger(input.sizeBytes)` if exact byte integers are expected.
- All other M1 areas tested (`status`, `503` unconfigured behavior, secret non-leakage, path traversal, `p12/` `403` isolation, zero `x-amz-checksum-crc32` presigned URLs, byte-for-byte `PUT`->`HEAD`->`GET`->`DELETE` roundtrip, and SQLite schema columns) passed empirically.

---

## 5. Verification Method

To independently reproduce the failure and verify the fix:
1. Inspect `server/services/r2Storage.ts` lines 40–41 and 456–468 (`CONTENT_TYPE_REGEX` and `createPresignedUploadUrl`).
2. Start `api/index.ts` with `TURSO_DATABASE_URL="file:..."` and valid `R2_*` env vars pointing to a local HTTP S3 server (`R2_ENDPOINT`), then send:
   - `POST /api/storage/presign-upload` with `{"filename":"doc.pdf","contentType":"application/x-msdownload","folder":"dtr-pdfs"}`
   - `POST /api/storage/presign-upload` with `{"filename":"xss.html","contentType":"text/html","folder":"assets"}`
   - `POST /api/storage/presign-upload` with `{"filename":"x.js","contentType":"application/javascript","folder":"dtr-pdfs"}`
3. **Pass condition after fix**: All three requests return HTTP `400` with `{ success: false, ... }`, while valid `application/pdf` / `image/png` / `image/jpeg` / `application/x-pkcs12` requests continue to return `200` and complete the `PUT -> HEAD -> GET -> DELETE` roundtrip cleanly.
4. **Invalidation condition**: Any dangerous/disallowed content type (`application/x-msdownload`, `text/html`, `application/javascript`) returning HTTP `200` invalidates approval.
