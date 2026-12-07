# Handoff Report — M1 Iteration 3 Empirical Challenge (`challenger_m1_it3_2`)

**Handoff Type:** Hard  
**Verdict:** **APPROVE**  
**Overall Risk Assessment:** LOW — All empirical stress tests on `scripts/upload-assets-to-r2.ts` and `server/schema.ts` passed with zero reproduced bugs, zero repository source modifications, and full cleanup of `%TEMP%` harnesses.

---

## 1. Observation

### 1.1 Source Code Inspected
- `scripts/upload-assets-to-r2.ts` (`lines 16-174`): Validates each asset via `validateObjectKey(key)` and `validateContentType("assets", contentType, { allowSvgInAssets: true })` inside `try/catch` (`lines 118-122`) prior to `if (dryRun)` (`line 124`), increments `failed` and logs `[FAILED]` on error (`lines 156-159`), and exits `1` when `failed > 0` (`lines 166-168`).
- `server/schema.ts` (`lines 304-338, 535-766`): `ensureColumnExists` checks `PRAGMA table_info` and adds missing columns; `ensureIndexExists` catches errors, checks `if (!msg.includes("no such column"))`, emits `console.warn("[schema] ensureIndexExists warning:", err?.message || err)`, and continues without aborting subsequent indexes.
- `server/services/r2Storage.ts` (`lines 86-149, 547-596, 694-807, 826-852`) and `server/db.ts` (`lines 1-27`).

### 1.2 Empirical Test Execution & Verbatim Results

1. **Repo `public/` Dry-Run**:
   - Command: `npx tsx scripts/upload-assets-to-r2.ts --dry-run`
   - Result: Exit `0`.
   - Verbatim summary: `[R2 Asset Sync] Summary: totalFiles=11, uploaded=0, skipped=0, failed=0, totalBytes=5738751`

2. **Isolated `%TEMP%` Asset Sync Dry-Run & Live HTTP S3 Challenges** (executed via ephemeral `%TEMP%\r2_challenge_asset_*` harness; cleaned up afterward with `CLEANED_UP_EXISTS=False`):
   - **`.html` asset (`bad.html` + `ok.png`)**: Exit `1`. `stdout`: `[R2 Asset Sync] Summary: totalFiles=2, uploaded=0, skipped=0, failed=1, totalBytes=4`. `stderr`: `[FAILED] assets/bad.html: Disallowed contentType "application/octet-stream" for folder "assets". ...`
   - **`#`-named asset (`bad#name.png` on disk)**: Exit `1`. `stdout`: `[R2 Asset Sync] Summary: totalFiles=1, uploaded=0, skipped=0, failed=1, totalBytes=0`. `stderr`: `[FAILED] assets/bad#name.png: Invalid key: path traversal or disallowed characters are not allowed.`
   - **`?`-named asset (`bad?name.png`)**: On Windows NTFS, `fs.writeFileSync` for `bad?name.png` fails at the OS layer (`ENOENT` because `?` is reserved on NTFS). Using a single-process `--import tsx/dist/loader.mjs` + `%TEMP%` `node:fs` preload (`syncBuiltinESMExports`) so `upload-assets-to-r2.ts` receives a POSIX `bad?name.png` entry from `readdirSync`, `--dry-run` exited `1` with `stderr`: `[FAILED] assets/bad?name.png: Invalid key: path traversal or disallowed characters are not allowed.` and `failed=1`.
   - **`.svg` asset (`logo.svg`)**: Exit `0`. `stdout`: `[DRY-RUN] assets/logo.svg | 46 B | image/svg+xml | Cache-Control: public, max-age=86400, stale-while-revalidate=604800 | URL: https://pub-test.r2.dev/assets/logo.svg` and `totalFiles=1, uploaded=0, skipped=0, failed=0, totalBytes=46`.
   - **Live Sync against Ephemeral Local HTTP S3 Server (11 copied `public/` files)**:
     - Initial live run: Exit `0`, `[R2 Asset Sync] Summary: totalFiles=11, uploaded=11, skipped=0, failed=0, totalBytes=5738751`. Verified `putCount === 11`, `store.size === 11`, byte-for-byte equality (`Buffer.compare === 0`) for all 11 objects, and `Cache-Control` (`immutable` for `.ttf`, `max-age=86400, stale-while-revalidate=604800` for PDF/PNG).
     - `--skip-existing` run: Exit `0`, `[R2 Asset Sync] Summary: totalFiles=11, uploaded=0, skipped=11, failed=0, totalBytes=5738751`. Verified `0` new `PUT` requests and `11` `HEAD` requests.
     - Size-mismatch re-upload (`--skip-existing` after mutating 1 stored object's length): Exit `0`, `[R2 Asset Sync] Summary: totalFiles=11, uploaded=1, skipped=10, failed=0, totalBytes=5738751`.

3. **Isolated `%TEMP%` Schema Idempotency & Warning Challenges** (executed against `TURSO_DATABASE_URL=file:<temp>/<mode>.db` with `isRemoteTurso === false` asserted before `initDatabase()`; cleaned up afterward with `CLEANED_UP_EXISTS=False`):
   - **`fresh` (`initDatabase()` x2)**: Exit `0`. `{"mode":"fresh","warningsTotal":0,"indexWarns":0,"dtrGenIdxCount":4,"dtrStorageIdxCount":5,"swIdxCount":6}`. All R2 columns and all 12 explicit indexes across `dtr_generator`, `dtr_storage`, and `signing_workspace_documents` present.
   - **`legacy` (pre-created stripped `dtr_generator`, `dtr_storage`, `signing_workspace_documents` missing older non-R2 indexed columns + missing R2 columns + 1 seeded row each, then `initDatabase()` x2)**: Exit `0`. `{"mode":"legacy","warningsTotal":0,"indexWarns":0,"dtrGenIdx":["sqlite_autoindex_dtr_generator_1","idx_dtr_generator_p12_r2_key","idx_dtr_generator_storage_provider"],"dtrStorageIdx":["sqlite_autoindex_dtr_storage_1","idx_dtr_storage_pdf_r2_key","idx_dtr_storage_storage_provider"],"swIdx":["sqlite_autoindex_signing_workspace_documents_1","idx_sw_docs_pdf_r2_key","idx_sw_docs_storage_provider"]}`. Legacy `dtr_storage` row retained with `storage_provider = "turso"`.
   - **`warn-natural` (pre-created colliding table `idx_dtr_storage_pdf_r2_key` to trigger real `@libsql/client` SQLite error)**: Exit `0`. `{"mode":"warn-natural","indexWarn":["[schema] ensureIndexExists warning:","SQLITE_ERROR: there is already a table named idx_dtr_storage_pdf_r2_key"]}`. Subsequent index `idx_dtr_storage_storage_provider` still created.
   - **`warn-busy` (`db.execute` wrapped to throw `SQLITE_BUSY: database is locked` on `idx_dtr_generator_p12_r2_key`)**: Exit `0`. `{"mode":"warn-busy","indexWarn":["[schema] ensureIndexExists warning:","SQLITE_BUSY: database is locked"]}`. Subsequent index `idx_dtr_generator_storage_provider` still created.

---

## 2. Logic Chain

1. Observation 1.2.1 and 1.2.2 confirm `scripts/upload-assets-to-r2.ts` runs `--dry-run` validation before branching on `if (dryRun)`, so disallowed MIME types (`.html` -> `application/octet-stream`) and invalid key characters (`#`, `?`) are caught per file, logged as `[FAILED]`, counted in `failed`, and cause process exit `1`, while `.svg` (`image/svg+xml`) succeeds via `allowSvgInAssets: true` with exit `0`.
2. Observation 1.2.2 further confirms live S3 upload and `--skip-existing` behave end-to-end as specified against an S3-compatible HTTP endpoint: all 11 `public/` files upload with exact byte integrity and expected `Cache-Control` headers, `--skip-existing` skips all 11 matching objects via `HEAD` without `PUT`, and a single `Content-Length` mismatch triggers selective re-upload (`uploaded=1, skipped=10`).
3. Observation 1.2.3 confirms `server/schema.ts` `initDatabase()` is idempotent across repeated invocations on both fresh and stripped legacy SQLite tables: `ensureColumnExists` adds all R2 columns non-destructively, `ensureIndexExists` remains silent when legacy tables lack older non-R2 columns (`"no such column"`), all R2 indexes are still created, and non-`"no such column"` errors (both a real SQLite namespace collision error and a simulated `SQLITE_BUSY` error) emit `console.warn("[schema] ensureIndexExists warning:", ...)` without aborting subsequent schema indexes.

---

## 3. Caveats

- **Integrity mode (`demo`)**: Did not read any files under `tests/`, and did not read `.env`.
- **Windows NTFS `?` constraint**: Because Windows NTFS rejects `?` in filenames on disk (`ENOENT`), the `?`-named file test used a `%TEMP%` `node:fs` preload (`syncBuiltinESMExports`) in addition to testing `#`-named files directly on NTFS.
- **External services**: Live upload was verified against an ephemeral local HTTP S3 server (`R2_ENDPOINT=http://127.0.0.1:<port>`) rather than Cloudflare R2 production, and schema initialization was verified against isolated `%TEMP%` `file:` SQLite DBs rather than remote Turso Cloud.

---

## 4. Conclusion

**Verdict: APPROVE.**  
Both Milestone M1 Iteration 3 deliverables (`scripts/upload-assets-to-r2.ts` validation/dry-run/live-sync and `server/schema.ts` idempotent R2 migrations + `ensureIndexExists` warning behavior) passed all empirical challenge checks with zero defects found.

---

## 5. Verification Method

1. Run repo dry-run from project root:
   - `npx tsx scripts/upload-assets-to-r2.ts --dry-run` -> expect exit `0` and `totalFiles=11, uploaded=0, skipped=0, failed=0, totalBytes=5738751`.
2. Inspect `scripts/upload-assets-to-r2.ts:118-168` and `server/schema.ts:328-338, 552-557, 657-666, 757-765`.
3. Invalidation conditions:
   - Any non-zero exit on `public/` `--dry-run`, or any `--dry-run` run exiting `0` when `.html` or `?`/`#` asset filenames exist under `public/`, or `.svg` failing `--dry-run`.
   - Live sync failing to upload 11/11 files or `--skip-existing` re-uploading unchanged objects.
   - `initDatabase()` emitting `ensureIndexExists warning` on stripped legacy tables missing non-R2 columns, failing to create all R2 columns/indexes idempotently, or staying silent on non-`"no such column"` index errors.
