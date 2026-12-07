# BRIEFING — 2026-11-25T08:02:00Z

## Mission
Design `server/services/r2Storage.ts`, `server/routes/r2Storage.ts`, and `scripts/upload-assets-to-r2.ts` for Milestone M1 (F2 & F4) matching existing codebase conventions and `PROJECT.md § Interface Contracts`.

## 🔒 My Identity
- Archetype: teamwork_explorer
- Roles: investigation, synthesis
- Working directory: `c:\Users\Ace\Desktop\Project\DICT Sys\dict-monitoring\.agents\teamwork\explorer_m1_3`
- Original parent: `b1d030a4-c627-484e-8624-24904266b66d`
- Milestone: M1: R2 Storage Core, Env Config & Schema

## 🔒 Key Constraints
- Read-only investigation — do NOT implement or modify any source files
- Integrity mode is `demo`: Do NOT read any test source code (`tests/`, `*.test.*`, `*.spec.*`)
- Read `ORIGINAL_REQUEST.md` and `PROJECT.md` first
- Maintain `progress.md` (`Last visited: ...`) and write `handoff.md` in working directory, then notify caller via `send_message`

## Current Parent
- Conversation ID: `b1d030a4-c627-484e-8624-24904266b66d`
- Updated: 2026-11-25T08:02:00Z

## Investigation State
- **Explored paths**: `ORIGINAL_REQUEST.md`, `PROJECT.md`, `package.json`, `tsconfig.json`, `.env.example`, `vite.config.ts`, `index.html`, `src/vite-env.d.ts`, `server/index.ts`, `api/index.ts`, `netlify/functions/index.ts`, `vercel.json.bak`, `netlify.toml`, `server/db.ts`, `server/schema.ts`, `server/services/omadaService.ts`, `server/services/pnpkiSigningService.ts`, `server/routes/dtrStorage.ts`, `server/routes/signingWorkspace.ts`, `server/routes/dtrGenerator.ts`, `server/routes/omada.ts`, `server/routes/projects.ts`, `server/routes/users.ts`, `server/routes/administration.ts`, `scripts/syncAllEgovToTurso.ts`, `scripts/create_signing_workspace_table.ts`, `scripts/prepare_and_seed_signing_workspace.ts`, `public/` (root, `fonts/`, `signatures/`), `src/` asset grep.
- **Key findings**:
  - ESM (`"type": "module"`) with `.js` extensions on local TS imports in `server/` and `api/`.
  - `@aws-sdk/client-s3` and `@aws-sdk/s3-request-presigner` are not yet in `package.json` (to be installed in M1).
  - Both `server/index.ts` and `api/index.ts` mount all routers and must mount `r2StorageRouter` at `/api/storage` (and `/storage` via `apiRouter` in `api/index.ts`).
  - `public/` has 11 assets (~5.47 MiB) across root, `fonts/`, and `signatures/`; `scripts/upload-assets-to-r2.ts` should map them deterministically to `assets/<relPath>`.
  - AWS SDK v3 >=3.729 adds CRC32 checksum query params on presigned PUT unless `requestChecksumCalculation: "WHEN_REQUIRED"` is configured on `S3Client`.
- **Unexplored areas**: None within M1 F2 & F4 scope (tests intentionally excluded per `demo` integrity mode).

## Key Decisions Made
- Validate `400` (invalid input/key) and `403` (`p12/` client download prohibition) before `503` (missing R2 config) in `createPresignedDownloadUrl`.
- Key `S3Client` cache by `(endpoint, accessKeyId, secretAccessKey, forcePathStyle)` and disable automatic request checksum injection on presigned PUTs (`WHEN_REQUIRED`).
- Preserve deterministic paths for `assets/` (`assets/<relPath>`) while adding timestamp+random uniqueness for user/document uploads (`dtr-pdfs`, `signing-workspace`, `signatures`, `p12`).

## Artifact Index
- `.agents/teamwork/explorer_m1_3/DISPATCH.md` — Dispatch log
- `.agents/teamwork/explorer_m1_3/progress.md` — Liveness heartbeat
- `.agents/teamwork/explorer_m1_3/handoff.md` — Complete 5-component blueprint for M1 F2 & F4
