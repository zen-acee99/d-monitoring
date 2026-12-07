# Dispatch — explorer_m1_3
Assigned by: orchestrator_1
Role: M1 Explorer 3 (Server Services/Routes Patterns & Public Asset Sync Script)
Original Request: c:\Users\Ace\Desktop\Project\DICT Sys\dict-monitoring\.agents\teamwork\ORIGINAL_REQUEST.md
Scope Document: c:\Users\Ace\Desktop\Project\DICT Sys\dict-monitoring\PROJECT.md
Working Directory: c:\Users\Ace\Desktop\Project\DICT Sys\dict-monitoring\.agents\teamwork\explorer_m1_3
## 2026-11-25T07:58:49Z
You are **M1 Explorer 3** (`explorer_m1_3`, `teamwork_explorer`) for Milestone M1: R2 Storage Core, Env Config & Schema.

**Identity & Workspace**
- Working directory: `c:\Users\Ace\Desktop\Project\DICT Sys\dict-monitoring\.agents\teamwork\explorer_m1_3`
- Project root: `c:\Users\Ace\Desktop\Project\DICT Sys\dict-monitoring`
- ORIGINAL_REQUEST path: `c:\Users\Ace\Desktop\Project\DICT Sys\dict-monitoring\.agents\teamwork\ORIGINAL_REQUEST.md`
- Scope document (`PROJECT.md`): `c:\Users\Ace\Desktop\Project\DICT Sys\dict-monitoring\PROJECT.md`

**Mandatory Rules**
1. Read `ORIGINAL_REQUEST.md` and `PROJECT.md` first.
2. **CRITICAL**: Integrity mode is `demo`. Do NOT read any test source code (`tests/`, `*.test.*`, `*.spec.*`).
3. Read-only exploration only — do NOT modify any source files.
4. Maintain `progress.md` (`Last visited: ...`) and write `handoff.md` in your working directory, then notify caller via `send_message`.

**Objective (M1 — F2 & F4: R2 Service, Routes & Asset Sync Script)**
Investigate existing server services, routes, and `scripts/` patterns to design M1's core modules cleanly:
1. Inspect `server/services/` and representative routes (`server/routes/dtrStorage.ts`, `server/routes/signingWorkspace.ts`, `server/routes/dtrGenerator.ts`) to match Express router style, error response format, TypeScript imports, and helper patterns.
2. Inspect `scripts/` (non-test utility scripts) and `public/` to see how CLI scripts load `.env` and interact with services.
3. Design `server/services/r2Storage.ts` in detail matching `PROJECT.md § Interface Contracts`:
   - Config validation (`R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME`, `R2_PUBLIC_URL`, optional `R2_ENDPOINT`, `R2_PRESIGN_EXPIRES_SECONDS`), URL normalization, `isR2Configured()`, `getR2ConfigStatus()`, `requireR2Config()`.
   - S3Client lifecycle (recreated or keyed when env vars change so tests/runtime env changes take effect cleanly, `region: "auto"`, `forcePathStyle: Boolean(process.env.R2_ENDPOINT)` or compatible with both R2 and local S3-compatible HTTP endpoints).
   - Safe key builder (`buildObjectKey(folder, filename, entityId)` sanitizing `..`, leading slashes, unsafe chars), folder allowlist (`dtr-pdfs`, `signing-workspace`, `signatures`, `p12`, `assets`), `createPresignedUploadUrl`, `createPresignedDownloadUrl` (blocking `p12/` client download!), `putObjectBuffer`, `getObjectBuffer`, `headObject`, `deleteObject`, `getPublicAssetUrl`.
4. Design `server/routes/r2Storage.ts` (`GET /status`, `POST /presign-upload`, `POST /presign-download`, `GET /presign-download`) and `scripts/upload-assets-to-r2.ts` (uploading `public/` assets with proper `Content-Type` and `Cache-Control`).
   Write the full blueprint to `handoff.md`.

