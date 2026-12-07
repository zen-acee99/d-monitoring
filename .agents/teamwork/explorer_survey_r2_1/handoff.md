# Survey Explorer 1 Handoff Report — Cloudflare R2 Integration (`dict-monitoring`)

**Summary:** `dict-monitoring` is a **Vite 6 + React 19 + TypeScript 5.8** SPA paired with an **Express 4** backend (`server/index.ts`) wrapped for **Vercel Serverless** (`api/index.ts`) and **Netlify Functions** (`netlify/functions/index.ts`), backed by **Turso/libSQL** (`@libsql/client`). There are **no** existing S3/R2/Vercel-Blob/Supabase/multipart dependencies or storage abstractions; PDFs, `.p12` certificates, and signature images are currently stored as base64 strings inside Turso `TEXT` columns and static assets (~5.7 MB) in `public/`.

---

## 1. Observation

### 1.1 Top-Level Directory Layout & Tech Stack
Observed from workspace root `c:\Users\Ace\Desktop\Project\DICT Sys\dict-monitoring`:
- **Framework:** Vite + React SPA (`index.html`, `vite.config.ts`, `src/main.tsx`, `src/App.tsx`), **not** Next.js (no `next.config.*`, no `prisma/`).
- **Backend / Serverless Entrypoints:**
  - `server/index.ts` (lines 1–300): Standalone Express 4 server on `PORT` (default `3001`), mounts 11 routers under `/api/*`, runs `initDatabase()` and `omadaService.startAutoSyncScheduler()`.
  - `api/index.ts` (lines 1–271): Vercel Serverless Express app exporting `export default app`, mounts the same routers on both `/api` and `/` (lines 241–257) with lazy `ensureDbInit()` middleware (lines 168–183).
  - `netlify/functions/index.ts` (lines 1–5): Netlify Functions wrapper using `serverless-http` around `../../api/index`.
  - `server/load-balancer.ts` (lines 1–1006) & root `load-balancer.ts` (lines 1–10): Local cluster reverse proxy on port `8080` balancing between `dict-monitoring` (`:3000`/`:3001`) and sibling `../dict-dtr-generator` (`:3002`/`:3003`).
- **Database:** `@libsql/client` (`^0.17.4`) in `server/db.ts` (lines 1–28), connecting to Turso Cloud (`libsql://...`) or local SQLite (`file:local.db` present at root). Schema and initialization in `server/schema.ts` (lines 304–909).
- **Frontend Structure (`src/`):**
  - `src/App.tsx`: `react-router-dom` v7 routes (`/`, `/login`, `/dtr`, `/gatepass` -> redirect, `/calendar`, `/signing-workspace`, `/dtr-combiner`, `/projects/:projectId`, `/settings/*`).
  - `src/config/`: `firebase.ts`, `projects.ts`
  - `src/lib/`: `utils.ts` (only `cn()` Tailwind helper, lines 1–7)
  - `src/services/`: `api.ts` (2336 lines, cross-Vercel failover/load-balancing `apiFetch` + domain API clients), `authStore.ts`, `dtrRealtime.ts`, `firebaseAuth.ts`, `omadaApi.ts`, `pnpkiCertificateService.ts`, `presenceService.ts`, `snowStore.ts`, `themeStore.ts`
  - `src/utils/`: `dtrUtils.ts`, `dtrVectorPdf.ts`, `freewifiReportGenerator.ts`, `gatePassStorage.ts`, `projectPdfExportImport.ts`, `reneJaneAutoSign.ts`, `universalReportGenerator.ts`
  - `src/pages/` & `src/components/`: UI pages and modules (notably `SigningWorkspace.tsx`, `DtrGenerator.tsx`, `AceDtrCombiner.tsx`).
- **Static Assets (`public/`):**
  - `AR_Ace_M._Malto_September_2026.pdf` (1,861,104 bytes)
  - `DTR_Ace_M._Malto_September_2026.pdf` (278,963 bytes)
  - `DTR_RALPH_DELA_TORRE_September_2026.pdf` (216,233 bytes)
  - `bagong-pilipinas-logo.png` (571,376 bytes), `dict-logo.png` (247,354 bytes), `favicon.png` (247,354 bytes)
  - `public/fonts/`: `NotoSerif-Italic.ttf` (657,092 B), `NotoSerif-Regular.ttf` (616,196 B), `Roboto-Bold.ttf` (514,260 B), `Roboto-Regular.ttf` (515,100 B)
  - `public/signatures/rene-jane-r-buena-signature.png` (13,719 B)
- **Other Top-Level Dirs:** `scripts/` (48 utility/seed/debug scripts), `tests/` (not inspected per rule), `dist/`, `scratch/`, `assets/.aistudio/`.

### 1.2 Installed Dependencies & Build/Test Tooling (`package.json`, `tsconfig.json`, `vite.config.ts`)
- **Cloud / Storage / Filesystem Libraries:**
  - **None** for S3 / Cloudflare R2 / Vercel Blob / Supabase / GCS / multipart upload (`multer`, `formidable`, `busboy`, `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`, `@vercel/blob`, `@supabase/supabase-js` are **all absent** from `package.json`).
  - `firebase` (`^12.18.0`, `package.json:42`): Used **only** for `firebase/app` and `firebase/auth` in `src/config/firebase.ts:1-2` and `src/services/firebaseAuth.ts` (grep for `firebase/storage` returned 0 results across `src/` and `server/`).
  - Node built-in `fs` is only used in `server/generate-ralph-dtr.ts:646,655,664` (standalone generator script, not in `api/index.ts` or `server/routes/`).
- **PDF, Signing, Image & Document Libraries (`package.json:23-62`):**
  - PDF & Signing: `pdf-lib` (`^1.17.1`), `@pdf-lib/fontkit` (`^0.0.4`), `jspdf` (`^4.2.1`), `@signpdf/signpdf` (`^3.3.0`), `@signpdf/signer-p12` (`^3.3.0`), `@signpdf/placeholder-pdf-lib` (`^3.3.0`), `node-forge` (`^1.4.0`)
  - Image / Canvas / Office / Archive: `html2canvas` (`^1.4.1`), `jszip` (`^3.10.2`), `qrcode` (`^1.5.4`), `xlsx` (`^0.18.5`), `puppeteer-core` (`^25.12.0`), `ffmpeg-static` (`^5.3.0`)
  - Backend / HTTP: `express` (`^4.21.2`), `cors` (`^2.8.6`), `dotenv` (`^17.2.3`), `serverless-http` (`^4.0.0`), `@libsql/client` (`^0.17.4`), `@google/genai` (`^2.4.0`)
  - Frontend: `react` (`^19.0.1`), `react-dom` (`^19.0.1`), `react-router-dom` (`^7.18.2`), `vite` (`^6.2.3`), `@tailwindcss/vite` (`^4.1.14`), `tailwindcss` (`^4.1.14`), `recharts`, `leaflet`, `react-leaflet`, `motion`, `lucide-react`, `clsx`, `tailwind-merge`, `date-fns`.
- **Scripts (`package.json:6-21`):**
  - `dev`, `dev:single`, `cluster`, `cluster:dev`, `start`: `concurrently` combinations of `server`, `client`, `lb`, and peer `../dict-dtr-generator`.
  - `client`: `vite --port=3000 --host=0.0.0.0`
  - `server`: `tsx server/index.ts` | `server:dev`: `tsx watch server/index.ts`
  - `lb`: `tsx server/load-balancer.ts` | `lb:dev`: `tsx watch server/load-balancer.ts`
  - `build`: `node --max-old-space-size=4096 ./node_modules/vite/bin/vite.js build`
  - `preview`: `vite preview`
  - `clean`: `rm -rf dist server.js`
  - `lint`: `node --max-old-space-size=4096 ./node_modules/typescript/bin/tsc --noEmit` (Note: `tsconfig.json:27` only includes `"src"`, so `tsc --noEmit` does **not** typecheck `server/` or `api/`).
  - **Test runner:** No `"test"` script in `package.json`, and no `vitest.config.*`, `jest.config.*`, or `playwright.config.*` at root. Both `bun.lock` and `package-lock.json` exist at root.

### 1.3 Environment Files & Env Variable Consumption (Values Redacted)
- **`.env.example` (lines 1–23):** Documents 7 variables:
  - `TURSO_DATABASE_URL` (example: `file:local.db`), `TURSO_AUTH_TOKEN` (empty), `PORT` (`3001`), `GEMINI_API_KEY` (placeholder), `APP_URL` (`http://localhost:3000`), `VITE_SECONDARY_API_URL` (empty), `VITE_PEER_VERCEL_URL` (empty), `VITE_API_LOAD_BALANCE` (`auto`). (8 variables total).
- **`.env` (lines 1–29, gitignored via `.gitignore:7-8`):** Contains 16 populated keys (exact values redacted):
  - Database/Server: `TURSO_DATABASE_URL` (populated remote libSQL URL), `TURSO_AUTH_TOKEN` (populated), `PORT` (populated), `APP_URL` (populated)
  - Firebase client auth: `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_STORAGE_BUCKET`, `VITE_FIREBASE_MESSAGING_SENDER_ID`, `VITE_FIREBASE_APP_ID`, `VITE_FIREBASE_MEASUREMENT_ID` (all populated)
  - Integrations: `OTC_COMPANY_ID`, `OTC_API_KEY`, `OTC_BASE_URL`, `OMADA_CLIENT_SECRET_DTC`, `OMADA_CLIENT_SECRET_COMCLARK` (all populated)
  - Note: `.env.local` does not exist.
- **Validation & Consumption in App Code:**
  - There is **no** centralized `src/lib/env*` or schema validation (e.g. Zod). All env vars are read ad-hoc with inline fallbacks via `dotenv.config()` (`server/db.ts:4`, `server/index.ts:19`, `api/index.ts:18`, `server/load-balancer.ts:8`).
  - **Server-side `process.env.*` references:**
    - `server/db.ts:11-12`: `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN` (with hardcoded fallback defaults at lines 7–9).
    - `server/index.ts:22,55` & `api/index.ts:49`: `PORT`, `CORS_ALLOWED_ORIGINS`.
    - `server/services/pnpkiSigningService.ts:10`: `PNPKI_KEY_SECRET` (fallback hardcoded string).
    - `server/routes/dtrStorage.ts:214`: `TURSO_MAX_STORAGE_GB` (fallback `9.0`).
    - `server/routes/openTimeClock.ts:11-13`: `OTC_COMPANY_ID`, `OTC_API_KEY`, `OTC_BASE_URL`.
    - `server/services/omadaService.ts:61-64,70-73`: `OMADA_BASE_URL_DTC`, `OMADA_ID_DTC`, `OMADA_CLIENT_ID_DTC`, `OMADA_CLIENT_SECRET_DTC`, `OMADA_BASE_URL_COMCLARK`, `OMADA_ID_COMCLARK`, `OMADA_CLIENT_ID_COMCLARK`, `OMADA_CLIENT_SECRET_COMCLARK`.
    - `server/load-balancer.ts:218-238,998`: `LB_PORT`, `LB_HOST`, `LB_HEALTH_INTERVAL`, `LB_HEALTH_TIMEOUT`, `LB_PROXY_TIMEOUT`, `MONITORING_CLIENT_URL`, `MONITORING_API_URL`, `DTR_CLIENT_URL`, `DTR_API_URL`.
  - **Client-side `import.meta.env` / `process.env` references:**
    - `src/vite-env.d.ts:3-12`: Declares `VITE_FIREBASE_*` and `VITE_APP_URL` (missing `VITE_API_BASE_URL`, `VITE_SECONDARY_API_URL`, `VITE_PEER_VERCEL_URL`, `VITE_DTR_VERCEL_URL`, `VITE_MONITORING_VERCEL_URL`, `VITE_API_LOAD_BALANCE` which are used in `src/services/api.ts:202-218,281`).
    - `src/config/firebase.ts:7-12,29`: Consumes `VITE_FIREBASE_*` with hardcoded fallbacks.
    - `vite.config.ts:23,25`: Reads `process.env.DISABLE_HMR`.

### 1.4 Existing Storage Patterns & Deployment Configuration
- **Current Document & Asset Storage (DB-backed Base64 + `public/`):**
  - `dtr_storage` table (`server/schema.ts:534-573`, routes `server/routes/dtrStorage.ts`): Stores `pdf_data` (`TEXT`, base64/DataURL), `signature_image`, `employee_signature_image`, `supervisor_signature_image`. Note `dtrStorageRouter.get("/")` (`dtrStorage.ts:137-149`) omits `pdf_data` unless `?include_pdf=true`, and `GET /:id` (`dtrStorage.ts:261-278`) returns full row JSON with `pdfDataUrl`.
  - `signing_workspace_documents` table (`server/schema.ts:671-690`, routes `server/routes/signingWorkspace.ts`): Stores `pdf_data` (`TEXT`, required for new `.pdf` inserts at lines 242-253 & 350-360) and `signature_image`. `GET /:id` (`signingWorkspace.ts:151-217`) returns `pdfDataUrl` and falls back to `dtr_storage.pdf_data` if missing.
  - `dtr_generator` table (`server/schema.ts:500-512`, routes `server/routes/dtrGenerator.ts:155-174`): Stores `.p12` keystore (`p12` base64 up to 14M chars / 10 MB) and `image_digiSigned` (base64 up to 7M chars / 5 MB). `POST /api/dtr-generator/sign-pdf` (`dtrGenerator.ts:428-742`) accepts `pdfBase64` in JSON body and returns `signedPdfBase64` in JSON response.
  - Database capacity endpoint: `GET /api/dtr-storage/database-capacity` (`dtrStorage.ts:199-258`) computes `SUM(length(pdf_data))` in `dtr_storage` against Turso's 9 GB quota.
  - Client-side storage: `src/utils/gatePassStorage.ts` uses `window.localStorage`; `SigningWorkspace.tsx:3586` strips `pdfDataUrl` before `localStorage` caching; `AceDtrCombiner.tsx:186-211` serves static `/DTR_Ace_M._Malto_September_2026.pdf` and `/AR_Ace_M._Malto_September_2026.pdf` from `public/`; `SigningWorkspace.tsx:248-249` & `dtrVectorPdf.ts:106-109` fetch `/fonts/*.ttf` from `public/fonts/`; `reneJaneAutoSign.ts:634` fetches `/signatures/rene-jane-r-buena-signature.png` (and embeds a base64 PNG at line 16); logos `/dict-logo.png` and `/bagong-pilipinas-logo.png` are loaded from `public/`.
  - User avatars: `avatar_url` column in `administration`, `users`, `user_presence` (`server/schema.ts:365,404,706`) stores Google OAuth / URL strings.
- **Deployment Config (`vercel.json.bak`, `netlify.toml`, `api/index.ts`, `vite.config.ts`):**
  - **Vercel:** `vercel.json` is **not present** at root — it is currently renamed to `vercel.json.bak` (49 lines). `vercel.json.bak:38-47` configures `api/index.ts` (`maxDuration: 60`, `memory: 1024`) and rewrites `/api/(.*)` -> `/api/index` and `/(.*)` -> `/index.html`.
  - **Netlify:** `netlify.toml:1-31` builds `npm run build` (`dist/`), functions dir `netlify/functions`, redirects `/api/*` -> `/.netlify/functions/index`.
  - **Body Size Limits:** `api/index.ts:83-84` and `server/index.ts:89-90` set `express.json({ limit: "50mb" })` and `express.urlencoded({ extended: true, limit: "50mb" })`. However, Vercel Serverless Functions enforce a strict **4.5 MB** request/response payload limit regardless of Express middleware, and SSE (`/api/dtr-storage/events`, `/api/signing-workspace/events`) runs through the API origin.
  - **CSP Headers (`vercel.json.bak:33`, `netlify.toml:30`, `api/index.ts:34`, `server/index.ts:36`):**
    - `img-src 'self' data: blob: https:` and `font-src 'self' data: https:` and `connect-src 'self' https: wss: ws:` already allow `https:` origins.
    - However, `api/index.ts:34`, `vercel.json.bak:33`, and `netlify.toml:30` restrict `frame-src`, `object-src`, and `child-src` to `'self' blob: data:` (plus Google/Firebase for `frame-src`), **without** general `https:` (unlike `server/index.ts:36` which allows `frame-src ... https:`).
  - **Cross-Vercel Failover (`src/services/api.ts:199-372`):** `apiFetch` routes `/api/*` calls across primary origin and peer Vercel URLs (`VITE_SECONDARY_API_URL`, `VITE_PEER_VERCEL_URL`, etc.), meaning both deployments share the same Turso DB and would need consistent R2 configuration if shared endpoints access R2.

---

## 2. Logic Chain

1. **Architecture & Serverless Constraints:** Because the app is a Vite SPA + Express serverless API (`api/index.ts`) currently storing base64 PDFs inside Turso (`dtr_storage.pdf_data`, `signing_workspace_documents.pdf_data`) and serving static PDFs/fonts/images from `public/`, every PDF upload, fetch (`GET /:id`), signing round-trip (`/api/dtr-generator/sign-pdf`), and static asset load currently passes through either Vercel Origin (consuming Fast Origin Transfer and hitting the 4.5 MB Vercel Serverless payload ceiling) or Turso DB bandwidth/storage.
2. **No Existing Object Storage Layer:** Because zero S3/R2/Blob SDKs or storage adapters exist in `package.json`, `src/`, or `server/`, R2 integration requires adding an S3-compatible client (e.g., `@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner`, or native/fetch SigV4) and designing a storage abstraction (`server/services/r2Storage.ts` or similar) + DB schema extensions (e.g., `pdf_r2_key` / `pdf_url` alongside or replacing `pdf_data` for backwards compatibility).
3. **Direct Browser <-> R2 Transfers Avoid Origin Bandwidth:** Using presigned PUT/GET URLs (or public R2 custom domain URLs for public/static assets and signed URLs for private documents) allows browsers to upload/download PDFs directly to/from Cloudflare R2 without routing multi-megabyte payloads through `/api/index` or `dist/` on Vercel.
4. **CSP & CORS Alignment:** If R2 public/presigned URLs are used in `fetch()`, `<img>`, `@font-face` / `fetch('/fonts/...')`, `<iframe>`, or `<object>`, R2 bucket CORS must permit the app origins (including `localhost` and `*.vercel.app`), and the CSP in `api/index.ts:34`, `vercel.json.bak:33` (if restored to `vercel.json`), and `netlify.toml:30` must allow the R2 domain in `frame-src` / `object-src` / `child-src` if PDFs are embedded directly via `https://` rather than fetched into `blob:` URLs.
5. **Dual-Deployment & Config Gaps:** Since `vercel.json` is currently `vercel.json.bak` and `tsconfig.json` excludes `server/` and `api/`, any R2 server modules must be verified against Node/ESM compilation (`tsx` / Vercel TS builder) and documented in `.env.example` and `src/vite-env.d.ts` (for any `VITE_*` public asset base URLs).

---

## 3. Caveats

- **Test source files intentionally unread:** Per investigation rules, `tests/`, `TEST_INFRA.md`, and `TEST_READY.md` were not inspected; test runner details are reported strictly from `package.json` and root file listings.
- **Sibling repo not inspected:** `package.json` scripts and `server/load-balancer.ts` reference `../dict-dtr-generator`; that sibling repository was outside scope and not inspected.
- **Vercel config status:** Only `vercel.json.bak` exists at root (not `vercel.json`); whether deployment uses `vercel.json` restored at deploy time, Vercel auto-detection of `api/index.ts`, or `netlify.toml` cannot be determined from local files alone.
- **Large UI page internals:** `DtrGenerator.tsx` (179 KB) and `SigningWorkspace.tsx` (321 KB) were surveyed via targeted `grep_search` and partial `view_file` for storage/PDF/asset flows rather than read line-by-line in full (Survey Explorer 2 is expected to cover detailed feature/upload flows if assigned).

---

## 4. Conclusion

`dict-monitoring` has a clean Express + Turso backend (`server/` + `api/index.ts`) and Vite + React frontend (`src/`) with **no existing object-storage SDK or abstraction**. To eliminate Vercel Fast Origin Transfer usage and Turso BLOB/text bloat, Cloudflare R2 integration should target:
1. **Dependencies & Env:** Install `@aws-sdk/client-s3` and `@aws-sdk/s3-request-presigner` (or lightweight S3v4 client), add `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME`, `R2_PUBLIC_URL` (and optional `VITE_R2_PUBLIC_URL` for client-side static assets) to `.env.example` and server/client config.
2. **Backend Storage Service & Endpoints:** Introduce a dedicated R2 service under `server/services/` consumed by `dtrStorage.ts`, `signingWorkspace.ts`, and `dtrGenerator.ts` (e.g., presigned upload/download URLs + dual-read fallback for legacy `pdf_data` rows in Turso).
3. **Static Assets Migration:** Move heavy `public/` assets (~5.7 MB across sample PDFs, fonts, logos, signatures) to R2 public URLs when configured, keeping local fallback if needed.
4. **Tooling & Headers:** Check/restore `vercel.json` from `vercel.json.bak` if deploying to Vercel, update CSP `frame-src`/`object-src`/`child-src` if embedding R2 `https://` PDFs directly, and consider adding a server/api typecheck target alongside `npm run lint` (`tsc --noEmit`).

---

## 5. Verification Method

1. **Inspect configuration and dependencies directly:**
   - `package.json` (lines 6–74) for scripts and absence of S3/R2/test runner packages.
   - `tsconfig.json` (lines 26–34) to confirm only `src` is included in `tsc --noEmit`.
   - `vercel.json.bak`, `netlify.toml`, `api/index.ts`, `server/index.ts`, `server/db.ts`.
   - `.env.example` (lines 1–23) and `.env` key names (do not print values).
2. **Run existing static checks:**
   - `npm run lint` (`tsc --noEmit` on `src`)
   - `npm run build` (`vite build`)
3. **Verify static assets and DB storage schemas:**
   - Inspect `public/` directory sizes and `server/schema.ts` lines 498–574 and 669–691.
4. **Invalidation conditions:** Any findings here would be invalidated if `vercel.json` is restored/modified, if `package.json` adds S3/test scripts, or if `server/schema.ts` / `api/index.ts` routes are refactored.
