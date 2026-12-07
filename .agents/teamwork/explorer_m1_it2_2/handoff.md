# Handoff Report — M1 Iteration 2 Explorer 2 (`explorer_m1_it2_2`)

**Summary**: All four minor validation remediations can be safely implemented solely in `server/services/r2Storage.ts` without modifying `server/routes/r2Storage.ts` and without breaking valid callers (`scripts/upload-assets-to-r2.ts`, Express routes `/api/storage/*`, browser `File` uploads, relative `assets/` paths, or local custom `R2_ENDPOINT` setups). Exact `before -> after` code changes and edge-case analyses are provided below.

---

## 1. Observation

### 1.1 Existing Implementation in `server/services/r2Storage.ts` and `server/routes/r2Storage.ts`
- **No direct callers outside M1 routes/scripts**:
  - `grep_search` across `server/`, `api/`, `src/`, and `netlify/` (excluding `tests/`) confirmed that `server/services/r2Storage.ts` is imported only by `server/routes/r2Storage.ts:2-10` and `scripts/upload-assets-to-r2.ts:4-10`.
  - `server/routes/r2Storage.ts` is mounted at `/api/storage` (`server/index.ts:277`) and `/storage` (`api/index.ts:269`; re-exported in `netlify/functions/index.ts:2`).
  - `server/routes/r2Storage.ts:14-28` (`handleR2RouteError`) translates every `R2StorageError` directly to its `error.statusCode` HTTP response (`400`, `403`, `503`), so validation changes in `server/services/r2Storage.ts` propagate automatically to all `/api/storage/*` endpoints without modifying `server/routes/r2Storage.ts`.
- **Item 1 — `validateObjectKey` (`server/services/r2Storage.ts:406-454`)**:
  - Lines `416-429` only check `rawKey.includes("\0")`, `"\\"`, `"?"`, `"#"`, `".."`, `rawKey.startsWith("/")`, and `rawKey.includes("//")`.
  - ASCII control characters `0x01–0x1F` (e.g., `\x01`, `\n`, `\r`, `\t` embedded inside the key) and URL-encoded traversal tokens (`%2e%2e`, `%2f`, `%5c`, case-insensitive) pass `validateObjectKey` if an allowed folder prefix and `/` are present (e.g., `"dtr-pdfs/%2e%2e/p12/cert.p12"`, `"dtr-pdfs/sub%2ffile.pdf"`, `"dtr-pdfs/a\x07b.pdf"`).
  - Note: Express automatically URL-decodes `req.query.key` once on `GET /api/storage/presign-download?key=p12%2Fcert.p12` to `"p12/cert.p12"` before `validateObjectKey` runs (preserving `403` for `p12/`), while JSON body or double-encoded `%252F` delivers literal `%2F` to `validateObjectKey` (`challenger_m1_1/handoff.md:77-79`).
- **Item 2 — `buildObjectKey` (`server/services/r2Storage.ts:334-404`)**:
  - `validateSafeInputString` (`lines 334-347`) only checks `\0`, `\`, `?`, `#`, `..` — it allows ASCII control characters `0x01–0x1F` / `0x7F` and `%2e%2e` / `%2f` / `%5c`.
  - Line `360` calls `filenameInput.trim()` *before* `validateSafeInputString(rawFilename, "filename")`, which strips trailing/leading `\n`, `\r`, `\t` silently instead of rejecting them.
  - Line `363` runs `const strippedFilename = rawFilename.replace(/^\/+|\/+$/g, "");`, which silently strips leading/trailing `/` so `filename: "/x.pdf"` returns HTTP `200` (`challenger_m1_1/handoff.md:31,60`), inconsistent with `validateObjectKey` rejecting leading `/` with `400`.
  - Valid callers:
    - `scripts/upload-assets-to-r2.ts:108-142` does **not** call `buildObjectKey`; it builds `assets/${relPosix}` via `path.relative` (no leading `/`) and calls `putObjectBuffer` directly.
    - `public/` contains 12 files (`bagong-pilipinas-logo.png`, `fonts/Roboto-Regular.ttf`, `signatures/rene-jane-r-buena-signature.png`, etc.) — none have leading `/`, `%`, or control characters.
    - `getPublicAssetUrl` (`lines 690-708`) intentionally strips leading `/` (`assetPath.trim().replace(/^\/+/, "")`) for frontend/asset path lookup (`"/dict-logo.png"` -> `"assets/dict-logo.png"`), and is separate from `buildObjectKey`.
- **Item 3 — `createPresignedUploadUrl` `sizeBytes` (`server/services/r2Storage.ts:469-481`)**:
  - Lines `469-481` check `typeof input.sizeBytes !== "number" || !Number.isFinite(input.sizeBytes) || input.sizeBytes <= 0 || input.sizeBytes > MAX_PRESIGN_UPLOAD_BYTES`.
  - Because `Number.isFinite(1.5)` is `true`, `sizeBytes: 1.5` returns `200` (`challenger_m1_1/handoff.md:32,70`).
  - All other optional fields in `server/services/r2Storage.ts` (`validateFolder` at `line 289`, `entityIdInput` at `line 369`, `downloadFilename` at `line 525`, `parsePresignExpiresSeconds` at `line 159`) treat both `undefined` and `null` identically as "unset/omitted".
- **Item 4 — `getR2ConfigStatus` / `requireR2Config` (`server/services/r2Storage.ts:169-241`)**:
  - `getR2ConfigStatus` (`lines 169-192`) checks `missingVars`, `normalizeR2Url(R2_PUBLIC_URL)`, and `normalizeR2Url(R2_ENDPOINT)`, but never validates `R2_ACCOUNT_ID` format when `R2_ENDPOINT` is unset.
  - `requireR2Config` (`line 229`) interpolates `accountId` directly into `https://${accountId}.r2.cloudflarestorage.com` when `customEndpointUrl` is falsy.
  - Baseline typecheck: `./node_modules/.bin/tsc --noEmit --target ES2022 --module NodeNext --moduleResolution NodeNext --skipLibCheck --esModuleInterop server/services/r2Storage.ts server/routes/r2Storage.ts scripts/upload-assets-to-r2.ts` exited with code `0`.

---

## 2. Logic Chain

1. **Centralized service ownership**: Because `server/routes/r2Storage.ts` delegates input validation, presigning, and config checks directly to `server/services/r2Storage.ts` and forwards `R2StorageError.statusCode`, all four fixes belong in `server/services/r2Storage.ts` with zero changes needed in `server/routes/r2Storage.ts`.
2. **Control chars and URL-encoded traversal tokens (`validateObjectKey` & `buildObjectKey`)**:
   - Defining `ASCII_CONTROL_CHAR_REGEX = /[\x00-\x1f\x7f]/` and `ENCODED_TRAVERSAL_REGEX = /(%2e%2e|\.%2e|%2e\.|%2f|%5c)/i` and applying both in `validateObjectKey` and `validateSafeInputString` rejects all ASCII control characters (`0x00–0x1F`, `0x7F`) and case-insensitive encoded traversal sequences (`%2e%2e`, `.%2e`, `%2e.`, `%2f`, `%5c`) with `400`.
   - Checking `ASCII_CONTROL_CHAR_REGEX.test(filenameInput)` (and `entityIdInput` when string) *before* `.trim()` prevents `\t`, `\r`, `\n` at string boundaries from being silently trimmed away, while preserving `.trim()` for ordinary spaces (`" doc.pdf "`).
   - Keys generated by `buildObjectKey` contain only `[a-zA-Z0-9._-/]`, and legitimate keys with `%20` (if ever passed) are not matched by `ENCODED_TRAVERSAL_REGEX`. Express single-decodes `?key=p12%2Fcert.p12` to `"p12/cert.p12"` before `validateObjectKey`, so `p12/` `403` enforcement remains intact.
3. **Leading `/` rejection in `buildObjectKey`**:
   - Rejecting `rawFilename.startsWith("/") || rawFilename.endsWith("/")` with `400` (and removing `.replace(/^\/+|\/+$/g, "")`) aligns `buildObjectKey` with `validateObjectKey` (`"/x.pdf"` -> `400`, `"///"` -> `400`, `"dir/"` -> `400`) while keeping relative asset paths (`"fonts/Roboto-Regular.ttf"`) and `getPublicAssetUrl("/dict-logo.png")` working without regression.
4. **Integer `sizeBytes` validation (`createPresignedUploadUrl`)**:
   - Replacing `!Number.isFinite(input.sizeBytes)` with `!Number.isInteger(input.sizeBytes)` inside the existing `if (input.sizeBytes !== undefined && input.sizeBytes !== null)` guard rejects floats (`1.5`), `NaN`, `Infinity`, strings (`"1024"`), `0`, negative numbers, and `> MAX_PRESIGN_UPLOAD_BYTES` with `400`, while preserving `undefined` (omitted) and `null` (explicitly unset optional field, consistent with `folder`, `entityId`, and `downloadFilename`).
5. **`R2_ACCOUNT_ID` validation (`getR2ConfigStatus` & `requireR2Config`)**:
   - Cloudflare R2 account IDs (32-char hex) and standard test IDs (`test-account-123`) match `/^[a-zA-Z0-9-]+$/` and form a valid `https://${accountId}.r2.cloudflarestorage.com` URL via `normalizeR2Url`.
   - Enforcing this check **only when `R2_ENDPOINT` is unset** (`!rawEndpoint` / `!customEndpointUrl`) matches how `getR2ConfigStatus` / `requireR2Config` already validate `R2_PUBLIC_URL` and `R2_ENDPOINT` (`configured: false, missingVars: []` on `/status`; `503` on `requireR2Config`), without breaking local S3 mocks or custom endpoints that might use non-hostname `R2_ACCOUNT_ID` placeholders.

---

## 3. Proposed Exact Code Changes (`server/services/r2Storage.ts`)

> Note: `server/routes/r2Storage.ts` requires **no changes**. Keep `getPublicAssetUrl` (`lines 690-708`) stripping leading `/` for static path lookups (optionally add `ASCII_CONTROL_CHAR_REGEX.test(trimmed) || ENCODED_TRAVERSAL_REGEX.test(trimmed)` returning `null` if desired).

### Edit 1 — Add validation regex constants (`server/services/r2Storage.ts:36-42`)
**Before (`lines 40-41`)**:
```ts
const CONTENT_TYPE_REGEX =
  /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+(?:\s*;.*)?$/i;
```
**After**:
```ts
const CONTENT_TYPE_REGEX =
  /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+(?:\s*;.*)?$/i;
const R2_ACCOUNT_ID_REGEX = /^[a-zA-Z0-9-]+$/;
const ASCII_CONTROL_CHAR_REGEX = /[\x00-\x1f\x7f]/;
const ENCODED_TRAVERSAL_REGEX = /(%2e%2e|\.%2e|%2e\.|%2f|%5c)/i;
```

### Edit 2 — Validate `R2_ACCOUNT_ID` when `R2_ENDPOINT` is unset (`server/services/r2Storage.ts:178-192` and `225-230`)
**Before (`lines 178-184` in `getR2ConfigStatus`)**:
```ts
  const bucket = (process.env.R2_BUCKET_NAME || "").trim() || null;
  const normalizedPublicUrl = normalizeR2Url(process.env.R2_PUBLIC_URL);
  const rawEndpoint = (process.env.R2_ENDPOINT || "").trim();
  const endpointValid = !rawEndpoint || Boolean(normalizeR2Url(rawEndpoint));
  const publicUrlConfigured = Boolean(normalizedPublicUrl);
  const configured = missingVars.length === 0 && publicUrlConfigured && endpointValid;
```
**After**:
```ts
  const accountId = (process.env.R2_ACCOUNT_ID || "").trim();
  const bucket = (process.env.R2_BUCKET_NAME || "").trim() || null;
  const normalizedPublicUrl = normalizeR2Url(process.env.R2_PUBLIC_URL);
  const rawEndpoint = (process.env.R2_ENDPOINT || "").trim();
  const endpointValid = !rawEndpoint || Boolean(normalizeR2Url(rawEndpoint));
  const accountIdValid =
    Boolean(rawEndpoint) ||
    (Boolean(accountId) &&
      R2_ACCOUNT_ID_REGEX.test(accountId) &&
      Boolean(normalizeR2Url(`https://${accountId}.r2.cloudflarestorage.com`)));
  const publicUrlConfigured = Boolean(normalizedPublicUrl);
  const configured =
    missingVars.length === 0 && publicUrlConfigured && endpointValid && accountIdValid;
```

**Before (`lines 225-230` in `requireR2Config`)**:
```ts
  const accountId = (process.env.R2_ACCOUNT_ID || "").trim();
  const accessKeyId = (process.env.R2_ACCESS_KEY_ID || "").trim();
  const secretAccessKey = (process.env.R2_SECRET_ACCESS_KEY || "").trim();
  const bucket = (process.env.R2_BUCKET_NAME || "").trim();
  const endpoint = customEndpointUrl || `https://${accountId}.r2.cloudflarestorage.com`;
```
**After**:
```ts
  const accountId = (process.env.R2_ACCOUNT_ID || "").trim();
  if (
    !customEndpointUrl &&
    (!R2_ACCOUNT_ID_REGEX.test(accountId) ||
      !normalizeR2Url(`https://${accountId}.r2.cloudflarestorage.com`))
  ) {
    throw new R2StorageError(
      "Invalid R2_ACCOUNT_ID: must contain only alphanumeric characters and hyphens when R2_ENDPOINT is unset.",
      503
    );
  }
  const accessKeyId = (process.env.R2_ACCESS_KEY_ID || "").trim();
  const secretAccessKey = (process.env.R2_SECRET_ACCESS_KEY || "").trim();
  const bucket = (process.env.R2_BUCKET_NAME || "").trim();
  const endpoint = customEndpointUrl || `https://${accountId}.r2.cloudflarestorage.com`;
```

### Edit 3 — Reject control chars, encoded traversal, and leading/trailing `/` in `validateSafeInputString`, `buildObjectKey`, and `validateObjectKey` (`server/services/r2Storage.ts:334-430`)
**Before (`lines 334-384`)**:
```ts
function validateSafeInputString(value: string, label: string): void {
  if (
    value.includes("\0") ||
    value.includes("\\") ||
    value.includes("?") ||
    value.includes("#") ||
    value.includes("..")
  ) {
    throw new R2StorageError(
      `Invalid ${label}: path traversal or disallowed characters are not allowed.`,
      400
    );
  }
}

export function buildObjectKey(
  folderInput: unknown,
  filenameInput: unknown,
  entityIdInput?: unknown
): string {
  const folder = validateFolder(folderInput);

  if (typeof filenameInput !== "string" || !filenameInput.trim()) {
    throw new R2StorageError("filename is required and must be a non-empty string.", 400);
  }

  const rawFilename = filenameInput.trim();
  validateSafeInputString(rawFilename, "filename");

  const strippedFilename = rawFilename.replace(/^\/+|\/+$/g, "");
  if (!strippedFilename) {
    throw new R2StorageError("filename is required and must be a non-empty string.", 400);
  }

  let safeEntityId: string | null = null;
  if (entityIdInput !== undefined && entityIdInput !== null) {
    if (typeof entityIdInput !== "string" && typeof entityIdInput !== "number") {
      throw new R2StorageError("Invalid entityId: must be a string or number.", 400);
    }
    const rawEntity = String(entityIdInput).trim();
    if (rawEntity) {
      validateSafeInputString(rawEntity, "entityId");
      if (rawEntity.includes("/")) {
        throw new R2StorageError("Invalid entityId: slashes are not allowed.", 400);
      }
      safeEntityId = sanitizeSegment(rawEntity, "entityId");
    }
  }

  const segments = strippedFilename.split("/");
```
**After**:
```ts
function validateSafeInputString(value: string, label: string): void {
  if (
    ASCII_CONTROL_CHAR_REGEX.test(value) ||
    ENCODED_TRAVERSAL_REGEX.test(value) ||
    value.includes("\\") ||
    value.includes("?") ||
    value.includes("#") ||
    value.includes("..")
  ) {
    throw new R2StorageError(
      `Invalid ${label}: path traversal or disallowed characters are not allowed.`,
      400
    );
  }
}

export function buildObjectKey(
  folderInput: unknown,
  filenameInput: unknown,
  entityIdInput?: unknown
): string {
  const folder = validateFolder(folderInput);

  if (typeof filenameInput !== "string" || !filenameInput.trim()) {
    throw new R2StorageError("filename is required and must be a non-empty string.", 400);
  }
  if (ASCII_CONTROL_CHAR_REGEX.test(filenameInput)) {
    throw new R2StorageError(
      "Invalid filename: path traversal or disallowed characters are not allowed.",
      400
    );
  }

  const rawFilename = filenameInput.trim();
  validateSafeInputString(rawFilename, "filename");

  if (rawFilename.startsWith("/") || rawFilename.endsWith("/")) {
    throw new R2StorageError(
      "Invalid filename: leading or trailing slashes are not allowed.",
      400
    );
  }

  let safeEntityId: string | null = null;
  if (entityIdInput !== undefined && entityIdInput !== null) {
    if (typeof entityIdInput !== "string" && typeof entityIdInput !== "number") {
      throw new R2StorageError("Invalid entityId: must be a string or number.", 400);
    }
    if (typeof entityIdInput === "string" && ASCII_CONTROL_CHAR_REGEX.test(entityIdInput)) {
      throw new R2StorageError(
        "Invalid entityId: path traversal or disallowed characters are not allowed.",
        400
      );
    }
    const rawEntity = String(entityIdInput).trim();
    if (rawEntity) {
      validateSafeInputString(rawEntity, "entityId");
      if (rawEntity.includes("/")) {
        throw new R2StorageError("Invalid entityId: slashes are not allowed.", 400);
      }
      safeEntityId = sanitizeSegment(rawEntity, "entityId");
    }
  }

  const segments = rawFilename.split("/");
```

**Before (`lines 416-429` in `validateObjectKey`)**:
```ts
  if (
    rawKey.includes("\0") ||
    rawKey.includes("\\") ||
    rawKey.includes("?") ||
    rawKey.includes("#") ||
    rawKey.includes("..") ||
    rawKey.startsWith("/") ||
    rawKey.includes("//")
  ) {
    throw new R2StorageError(
      "Invalid key: path traversal or disallowed characters are not allowed.",
      400
    );
  }
```
**After**:
```ts
  if (
    ASCII_CONTROL_CHAR_REGEX.test(rawKey) ||
    ENCODED_TRAVERSAL_REGEX.test(rawKey) ||
    rawKey.includes("\\") ||
    rawKey.includes("?") ||
    rawKey.includes("#") ||
    rawKey.includes("..") ||
    rawKey.startsWith("/") ||
    rawKey.includes("//")
  ) {
    throw new R2StorageError(
      "Invalid key: path traversal or disallowed characters are not allowed.",
      400
    );
  }
```

### Edit 4 — Require integer `sizeBytes` when provided (`server/services/r2Storage.ts:469-481`)
**Before (`lines 469-481`)**:
```ts
  if (input.sizeBytes !== undefined && input.sizeBytes !== null) {
    if (
      typeof input.sizeBytes !== "number" ||
      !Number.isFinite(input.sizeBytes) ||
      input.sizeBytes <= 0 ||
      input.sizeBytes > MAX_PRESIGN_UPLOAD_BYTES
    ) {
      throw new R2StorageError(
        `Invalid sizeBytes: must be a positive number up to ${MAX_PRESIGN_UPLOAD_BYTES} bytes.`,
        400
      );
    }
  }
```
**After**:
```ts
  if (input.sizeBytes !== undefined && input.sizeBytes !== null) {
    if (
      typeof input.sizeBytes !== "number" ||
      !Number.isInteger(input.sizeBytes) ||
      input.sizeBytes <= 0 ||
      input.sizeBytes > MAX_PRESIGN_UPLOAD_BYTES
    ) {
      throw new R2StorageError(
        `Invalid sizeBytes: must be a positive integer up to ${MAX_PRESIGN_UPLOAD_BYTES} bytes.`,
        400
      );
    }
  }
```

---

## 4. Caveats

- **Integrity mode (`demo`)**: Did NOT read any file under `tests/`.
- **`sizeBytes: null` vs `undefined` semantics**: Keeping `input.sizeBytes !== undefined && input.sizeBytes !== null` preserves `200` when callers serialize `sizeBytes: null` for an omitted optional field (matching `folder: null`, `entityId: null`, and `downloadFilename: null` across `server/services/r2Storage.ts`, and `challenger_m1_1/handoff.md:70,124`). If strict JSON schema rejection of `sizeBytes: null` is ever desired instead, replace `!== null` with rejecting `input.sizeBytes === null` explicitly; otherwise keep both `undefined` and `null` as omitted.
- **Scope**: The major M1 blocker (`createPresignedUploadUrl` / `putObjectBuffer` MIME allowlist) was scoped to Explorer 1 and is intentionally not duplicated here.
- **`R2_ACCOUNT_ID` character set**: Validating `/^[a-zA-Z0-9-]+$/` only when `R2_ENDPOINT` is unset assumes production Cloudflare Account IDs use alphanumeric/hyphen characters (standard Cloudflare IDs are 32-char lowercase hex). Non-hostname placeholder account IDs (e.g., with underscores) remain accepted whenever `R2_ENDPOINT` is explicitly set.

---

## 5. Conclusion

All four minor validation hardening items are safe, backward-compatible with valid callers, and localized exclusively to `server/services/r2Storage.ts`:
1. `validateObjectKey` rejects ASCII control characters (`[\x00-\x1f\x7f]`) and URL-encoded traversal tokens (`%2e%2e`, `.%2e`, `%2e.`, `%2f`, `%5c`, case-insensitive) with `400` without breaking Express-decoded `?key=p12%2Fcert.p12` (`403`).
2. `buildObjectKey` rejects leading/trailing `/` on `filename` (`400`), control characters (including before `.trim()`), and encoded traversal tokens (`400`), aligning with `validateObjectKey` while keeping relative `assets/` paths working.
3. `createPresignedUploadUrl` enforces `Number.isInteger(input.sizeBytes)` when `sizeBytes !== undefined && sizeBytes !== null`, rejecting floats like `1.5` with `400` while preserving `undefined`/`null` optional semantics.
4. `getR2ConfigStatus` and `requireR2Config` validate `R2_ACCOUNT_ID` against `/^[a-zA-Z0-9-]+$/` (and valid URL construction) when `R2_ENDPOINT` is unset, returning `configured: false` on `/api/storage/status` and `503` on `requireR2Config`.

---

## 6. Verification Method

After applying the edits to `server/services/r2Storage.ts`:
1. Run `npm run lint` -> expect exit code `0`.
2. Run `./node_modules/.bin/tsc --noEmit --target ES2022 --module NodeNext --moduleResolution NodeNext --skipLibCheck --esModuleInterop server/services/r2Storage.ts server/routes/r2Storage.ts scripts/upload-assets-to-r2.ts` -> expect exit code `0`.
3. Run a `npx tsx -e ...` runtime verification script checking:
   - `validateObjectKey("dtr-pdfs/a\x07b.pdf")`, `validateObjectKey("dtr-pdfs/a\nb.pdf")`, `validateObjectKey("dtr-pdfs/%2e%2e/p12/x.p12")`, `validateObjectKey("dtr-pdfs/a%2Fb.pdf")`, `validateObjectKey("dtr-pdfs/a%5cb.pdf")` -> all throw `R2StorageError` with `statusCode === 400`.
   - `validateObjectKey("p12/cert.p12")` -> returns `"p12/cert.p12"` (so `/api/storage/presign-download?key=p12%2Fcert.p12` still yields `403`).
   - `buildObjectKey("dtr-pdfs", "/x.pdf")`, `buildObjectKey("dtr-pdfs", "x.pdf\n")`, `buildObjectKey("dtr-pdfs", "%2e%2e/x.pdf")`, `buildObjectKey("dtr-pdfs", "a%2Fb.pdf")`, `buildObjectKey("dtr-pdfs", "a%5Cx.pdf")` -> all throw `400`.
   - `buildObjectKey("assets", "fonts/Roboto-Regular.ttf")` -> returns `"assets/fonts/Roboto-Regular.ttf"`.
   - `createPresignedUploadUrl({ filename: "a.pdf", contentType: "application/pdf", sizeBytes: 1.5 })` -> throws `400`, while `sizeBytes: 1024`, `sizeBytes: undefined`, and `sizeBytes: null` succeed.
   - With `R2_ENDPOINT=""` and `R2_ACCOUNT_ID="bad/acct"`: `getR2ConfigStatus()` has `configured: false, missingVars: []`, and `requireR2Config()` throws `503`. With `R2_ACCOUNT_ID="a1b2c3d4e5f60718293a4b5c6d7e8f90"` (or `"test-account-1"`), `requireR2Config()` succeeds. With `R2_ENDPOINT="http://127.0.0.1:49749"` and `R2_ACCOUNT_ID="local_dev"`, `requireR2Config()` still succeeds.
4. **Invalidation conditions**: Any of the malicious inputs above returning `200`, `?key=p12%2Fcert.p12` returning `400` instead of `403`, or `assets/fonts/Roboto-Regular.ttf` / valid hex `R2_ACCOUNT_ID` failing.
