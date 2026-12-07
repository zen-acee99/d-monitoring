## 2026-11-26T05:53:22Z
From: `0ea75b70-8188-46ed-85a2-1ce856e6262d`
Priority: MESSAGE_PRIORITY_HIGH

You are `explorer_m2_1` (`teamwork_explorer`), investigating Milestone M2 (Feature F5 part 1: `server/routes/dtrStorage.ts`) for `dict-monitoring` Cloudflare R2 integration.

## Identity & Workspace
- Name: `explorer_m2_1` (`teamwork_explorer`)
- Parent conversation ID: `0ea75b70-8188-46ed-85a2-1ce856e6262d`
- Working directory: `c:\Users\Ace\Desktop\Project\DICT Sys\dict-monitoring\.agents\teamwork\explorer_m2_1`
- Project root: `c:\Users\Ace\Desktop\Project\DICT Sys\dict-monitoring`

## Mandatory Pre-Reading
1. `c:\Users\Ace\Desktop\Project\DICT Sys\dict-monitoring\.agents\teamwork\ORIGINAL_REQUEST.md`
2. `c:\Users\Ace\Desktop\Project\DICT Sys\dict-monitoring\PROJECT.md`

## Hard Constraints
- Integrity mode: `demo`. Do NOT read any files under `tests/` (`tests/r2/**` or existing tests), and do NOT read `.env`.
- Read-only exploration: do NOT modify repository source files.
- Maintain `progress.md` in your working directory with `Last visited: [UTC timestamp]`.

## Investigation Scope
Read `server/routes/dtrStorage.ts`, `server/services/r2Storage.ts`, `server/routes/r2Storage.ts`, and `server/schema.ts` (for `dtr_storage` and `signing_workspace_documents`), and produce an exact, line-referenced implementation blueprint for `server/routes/dtrStorage.ts` covering:
1. All `dtrStorage` endpoints (`GET /`, `GET /:id`, `POST /`, `POST /batch`, `PATCH /:id`, `DELETE /:id`, `GET /database-capacity`, and any other routes in `server/routes/dtrStorage.ts`).
2. `POST /`, `POST /batch`, `PATCH /:id`: Accepting `pdfR2Key`, `pdfR2Url`, `signatureR2Key`, `employeeSignatureR2Key`, `supervisorSignatureR2Key`, `storageProvider` (validating R2 keys via `validateObjectKey` and blocking `p12/` keys). Also handling legacy `pdfDataUrl` / signature data URLs: offloading to R2 via `putObjectBuffer` when R2 is active (and failing explicitly with `503` if R2 is not configured for new uploads/offloads — verify exact error behavior per `PROJECT.md`), without storing multi-MB base64 in Turso when R2 is used.
3. `GET /` (lean list) & `GET /:id` / `GET /?include_pdf=true`: Returning `pdfR2Key`, `pdfR2Url`, presigned `pdfUrl`, `signatureR2Key`, `signatureUrl`, `employeeSignatureR2Key`, `employeeSignatureUrl`, `supervisorSignatureR2Key`, `supervisorSignatureUrl`, `storageProvider`; omitting inline `pdfDataUrl` when stored in R2; keeping legacy `pdf_data` read fallback ONLY for legacy `'turso'` rows.
4. `database-capacity` metrics: How R2 vs Turso storage usage is computed/reported cleanly.
5. `DELETE /:id` (and any batch delete): Safely cleaning up R2 objects via `deleteObject` ONLY when no remaining row in `dtr_storage` OR `signing_workspace_documents` references the same R2 key (shared-key delete safety!).

## Output
Write `handoff.md` in `c:\Users\Ace\Desktop\Project\DICT Sys\dict-monitoring\.agents\teamwork\explorer_m2_1\` with exact line numbers, helper signatures, edge cases, and verification steps, then notify `0ea75b70-8188-46ed-85a2-1ce856e6262d` via `send_message`.
