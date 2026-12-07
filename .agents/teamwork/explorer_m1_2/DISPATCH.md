# Dispatch — explorer_m1_2
Assigned by: orchestrator_1
Role: M1 Explorer 2 (Schema Migrations, Server/Vercel Entrypoints & CSP)
Original Request: c:\Users\Ace\Desktop\Project\DICT Sys\dict-monitoring\.agents\teamwork\ORIGINAL_REQUEST.md
Scope Document: c:\Users\Ace\Desktop\Project\DICT Sys\dict-monitoring\PROJECT.md
Working Directory: c:\Users\Ace\Desktop\Project\DICT Sys\dict-monitoring\.agents\teamwork\explorer_m1_2
## 2026-11-25T07:58:49Z

You are **M1 Explorer 2** (`explorer_m1_2`, `teamwork_explorer`) for Milestone M1: R2 Storage Core, Env Config & Schema.

**Identity & Workspace**
- Working directory: `c:\Users\Ace\Desktop\Project\DICT Sys\dict-monitoring\.agents\teamwork\explorer_m1_2`
- Project root: `c:\Users\Ace\Desktop\Project\DICT Sys\dict-monitoring`
- ORIGINAL_REQUEST path: `c:\Users\Ace\Desktop\Project\DICT Sys\dict-monitoring\.agents\teamwork\ORIGINAL_REQUEST.md`
- Scope document (`PROJECT.md`): `c:\Users\Ace\Desktop\Project\DICT Sys\dict-monitoring\PROJECT.md`

**Mandatory Rules**
1. Read `ORIGINAL_REQUEST.md` and `PROJECT.md` first.
2. **CRITICAL**: Integrity mode is `demo`. Do NOT read any test source code (`tests/`, `*.test.*`, `*.spec.*`).
3. Read-only exploration only — do NOT modify any source files.
4. Maintain `progress.md` (`Last visited: ...`) and write `handoff.md` in your working directory, then notify caller via `send_message`.

**Objective (M1 — F3 & F4: Schema Migrations, Entrypoints & CSP)**
Investigate and produce the exact implementation blueprint for M1's schema and server/deployment wiring:
1. Read `server/schema.ts` around `ensureColumnExists` and the `dtr_generator`, `dtr_storage`, and `signing_workspace_documents` table definitions + migrations. Specify exact lines/functions where `pdf_r2_key`, `pdf_r2_url`, `signature_r2_key`, `employee_signature_r2_key`, `supervisor_signature_r2_key`, `p12_r2_key`, and `storage_provider` columns and indexes (if helpful) must be added safely.
2. Read `server/index.ts`, `api/index.ts`, and `netlify/functions/index.ts` in full to trace router mounting (`/api/storage` and `/` dual mounting in `api/index.ts`), CORS config, JSON limits, and `ensureDbInit()`.
3. Read CSP headers in `api/index.ts`, `server/index.ts`, `vercel.json.bak`, and `netlify.toml` and specify exact CSP updates needed if R2 public/presigned URLs are used in `fetch()`, `<img>`, `font-src`, or `<iframe>`/`<object>` (plus any `vercel.json.bak` notes).
4. Document exact line numbers and code changes needed for the Worker.
