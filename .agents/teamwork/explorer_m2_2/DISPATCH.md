## 2026-11-26T05:53:22Z

You are `explorer_m2_2` (`teamwork_explorer`), investigating Milestone M2 (Feature F5 part 2: `server/routes/signingWorkspace.ts`) for `dict-monitoring` Cloudflare R2 integration.

## Identity & Workspace
- Name: `explorer_m2_2` (`teamwork_explorer`)
- Parent conversation ID: `0ea75b70-8188-46ed-85a2-1ce856e6262d`
- Working directory: `c:\Users\Ace\Desktop\Project\DICT Sys\dict-monitoring\.agents\teamwork\explorer_m2_2`
- Project root: `c:\Users\Ace\Desktop\Project\DICT Sys\dict-monitoring`

## Mandatory Pre-Reading
1. `c:\Users\Ace\Desktop\Project\DICT Sys\dict-monitoring\.agents\teamwork\ORIGINAL_REQUEST.md`
2. `c:\Users\Ace\Desktop\Project\DICT Sys\dict-monitoring\PROJECT.md`

## Hard Constraints
- Integrity mode: `demo`. Do NOT read any files under `tests/` (`tests/r2/**` or existing tests), and do NOT read `.env`.
- Read-only exploration: do NOT modify repository source files.
- Maintain `progress.md` in your working directory with `Last visited: [UTC timestamp]`.

## Investigation Scope
Read `server/routes/signingWorkspace.ts`, `server/services/r2Storage.ts`, `server/schema.ts` (for `signing_workspace_documents` and `dtr_storage`), and `server/routes/dtrStorage.ts` (read-only for cross-table link/shared-key context), and produce an exact, line-referenced implementation blueprint for `server/routes/signingWorkspace.ts` covering:
1. All `signingWorkspace` endpoints (`GET /`, `GET /:id`, `POST /`, `POST /batch`, `PUT /:id`, `PATCH`, `DELETE`, status transitions, signing actions, etc.).
2. `POST /`, `POST /batch`, `PUT /:id`: Accepting `pdfR2Key`, `pdfR2Url`, `signatureR2Key`, `storageProvider` (validating keys via `validateObjectKey`, rejecting `p12/`). Ensuring `.pdf` requirement is satisfied by either valid `pdfR2Key` OR `pdfDataUrl` (which is offloaded to R2 via `putObjectBuffer` when R2 is active, failing explicitly with `503` if R2 is unconfigured for new uploads).
3. `GET /` & `GET /:id`: Returning `pdfR2Key`, `pdfR2Url`, presigned `pdfUrl`, `signatureR2Key`, `signatureUrl`, `storageProvider`; omitting inline multi-MB `pdfDataUrl` when stored in R2; supporting fallback to `dtr_storage` (including `dtr_storage.pdf_r2_key` / `pdf_data`) or legacy `pdf_data`.
4. `DELETE` / cleanup: Safely deleting R2 objects ONLY if no other `signing_workspace_documents` row AND no `dtr_storage` row still references that R2 key (shared-key delete safety!).

## Output
Write `handoff.md` in `c:\Users\Ace\Desktop\Project\DICT Sys\dict-monitoring\.agents\teamwork\explorer_m2_2\` with exact line numbers, helper signatures, edge cases, and verification steps, then notify `0ea75b70-8188-46ed-85a2-1ce856e6262d` via `send_message`.
