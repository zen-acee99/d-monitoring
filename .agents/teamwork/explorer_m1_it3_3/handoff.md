# Handoff Report — M1 Iteration 3 Schema/Route Parity & Contract Completeness (`explorer_m1_it3_3`)

**Handoff Type:** Hard (Investigation complete)  
**Core Summary:** `server/schema.ts` columns on `dtr_generator`, `dtr_storage`, and `signing_workspace_documents` match `PROJECT.md` §3 100%, and F1–F3 plus route mounting (`server/index.ts`, `api/index.ts`, `netlify/functions/index.ts`) satisfy `PROJECT.md` §1–2; however, `server/index.ts:51` and `api/index.ts:49` still omit `${r2CspOrigins}` in `img-src`, `font-src`, and `connect-src` (plus `R2_ENDPOINT` in `getR2CspOrigins()`), and `ensureIndexExists` (`server/schema.ts:328-334`) silently swallows non-`"no such column"` errors without `console.warn`.

---

## 1. Observation

### 1.1 `server/schema.ts` — `ensureIndexExists` & `PROJECT.md` §3 Schema Parity
- **`ensureIndexExists` (`server/schema.ts:328-334`)**:
  ```ts
  async function ensureIndexExists(sql: string): Promise<void> {
    try {
      await db.execute(sql);
    } catch {
      // Legacy table variants may lack an older non-R2 column; do not abort subsequent indexes.
    }
  }
  ```
  By contrast, `ensureColumnExists` (`server/schema.ts:320-325`) checks `const msg = String(err?.message || "").toLowerCase(); if (!msg.includes("duplicate column")) { throw err; }`.
- **R2 Table Columns vs `PROJECT.md` §3 (`PROJECT.md:59-62`)**:

| Table | `PROJECT.md` §3 Contract | `server/schema.ts` (`CREATE TABLE` + `ensureColumnExists`) | Parity |
|---|---|---|---|
| `dtr_generator` | `p12_r2_key TEXT`, `signature_r2_key TEXT`, `storage_provider TEXT DEFAULT 'turso'` | `CREATE TABLE` lines `541-543`; `ensureColumnExists` lines `548-550`; indexes via `ensureIndexExists` lines `551-553` | Exact match |
| `dtr_storage` | `pdf_r2_key TEXT`, `pdf_r2_url TEXT`, `signature_r2_key TEXT`, `employee_signature_r2_key TEXT`, `supervisor_signature_r2_key TEXT`, `storage_provider TEXT DEFAULT 'turso'` | `CREATE TABLE` lines `612-617`; `ensureColumnExists` lines `653-658`; indexes via `ensureIndexExists` lines `659-662` | Exact match |
| `signing_workspace_documents` | `pdf_r2_key TEXT`, `pdf_r2_url TEXT`, `signature_r2_key TEXT`, `storage_provider TEXT DEFAULT 'turso'` | `CREATE TABLE` lines `745-748`; `ensureColumnExists` lines `753-756`; indexes via `ensureIndexExists` lines `757-761` | Exact match |

### 1.2 `PROJECT.md` §1–2 & Feature Inventory F1–F4 Inspection
- **F1 / §1 (`.env.example`, `src/vite-env.d.ts`, `server/services/r2Storage.ts`)**:
  - `.env.example:26-40` documents all 5 required vars (`R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME`, `R2_PUBLIC_URL`) and all 3 optional vars (`R2_ENDPOINT`, `R2_PRESIGN_EXPIRES_SECONDS="900"`, `VITE_R2_PUBLIC_URL`).
  - `src/vite-env.d.ts:12` declares `readonly VITE_R2_PUBLIC_URL?: string;`.
  - `server/services/r2Storage.ts:11-17, 278-367` validates all 5 required vars, defaults `R2_ENDPOINT` to `https://${accountId}.r2.cloudflarestorage.com` (`line 355`), defaults `R2_PRESIGN_EXPIRES_SECONDS` to `900` (`lines 36, 267-276`), and throws `R2StorageError(..., 503, missingVars)` when unconfigured/invalid.
- **F2 / §2 (`server/routes/r2Storage.ts`, `server/services/r2Storage.ts`)**:
  - `GET /api/storage/status` (`server/routes/r2Storage.ts:31-41`) returns `200` with `{ success: true, configured, provider: "cloudflare-r2", bucket, publicUrlConfigured, missingVars }` (no credentials exposed).
  - `POST /api/storage/presign-upload` (`server/routes/r2Storage.ts:44-61`, `server/services/r2Storage.ts:598-645`) validates `folder`, `contentType`, integer `sizeBytes <= 100 MB`, and `filename`/`entityId` (`400` on invalid/traversal/SVG) before `getR2Client()` (`503` if unconfigured); returns `{ success: true, uploadUrl, key, publicUrl, expiresIn, method: "PUT", headers: { "Content-Type": contentType } }` with `publicUrl: null` for all private folders (`dtr-pdfs`, `signing-workspace`, `signatures`, `p12`) and `${config.publicUrl}/${key}` only when `folder === "assets"` (`line 633`).
  - `POST /api/storage/presign-download` & `GET /api/storage/presign-download` (`server/routes/r2Storage.ts:64-104`, `server/services/r2Storage.ts:647-692`) validate `key` (`400`), reject `p12/` with `403`, reject array query params with `400` (and non-string `qs` objects via `typeof` checks), and return `{ success: true, downloadUrl, key, expiresIn }`.
  - `GET /api/storage/object` & `DELETE /api/storage/object` (`server/routes/r2Storage.ts:107-161`) reject invalid keys (`400`) and `p12/` keys (`403`), returning `404` on missing `GET` or `200` on success.
- **F4 — CSP Headers (`server/index.ts`, `api/index.ts`, `netlify.toml`, `vercel.json.bak`)**:
  - `server/index.ts:27-38` and `api/index.ts:25-36` (`getR2CspOrigins()`):
    ```ts
    return ["https://*.r2.dev", "https://*.r2.cloudflarestorage.com", r2PublicOrigin]
      .filter(Boolean)
      .join(" ");
    ```
    Neither includes `process.env.R2_ENDPOINT` origin.
  - `server/index.ts:51`:
    `img-src 'self' data: blob: https:; font-src 'self' data: https:; connect-src 'self' https: wss: ws:; frame-src 'self' blob: data: ${r2CspOrigins} https:; object-src 'self' blob: data: ${r2CspOrigins} https:; child-src 'self' blob: data: ${r2CspOrigins} https:;`
  - `api/index.ts:49`:
    `img-src 'self' data: blob: https:; font-src 'self' data: https:; connect-src 'self' https: wss: ws:; frame-src 'self' blob: data: https://accounts.google.com https://*.firebaseapp.com ${r2CspOrigins}; object-src 'self' blob: data: ${r2CspOrigins}; child-src 'self' blob: data: ${r2CspOrigins};`
  - In **both** `server/index.ts:51` and `api/index.ts:49`, `img-src`, `font-src`, and `connect-src` still omit `${r2CspOrigins}`.
  - `netlify.toml:30` and `vercel.json.bak:33` have `https://*.r2.dev https://*.r2.cloudflarestorage.com https:` in `frame-src`, `object-src`, `child-src`, and `https:` in `img-src`, `font-src`, `connect-src`.
- **F4 — Route Mounting & Serverless Parity (`server/index.ts`, `api/index.ts`, `netlify/functions/index.ts`, `server/routes/projects.ts`, `server/load-balancer.ts`)**:
  - `server/index.ts:277-278`: `app.use("/api/storage", r2StorageRouter);` is mounted before `app.use("/api", projectsRouter);`.
  - `api/index.ts:269-273`: `apiRouter.use("/storage", r2StorageRouter);` is mounted before `apiRouter.use("/", projectsRouter);`, and `apiRouter` is mounted at both `app.use("/api", apiRouter)` and `app.use("/", apiRouter)`.
  - `server/routes/projects.ts:975-980` binds wildcard `/:table` and `/:table/:id` at the end of `projectsRouter`.
  - `netlify/functions/index.ts:1-4`:
    ```ts
    import serverless from 'serverless-http';
    import app from '../../api/index';

    export const handler = serverless(app);
    ```
    (`netlify.toml:11-14` rewrites `/api/*` -> `/.netlify/functions/index` with `status = 200`; `serverless-http` `^4.0.0` is in `package.json:61`).
  - `server/load-balancer.ts:423-437`: `/api/storage/*` falls through `SHARED_API_PREFIXES` (`lines 56-67`) to `monitoringApi` (`:3001`), which mounts `r2StorageRouter`.
- **F4 — `scripts/upload-assets-to-r2.ts`**:
  - `lines 116-122`: `--dry-run` skips `putObjectBuffer`, so `validateObjectKey(key)` and `validateContentType("assets", contentType, { allowSvgInAssets: true })` are not executed during dry runs.
  - Currently `public/` contains 11 regular files totaling `5,738,751` bytes.

### 1.3 Direct Verification Commands Run
1. `npm run lint` (`tsc --noEmit`): **Exit code `0`**.
2. `npm run build` (`vite build`): **Exit code `0`** (`2982 modules transformed`, `dist/` built in `32.99s`).
3. `npx tsx scripts/upload-assets-to-r2.ts --dry-run`: **Exit code `0`** (`totalFiles=11, uploaded=0, skipped=0, failed=0, totalBytes=5738751`).
4. `./node_modules/.bin/tsc --noEmit --target ES2022 --module NodeNext --moduleResolution NodeNext --skipLibCheck --esModuleInterop server/services/r2Storage.ts server/routes/r2Storage.ts scripts/upload-assets-to-r2.ts`: **Exit code `0`**.

---

## 2. Logic Chain

1. **Schema parity (`Observation 1.1`)**: Every R2 column required by `PROJECT.md` §3 is present in both `CREATE TABLE IF NOT EXISTS` and `ensureColumnExists(...)` for `dtr_generator`, `dtr_storage`, and `signing_workspace_documents` before any `ensureIndexExists(...)` runs. Updating `ensureIndexExists` (`server/schema.ts:328-334`) to check `const msg = String(err?.message || err || "").toLowerCase();` and emit `console.warn(...)` only when `!msg.includes("no such column")` (without re-throwing) keeps silent tolerance for older tables missing non-R2 columns while surfacing transient Turso network/lock errors.
2. **CSP gaps (`Observation 1.2`)**: Because `server/index.ts:51` and `api/index.ts:49` omit `${r2CspOrigins}` from `img-src`, `font-src`, and `connect-src`, any `http://` R2 origin (e.g., `http://127.0.0.1:9000` allowed by `normalizeR2Url` at `server/services/r2Storage.ts:258`) is blocked for `<img>`, `@font-face`, and `fetch()`/`PUT` presigned transfers, and `R2_PUBLIC_URL` parity across CSP directives fails Review Scope #2. Additionally, including `process.env.R2_ENDPOINT` origin in `getR2CspOrigins()` ensures custom S3 endpoints that differ from `R2_PUBLIC_URL` are also permitted in `connect-src`.
3. **Dual `/api` + `/` mounting & Netlify parity (`Observation 1.2`)**: In `server/index.ts:277-278` and `api/index.ts:269-273`, `r2StorageRouter` precedes `projectsRouter`, preventing `/:table` in `projectsRouter` from shadowing `/api/storage/*`. In `api/index.ts`, mounting `apiRouter` on both `/api` and `/` handles both preserved `/api/storage/*` paths (Vercel/Netlify rewrite) and stripped `/storage/*` paths. `netlify/functions/index.ts` wraps the same `api/index` Express `app` via `serverless-http`.
   - *Subtle edge case*: If a non-existent path under `/api/storage/...` (e.g., `GET /api/storage/unknown`) is requested, `r2StorageRouter` calls `next()` and falls through to `projectsRouter`'s `/:table/:id` (`server/routes/projects.ts:977`), which returns `400 Invalid project table: "storage"` (existing repo behavior shared with `/api/users/*`, not an M1 regression).
   - *Subtle note on `netlify/functions/index.ts:2`*: `import app from '../../api/index'` omits `.js`, which Netlify's esbuild bundler resolves cleanly (and `netlify/functions/index.ts` is outside `PROJECT.md` M1 write ownership).
4. **F1–F2 contract completeness (`Observation 1.2`)**: `.env.example`, `src/vite-env.d.ts`, `server/services/r2Storage.ts`, and `server/routes/r2Storage.ts` satisfy every endpoint, status code (`200`/`400`/`403`/`404`/`503`), private `p12/` protection, and `publicUrl: null` rule in `PROJECT.md` §1–2 and F1–F2. Only `scripts/upload-assets-to-r2.ts` `--dry-run` could optionally call `validateObjectKey`/`validateContentType` for parity with live uploads (`reviewer_m1_it2_2` Finding 4).

---

## 3. Caveats

- **Integrity mode (`demo`)**: Did not read `tests/` (`tests/r2/**` or existing tests) or `.env`, and made zero source edits.
- **Runtime execution**: Live Cloudflare R2 bucket calls and live Turso `initDatabase()` migration were not executed in this exploration (covered by M4 E2E track per `PROJECT.md`).
- **Pre-existing non-M1 `tsc` errors**: As documented in `reviewer_m1_it2_2/handoff.md:52-54`, running `tsc --module NodeNext` over `server/index.ts` / `api/index.ts` transitively hits pre-existing errors in `server/services/pnpkiSigningService.ts` (M2) and `@/config/projects` in `src/data/userStore.ts`.

---

## 4. Conclusion & Proposed Exact Edits for M1 Iteration 3

M1 Iteration 3 needs **3 targeted edits** across M1-owned files (plus 1 optional hardening edit in the asset sync script) to achieve full `PROJECT.md` §1–3 & F1–F4 parity and close all `reviewer_m1_it2_2` findings/challenges:

1. **`server/schema.ts:328-334`** — Emit `console.warn` on non-`"no such column"` errors in `ensureIndexExists` while preserving silent legacy-table tolerance:
   - *Before*:
     ```ts
     async function ensureIndexExists(sql: string): Promise<void> {
       try {
         await db.execute(sql);
       } catch {
         // Legacy table variants may lack an older non-R2 column; do not abort subsequent indexes.
       }
     }
     ```
   - *After*:
     ```ts
     async function ensureIndexExists(sql: string): Promise<void> {
       try {
         await db.execute(sql);
       } catch (err: any) {
         const msg = String(err?.message || err || "").toLowerCase();
         if (!msg.includes("no such column")) {
           console.warn("[schema] ensureIndexExists warning:", err?.message || err);
         }
         // Legacy table variants may lack an older non-R2 column; do not abort subsequent indexes.
       }
     }
     ```

2. **`server/index.ts:27-38, 51`** — Include `R2_ENDPOINT` origin in `getR2CspOrigins()` and add `${r2CspOrigins}` to `img-src`, `font-src`, and `connect-src`:
   - *`getR2CspOrigins()` (`lines 27-38`)*:
     ```ts
     function getR2CspOrigins(): string {
       const origins = new Set<string>([
         "https://*.r2.dev",
         "https://*.r2.cloudflarestorage.com",
       ]);
       for (const rawUrl of [process.env.R2_PUBLIC_URL, process.env.R2_ENDPOINT]) {
         if (!rawUrl) continue;
         try {
           origins.add(new URL(rawUrl).origin);
         } catch {
           // Ignore invalid URL values; r2Storage validates config on use.
         }
       }
       return Array.from(origins).join(" ");
     }
     ```
   - *CSP (`line 51`)*:
     ```ts
     `default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' https:; style-src 'self' 'unsafe-inline' https:; img-src 'self' data: blob: ${r2CspOrigins} https:; font-src 'self' data: ${r2CspOrigins} https:; connect-src 'self' ${r2CspOrigins} https: wss: ws:; frame-src 'self' blob: data: ${r2CspOrigins} https:; object-src 'self' blob: data: ${r2CspOrigins} https:; child-src 'self' blob: data: ${r2CspOrigins} https:; frame-ancestors 'self';`
     ```

3. **`api/index.ts:25-36, 49`** — Same `getR2CspOrigins()` update (add `R2_ENDPOINT` origin) and add `${r2CspOrigins}` to `img-src`, `font-src`, and `connect-src` (`line 49`):
   - *CSP (`line 49`)*:
     ```ts
     `default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' https://accounts.google.com https://apis.google.com https://www.gstatic.com; style-src 'self' 'unsafe-inline' https:; img-src 'self' data: blob: ${r2CspOrigins} https:; font-src 'self' data: ${r2CspOrigins} https:; connect-src 'self' ${r2CspOrigins} https: wss: ws:; frame-src 'self' blob: data: https://accounts.google.com https://*.firebaseapp.com ${r2CspOrigins}; object-src 'self' blob: data: ${r2CspOrigins}; child-src 'self' blob: data: ${r2CspOrigins}; frame-ancestors 'self';`
     ```

4. **Optional (`scripts/upload-assets-to-r2.ts:107-122`)** — Import `validateObjectKey` and `validateContentType` from `../server/services/r2Storage.js` and invoke `validateObjectKey(key)` + `validateContentType("assets", contentType, { allowSvgInAssets: true })` before `if (dryRun)` so `--dry-run` catches invalid asset keys/extensions locally.

---

## 5. Verification Method

After applying the Iteration 3 edits above:
1. **Inspect files**:
   - `server/schema.ts` around `ensureIndexExists` (`lines 328-340`): confirm `"no such column"` errors are silent and all other errors call `console.warn`.
   - `server/index.ts` (`lines 27-55`) and `api/index.ts` (`lines 25-53`): confirm `getR2CspOrigins()` handles both `R2_PUBLIC_URL` and `R2_ENDPOINT`, and all 6 directives (`img-src`, `font-src`, `connect-src`, `frame-src`, `object-src`, `child-src`) include `${r2CspOrigins}`.
2. **Run project checks**:
   - `npm run lint` (expect exit `0`)
   - `npm run build` (expect exit `0`)
   - `npx tsx scripts/upload-assets-to-r2.ts --dry-run` (expect exit `0`, `totalFiles=11, failed=0`)
   - `./node_modules/.bin/tsc --noEmit --target ES2022 --module NodeNext --moduleResolution NodeNext --skipLibCheck --esModuleInterop server/services/r2Storage.ts server/routes/r2Storage.ts scripts/upload-assets-to-r2.ts` (expect exit `0`)
3. **Invalidation conditions**:
   - Any of `img-src`, `font-src`, `connect-src`, `frame-src`, `object-src`, `child-src` in `server/index.ts` or `api/index.ts` still missing `${r2CspOrigins}`.
   - `ensureIndexExists` still swallowing non-`"no such column"` errors without `console.warn` or throwing on `"no such column"`.
   - Any non-zero exit code from `npm run lint`, `npm run build`, or `upload-assets-to-r2.ts --dry-run`.
