# Handoff Report — M1 Explorer 3 (`explorer_m1_3`): R2 Service, Routes & Asset Sync Script (F2 & F4)

**Summary**: Completed read-only investigation of `server/`, `api/`, `scripts/`, and `public/` to produce a complete, contract-aligned blueprint for `server/services/r2Storage.ts`, `server/routes/r2Storage.ts`, and `scripts/upload-assets-to-r2.ts`. All designs match existing ESM/Express conventions, `PROJECT.md § Interface Contracts`, and dual R2 / local S3-compatible endpoint requirements.

---

## 1. Observation

### 1.1 Runtime, Module System & Dependencies
- `package.json:5`: `"type": "module"` — project runs as native ESM.
- `package.json:10-20`: Server runs via `tsx server/index.ts`; typechecking runs `tsc --noEmit` (`tsconfig.json:26-33` includes `"src"` and excludes `"scripts"`).
- `package.json:22-62`: `@aws-sdk/client-s3` and `@aws-sdk/s3-request-presigner` are not yet installed (must be added in M1). `dotenv` (`^17.2.3`) and `express` (`^4.21.2`) are installed.
- `.env.example:1-22`: Contains Turso, `PORT`, `GEMINI_API_KEY`, `APP_URL`, and `VITE_*` load-balance vars; no R2 variables yet.

### 1.2 Server Entrypoints & Router Conventions
- `server/index.ts:1-19`: Imports local modules with `.js` extensions (e.g., `import { db } from "./db.js";`, `import { omadaService } from "./services/omadaService.js";`) and invokes `dotenv.config()`.
- `server/index.ts:249-262`: Mounts named routers directly on `/api/<resource>` (e.g., `app.use("/api/dtr-storage", dtrStorageRouter);`, `app.use("/api/omada", omadaRouter);`).
- `api/index.ts:1-18,240-257`: Vercel serverless entrypoint uses `../server/...js` imports, wraps all routers in `apiRouter`, and mounts `apiRouter` on both `/api` and `/`.
- `netlify/functions/index.ts:1-4`: Wraps `api/index` with `serverless-http`.
- `server/index.ts:34-37`, `api/index.ts:32-35`, `vercel.json.bak:32-34`, `netlify.toml:30`: CSP includes `img-src 'self' data: blob: https:; font-src 'self' data: https:; connect-src 'self' https: wss: ws:; frame-src 'self' blob: data: https: ...`.

### 1.3 Service & Route Patterns
- `server/services/omadaService.ts:1,57-83`: Exports typed interfaces and service functions/singleton reading `process.env.*`.
- `server/services/pnpkiSigningService.ts:1-13`: Uses `crypto`, `Buffer`, and `process.env.*`.
- `server/routes/dtrStorage.ts:1-4,191-195,270-276`:
  - `export const dtrStorageRouter = Router();`
  - Success responses: `res.json({ success: true, ... })`
  - Error responses: `res.status(400|404|500).json({ success: false, error: error.message })`
- `server/routes/signingWorkspace.ts:1-4,248-251`: Same `{ success: false, error: "..." }` format for `400`/`404`/`500`.
- `server/routes/dtrGenerator.ts:1-13,141-143,644-647,737-740`: Same `{ success: false, error: "..." }` format for `400`/`403`/`404`/`500`.
- `server/routes/omada.ts:1-4,44-60`: Route handler delegates to service layer and maps validation failures (`400`) vs unexpected errors (`500`).

### 1.4 CLI Scripts & `public/` Asset Inventory
- `scripts/syncAllEgovToTurso.ts:1-15` and `scripts/create_signing_workspace_table.ts:1-8`: Load `.env` via `import dotenv from "dotenv"; dotenv.config();` and exit non-zero on missing required env vars.
- `scripts/prepare_and_seed_signing_workspace.ts:1-5`: Imports server modules via `../server/db.js` and `../server/services/pnpkiSigningService.js`.
- `public/` contains 11 files totaling `5,738,751` bytes (~5.47 MiB):
  - `public/AR_Ace_M._Malto_September_2026.pdf` (`1861104` B)
  - `public/DTR_Ace_M._Malto_September_2026.pdf` (`278963` B)
  - `public/DTR_RALPH_DELA_TORRE_September_2026.pdf` (`216233` B)
  - `public/bagong-pilipinas-logo.png` (`571376` B)
  - `public/dict-logo.png` (`247354` B)
  - `public/favicon.png` (`247354` B)
  - `public/fonts/NotoSerif-Italic.ttf` (`657092` B)
  - `public/fonts/NotoSerif-Regular.ttf` (`616196` B)
  - `public/fonts/Roboto-Bold.ttf` (`514260` B)
  - `public/fonts/Roboto-Regular.ttf` (`515100` B)
  - `public/signatures/rene-jane-r-buena-signature.png` (`13719` B)
- `src/` references (`src/pages/Login.tsx:240,252`, `src/components/layout/Sidebar.tsx:171`, `src/components/gatepass/GatePassModule.tsx:1260`, `src/components/freewifi/FreeWifiReportModal.tsx:601,625`, `src/components/reports/UniversalReportModal.tsx:586,610`, `src/pages/SigningWorkspace.tsx:248-249`, `src/pages/AceDtrCombiner.tsx:186-187,204-205`, `src/utils/dtrVectorPdf.ts:106-109`, `src/utils/reneJaneAutoSign.ts:634`) reference `/dict-logo.png`, `/bagong-pilipinas-logo.png`, `/fonts/*.ttf`, `/signatures/rene-jane-r-buena-signature.png`, `/DTR_Ace_M._Malto_September_2026.pdf`, and `/AR_Ace_M._Malto_September_2026.pdf`.

---

## 2. Logic Chain

1. **ESM + `.js` import resolution**: Because `package.json:5` sets `"type": "module"` and all `server/` & `api/` files use `.js` extensions on relative TypeScript imports, `server/services/r2Storage.ts`, `server/routes/r2Storage.ts`, and `scripts/upload-assets-to-r2.ts` must use ESM syntax and `.js` extensions for local imports (`../services/r2Storage.js`, `../server/services/r2Storage.js`).
2. **Router mounting parity**: Both `server/index.ts` and `api/index.ts` mount every domain router independently; therefore `r2StorageRouter` must be mounted at `app.use("/api/storage", r2StorageRouter)` in `server/index.ts` and `apiRouter.use("/storage", r2StorageRouter)` in `api/index.ts`.
3. **Dynamic env resolution & S3Client lifecycle**: Reading `process.env` lazily inside `getR2ConfigStatus()` / `requireR2Config()` (instead of module-top constants) and keying the cached `S3Client` by `(endpoint, accessKeyId, secretAccessKey, forcePathStyle)` ensures runtime or test-harness env mutations immediately take effect without stale credentials or endpoints.
4. **R2 + Local S3 compatibility & SDK v3 presigned PUT fix**:
   - Setting `region: "auto"` and `forcePathStyle: Boolean(customEndpoint)` supports both Cloudflare R2 (`https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com`) and local HTTP S3-compatible mock endpoints (`R2_ENDPOINT=http://127.0.0.1:<port>`).
   - Newer `@aws-sdk/client-s3` versions default `requestChecksumCalculation` to `"WHEN_SUPPORTED"`, which appends `x-amz-checksum-crc32` to presigned `PUT` URLs and breaks direct browser/fetch uploads to R2. Explicitly setting `requestChecksumCalculation: "WHEN_REQUIRED"` and `responseChecksumValidation: "WHEN_REQUIRED"` avoids unwanted checksum query parameters.
5. **Security & status precedence**:
   - `PROJECT.md § Interface Contracts (2)` mandates `400` on invalid input / path traversal, `403` on `p12/` client download requests, `503` on missing R2 config, and `publicUrl: null` for all non-`assets` folders.
   - Checking input validation (`400`) and `p12/` prohibition (`403`) before `requireR2Config()` (`503`) guarantees `p12/` client download attempts are always rejected with `403` even if R2 is not configured.
6. **Deterministic `assets/` keys vs unique document keys**:
   - `src/` fetches static files by known relative paths (`/fonts/Roboto-Regular.ttf`, `/dict-logo.png`, etc.). Thus `buildObjectKey("assets", relPath)` should produce deterministic keys (`assets/fonts/Roboto-Regular.ttf`, `assets/dict-logo.png`) so `scripts/upload-assets-to-r2.ts` and `getPublicAssetUrl()` align 1-to-1.
   - User/document folders (`dtr-pdfs`, `signing-workspace`, `signatures`, `p12`) should include a timestamp/random prefix (`${folder}/${safeEntityId}/${ts}-${rand}-${safeFile}` or `${folder}/${ts}-${rand}-${safeFile}`) to prevent collisions and silent overwrites.

---

## 3. Caveats

- Test source code (`tests/`, `*.test.*`, `*.spec.*`, and `scripts/test_*.ts`) was intentionally not inspected per `demo` integrity mode.
- Exact `@aws-sdk/client-s3` version will be determined when M1 installs `@aws-sdk/client-s3` and `@aws-sdk/s3-request-presigner`; verify `requestChecksumCalculation` / `responseChecksumValidation` properties typecheck cleanly against the installed SDK version.
- CSP in `server/index.ts` / `api/index.ts` / `vercel.json.bak` / `netlify.toml` already allows `https:` in `img-src`, `font-src`, `connect-src`, and `frame-src`. If local dev/E2E ever serves presigned URLs from `http://127.0.0.1:*` in a browser context, local CSP would need `http://localhost:* http://127.0.0.1:*` in `connect-src` / `img-src` / `frame-src` (handled in F4 CSP review).

---

## 4. Conclusion — Detailed M1 Blueprint (F2 & F4)

### Blueprint A: `server/services/r2Storage.ts`

#### Exports & Types
```ts
import crypto from "node:crypto";
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  DeleteObjectCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

export const REQUIRED_R2_ENV_VARS = [
  "R2_ACCOUNT_ID",
  "R2_ACCESS_KEY_ID",
  "R2_SECRET_ACCESS_KEY",
  "R2_BUCKET_NAME",
  "R2_PUBLIC_URL",
] as const;

export const R2_ALLOWED_FOLDERS = [
  "dtr-pdfs",
  "signing-workspace",
  "signatures",
  "p12",
  "assets",
] as const;

export type R2Folder = (typeof R2_ALLOWED_FOLDERS)[number];

export const R2_PRIVATE_FOLDERS: ReadonlySet<R2Folder> = new Set([
  "dtr-pdfs",
  "signing-workspace",
  "signatures",
  "p12",
]);

export const DEFAULT_PRESIGN_EXPIRES_SECONDS = 900;
export const MAX_PRESIGN_EXPIRES_SECONDS = 604800; // 7 days (S3 v4 limit)
export const MAX_PRESIGN_UPLOAD_BYTES = 100 * 1024 * 1024; // 100 MB safety ceiling

export class R2StorageError extends Error {
  readonly statusCode: number;
  readonly missingVars?: string[];

  constructor(message: string, statusCode = 500, missingVars?: string[]) {
    super(message);
    this.name = "R2StorageError";
    this.statusCode = statusCode;
    this.missingVars = missingVars;
  }
}

export interface R2ConfigStatus {
  configured: boolean;
  provider: "cloudflare-r2";
  bucket: string | null;
  publicUrlConfigured: boolean;
  missingVars: string[];
}

export interface ResolvedR2Config {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
  publicUrl: string;
  endpoint: string;
  customEndpoint: boolean;
  presignExpiresSeconds: number;
}
```

#### Config Normalization & Validation Logic
1. `normalizeR2Url(raw?: string | null): string | null`:
   - Trim string; return `null` if empty.
   - Strip trailing slashes: `const cleaned = trimmed.replace(/\/+$/, "");`.
   - Parse with `new URL(cleaned)`; require `parsed.protocol === "https:" || parsed.protocol === "http:"`. On invalid URL or unsupported protocol, return `null`.
   - Return `cleaned`.
2. `parsePresignExpiresSeconds(raw?: string): number`:
   - If empty/undefined -> `DEFAULT_PRESIGN_EXPIRES_SECONDS` (`900`).
   - Parse base-10 integer; if `!Number.isFinite(n) || n <= 0` -> `900`.
   - Clamp `Math.min(n, MAX_PRESIGN_EXPIRES_SECONDS)`.
3. `getR2ConfigStatus(): R2ConfigStatus`:
   - Check each var in `REQUIRED_R2_ENV_VARS` via `(process.env[k] || "").trim()`; collect empty ones in `missingVars`.
   - `bucket = (process.env.R2_BUCKET_NAME || "").trim() || null`.
   - `normalizedPublicUrl = normalizeR2Url(process.env.R2_PUBLIC_URL)`.
   - `rawEndpoint = (process.env.R2_ENDPOINT || "").trim()`.
   - `endpointValid = !rawEndpoint || Boolean(normalizeR2Url(rawEndpoint))`.
   - `publicUrlConfigured = Boolean(normalizedPublicUrl)`.
   - `configured = missingVars.length === 0 && publicUrlConfigured && endpointValid`.
   - Return `{ configured, provider: "cloudflare-r2", bucket, publicUrlConfigured, missingVars }`.
4. `isR2Configured(): boolean`:
   - Return `getR2ConfigStatus().configured`.
5. `requireR2Config(): ResolvedR2Config`:
   - Compute `status = getR2ConfigStatus()`.
   - If `status.missingVars.length > 0`:
     `throw new R2StorageError(\`Cloudflare R2 storage is not configured. Missing required environment variables: \${status.missingVars.join(", ")}\`, 503, status.missingVars)`.
   - `const publicUrl = normalizeR2Url(process.env.R2_PUBLIC_URL);`
   - If `!publicUrl`:
     `throw new R2StorageError("Invalid R2_PUBLIC_URL: must be a valid http(s) URL.", 503)`.
   - `const rawEndpoint = (process.env.R2_ENDPOINT || "").trim();`
   - `const customEndpointUrl = rawEndpoint ? normalizeR2Url(rawEndpoint) : null;`
   - If `rawEndpoint && !customEndpointUrl`:
     `throw new R2StorageError("Invalid R2_ENDPOINT: must be a valid http(s) URL.", 503)`.
   - `const accountId = process.env.R2_ACCOUNT_ID!.trim();`
   - `const endpoint = customEndpointUrl || \`https://\${accountId}.r2.cloudflarestorage.com\`;`
   - Return `{ accountId, accessKeyId, secretAccessKey, bucket, publicUrl, endpoint, customEndpoint: Boolean(customEndpointUrl), presignExpiresSeconds: parsePresignExpiresSeconds(process.env.R2_PRESIGN_EXPIRES_SECONDS) }`.

#### S3Client Lifecycle
```ts
let cachedClient: S3Client | null = null;
let cachedFingerprint: string | null = null;

export function getR2Client(): { client: S3Client; config: ResolvedR2Config } {
  const config = requireR2Config();
  const forcePathStyle = config.customEndpoint;
  const fingerprint = `${config.endpoint}|${config.accessKeyId}|${config.secretAccessKey}|${forcePathStyle}`;

  if (!cachedClient || cachedFingerprint !== fingerprint) {
    if (cachedClient) {
      try { cachedClient.destroy(); } catch {}
    }
    cachedClient = new S3Client({
      region: "auto",
      endpoint: config.endpoint,
      forcePathStyle,
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
    });
    cachedFingerprint = fingerprint;
  }

  return { client: cachedClient, config };
}

export function resetR2ClientCache(): void {
  if (cachedClient) {
    try { cachedClient.destroy(); } catch {}
  }
  cachedClient = null;
  cachedFingerprint = null;
}
```

#### Key Validation & Safe Key Builder
1. `validateFolder(folder?: string): R2Folder`:
   - Default when `folder === undefined || folder === ""` (at route level) is `"dtr-pdfs"`.
   - Must exist in `R2_ALLOWED_FOLDERS`, else `throw new R2StorageError(\`Invalid storage folder "\${folder}". Allowed: \${R2_ALLOWED_FOLDERS.join(", ")}\`, 400)`.
2. `sanitizeSegment(seg: string): string`:
   - Replace unsafe chars (`[^a-zA-Z0-9._-]`) with `"_"`, collapse multiple `_`, trim leading/trailing `.` if segment is `.` or `..` (reject `.` / `..` / empty after sanitization with `400`).
3. `buildObjectKey(folder: R2Folder, filename: string, entityId?: string): string`:
   - Validate `folder` via `validateFolder(folder)`.
   - Validate `filename` is a non-empty string, contains no null bytes (`\0`), no backslashes (`\`), and no `..` traversal (`/(^|[\\/])\.\.([\\/]|$)/.test(filename)` or `filename.includes("..")` -> `throw new R2StorageError("Invalid filename: path traversal is not allowed", 400)`).
   - Strip leading slashes `/+`.
   - If `folder === "assets"`:
     - Split on `/` into segments, reject empty segments, sanitize each segment (`[^a-zA-Z0-9._-] -> _`), join with `/`.
     - If `entityId` is provided: sanitize `entityId` (reject `..` / `/` / `\` -> `400`; replace `[^a-zA-Z0-9._-] -> _`) and return `assets/${safeEntityId}/${safeRelPath}`; else return `assets/${safeRelPath}`.
   - If `folder !== "assets"` (`dtr-pdfs`, `signing-workspace`, `signatures`, `p12`):
     - Take basename or sanitized relative filename (for single file upload, extract final non-empty segment or replace `/` with `_` after traversal check, sanitize `[^a-zA-Z0-9._-] -> _`, enforce max filename length e.g. 180 chars preserving extension).
     - Generate uniqueness token: `${Date.now()}-${crypto.randomBytes(4).toString("hex")}`.
     - If `entityId` provided and non-empty after trim: sanitize `entityId` (reject `..`, `\0`, `/`, `\` -> `400`; `[^a-zA-Z0-9._-] -> _`), return `${folder}/${safeEntityId}/${token}-${safeFilename}`.
     - Else return `${folder}/${token}-${safeFilename}`.
4. `validateObjectKey(rawKey: unknown): string`:
   - Must be non-empty `string`, length `<= 1024`.
   - Reject `\0`, `\`, `?`, `#`, leading `/`, `//`, or any segment equal to `.` or `..` (plus `rawKey.includes("..")`).
   - Split on `/`: must have `>= 2` segments; `segments[0]` must be in `R2_ALLOWED_FOLDERS`; all segments non-empty.
   - Return normalized `key`.

#### Service Operations
1. `createPresignedUploadUrl(input)`:
   - Input: `{ filename: string; contentType: string; folder?: string; sizeBytes?: number; entityId?: string; expiresIn?: number }`
   - Validate:
     - `folder` (default `"dtr-pdfs"`) via `validateFolder`.
     - `filename` non-empty string (`400`).
     - `contentType` non-empty string matching `^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+(?:\s*;.*)?$` case-insensitive (`400`).
     - If `sizeBytes !== undefined`: must be finite integer/number `> 0` and `<= MAX_PRESIGN_UPLOAD_BYTES` (`400`).
   - Build `key = buildObjectKey(folder, filename, entityId)`.
   - Call `const { client, config } = getR2Client();` (`503` if unconfigured).
   - `ttl = input.expiresIn ? parsePresignExpiresSeconds(String(input.expiresIn)) : config.presignExpiresSeconds`.
   - `const cmd = new PutObjectCommand({ Bucket: config.bucket, Key: key, ContentType: contentType });`
   - `const uploadUrl = await getSignedUrl(client, cmd, { expiresIn: ttl });`
   - `const publicUrl = folder === "assets" ? \`\${config.publicUrl}/\${key}\` : null;` (strictly `null` for `p12`, `dtr-pdfs`, `signing-workspace`, `signatures`).
   - Return `{ uploadUrl, key, publicUrl, expiresIn: ttl, method: "PUT" as const, headers: { "Content-Type": contentType } }`.
2. `createPresignedDownloadUrl(input)`:
   - Input: `{ key: unknown; downloadFilename?: unknown; expiresIn?: number }`
   - Validate `key = validateObjectKey(input.key)` (`400` if invalid/traversal).
   - **Security gate**: `if (key.startsWith("p12/")) throw new R2StorageError("Direct client download of private p12 keystores is forbidden.", 403);`
   - Call `const { client, config } = getR2Client();` (`503` if unconfigured).
   - If `downloadFilename` provided (non-empty string): sanitize quotes/CR/LF/slashes (`replace(/["\r\n\\/]/g, "_")`) and set `ResponseContentDisposition: \`attachment; filename="\${safeDownloadName}"\``.
   - `ttl = input.expiresIn ? parsePresignExpiresSeconds(String(input.expiresIn)) : config.presignExpiresSeconds`.
   - `const cmd = new GetObjectCommand({ Bucket: config.bucket, Key: key, ...(disposition ? { ResponseContentDisposition: disposition } : {}) });`
   - `const downloadUrl = await getSignedUrl(client, cmd, { expiresIn: ttl });`
   - Return `{ downloadUrl, key, expiresIn: ttl }`.
3. `putObjectBuffer(input)`:
   - Input: `{ key: string; body: Buffer | Uint8Array; contentType: string; cacheControl?: string; metadata?: Record<string, string> }`
   - Validate `key = validateObjectKey(input.key)`.
   - `const { client, config } = getR2Client();`
   - Send `PutObjectCommand({ Bucket: config.bucket, Key: key, Body: input.body, ContentType: input.contentType, ...(input.cacheControl ? { CacheControl: input.cacheControl } : {}), ...(input.metadata ? { Metadata: input.metadata } : {}) })`.
   - Return `{ key, etag: res.ETag ?? null, sizeBytes: input.body.byteLength, publicUrl: key.startsWith("assets/") ? \`\${config.publicUrl}/\${key}\` : null }`.
4. `getObjectBuffer(rawKey: string)`:
   - Validate `key = validateObjectKey(rawKey)` (server-side only: permits `p12/` keys for `dtrGenerator.ts` / `pnpkiSigningService.ts`).
   - `const { client, config } = getR2Client();`
   - Send `GetObjectCommand({ Bucket: config.bucket, Key: key })`; catch `NoSuchKey` / HTTP 404 and throw `R2StorageError(\`Object not found: \${key}\`, 404)`.
   - Convert `res.Body` via `await res.Body.transformToByteArray()` (with `AsyncIterable` stream fallback) -> `Buffer.from(...)`.
   - Return `{ buffer, key, contentType: res.ContentType, contentLength: res.ContentLength, etag: res.ETag }`.
5. `headObject(rawKey: string)`:
   - Validate `key = validateObjectKey(rawKey)`.
   - `const { client, config } = getR2Client();`
   - Send `HeadObjectCommand({ Bucket: config.bucket, Key: key })`. On `NotFound` / `$metadata.httpStatusCode === 404`, return `{ exists: false, key }`.
   - Otherwise return `{ exists: true, key, contentType: res.ContentType, contentLength: res.ContentLength, etag: res.ETag, lastModified: res.LastModified?.toISOString() }`.
6. `deleteObject(rawKey: string)`:
   - Validate `key = validateObjectKey(rawKey)`.
   - `const { client, config } = getR2Client();`
   - Send `DeleteObjectCommand({ Bucket: config.bucket, Key: key })`.
   - Return `{ deleted: true, key }`.
7. `getPublicAssetUrl(assetPath: string): string | null`:
   - Trim, strip leading `/+`. Reject empty or `..` or `\` or private prefixes (`p12/`, `dtr-pdfs/`, `signing-workspace/`, `signatures/`).
   - Prepend `assets/` if not already starting with `assets/`.
   - Read `normalizeR2Url(process.env.R2_PUBLIC_URL)`; if `null`, return `null`.
   - Return `${publicUrl}/${normalizedKey}`.

---

### Blueprint B: `server/routes/r2Storage.ts` & Mounts

```ts
import { Router, Request, Response } from "express";
import {
  getR2ConfigStatus,
  createPresignedUploadUrl,
  createPresignedDownloadUrl,
  headObject,
  deleteObject,
  validateObjectKey,
  R2StorageError,
} from "../services/r2Storage.js";

export const r2StorageRouter = Router();
```

Centralized error mapper inside `r2Storage.ts`:
```ts
function handleR2RouteError(res: Response, error: unknown, fallbackMessage: string) {
  if (error instanceof R2StorageError) {
    return res.status(error.statusCode).json({
      success: false,
      error: error.message,
      ...(error.missingVars ? { missingVars: error.missingVars } : {}),
    });
  }
  const err = error as any;
  console.error(`[R2 Storage Route Error] ${fallbackMessage}:`, err);
  return res.status(500).json({
    success: false,
    error: err?.message || fallbackMessage,
  });
}
```

Endpoints:
1. **`GET /status`** (`/api/storage/status`):
   - Returns `200`: `{ success: true, ...getR2ConfigStatus() }` -> includes `configured`, `provider: "cloudflare-r2"`, `bucket`, `publicUrlConfigured`, `missingVars`. Never leaks credentials.
2. **`POST /presign-upload`** (`/api/storage/presign-upload`):
   - Extracts `{ filename, contentType, folder, sizeBytes, entityId }` from `req.body || {}`.
   - Calls `createPresignedUploadUrl({ filename, contentType, folder, sizeBytes, entityId })`.
   - Returns `200`: `{ success: true, ...result }` (`uploadUrl`, `key`, `publicUrl`, `expiresIn`, `method: "PUT"`, `headers`).
   - Returns `400` on invalid input/folder/contentType/path traversal, `503` if R2 env vars missing.
3. **`POST /presign-download`** (`/api/storage/presign-download`):
   - Extracts `{ key, downloadFilename }` from `req.body || {}`.
   - Calls `createPresignedDownloadUrl({ key, downloadFilename })`.
   - Returns `200`: `{ success: true, ...result }` (`downloadUrl`, `key`, `expiresIn`).
   - Returns `400` (invalid key), `403` (`p12/` key), `503` (unconfigured).
4. **`GET /presign-download`** (`/api/storage/presign-download?key=...&downloadFilename=...`):
   - Reads `key = req.query.key` (ensure single string, not array -> `400` if array/missing) and optional `downloadFilename = req.query.downloadFilename`.
   - Calls `createPresignedDownloadUrl({ key, downloadFilename })`.
   - Returns `200`: `{ success: true, ...result }`.
5. **`GET /object`** (`/api/storage/object?key=...`) & **`DELETE /object`** (`/api/storage/object?key=...` or body `{ key }`):
   - Validates `key = validateObjectKey(rawKey)` (`400`).
   - Rejects `p12/` keys with `403` (never expose private key metadata/deletion from generic client endpoint).
   - `GET /object`: calls `headObject(key)` -> returns `200` `{ success: true, ...meta }` (or `404` if `!meta.exists` — wait: returning `res.status(meta.exists ? 200 : 404).json({ success: meta.exists, ...meta })` is REST-idiomatic and tells callers whether the object exists).
   - `DELETE /object`: calls `deleteObject(key)` -> returns `200` `{ success: true, deleted: true, key }`.

Mounts:
- `server/index.ts`:
  - `import { r2StorageRouter } from "./routes/r2Storage.js";`
  - `app.use("/api/storage", r2StorageRouter);`
- `api/index.ts`:
  - `import { r2StorageRouter } from "../server/routes/r2Storage.js";`
  - `apiRouter.use("/storage", r2StorageRouter);`

---

### Blueprint C: `scripts/upload-assets-to-r2.ts`

1. **CLI & Env Loading**:
   - `import fs from "node:fs";`
   - `import path from "node:path";`
   - `import dotenv from "dotenv";`
   - `dotenv.config();`
   - Import `requireR2Config`, `putObjectBuffer`, `headObject`, `getPublicAssetUrl`, `R2StorageError` from `../server/services/r2Storage.js`.
2. **Flags**:
   - `--dry-run`: Print planned keys, Content-Type, Cache-Control, byte sizes, and target public URLs without calling R2.
   - `--skip-existing`: Call `headObject(key)` and skip upload if `exists && contentLength === fileBuffer.byteLength`.
3. **File Discovery**:
   - Walk `path.resolve(process.cwd(), "public")` recursively (`fs.readdirSync(..., { withFileTypes: true })`), sorted lexicographically.
   - Ignore hidden files starting with `.` (e.g., `.DS_Store`).
   - Compute relative POSIX path: `path.relative(publicDir, absPath).split(path.sep).join("/")`.
   - Map to R2 key: `assets/${relPosixPath}`.
4. **MIME & Cache-Control Map**:
   ```ts
   const MIME_TYPES: Record<string, string> = {
     ".pdf": "application/pdf",
     ".png": "image/png",
     ".jpg": "image/jpeg",
     ".jpeg": "image/jpeg",
     ".webp": "image/webp",
     ".svg": "image/svg+xml",
     ".ico": "image/x-icon",
     ".ttf": "font/ttf",
     ".woff": "font/woff",
     ".woff2": "font/woff2",
     ".otf": "font/otf",
     ".json": "application/json",
   };

   function getCacheControl(ext: string): string {
     if ([".ttf", ".woff", ".woff2", ".otf"].includes(ext)) {
       return "public, max-age=31536000, immutable";
     }
     return "public, max-age=86400, stale-while-revalidate=604800";
   }
   ```
5. **Execution & Error Handling**:
   - If not `--dry-run`, call `requireR2Config()` upfront; on `R2StorageError`, log missing env vars cleanly and `process.exit(1)`.
   - Upload each file sequentially (or concurrency 3) via `putObjectBuffer({ key, body, contentType, cacheControl })`.
   - Log each file: `[UPLOADED]` / `[SKIPPED]` / `[DRY-RUN]` / `[FAILED]` with size and `getPublicAssetUrl(key)`.
   - Print final summary (`uploaded`, `skipped`, `failed`, `totalBytes`) and `process.exit(1)` if `failed > 0`.
   - Optional `package.json` script: `"r2:sync-assets": "tsx scripts/upload-assets-to-r2.ts"`.

---

## 5. Verification Method

Once M1 implements these files, independently verify via:
1. **Typecheck & Build**:
   - `npm run lint` (`tsc --noEmit`)
   - `npm run build`
2. **Service / Route Runtime Checks** (with `tsx`):
   - Inspect `GET /api/storage/status` with R2 env vars unset -> verify `200` with `{ configured: false, provider: "cloudflare-r2", missingVars: ["R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_BUCKET_NAME", "R2_PUBLIC_URL"] }`.
   - Inspect `POST /api/storage/presign-upload` with R2 env vars unset -> verify `503`.
   - Inspect `POST /api/storage/presign-download` with `{ key: "p12/test.p12" }` -> verify `403`.
   - Inspect `POST /api/storage/presign-download` with `{ key: "../secret.pdf" }` -> verify `400`.
   - With R2 env vars (or local S3 mock via `R2_ENDPOINT`) set:
     - `POST /api/storage/presign-upload` (`folder: "dtr-pdfs"`) -> verify `200`, `publicUrl === null`, `method === "PUT"`, `headers["Content-Type"]` matches, no `x-amz-checksum-crc32` in `uploadUrl`.
     - `POST /api/storage/presign-upload` (`folder: "assets"`) -> verify `200` and `publicUrl` starts with `R2_PUBLIC_URL`.
3. **Asset Sync Dry-Run**:
   - `npx tsx scripts/upload-assets-to-r2.ts --dry-run` -> verify all 11 files in `public/` map to `assets/...` with `application/pdf`, `image/png`, and `font/ttf` Content-Types and appropriate `Cache-Control` headers.
4. **Invalidation Conditions**:
   - Blueprint must be revised if `@aws-sdk/client-s3` version installed does not support `requestChecksumCalculation` option or if `PROJECT.md § Interface Contracts` changes route paths or required env variable names.
