# Project: Cloudflare R2 Storage Integration (`dict-monitoring`)

## Architecture
- **Frontend SPA (`src/`)**: Vite 6 + React 19 + TypeScript 5.8 + React Router 7 client application (`index.html`, `src/main.tsx`, `src/App.tsx`).
- **Backend API (`server/`, `api/index.ts`, `netlify/functions/index.ts`)**: Express 4 server wrapped for Vercel Serverless (`api/index.ts`, 4.5 MB platform payload ceiling) and Netlify Functions, backed by Turso/libSQL (`@libsql/client` in `server/db.ts`, schema in `server/schema.ts`).
- **Object Storage Layer (`server/services/r2Storage.ts`, `server/routes/r2Storage.ts`)**: S3-compatible Cloudflare R2 integration via `@aws-sdk/client-s3` and `@aws-sdk/s3-request-presigner`.
  - **Direct Browser <-> R2 Transfers**: Clients request short-lived presigned `PUT` / `GET` URLs from `/api/storage/*` and transfer PDFs/images directly with Cloudflare R2, bypassing Vercel Origin bandwidth (Fast Origin Transfer) and serverless payload caps.
  - **Private Keystore & Server-Side Signing**: `.p12`/`.pfx` keystores are stored under private `p12/` R2 keys and accessed exclusively server-side by `dtrGenerator.ts` / `pnpkiSigningService.ts` (never exposed via public URLs or client presigned downloads). `POST /api/dtr-generator/sign-pdf` supports `sourceR2Key` -> `targetR2Key` server-to-R2 signing without bouncing multi-MB Base64 JSON through Vercel responses.
  - **Static & Large Asset Offloading**: Large static files in `public/` (~5.2–5.5 MiB: sample PDFs, TTF fonts, PNG logos, signature PNG) resolve via `VITE_R2_PUBLIC_URL` (with local fallback when unset), synced via `scripts/upload-assets-to-r2.ts`.
  - **Backwards-Compatible Read Fallback**: Existing Turso rows with legacy `pdf_data` / `p12` / `signature_image` base64 columns continue to resolve, while all new uploads/documents use Cloudflare R2 and fail explicitly with `503` if required R2 environment variables are missing.

## Feature Inventory
Every feature from the Survey phase is assigned to a milestone below:

| # | Feature | Description | Milestone | Source |
|---|---------|-------------|-----------|--------|
| F1 | R2 Configuration & Env Validation | Require and validate `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME`, `R2_PUBLIC_URL` (plus optional `R2_ENDPOINT`, `R2_PRESIGN_EXPIRES_SECONDS`, `VITE_R2_PUBLIC_URL`); document all in `.env.example` and `src/vite-env.d.ts` | M1 | R2, Survey 1 |
| F2 | Core R2 Storage Service & Presign API | Implement `@aws-sdk/client-s3` + `s3-request-presigner` service (`server/services/r2Storage.ts`) and `/api/storage/*` routes (`status`, `presign-upload`, `presign-download`, `object` head/delete) | M1 | R1, Survey 1 & 2 |
| F3 | Database Schema Migration for R2 Keys | Add non-destructive `ensureColumnExists` migrations on `dtr_storage`, `signing_workspace_documents`, and `dtr_generator` for `*_r2_key`, `*_r2_url`, and `storage_provider` columns | M1 | R1, Survey 2 |
| F4 | Deployment Headers & Static Asset Sync Script | Verify/update CSP headers (`api/index.ts`, `server/index.ts`, `vercel.json.bak`, `netlify.toml`) for R2 fetch/viewing and add `scripts/upload-assets-to-r2.ts` for `public/` assets | M1 | R1, Survey 1 & 3 |
| F5 | DTR Storage & Signing Workspace Backend Migration | Update `server/routes/dtrStorage.ts` and `server/routes/signingWorkspace.ts` to store/reference R2 object keys, offload incoming `pdfDataUrl` to R2, return presigned/R2 URLs instead of inline base64 blobs, keep legacy `pdf_data` read fallback, update `database-capacity`, and safely clean up R2 objects on delete | M2 | R1, Survey 2 |
| F6 | PNPKI Keystore & Server-Side PDF Signing R2 Integration | Update `server/routes/dtrGenerator.ts` & `server/services/pnpkiSigningService.ts` to store `.p12` keystores and signature PNGs in R2 (private `.p12` keys), read `.p12`/signatures from R2 during identity/signing, and support `sourceR2Key` -> `targetR2Key` signing | M2 | R1, Survey 2 |
| F7 | Frontend Direct-to-R2 Upload, Viewing & Download | Create `src/services/r2Client.ts` and update `src/services/api.ts`, `SigningWorkspace.tsx`, `DtrUploadModal.tsx`, `DtrPdfModal.tsx`, `DtrStorageView.tsx`, `DtrGenerator.tsx`, `SystemSettings.tsx`, `src/data/dtrStorage.ts` to upload directly via presigned PUT, share R2 keys instead of duplicate uploads, and fetch/preview/ZIP-download directly from R2 URLs | M3 | R1, Survey 2 & 3 |
| F8 | Static & Large Asset Offloading to R2 Public URLs | Resolve static PDFs, TTF fonts, logos, and signature PNGs via `VITE_R2_PUBLIC_URL` (with safe local fallback) in `dtrVectorPdf.ts`, `SigningWorkspace.tsx`, `AceDtrCombiner.tsx` (removing `?v=Date.now()` cache-busting), `reneJaneAutoSign.ts`, `Login.tsx`, `Sidebar.tsx`, `GatePassModule.tsx`, `FreeWifiReportModal.tsx`, `UniversalReportModal.tsx` | M3 | R1, Survey 3 |
| F9 | E2E Verification & Adversarial Coverage Hardening | Opaque-box E2E test suite (Tiers 1–4) + Tier 5 adversarial coverage hardening confirming R2 configuration validation, upload, storage, retrieval, signing, and static asset URL resolution | M4 | AC, E2E Track |

## Milestones
| # | Name | Scope | Dependencies | Status |
|---|------|-------|-------------|--------|
| M1 | R2 Storage Core, Env Config & Schema | Install AWS S3 SDK, `.env.example`, `r2Storage.ts` service & routes, `server/schema.ts` R2 columns, `api/index.ts` & `server/index.ts` mount + CSP, `src/vite-env.d.ts`, `scripts/upload-assets-to-r2.ts` | none | DONE (`server/services/r2Storage.ts`, `server/routes/r2Storage.ts`, `server/schema.ts`, `server/index.ts`, `api/index.ts`, `scripts/upload-assets-to-r2.ts`, `.env.example`, `src/vite-env.d.ts`, `netlify.toml`, `vercel.json.bak`; M1 It.3 Gate PASS + Auditor CLEAN) |
| M2 | Backend API & Signing R2 Migration | Migrate `server/routes/dtrStorage.ts`, `server/routes/signingWorkspace.ts`, `server/routes/dtrGenerator.ts`, `server/services/pnpkiSigningService.ts` to R2 object storage & `sourceR2Key`/`targetR2Key` signing | M1 | DONE (`server/routes/dtrStorage.ts`, `server/routes/signingWorkspace.ts`, `server/routes/dtrGenerator.ts`, `server/services/pnpkiSigningService.ts`; M2 It.1 Gate PASS + Auditor CLEAN) |
| M3 | Frontend Direct-to-R2 & Static Asset Offloading | Implement `src/services/r2Client.ts`, extend `src/services/api.ts`, migrate upload/view/download/signing flows and static `public/` asset URL resolution across `src/` | M1 (locked contracts with M2) | IN_PROGRESS (Steps 1-3 complete: `r2Client.ts`, `api.ts`, `dtrStorage.ts`, `dtrVectorPdf.ts`, `reneJaneAutoSign.ts`, `src/components/dtr/*`; paused at Step 4 due to 429 quota) |
| M4 | Final Milestone: E2E Test Pass & Tier 5 Hardening | Phase 1: Pass 100% of E2E Tiers 1–4 (`TEST_READY.md`); Phase 2: Tier 5 adversarial coverage hardening | M1, M2, M3, E2E Track | PLANNED |

## Interface Contracts

### 1. Environment Variables (`.env.example`)
- `R2_ACCOUNT_ID`: Cloudflare Account ID (required)
- `R2_ACCESS_KEY_ID`: Cloudflare R2 S3 API Access Key ID (required)
- `R2_SECRET_ACCESS_KEY`: Cloudflare R2 S3 API Secret Access Key (required)
- `R2_BUCKET_NAME`: Target Cloudflare R2 bucket name (required)
- `R2_PUBLIC_URL`: Public R2 bucket / custom domain base URL, e.g. `https://pub-xxxx.r2.dev` or `https://assets.example.com` (required)
- `R2_ENDPOINT`: Optional S3-compatible endpoint override (defaults to `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com`)
- `R2_PRESIGN_EXPIRES_SECONDS`: Optional presigned URL TTL in seconds (default `900`)
- `VITE_R2_PUBLIC_URL`: Optional frontend base URL for serving offloaded static assets from R2

### 2. Core Storage Service & `/api/storage/*` (`M1` -> `M2`, `M3`)
- `GET /api/storage/status` -> `200`:
  `{ configured: boolean, provider: "cloudflare-r2", bucket: string | null, publicUrlConfigured: boolean, missingVars: string[] }` (never exposes credentials)
- `POST /api/storage/presign-upload`:
  - Request: `{ filename: string, contentType: string, folder?: "dtr-pdfs" | "signing-workspace" | "signatures" | "p12" | "assets", sizeBytes?: number, entityId?: string }`
  - Response `200`: `{ uploadUrl: string, key: string, publicUrl: string | null, expiresIn: number, method: "PUT", headers: { "Content-Type": string } }`
  - Rules: `publicUrl` MUST be `null` for private folders (`p12`, `dtr-pdfs`, `signing-workspace`, `signatures`) or when bucket is private; only `"assets"` uses `${R2_PUBLIC_URL}/${key}`. Missing R2 config -> `503`. Invalid input / path traversal -> `400`.
- `POST /api/storage/presign-download` (and `GET /api/storage/presign-download?key=...`):
  - Request: `{ key: string, downloadFilename?: string }`
  - Response `200`: `{ downloadUrl: string, key: string, expiresIn: number }`
  - Rules: Reject `p12/` keys with `403` (private keys are server-only). Missing R2 config -> `503`. Invalid key -> `400`.

### 3. Database Schema Additions (`server/schema.ts`)
- `dtr_storage`: `pdf_r2_key TEXT`, `pdf_r2_url TEXT`, `signature_r2_key TEXT`, `employee_signature_r2_key TEXT`, `supervisor_signature_r2_key TEXT`, `storage_provider TEXT DEFAULT 'turso'`
- `signing_workspace_documents`: `pdf_r2_key TEXT`, `pdf_r2_url TEXT`, `signature_r2_key TEXT`, `storage_provider TEXT DEFAULT 'turso'`
- `dtr_generator`: `p12_r2_key TEXT`, `signature_r2_key TEXT`, `storage_provider TEXT DEFAULT 'turso'`

### 4. Domain Route Extensions (`M2` <-> `M3`)
- **`dtrStorage` (`/api/dtr-storage`)**:
  - `POST /`, `POST /batch`, `PATCH /:id`: Accept `pdfR2Key`, `pdfR2Url`, `signatureR2Key`, `employeeSignatureR2Key`, `supervisorSignatureR2Key`, `storageProvider`. If legacy `pdfDataUrl` or signature data URLs are provided while R2 is active, upload to R2 server-side and store `*_r2_key` instead of writing multi-MB base64 to Turso.
  - `GET /:id` (and `GET /?include_pdf=true`): Return `pdfR2Key`, `pdfR2Url`, `pdfUrl` (presigned GET URL when `pdf_r2_key` is present), `signatureUrl`, `employeeSignatureUrl`, `supervisorSignatureUrl`, `storageProvider`; omit inline `pdfDataUrl` when stored in R2 (fallback to `pdf_data` only for legacy rows).
  - `GET /` (lean list): Omit `pdf_data` and return `signatureR2Key`/`signatureUrl` references instead of raw multi-KB base64 when R2 keys exist.
- **`signingWorkspace` (`/api/signing-workspace`)**:
  - `POST /`, `POST /batch`, `PUT /:id`: Accept `pdfR2Key`, `pdfR2Url`, `signatureR2Key`, `storageProvider`. `.pdf` requirement is satisfied by either valid `pdfR2Key` or `pdfDataUrl` (which is offloaded to R2 when active).
  - `GET /:id`: Return `pdfR2Key`, `pdfUrl` (presigned GET URL), `signatureUrl`, `storageProvider`, with fallback to `dtr_storage` or legacy `pdf_data`.
- **`dtrGenerator` (`/api/dtr-generator`)**:
  - `POST /`: Upload `.p12` to private `p12/` R2 key (`p12_r2_key`) and signature image to `signatures/` R2 key (`signature_r2_key`) when R2 is active.
  - `GET /`, `GET /:id`: Return `signatureR2Key`, `signatureUrl` (never return presigned URL or raw bytes for `p12` in list `GET /`).
  - `POST /sign-pdf`: Accept `sourceR2Key` (preferred) or `pdfBase64`, plus optional `targetR2Key` / `uploadToR2`. When `sourceR2Key` or `uploadToR2` is set, read source PDF from R2 (if `sourceR2Key`), resolve `.p12` & signature image from R2 keys, sign PDF, write signed PDF directly to R2, and return `{ success, signedR2Key, signedPdfUrl, signerName, ... }` (skipping `signedPdfBase64` unless explicitly needed).

## Code Layout (Strict Write Ownership)
- **M1 owns**: `package.json`, `package-lock.json` / `bun.lock`, `.env.example`, `src/vite-env.d.ts`, `server/services/r2Storage.ts`, `server/routes/r2Storage.ts`, `server/schema.ts`, `server/index.ts`, `api/index.ts`, `vercel.json.bak`, `netlify.toml`, `scripts/upload-assets-to-r2.ts`.
- **M2 owns**: `server/routes/dtrStorage.ts`, `server/routes/signingWorkspace.ts`, `server/routes/dtrGenerator.ts`, `server/services/pnpkiSigningService.ts`.
- **M3 owns**: `src/services/r2Client.ts`, `src/services/api.ts`, `src/data/dtrStorage.ts`, `src/pages/SigningWorkspace.tsx`, `src/pages/DtrGenerator.tsx`, `src/pages/AceDtrCombiner.tsx`, `src/pages/settings/SystemSettings.tsx`, `src/pages/Login.tsx`, `src/pages/Dashboard.tsx`, `src/components/dtr/*`, `src/components/layout/Sidebar.tsx`, `src/components/gatepass/GatePassModule.tsx`, `src/components/freewifi/FreeWifiReportModal.tsx`, `src/components/reports/UniversalReportModal.tsx`, `src/utils/dtrVectorPdf.ts`, `src/utils/reneJaneAutoSign.ts`.
- **E2E Testing Track owns**: `TEST_INFRA.md`, `TEST_READY.md`, `tests/r2/**` (isolated from existing `tests/` files).
