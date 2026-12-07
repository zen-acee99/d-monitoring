# Handoff Report — M1 Explorer 1 (`explorer_m1_1`)

**Core Summary:** `npm` (`11.13.0` on Node `v24.16.0`) is the active package manager (`bun` is absent and `bun.lock` is stale); `package.json` uses `"type": "module"`, all `server/` and `api/` relative imports require `.js` extensions, `tsconfig.json` covers only `src/`, and `@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner` must be installed in `dependencies` with `S3Client` configured using `region: "auto"` and `requestChecksumCalculation: "WHEN_REQUIRED"` for browser-compatible Cloudflare R2 presigned URLs.

---

## 1. Observation

### 1.1 Package Manager, Runtime & Lockfiles
- **Command output (`node -v; npm -v; bun -v; Get-Item package-lock.json, bun.lock`)**:
  - `node`: `v24.16.0`
  - `npm`: `11.13.0`
  - `bun`: `bun not found`
  - `package-lock.json`: `272,268` bytes, `LastWriteTime: 11/19/2026 10:47:29 AM`
  - `bun.lock`: `91,668` bytes, `LastWriteTime: 8/31/2026 8:56:34 AM`
- **`netlify.toml:1-2`**: `command = "npm run build"`.
- **`package.json:6-21`**: All lifecycle scripts (`dev`, `server`, `build`, `lint`) invoke `npm` / `node` / `tsx`.
- **`Test-Path "node_modules/@aws-sdk"`**: Returned `False` (`@aws-sdk/client-s3` and `@aws-sdk/s3-request-presigner` are not yet in `package.json` or `node_modules/`).

### 1.2 ESM, TypeScript & Build Configuration
- **`package.json:5`**: `"type": "module"`.
- **`package.json:10-13`**: Server scripts execute via `tsx` (`"tsx": "^4.21.0"` at line 71): `"server": "tsx server/index.ts"`, `"server:dev": "tsx watch server/index.ts"`.
- **`package.json:17,20`**:
  - `"build": "node --max-old-space-size=4096 ./node_modules/vite/bin/vite.js build"`
  - `"lint": "node --max-old-space-size=4096 ./node_modules/typescript/bin/tsc --noEmit"`
- **`package.json:66,72`**: `"@types/node": "^22.14.0"`, `"typescript": "~5.8.2"`.
- **`tsconfig.json:1-35`**:
  - `"target": "ES2022"`, `"module": "ESNext"`, `"lib": ["ES2022", "DOM", "DOM.Iterable"]`, `"skipLibCheck": true`, `"moduleResolution": "bundler"`, `"isolatedModules": true`, `"moduleDetection": "force"`, `"allowImportingTsExtensions": true`, `"noEmit": true`.
  - `"paths": { "@/*": ["./src/*"] }` (lines 18-22).
  - `"include": ["src"]` (lines 26-28); `"exclude": ["node_modules", "dist", "scratch", "scripts"]` (lines 29-34).
- **`npm run lint` result**: Exited with code `0` (checks `src/` only).
- **`vite.config.ts:1-28`**: Standard Vite config with `@vitejs/plugin-react`, `@tailwindcss/vite`, `@` alias -> `./src`, and dev proxy `/api` -> `http://localhost:3001`. No custom `envPrefix` is set (default `VITE_` applies).

### 1.3 Import Conventions in `api/`, `server/`, `netlify/`, and `scripts/`
- **`api/index.ts:4-16`**: Every local import uses an explicit `.js` extension (e.g., `import { db, dbConfig, isRemoteTurso } from "../server/db.js";`, `import { signingWorkspaceRouter } from "../server/routes/signingWorkspace.js";`).
- **`server/index.ts:4-17`**, **`server/schema.ts:1-2`**, **`server/routes/*.ts`**, **`server/services/omadaService.ts:1`**: All relative imports across `server/` use `.js` extensions (e.g., `import { db } from "../db.js";`).
- **`server/schema.ts:2` & `server/routes/dtrGenerator.ts:3`**: Import `../src/data/userStore.js` (which in turn imports `import { PROJECTS } from "@/config/projects";` at `src/data/userStore.ts:1`, resolved by `tsx` and Vite/esbuild via `tsconfig.json` `paths`).
- **`netlify/functions/index.ts:2`**: Uses extensionless `import app from '../../api/index';` (esbuild bundled by Netlify Functions).
- **`scripts/prepare_and_seed_signing_workspace.ts:2-5`**: Uses `.js` extensions (`../server/db.js`, `../server/services/pnpkiSigningService.js`, `../src/utils/dtrVectorPdf.js`), whereas `scripts/syncAllEgovToTurso.ts:3` uses `.ts` (`../src/data/egovphData.ts`) under `tsx`.
- **Direct `NodeNext` check (`./node_modules/.bin/tsc --noEmit --target ES2022 --module NodeNext --moduleResolution NodeNext --skipLibCheck --esModuleInterop api/index.ts server/index.ts`)**: Exited with code `1` ONLY due to two pre-existing errors outside M1:
  - `server/services/pnpkiSigningService.ts(1269,3): error TS2448: Block-scoped variable 'uniqueRects' used before its declaration.`
  - `src/data/userStore.ts(1,26): error TS2307: Cannot find module '@/config/projects' or its corresponding type declarations.` (because CLI `tsc` with file args ignores `tsconfig.json` `paths`).
  - Zero module-resolution errors occurred for any `.js` relative import in `api/` or `server/`.

### 1.4 `.env.example`, `.gitignore`, and `src/vite-env.d.ts`
- **`.gitignore:7-8`**: `.env*` is ignored, `!.env.example` is tracked.
- **`.env.example:1-23`** (verbatim):
  ```dotenv
  # Turso Database Configuration
  # Remote Turso URL format: libsql://<database-name>-<org-name>.turso.io
  # Or local file database: file:local.db
  TURSO_DATABASE_URL="file:local.db"
  TURSO_AUTH_TOKEN=""

  # Server Port
  PORT=3001

  # Gemini AI API (optional)
  GEMINI_API_KEY="MY_GEMINI_API_KEY"

  # APP_URL
  APP_URL="http://localhost:3000"

  # Cross-Vercel API Load Balancing & Auto-Failover (Optional)
  # Set to your peer Vercel deployment URL (e.g. https://dict-dtr-generator.vercel.app)
  # to enable Round-Robin load distribution and automatic failover on 5xx / 429 / 504 timeouts
  VITE_SECONDARY_API_URL=""
  VITE_PEER_VERCEL_URL=""
  VITE_API_LOAD_BALANCE="auto"
  ```
- **`src/vite-env.d.ts:1-17`** (verbatim):
  ```ts
  /// <reference types="vite/client" />

  interface ImportMetaEnv {
    readonly VITE_FIREBASE_API_KEY?: string;
    readonly VITE_FIREBASE_AUTH_DOMAIN?: string;
    readonly VITE_FIREBASE_PROJECT_ID?: string;
    readonly VITE_FIREBASE_STORAGE_BUCKET?: string;
    readonly VITE_FIREBASE_MESSAGING_SENDER_ID?: string;
    readonly VITE_FIREBASE_APP_ID?: string;
    readonly VITE_FIREBASE_MEASUREMENT_ID?: string;
    readonly VITE_APP_URL?: string;
  }

  interface ImportMeta {
    readonly env: ImportMetaEnv;
  }
  ```
- **`src/services/api.ts:200-219`**: Accesses `VITE_API_BASE_URL`, `VITE_SECONDARY_API_URL`, `VITE_PEER_VERCEL_URL`, `VITE_DTR_VERCEL_URL`, `VITE_MONITORING_VERCEL_URL`, `VITE_API_LOAD_BALANCE` via `(import.meta as any)?.env || {}`.

### 1.5 Cloudflare R2 + AWS SDK v3 Presigning Behaviour
- External documentation search (`developers.cloudflare.com` & AWS SDK v3 references) confirms that newer `@aws-sdk/client-s3` releases (>= 3.729.0) default `requestChecksumCalculation` to `"WHEN_SUPPORTED"`, which appends `x-amz-checksum-crc32` / `x-amz-sdk-checksum-algorithm` to presigned `PutObjectCommand` URLs and causes `SignatureDoesNotMatch` or `NotImplemented` errors on R2 browser `PUT` uploads unless `requestChecksumCalculation: "WHEN_REQUIRED"` is configured.

---

## 2. Logic Chain

1. **Active Package Manager (`npm`)**: Because `bun` is not installed (`bun not found`), `bun.lock` is ~3 months older than `package-lock.json`, and `netlify.toml` + `package.json` both invoke `npm`, M1 must install packages with `npm install`, updating `package.json` and `package-lock.json` (`bun.lock` should not be manually edited).
2. **Placement in `dependencies`**: `api/index.ts` (Vercel), `netlify/functions/index.ts` (Netlify), and `server/index.ts` (Node) all import `server/routes/r2Storage.ts` -> `server/services/r2Storage.ts` at runtime. Therefore `@aws-sdk/client-s3` and `@aws-sdk/s3-request-presigner` MUST be added to `"dependencies"` (not `"devDependencies"`).
3. **Browser Bundle Isolation**: `tsconfig.json` includes only `src/`, and Vite builds `src/` for browsers. Keeping AWS SDK imports strictly inside `server/` and `scripts/` ensures Vite never bundles AWS SDK into the browser and avoids any DOM/Node type conflicts.
4. **ESM & `.js` Extensions in `server/` and `api/`**: Because `package.json` sets `"type": "module"`, all existing `server/` and `api/` files use `.js` relative import specifiers (`../services/r2Storage.js`, `./routes/r2Storage.js`). Using `.js` extensions in new `server/` files and `scripts/upload-assets-to-r2.ts` guarantees compatibility across `tsx`, Node `v24.16.0` native ESM, Vercel Serverless compilation, and `tsc --module NodeNext`.
5. **Typechecking Strategy**: Modifying `tsconfig.json` to include `server/` is out of M1's write ownership (`PROJECT.md:78`) and would fail `npm run lint` on pre-existing `server/services/pnpkiSigningService.ts:1269` (`TS2448`) and mix `bundler` (`src/`) with `NodeNext` (`server/`). Therefore, `tsconfig.json` should stay as-is, and M1 server/script files should be typechecked directly via CLI `tsc` with `NodeNext` flags.
6. **Lazy Env Reading & `S3Client` Checksum Flag**: Reading `process.env.R2_*` dynamically inside helper/client factories (after `dotenv.config()`) rather than only at module load ensures environment overrides in serverless or verification scripts take effect immediately. Setting `requestChecksumCalculation: "WHEN_REQUIRED"` and `responseChecksumValidation: "WHEN_REQUIRED"` on `S3Client` prevents AWS SDK v3 from injecting unsupported CRC32 checksum query params into browser presigned `PUT` URLs.

---

## 3. Caveats

- **Test files not inspected**: Per `Integrity mode: demo`, `tests/` and any `*.test.*` / `*.spec.*` files were intentionally not read.
- **`.env` not inspected**: Local `.env` was not opened to avoid reading local secrets; recommendations target `.env.example` only.
- **`bun.lock` staleness**: `bun.lock` exists in the repo root (dated 8/31/2026) but `bun` is unavailable in this environment; it will remain out of sync with `package-lock.json` unless regenerated in an environment with `bun`.
- **Pre-existing `server/` TS error**: `server/services/pnpkiSigningService.ts:1269` has a pre-existing `TS2448` error when checked with strict `tsc --noEmit` (`tsx`/esbuild runs it without issue). M2 owns `pnpkiSigningService.ts`.

---

## 4. Conclusion (Actionable M1-F1 Implementation Blueprint)

### 4.1 Dependencies (`package.json` & `package-lock.json`)
Run in project root:
```powershell
npm install @aws-sdk/client-s3 @aws-sdk/s3-request-presigner
```
Verify both packages appear under `"dependencies"` in `package.json` (not `"devDependencies"`). No `@types/*` packages are needed (`@aws-sdk/*` bundles TypeScript declarations; `tsconfig.json` has `"skipLibCheck": true`).

### 4.2 Environment Variable Documentation (`.env.example`)
Append the following block after line 21 of `.env.example`:
```dotenv
# Cloudflare R2 Object Storage (S3-Compatible)
# Required for uploads, document storage, and PNPKI keystore/signature storage
R2_ACCOUNT_ID=""
R2_ACCESS_KEY_ID=""
R2_SECRET_ACCESS_KEY=""
R2_BUCKET_NAME=""
# Public bucket / custom domain base URL (e.g. https://pub-xxxx.r2.dev or https://assets.example.com)
R2_PUBLIC_URL=""

# Optional Cloudflare R2 overrides
# Defaults to https://<R2_ACCOUNT_ID>.r2.cloudflarestorage.com when omitted
R2_ENDPOINT=""
# Presigned URL expiration in seconds (default: 900)
R2_PRESIGN_EXPIRES_SECONDS="900"

# Frontend public R2 base URL for static/large assets (optional; falls back to local public/ paths when unset)
VITE_R2_PUBLIC_URL=""
```

### 4.3 Frontend TypeScript Env Types (`src/vite-env.d.ts`)
Add `readonly VITE_R2_PUBLIC_URL?: string;` inside `interface ImportMetaEnv` (after line 11):
```ts
/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_FIREBASE_API_KEY?: string;
  readonly VITE_FIREBASE_AUTH_DOMAIN?: string;
  readonly VITE_FIREBASE_PROJECT_ID?: string;
  readonly VITE_FIREBASE_STORAGE_BUCKET?: string;
  readonly VITE_FIREBASE_MESSAGING_SENDER_ID?: string;
  readonly VITE_FIREBASE_APP_ID?: string;
  readonly VITE_FIREBASE_MEASUREMENT_ID?: string;
  readonly VITE_APP_URL?: string;
  readonly VITE_R2_PUBLIC_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
```
*(Note: `tsconfig.json` does not need edits.)*

### 4.4 `S3Client` & Presigner Blueprint (`server/services/r2Storage.ts` & `scripts/upload-assets-to-r2.ts`)
- **Imports** (use `.js` extensions for all relative imports in `server/`, `api/`, and `scripts/`):
  ```ts
  import {
    S3Client,
    PutObjectCommand,
    GetObjectCommand,
    HeadObjectCommand,
    DeleteObjectCommand,
  } from "@aws-sdk/client-s3";
  import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
  ```
- **Endpoint & `S3Client` instantiation**:
  ```ts
  const endpoint =
    process.env.R2_ENDPOINT?.trim().replace(/\/+$/, "") ||
    `https://${accountId}.r2.cloudflarestorage.com`;

  const client = new S3Client({
    region: "auto",
    endpoint,
    credentials: {
      accessKeyId,
      secretAccessKey,
    },
    // Critical for @aws-sdk/client-s3 >= 3.729.0 + Cloudflare R2 browser presigned PUTs:
    // Prevents automatic CRC32 checksum query params/headers that break browser fetch PUTs.
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
  });
  ```
- **Presigned `PUT` headers**: When signing `PutObjectCommand` with `ContentType`, pass `ContentType` in `PutObjectCommand` and return `headers: { "Content-Type": contentType }` per `PROJECT.md:52` so browser `fetch(uploadUrl, { method: "PUT", headers, body })` matches the signed `content-type` header.
- **Lazy Config & Cache Key**: Read `process.env.R2_*` dynamically (do not freeze missing/empty env vars at import time); if caching the `S3Client` instance, key/invalidate the cache on `(accountId, accessKeyId, secretAccessKey, endpoint)` so runtime env changes in tests or serverless containers take effect cleanly.
- **Router mount imports**:
  - `server/index.ts`: `import { r2StorageRouter } from "./routes/r2Storage.js";` -> `app.use("/api/storage", r2StorageRouter);`
  - `api/index.ts`: `import { r2StorageRouter } from "../server/routes/r2Storage.js";` -> `apiRouter.use("/storage", r2StorageRouter);`
  - `scripts/upload-assets-to-r2.ts`: `import dotenv from "dotenv"; dotenv.config();` and `.js` extension if importing from `../server/...` (e.g. `../server/services/r2Storage.js`).

---

## 5. Verification Method

1. **Dependencies & Lockfile**:
   - Inspect `package.json` `"dependencies"` for `@aws-sdk/client-s3` and `@aws-sdk/s3-request-presigner`.
   - Confirm `Test-Path "node_modules/@aws-sdk/client-s3"` and `Test-Path "node_modules/@aws-sdk/s3-request-presigner"` return `True`.
2. **Frontend TypeScript & Build**:
   - Run `npm run lint` (verifies `src/vite-env.d.ts` and `src/` with exit code `0`).
   - Run `npm run build` (verifies Vite production build completes cleanly without bundling AWS SDK into `dist/`).
3. **Server & Script TypeScript Compatibility (NodeNext ESM)**:
   - Once `server/services/r2Storage.ts`, `server/routes/r2Storage.ts`, and `scripts/upload-assets-to-r2.ts` are written, run:
     ```powershell
     ./node_modules/.bin/tsc --noEmit --target ES2022 --module NodeNext --moduleResolution NodeNext --skipLibCheck --esModuleInterop server/services/r2Storage.ts server/routes/r2Storage.ts scripts/upload-assets-to-r2.ts
     ```
   - Expected: exit code `0` with zero errors on M1 files.
4. **Runtime Smoke Check (`tsx`)**:
   - Run `npx tsx -e "import './server/services/r2Storage.js'; import './server/routes/r2Storage.js'; console.log('R2 modules loaded OK')"` -> confirms Node `v24.16.0` + `tsx` ESM resolution succeeds.
5. **Invalidation Conditions**:
   - Any import of `@aws-sdk/*` inside `src/` (breaks browser isolation), missing `.js` extensions on relative imports in `server/` or `api/` (breaks NodeNext/Vercel ESM), or omitting `requestChecksumCalculation: "WHEN_REQUIRED"` on `@aws-sdk/client-s3` >= 3.729.0 (breaks browser presigned PUT uploads to R2).
