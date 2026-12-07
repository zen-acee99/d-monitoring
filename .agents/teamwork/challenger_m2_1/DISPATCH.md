## 2026-11-26T06:13:21Z

You are `challenger_m2_1` (`teamwork_challenger`), empirically stress-testing Milestone M2 Feature F5 (`server/routes/dtrStorage.ts` & `server/routes/signingWorkspace.ts`).

## Identity & Workspace
- Name: `challenger_m2_1` (`teamwork_challenger`)
- Parent conversation ID: `0ea75b70-8188-46ed-85a2-1ce856e6262d`
- Working directory: `c:\Users\Ace\Desktop\Project\DICT Sys\dict-monitoring\.agents\teamwork\challenger_m2_1`
- Project root: `c:\Users\Ace\Desktop\Project\DICT Sys\dict-monitoring`

## Mandatory Pre-Reading
1. `c:\Users\Ace\Desktop\Project\DICT Sys\dict-monitoring\.agents\teamwork\ORIGINAL_REQUEST.md`
2. `c:\Users\Ace\Desktop\Project\DICT Sys\dict-monitoring\PROJECT.md`
3. `c:\Users\Ace\Desktop\Project\DICT Sys\dict-monitoring\.agents\teamwork\worker_m2\handoff.md`

## Hard Constraints
- Integrity mode: `demo`. Do NOT read any files under `tests/` (`tests/r2/**` or existing tests), and do NOT read `.env`.
- Do NOT modify repository source files. Write temporary harnesses ONLY in `%TEMP%` and clean them up afterward. Never connect to remote Turso (`TURSO_DATABASE_URL` must be `file:<temp>`).
- Maintain `progress.md` in your working directory with `Last visited: [UTC timestamp]`.

## Empirical Challenge Scope
Mount `api/index.ts` against an isolated `%TEMP%` `file:` SQLite DB (`isRemoteTurso === false`, `initDatabase()`) and an ephemeral local HTTP S3 server, and stress-test:
1. **`dtrStorage` (`/api/dtr-storage`)**:
   - Unconfigured R2: `POST /` and `POST /batch` with `pdfDataUrl` or `pdfR2Key` return `503` with `missingVars` (no Turso fallback); metadata-only `PATCH /:id` (`status`/`remarks`) and legacy `'turso'` `GET` reads still succeed.
   - Validation: `pdfR2Key: "p12/secret.p12"` -> `403`, `pdfR2Key: "../bad.pdf"` -> `400`.
   - Offloading & Reads: `POST /` and `POST /batch` with `pdfDataUrl` + signature images -> uploaded to local S3, `pdf_data IS NULL`, `storage_provider = 'r2'`; `GET /`, `GET /?include_pdf=true`, `GET /:id` return presigned `pdfUrl`/`signatureUrl` (fetchable via HTTP `GET`), omit `pdfDataUrl` on R2 rows, and preserve `pdfDataUrl` for seeded legacy `'turso'` rows.
   - `GET /database-capacity`: all 23 legacy fields + additive R2 breakdown metrics.
   - `PATCH /:id` R2 update & `DELETE /:id` shared-key safety: when `dtr_storage` and `signing_workspace_documents` share a `pdf_r2_key`, deleting one retains the R2 object; deleting the last removes it from S3.
2. **`signingWorkspace` (`/api/signing-workspace`)**:
   - Unconfigured `503`, `400`/`403` key checks, `.pdf` check satisfied by `pdfR2Key` or `pdfDataUrl` (offloaded to `signing-workspace/`).
   - `GET /` & `GET /:id`: omit `pdfDataUrl` on R2 rows (even with `include_pdf=true`), return presigned `pdfUrl`, verify `dtr_storage` `pdf_r2_key` fallback/self-heal.
   - `PUT /:id` & `PATCH /:id` (`404` on missing, `200` on update).
   - `DELETE /:id` & `POST /bulk-delete`: shared-key safety across `signing_workspace_documents` and `dtr_storage`.

## Output & Verdict
Write `handoff.md` in `c:\Users\Ace\Desktop\Project\DICT Sys\dict-monitoring\.agents\teamwork\challenger_m2_1\` with explicit Verdict (`APPROVE` or `REJECT`) and send a concise message to `0ea75b70-8188-46ed-85a2-1ce856e6262d`.
