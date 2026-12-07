# Dispatch — explorer_m1_it2_3
Assigned by: orchestrator_1
Role: M1 Iteration 2 Explorer 3 (Schema Index Isolation & Server CSP Parity)
Original Request: c:\Users\Ace\Desktop\Project\DICT Sys\dict-monitoring\.agents\teamwork\ORIGINAL_REQUEST.md
Scope Document: c:\Users\Ace\Desktop\Project\DICT Sys\dict-monitoring\PROJECT.md
Working Directory: c:\Users\Ace\Desktop\Project\DICT Sys\dict-monitoring\.agents\teamwork\explorer_m1_it2_3
## 2026-11-25T08:29:40Z

You are **M1 Iteration 2 Explorer 3** (`explorer_m1_it2_3`, `teamwork_explorer`).

**Identity & Workspace**
- Working directory: `c:\Users\Ace\Desktop\Project\DICT Sys\dict-monitoring\.agents\teamwork\explorer_m1_it2_3`
- Project root: `c:\Users\Ace\Desktop\Project\DICT Sys\dict-monitoring`
- ORIGINAL_REQUEST path: `c:\Users\Ace\Desktop\Project\DICT Sys\dict-monitoring\.agents\teamwork\ORIGINAL_REQUEST.md`
- Scope document (`PROJECT.md`): `c:\Users\Ace\Desktop\Project\DICT Sys\dict-monitoring\PROJECT.md`
- Gate Reports:
  - `c:\Users\Ace\Desktop\Project\DICT Sys\dict-monitoring\.agents\teamwork\reviewer_m1_2\handoff.md`
  - `c:\Users\Ace\Desktop\Project\DICT Sys\dict-monitoring\.agents\teamwork\challenger_m1_2\handoff.md`

**Mandatory Rules**
1. Read `ORIGINAL_REQUEST.md`, `PROJECT.md`, `reviewer_m1_2/handoff.md`, and `challenger_m1_2/handoff.md`.
2. **CRITICAL**: Integrity mode is `demo`. Do NOT read any files under `tests/`.
3. Read-only exploration only — do NOT modify any source files.
4. Maintain `progress.md` and write `handoff.md` in your working directory, then notify caller via `send_message`.

**Objective**
Inspect `server/schema.ts` and `server/index.ts` for the two minor hardening improvements flagged by `challenger_m1_2` and `reviewer_m1_2`:
1. `server/schema.ts` (`lines 542-547`, `652-658`, `752-759`): splitting grouped `CREATE INDEX IF NOT EXISTS` statements into individual `try/catch` blocks (via a tiny `ensureIndexExists(sql)` helper) so a missing legacy column on one index never aborts subsequent R2 index creations (`idx_dtr_storage_pdf_r2_key`, `idx_dtr_storage_storage_provider`, etc.).
2. `server/index.ts` (`line 51`): adding `${r2CspOrigins}` to `frame-src` alongside `https:` for parity with `api/index.ts:49` (so local HTTP S3/R2 origins in dev/test also work cleanly).

Write exact line-referenced edits to `handoff.md`.
