# Handoff Report — M1 Explorer 2 (F3 & F4: Schema Migrations, Entrypoints & CSP)

**Core Summary**: `server/schema.ts` currently lacks an `ensureColumnExists` helper and uses raw `try { ALTER TABLE } catch {}` blocks—M1 must add `ensureColumnExists` and add R2 columns + indexes to `dtr_generator`, `dtr_storage`, and `signing_workspace_documents`. In `server/index.ts` and `api/index.ts`, `r2StorageRouter` **must** be mounted **before** `projectsRouter` (which binds wildcard `/:table` routes), and CSP headers in `server/index.ts`, `api/index.ts`, `netlify.toml`, and `vercel.json.bak` must be updated for `frame-src`, `object-src`, and `child-src` so R2 URLs work in `<iframe>`/`<object>` PDF viewers alongside `fetch()`/`<img>`/fonts.

---

## 1. Observation

### 1.1 `server/schema.ts` (909 lines)
- **No `ensureColumnExists` helper exists** anywhere in `server/` (confirmed by `grep_search` for `ensureColumnExists` in `server/` returning 0 results).
- Existing schema migrations in `server/schema.ts` use `try { await db.execute(...); } catch {}`:
  - `server/schema.ts:371-393`: loop of `ALTER TABLE administration ADD COLUMN ...` and `ALTER TABLE users ADD COLUMN ...`.
  - `server/schema.ts:576-611`: individual `ALTER TABLE dtr_storage ADD COLUMN ...` (lines 576-605) and `ALTER TABLE dtr_user_setup ADD COLUMN ...` (lines 606-611).
- **`dtr_generator` table definition** (`server/schema.ts:498-512`):
  ```sql
  CREATE TABLE IF NOT EXISTS dtr_generator (
    id TEXT PRIMARY KEY,
    user_Id TEXT,
    Name TEXT NOT NULL,
    p12 TEXT,
    p12_filename TEXT,
    p12_filesize INTEGER,
    p12_password TEXT,
    image_digiSigned TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP
  );
  ```
  - Currently has **no** `ALTER TABLE` migrations and **no** indexes.
  - Queried by `user_Id` / `id` / `Name` in `server/routes/dtrGenerator.ts:60-134`.
- **`dtr_storage` table definition & migrations** (`server/schema.ts:532-605`):
  - `CREATE TABLE IF NOT EXISTS dtr_storage` spans lines `534-574` (ending with `rows_json TEXT, remarks TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP`).
  - `ALTER TABLE dtr_storage` statements span lines `576-605` (adding `signer_name`, `employee_signature_image`, `employee_has_p12`, `employee_signer_name`, `supervisor_signature_image`, `supervisor_has_p12`, `doc_type`, `late_minutes`, `otc_username`, `otc_password`).
  - Currently has **no** indexes (`CREATE INDEX` does not appear for `dtr_storage` anywhere in `server/schema.ts`).
  - Filtered by `module`, `province`, `user_id`, `status` in `server/routes/dtrStorage.ts:153-175`, and aggregated in `GET /api/dtr-storage/database-capacity` (`server/routes/dtrStorage.ts:199-258`).
- **`signing_workspace_documents` table definition & indexes** (`server/schema.ts:669-696`):
  - `CREATE TABLE IF NOT EXISTS signing_workspace_documents` spans lines `671-691` (ending with `has_p12 INTEGER DEFAULT 0, signature_image TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP`).
  - Existing indexes at `server/schema.ts:692-696`:
    - `idx_sw_docs_status ON signing_workspace_documents(status)` (line 693)
    - `idx_sw_docs_uploaded_at ON signing_workspace_documents(uploaded_at)` (line 694)
    - `idx_sw_docs_target ON signing_workspace_documents(target_personnel)` (line 695)
  - Currently has **no** `ALTER TABLE` migrations.

### 1.2 Entrypoints (`server/index.ts`, `api/index.ts`, `netlify/functions/index.ts`)
- **`server/index.ts` (300 lines)**:
  - Router imports: `server/index.ts:6-17` (all use `.js` ESM extension).
  - Security headers middleware: `server/index.ts:27-39`.
  - CORS config: `isAllowedCorsOrigin` (`42-63`) + `corsOptions` (`65-88`): allows empty origin, `localhost`/`127.0.0.1`/`[::1]`/RFC1918 LAN IPs, `*.vercel.app`, and `process.env.CORS_ALLOWED_ORIGINS`; `credentials: true`; `methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]`; `allowedHeaders` includes `Content-Type`, `Authorization`, `x-user-id`, `x-lb-node`, `Cache-Control`, `Pragma`, `Accept`, `Origin`, `X-Requested-With`.
  - Body parsers: `express.json({ limit: "50mb" })` (`line 89`), `express.urlencoded({ extended: true, limit: "50mb" })` (`line 90`).
  - Rate limiters: `authRateLimiter` (25 req/min) on login routes (`lines 238-241`), `signingRateLimiter` (600 req/min) on `/api/dtr-generator/sign-pdf` (`lines 244-247`).
  - Router mounts: `lines 250-262`, ending with:
    - `line 260`: `app.use("/api/modules", modulesRouter);`
    - `line 261`: `app.use("/api/omada", omadaRouter);`
    - `line 262`: `app.use("/api", projectsRouter);`
  - Startup DB init: `await initDatabase();` inside `startServer()` at `line 278` before `app.listen(PORT, "0.0.0.0", ...)`.
- **`api/index.ts` (271 lines)**:
  - Router imports: `api/index.ts:6-16` (from `../server/routes/*.js`).
  - Security headers middleware: `api/index.ts:25-37`.
  - CORS config: `api/index.ts:40-82` (allows empty origin, `localhost`/`127.0.0.1`/`[::1]`, `*.vercel.app`, `CORS_ALLOWED_ORIGINS`; same `methods` and `allowedHeaders` as `server/index.ts`).
  - Body parsers: `api/index.ts:83-84` (`50mb` limit in Express; Vercel platform enforces 4.5 MB request/response ceiling).
  - `ensureDbInit()` (`api/index.ts:168-183`):
    ```ts
    let dbInitPromise: Promise<void> | null = null;
    function ensureDbInit() {
      if (!dbInitPromise) {
        dbInitPromise = initDatabase().catch((e) => {
          console.warn("DB init warning in serverless environment:", e);
        });
      }
      return dbInitPromise;
    }
    app.use(async (_req, _res, next) => {
      try {
        await ensureDbInit();
      } catch {}
      next();
    });
    ```
  - Dual router mounting (`api/index.ts:241-257`):
    - `const apiRouter = express.Router();` (`line 241`)
    - `lines 242-254` mount domain routers on `apiRouter`, ending with:
      - `line 252`: `apiRouter.use("/modules", modulesRouter);`
      - `line 253`: `apiRouter.use("/omada", omadaRouter);`
      - `line 254`: `apiRouter.use("/", projectsRouter);`
    - `line 256`: `app.use("/api", apiRouter);`
    - `line 257`: `app.use("/", apiRouter);`
- **Wildcard hazard in `server/routes/projects.ts:975-980`**:
  - `projectsRouter` binds `/:table`, `/:table/:id`, and `/:table/bulk` directly on its router root.
- **`netlify/functions/index.ts` (5 lines)**:
  - Imports `app` from `../../api/index` and exports `export const handler = serverless(app);`.
  - Paired with `netlify.toml:11-14` (`from = "/api/*"` -> `to = "/.netlify/functions/index"`).
- **Load balancer (`server/load-balancer.ts:56-75, 423-437`)** (reference only, outside M1 write ownership):
  - Unknown `/api/*` prefixes default to `monitoringApi` (`:3001`) with failover to `dtrApi` (`:3003`). `vite.config.ts:15-20` proxies `/api` to `http://localhost:3001`.

### 1.3 CSP Headers & Frontend Resource Usage
- **`server/index.ts:34-37`**:
  `"default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' https:; style-src 'self' 'unsafe-inline' https:; img-src 'self' data: blob: https:; font-src 'self' data: https:; connect-src 'self' https: wss: ws:; frame-src 'self' blob: data: https:; object-src 'self' blob: data:; child-src 'self' blob: data:; frame-ancestors 'self';"`
- **`api/index.ts:32-35`**:
  `"default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' https://accounts.google.com https://apis.google.com https://www.gstatic.com; style-src 'self' 'unsafe-inline' https:; img-src 'self' data: blob: https:; font-src 'self' data: https:; connect-src 'self' https: wss: ws:; frame-src 'self' blob: data: https://accounts.google.com https://*.firebaseapp.com; object-src 'self' blob: data:; child-src 'self' blob: data:; frame-ancestors 'self';"`
- **`netlify.toml:30`**:
  Identical CSP string to `api/index.ts:34`.
- **`vercel.json.bak:33`**:
  Identical CSP string to `api/index.ts:34`. File is named `vercel.json.bak` (no active `vercel.json` exists in project root).
- **`index.html`**: Contains no CSP `<meta>` tag.
- **Frontend embedding & fetching observations**:
  - `src/utils/dtrVectorPdf.ts:106-109` & `src/pages/SigningWorkspace.tsx:248-249` load `.ttf` fonts via `fetch()` (`connect-src`).
  - `src/pages/SigningWorkspace.tsx:1624-1636` renders PDFs via `<object data=... type="application/pdf">` (`object-src`) wrapping `<iframe src=...>` (`frame-src`).
  - `src/components/dtr/DtrPdfModal.tsx:398` and `src/pages/AceDtrCombiner.tsx:1028, 1444` render PDFs via `<iframe src=...>` (`frame-src`).

---

## 2. Logic Chain

1. **Schema Migration Safety (`server/schema.ts`)**:
   - Because `initDatabase()` runs on server startup (`server/index.ts:278`) and serverless cold-start (`api/index.ts:171`), any new columns must exist both in `CREATE TABLE IF NOT EXISTS` (for clean local/CI DBs) and in idempotent `ALTER TABLE` migrations (for existing Turso/SQLite DBs).
   - Adding an explicit `ensureColumnExists(tableName, columnName, columnDefinition)` helper that inspects `PRAGMA table_info("${tableName}")` before issuing `ALTER TABLE "${tableName}" ADD COLUMN ...` avoids silently ignoring real DB errors while remaining safe against concurrent cold starts if duplicate-column errors are explicitly ignored.
   - Adding the exact column set defined in `PROJECT.md:59-63` (`pdf_r2_key`, `pdf_r2_url`, `signature_r2_key`, `employee_signature_r2_key`, `supervisor_signature_r2_key`, `p12_r2_key`, `storage_provider`) prepares M2 and M3 without breaking existing `pdf_data` / `p12` / `signature_image` columns.
   - Adding indexes on `dtr_generator(user_Id)`, `dtr_storage(module, status)`, `dtr_storage(user_id)`, and `*_r2_key` / `storage_provider` avoids full-table scans on `dtr_storage` and `dtr_generator` as rows grow and supports M2 R2 lookups/cleanup.

2. **Router Mounting Order (`server/index.ts` & `api/index.ts` & `netlify/functions/index.ts`)**:
   - `projectsRouter` defines `/:table` and `/:table/:id` (`server/routes/projects.ts:975-980`).
   - In `server/index.ts:262` (`app.use("/api", projectsRouter)`) and `api/index.ts:254` (`apiRouter.use("/", projectsRouter)`), any request reaching `projectsRouter` with path `/storage/status` or `/storage/presign-upload` would be captured as `table = "storage"` and rejected with `400 Invalid project table: "storage"`.
   - Therefore `r2StorageRouter` **must** be mounted before `projectsRouter`:
     - `server/index.ts`: `app.use("/api/storage", r2StorageRouter);` before `app.use("/api", projectsRouter);`
     - `api/index.ts`: `apiRouter.use("/storage", r2StorageRouter);` before `apiRouter.use("/", projectsRouter);`
   - Because `api/index.ts:256-257` mounts `apiRouter` on both `/api` and `/`, adding `apiRouter.use("/storage", r2StorageRouter)` automatically covers `/api/storage/*` and `/storage/*`, and `netlify/functions/index.ts` automatically inherits it via `import app from '../../api/index'`.
   - Presign endpoints only exchange tiny JSON payloads, so Express `50mb` JSON limit and Vercel's `4.5mb` limit are never exceeded. Express CORS does not govern direct browser-to-R2 `PUT`/`GET` requests (those rely on R2 bucket CORS configuration).

3. **CSP Directive Coverage**:
   - `fetch()` uses `connect-src` (`'self' https: wss: ws:` — already permits HTTPS R2 presigned/public URLs).
   - `<img>` uses `img-src` (`'self' data: blob: https:` — already permits HTTPS R2 URLs).
   - CSS `@font-face` uses `font-src` (`'self' data: https:` — already permits HTTPS R2 URLs) and JS `fetch('/fonts/...')` uses `connect-src` (`https:`).
   - `<iframe>` (`frame-src`) and `<object>` (`object-src`, plus `child-src` fallback) **are currently blocked** for direct R2 HTTPS URLs:
     - `api/index.ts`, `netlify.toml`, and `vercel.json.bak` restrict `frame-src` to `'self' blob: data: https://accounts.google.com https://*.firebaseapp.com` (missing R2 origins).
     - All four files (`server/index.ts`, `api/index.ts`, `netlify.toml`, `vercel.json.bak`) restrict `object-src` and `child-src` to `'self' blob: data:` (missing R2 / `https:` origins).
   - Even if M3 converts downloaded PDFs to `blob:` URLs via `fetch()` in some components, updating `frame-src`, `object-src`, and `child-src` guarantees that direct R2 public or presigned URLs rendered in `<iframe>` or `<object>` (e.g., `AceDtrCombiner`, `DtrPdfModal`, `SigningWorkspace`, or opening signed PDF URLs in embedded viewers) are never blocked by CSP.

---

## 3. Caveats

1. **`R2_PUBLIC_URL` custom domain vs static config files (`netlify.toml`, `vercel.json.bak`)**:
   - In `server/index.ts` and `api/index.ts`, TypeScript can dynamically extract `new URL(process.env.R2_PUBLIC_URL).origin` at runtime if desired.
   - However, `netlify.toml` and `vercel.json.bak` are static config files that cannot interpolate environment variables. Including `https://*.r2.dev https://*.r2.cloudflarestorage.com` covers standard R2 dev/S3 endpoints, **but** a custom `R2_PUBLIC_URL` domain (e.g., `https://assets.example.com`) will only work in static `netlify.toml`/`vercel.json.bak` if `frame-src`/`object-src`/`child-src` either include `https:` (matching `img-src`, `font-src`, `connect-src`, and `server/index.ts`'s `frame-src`) or the deployer manually adds their custom domain.
2. **`vercel.json.bak` is currently inactive**:
   - Because the file is named `vercel.json.bak` (not `vercel.json`), Vercel deployments will ignore it unless renamed to `vercel.json`. Per `PROJECT.md:78`, M1 owns `vercel.json.bak` — the Worker should update CSP in `vercel.json.bak` to keep it in sync and NOT rename it to `vercel.json` unless explicitly instructed, since `.bak` was likely intentional (e.g., Netlify primary or avoiding `vercel.json` rewrite/header conflicts).
3. **`ensureDbInit()` error latching (`api/index.ts:169-176`)**:
   - If `initDatabase()` throws on a transient cold-start error, `.catch(...)` swallows the rejection and `dbInitPromise` remains non-null, so subsequent requests on that warm lambda won't retry `initDatabase()`. (Outside strict M1 requirement unless Worker wants to reset `dbInitPromise = null` inside `.catch`, which is a safe optional hardening.)
4. **Local HTTP S3 emulators**:
   - `connect-src`, `img-src`, `font-src` allow `https:` (not `http:` except `'self'`). Production Cloudflare R2 is always HTTPS. If anyone tests against an `http://localhost:9000` MinIO emulator, CSP would block cross-port `http://localhost:9000` unless explicitly allowed.
5. **Cloudflare R2 Bucket CORS**:
   - Updating Express CORS (`server/index.ts`, `api/index.ts`) does **not** enable direct browser `PUT`/`GET` to `*.r2.cloudflarestorage.com` or `*.r2.dev`. Bucket CORS must still be configured on the Cloudflare R2 bucket itself (document in `.env.example` or deployment notes, handled alongside F1/F2).

---

## 4. Conclusion — Exact Implementation Blueprint for M1 Worker

### Task A: `server/schema.ts` — `ensureColumnExists` + Table Columns & Indexes

1. **Add `ensureColumnExists` helper** right before `initDatabase()` (around `server/schema.ts:303`):
```ts
async function ensureColumnExists(
  tableName: string,
  columnName: string,
  columnDefinition: string
): Promise<void> {
  if (!/^[a-zA-Z0-9_]+$/.test(tableName) || !/^[a-zA-Z0-9_]+$/.test(columnName)) {
    throw new Error(`Invalid SQLite identifier: ${tableName}.${columnName}`);
  }
  const tableInfo = await db.execute(`PRAGMA table_info("${tableName}")`);
  const exists = tableInfo.rows.some(
    (row: any) => String(row.name || "").toLowerCase() === columnName.toLowerCase()
  );
  if (exists) return;

  try {
    await db.execute(`ALTER TABLE "${tableName}" ADD COLUMN "${columnName}" ${columnDefinition};`);
  } catch (err: any) {
    const msg = String(err?.message || "").toLowerCase();
    if (!msg.includes("duplicate column")) {
      throw err;
    }
  }
}
```

2. **`dtr_generator` (`server/schema.ts:499-512`)**:
   - Update `CREATE TABLE IF NOT EXISTS dtr_generator` (`lines 500-511`) to include `p12_r2_key TEXT`, `signature_r2_key TEXT`, `storage_provider TEXT DEFAULT 'turso'` before `created_at`:
     ```sql
       image_digiSigned TEXT,
       p12_r2_key TEXT,
       signature_r2_key TEXT,
       storage_provider TEXT DEFAULT 'turso',
       created_at TEXT DEFAULT CURRENT_TIMESTAMP,
       updated_at TEXT DEFAULT CURRENT_TIMESTAMP
     ```
   - Immediately after line `512`, add safe migrations & indexes:
     ```ts
     await ensureColumnExists("dtr_generator", "p12_r2_key", "TEXT");
     await ensureColumnExists("dtr_generator", "signature_r2_key", "TEXT");
     await ensureColumnExists("dtr_generator", "storage_provider", "TEXT DEFAULT 'turso'");
     try {
       await db.execute(`CREATE INDEX IF NOT EXISTS idx_dtr_generator_user_id ON dtr_generator(user_Id);`);
       await db.execute(`CREATE INDEX IF NOT EXISTS idx_dtr_generator_p12_r2_key ON dtr_generator(p12_r2_key);`);
       await db.execute(`CREATE INDEX IF NOT EXISTS idx_dtr_generator_storage_provider ON dtr_generator(storage_provider);`);
     } catch {}
     ```

3. **`dtr_storage` (`server/schema.ts:533-605`)**:
   - Update `CREATE TABLE IF NOT EXISTS dtr_storage` (`lines 534-574`) to include the 6 R2 columns before `created_at` (`line 571`):
     ```sql
       remarks TEXT,
       pdf_r2_key TEXT,
       pdf_r2_url TEXT,
       signature_r2_key TEXT,
       employee_signature_r2_key TEXT,
       supervisor_signature_r2_key TEXT,
       storage_provider TEXT DEFAULT 'turso',
       created_at TEXT DEFAULT CURRENT_TIMESTAMP,
       updated_at TEXT DEFAULT CURRENT_TIMESTAMP
     ```
   - Immediately after existing `dtr_storage` migrations (`line 605`, before `dtr_user_setup` at `line 606`), add:
     ```ts
     await ensureColumnExists("dtr_storage", "pdf_r2_key", "TEXT");
     await ensureColumnExists("dtr_storage", "pdf_r2_url", "TEXT");
     await ensureColumnExists("dtr_storage", "signature_r2_key", "TEXT");
     await ensureColumnExists("dtr_storage", "employee_signature_r2_key", "TEXT");
     await ensureColumnExists("dtr_storage", "supervisor_signature_r2_key", "TEXT");
     await ensureColumnExists("dtr_storage", "storage_provider", "TEXT DEFAULT 'turso'");
     try {
       await db.execute(`CREATE INDEX IF NOT EXISTS idx_dtr_storage_module_status ON dtr_storage(module, status);`);
       await db.execute(`CREATE INDEX IF NOT EXISTS idx_dtr_storage_user_id ON dtr_storage(user_id);`);
       await db.execute(`CREATE INDEX IF NOT EXISTS idx_dtr_storage_pdf_r2_key ON dtr_storage(pdf_r2_key);`);
       await db.execute(`CREATE INDEX IF NOT EXISTS idx_dtr_storage_storage_provider ON dtr_storage(storage_provider);`);
     } catch {}
     ```

4. **`signing_workspace_documents` (`server/schema.ts:670-696`)**:
   - Update `CREATE TABLE IF NOT EXISTS signing_workspace_documents` (`lines 671-691`) to include the 4 R2 columns before `created_at` (`line 688`):
     ```sql
       signature_image TEXT,
       pdf_r2_key TEXT,
       pdf_r2_url TEXT,
       signature_r2_key TEXT,
       storage_provider TEXT DEFAULT 'turso',
       created_at TEXT DEFAULT CURRENT_TIMESTAMP,
       updated_at TEXT DEFAULT CURRENT_TIMESTAMP
     ```
   - Immediately after line `691` (before/with the index block at `lines 692-696`), add:
     ```ts
     await ensureColumnExists("signing_workspace_documents", "pdf_r2_key", "TEXT");
     await ensureColumnExists("signing_workspace_documents", "pdf_r2_url", "TEXT");
     await ensureColumnExists("signing_workspace_documents", "signature_r2_key", "TEXT");
     await ensureColumnExists("signing_workspace_documents", "storage_provider", "TEXT DEFAULT 'turso'");
     ```
   - And inside the `try { ... } catch {}` index block at `lines 692-696`, add:
     ```ts
     await db.execute(`CREATE INDEX IF NOT EXISTS idx_sw_docs_pdf_r2_key ON signing_workspace_documents(pdf_r2_key);`);
     await db.execute(`CREATE INDEX IF NOT EXISTS idx_sw_docs_storage_provider ON signing_workspace_documents(storage_provider);`);
     ```

---

### Task B: Entrypoint Router Mounting (`server/index.ts`, `api/index.ts`, `netlify/functions/index.ts`)

1. **`server/index.ts`**:
   - Add import after line `17`:
     ```ts
     import { r2StorageRouter } from "./routes/r2Storage.js";
     ```
   - Mount **before** `app.use("/api", projectsRouter);` (insert between lines `261` and `262`):
     ```ts
     app.use("/api/storage", r2StorageRouter);
     ```
   - Keep `corsOptions` (`lines 65-88`) and `express.json({ limit: "50mb" })` (`line 89`) as-is. Do **not** attach `authRateLimiter` to `/api/storage` (bulk presign batches need high throughput).

2. **`api/index.ts`**:
   - Add import after line `16`:
     ```ts
     import { r2StorageRouter } from "../server/routes/r2Storage.js";
     ```
   - Mount **before** `apiRouter.use("/", projectsRouter);` (insert between lines `253` and `254`):
     ```ts
     apiRouter.use("/storage", r2StorageRouter);
     ```
   - Because `app.use("/api", apiRouter)` (`line 256`) and `app.use("/", apiRouter)` (`line 257`) remain unchanged, `/api/storage/*` and `/storage/*` both resolve to `r2StorageRouter` after `ensureDbInit()` runs (`lines 178-183`).

3. **`netlify/functions/index.ts`**:
   - **No code changes required.** Lines `1-4` already wrap `app` from `../../api/index` via `serverless-http`.

---

### Task C: CSP Updates (`server/index.ts`, `api/index.ts`, `netlify.toml`, `vercel.json.bak`)

1. **Helper for dynamic `R2_PUBLIC_URL` origin in `server/index.ts` and `api/index.ts`** (optional/recommended before the security headers middleware):
```ts
const r2PublicOrigin = (() => {
  try {
    return process.env.R2_PUBLIC_URL ? new URL(process.env.R2_PUBLIC_URL).origin : "";
  } catch {
    return "";
  }
})();
const r2CspOrigins = ["https://*.r2.dev", "https://*.r2.cloudflarestorage.com", r2PublicOrigin]
  .filter(Boolean)
  .join(" ");
```
*(Alternatively, using `https:` in `frame-src`, `object-src`, and `child-src` matches the existing `img-src 'self' data: blob: https:`, `font-src 'self' data: https:`, and `connect-src 'self' https: wss: ws:` policies and automatically supports any custom `R2_PUBLIC_URL` domain.)*

2. **Exact per-file CSP edits**:
   - **`server/index.ts:34-37`**:
     - `connect-src 'self' https: wss: ws:` -> keep (already allows R2 `fetch()`).
     - `img-src 'self' data: blob: https:` -> keep (already allows R2 `<img>`).
     - `font-src 'self' data: https:` -> keep (already allows R2 fonts).
     - `frame-src 'self' blob: data: https:;` -> keep (already allows `https:`).
     - **Update `object-src` & `child-src`**:
       ```ts
       `default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' https:; style-src 'self' 'unsafe-inline' https:; img-src 'self' data: blob: https:; font-src 'self' data: https:; connect-src 'self' https: wss: ws:; frame-src 'self' blob: data: https:; object-src 'self' blob: data: ${r2CspOrigins} https:; child-src 'self' blob: data: ${r2CspOrigins} https:; frame-ancestors 'self';`
       ```
       (Or simply `object-src 'self' blob: data: https:; child-src 'self' blob: data: https:;`, since `https:` is a superset of `r2CspOrigins`; if restricting `object-src` specifically to R2, use `${r2CspOrigins}` instead of `https:`.)
   - **`api/index.ts:32-35`**:
     - Keep `connect-src`, `img-src`, `font-src` (already have `https:`).
     - **Update `frame-src`, `object-src`, and `child-src`**:
       Replace:
       `frame-src 'self' blob: data: https://accounts.google.com https://*.firebaseapp.com; object-src 'self' blob: data:; child-src 'self' blob: data:;`
       With:
       ```ts
       `... frame-src 'self' blob: data: https://accounts.google.com https://*.firebaseapp.com ${r2CspOrigins}; object-src 'self' blob: data: ${r2CspOrigins}; child-src 'self' blob: data: ${r2CspOrigins}; frame-ancestors 'self';`
       ```
       *(Note: because `r2CspOrigins` includes `r2PublicOrigin` from `process.env.R2_PUBLIC_URL`, custom R2 domains work in `api/index.ts` without opening `frame-src`/`object-src` to arbitrary `https:` origins!)*
   - **`netlify.toml:30`** and **`vercel.json.bak:33`**:
     - Because static TOML/JSON cannot read `process.env.R2_PUBLIC_URL`, update `frame-src`, `object-src`, and `child-src` in both files to:
       ```
       frame-src 'self' blob: data: https://accounts.google.com https://*.firebaseapp.com https://*.r2.dev https://*.r2.cloudflarestorage.com https:; object-src 'self' blob: data: https://*.r2.dev https://*.r2.cloudflarestorage.com https:; child-src 'self' blob: data: https://*.r2.dev https://*.r2.cloudflarestorage.com https:;
       ```
       (Or if preferring tighter static CSP without `https:`, use `https://*.r2.dev https://*.r2.cloudflarestorage.com` and document that custom `R2_PUBLIC_URL` domains must be appended to `netlify.toml`/`vercel.json` if rendered directly inside `<iframe>`/`<object>` rather than `blob:` URLs.)

---

## 5. Verification Method

After the M1 Worker implements F2, F3, and F4:

1. **Type-check & Build**:
   - `npm run lint` (`tsc --noEmit`) — verifies zero TypeScript errors across `src/` (and `npx tsc --noEmit server/schema.ts server/index.ts api/index.ts` or `npx tsx` check for server/API).
   - `npm run build` — verifies Vite build succeeds cleanly.
2. **Schema Migration Verification** (using a temporary SQLite DB or `local.db` via `tsx`):
   - Inspect `PRAGMA table_info('dtr_generator')`, `PRAGMA table_info('dtr_storage')`, `PRAGMA table_info('signing_workspace_documents')`, and `PRAGMA index_list(...)` after calling `initDatabase()` twice in sequence (verifies idempotency and presence of all 13 new columns across the 3 tables + new indexes).
3. **Router & CSP Header Verification**:
   - Start Express (`npm run server`) or invoke `api/index.ts` Express app (`GET /api/storage/status`, `GET /storage/status` on `api/index.ts`) and verify:
     - Status is `200` (NOT `400 Invalid project table: "storage"` from `projectsRouter`).
     - Response `Content-Security-Policy` header on both `server/index.ts` and `api/index.ts` contains R2 allowances in `frame-src`, `object-src`, and `child-src`, plus `https:` in `connect-src`, `img-src`, and `font-src`.
   - Inspect `netlify.toml:30` and `vercel.json.bak:33` to confirm identical updated CSP directives.
4. **Invalidation Conditions**:
   - If `GET /api/storage/status` returns `400` with `"Invalid project table: \"storage\""`, `r2StorageRouter` was mounted after `projectsRouter`.
   - If any `SELECT` on `dtr_storage`, `dtr_generator`, or `signing_workspace_documents` fails with `no such column: *_r2_key` or `storage_provider`, `ensureColumnExists` did not run before route handlers.
