# Handoff Report — M1 Iteration 3 Empirical Challenge (`challenger_m1_it3_1`)

**Handoff Type:** Hard  
**Verdict:** `APPROVE`  
**Overall Risk Assessment:** `LOW`

---

## 1. Observation

### 1.1 Source Files Inspected (Read-Only; `tests/` and `.env` Untouched)
- `server/index.ts:27-61` (`getR2CspOrigins()` and `Content-Security-Policy` middleware across `img-src`, `font-src`, `connect-src`, `frame-src`, `object-src`, `child-src`).
- `api/index.ts:25-59` (`getR2CspOrigins()` and `Content-Security-Policy` middleware across the same 6 directives).
- `server/services/r2Storage.ts:40-149, 647-692, 826-852` (`validateContentType` using `ASCII_CONTROL_CHAR_REGEX`, `createPresignedDownloadUrl` stripping `/[\x00-\x1f\x7f"\\/]/g`, and `getPublicAssetUrl` rejecting `?` and `#`).
- `server/routes/r2Storage.ts:1-162` (`/api/storage/status`, `presign-upload`, `presign-download`, `object`).
- `server/db.ts:11-26`, `scripts/upload-assets-to-r2.ts:118-159`, `server/schema.ts:328-338`.

### 1.2 Empirical Harness Execution (Ephemeral HTTP S3 Server + Temp `file:` SQLite DB in `%TEMP%`)
Executed `node ./node_modules/tsx/dist/cli.mjs "$env:TEMP\r2_challenger_m1_it3\run_challenge.mts"` with isolated `cwd` in `%TEMP%` (no `.env` loaded) and `TURSO_DATABASE_URL=file:*.db` (`Local SQLite / libSQL Fallback`, `connected: true`):
- **19/19 scoped assertions PASSED**:
  1. `CSP api/index.ts`: health uses local SQLite (`"Local SQLite / libSQL Fallback"`).
  2. `CSP api/index.ts`: distinct `R2_PUBLIC_URL=http://127.0.0.1:9000/pub` + `R2_ENDPOINT=http://127.0.0.1:9001` -> all 6 directives (`img-src`, `font-src`, `connect-src`, `frame-src`, `object-src`, `child-src`) include `https://*.r2.dev`, `https://*.r2.cloudflarestorage.com`, `http://127.0.0.1:9000`, `http://127.0.0.1:9001` (with `/pub` stripped to origin).
  3. `CSP api/index.ts`: equal origins (`http://127.0.0.1:9000/pub` and `http://127.0.0.1:9000/other-path`) -> `http://127.0.0.1:9000` appears **exact count `1`** in all 6 directives.
  4. `CSP api/index.ts`: invalid URLs (`not a valid url`, `javascript:alert(1)`, `ftp://files.example.com`, `file:///etc/passwd`) -> ignored; defaults preserved.
  5. `CSP server/index.ts` (real spawned process): distinct origins across all 6 directives -> PASS.
  6. `CSP server/index.ts` (real spawned process): equal origins deduplicated (count `1` in all 6 directives) -> PASS.
  7. `CSP server/index.ts` (real spawned process): invalid URLs (`:::bad-url:::`, `ftp://invalid.example.com`) ignored -> PASS.
  8. `validateContentType`: rejects `'application/pdf; name="bad\x07.pdf"'` and `\x00`, `\x1b`, `\x7f`, `\r`, `\n` with `R2StorageError` (`statusCode: 400`); allows `application/pdf; charset=utf-8`.
  9. `getPublicAssetUrl`: returns `null` for `?` (`logo.png?v=1`, `assets/logo.png?foo=bar`, `?`), `#` (`logo.png#frag`, `assets/logo.png#top`, `#`), traversal, control chars, and private prefixes (`p12/`, `dtr-pdfs/`, `signing-workspace/`, `signatures/`); resolves valid `assets/` URLs.
  10. Unconfigured R2 (`R2_*` unset, isolated `%TEMP%` cwd): `GET /api/storage/status` returns `200` (`configured: false`, 5 `missingVars`); `POST /presign-upload`, `POST /presign-download`, `GET /presign-download`, `GET /object`, `DELETE /object` all return `503`.
  11. Configured R2: `GET /api/storage/status` returns `200` (`configured: true`, `bucket: "test-bucket"`).
  12. `POST /api/storage/presign-upload` validation: returns `400` for `'application/pdf; name="bad\x07.pdf"'`, blocked MIME (`text/html`, `application/javascript`, `application/xml`), SVG (`image/svg+xml` in `assets`, `dtr-pdfs`, `signatures`), folder/MIME mismatches, path traversal, invalid `sizeBytes`, and unknown folder.
  13. `POST /api/storage/presign-upload` `assets` vs private folders: `assets` returns `publicUrl`; `dtr-pdfs` returns `publicUrl: null`.
  14. Full S3 roundtrip: `POST /presign-upload` -> HTTP `PUT` (`200`) -> `GET /api/storage/object` (`200`, exact byte length & MIME) -> `POST /presign-download` with `'bad\x07\x00"quote\r\n\\slash/report.pdf'` -> sanitized `response-content-disposition='attachment; filename="bad___quote___slash_report.pdf"'` -> HTTP `GET` over Node `http` (`200`, no `ERR_INVALID_CHAR`, exact byte-for-byte payload) -> `GET /presign-download` HTTP `GET` (`200`, exact bytes) -> `DELETE /api/storage/object` (`200`, `deleted: true`) -> `GET /api/storage/object` (`404`, `exists: false`) -> stale presigned `GET` (`404`).
  15. `GET /api/storage/object` returns `404` for nonexistent key.
  16. `p12/` returns `403` across `POST /presign-download`, `GET /presign-download`, `GET /object`, and `DELETE /object`.
  17. Traversal/malformed keys (`../`, `%2e%2e`, `?`, `#`, `\`, `//`, leading `/`, unknown folder) return `400`.
  18. `api/index.ts` route parity (`/api/storage/status` `200`, `p12/` `403`).
- **1/1 Adversarial Bonus Probe Reproduced Non-Blocking Robustness Gap**:
  - Calling `createPresignedDownloadUrl` with `downloadFilename: "DTR_résumé_–_📄.pdf"` (contains UTF-16 code units `> 0xFF`: `–` U+2013, `📄` U+1F4C4) produced `attachment; filename="DTR_résumé_–_📄.pdf"`. When the ephemeral Node `http` S3 server echoed that value via `res.setHeader("Content-Disposition", disposition)`, Node threw `TypeError [ERR_INVALID_CHAR]: Invalid character in header content ["Content-Disposition"]` (HTTP `500`).

### 1.3 Project Build, Typecheck & Asset Sync Dry-Run (Independently Executed)
- `npm run lint` (`tsc --noEmit`): **Exit `0`**.
- `.\node_modules\.bin\tsc --noEmit --target ES2022 --module NodeNext --moduleResolution NodeNext --skipLibCheck --esModuleInterop server/services/r2Storage.ts server/routes/r2Storage.ts scripts/upload-assets-to-r2.ts`: **Exit `0`**.
- `node ./node_modules/tsx/dist/cli.mjs scripts/upload-assets-to-r2.ts --dry-run`: **Exit `0`**, `totalFiles=11, uploaded=0, skipped=0, failed=0, totalBytes=5738751`.
- `npm run build` (`vite build`): **Exit `0`**, `2982 modules transformed`, built in `34.23s`.
- Cleanup verified: all `%TEMP%\r2_challenger_*` and `%TEMP%\r2_chal_*` directories removed (`Count = 0`).

---

## 2. Logic Chain

1. **CSP Directives & Origin Parsing**: Because `server/index.ts:27-45` and `api/index.ts:25-43` construct a `Set<string>` from the hardcoded R2 wildcards plus `new URL(trimmed).origin` (filtered to `http:`/`https:` and non-`"null"`) and inject `${r2CspOrigins}` into all 6 target directives per request, distinct URLs, duplicate origins, and malformed/non-HTTP URLs all behave identically and safely across both entry points (Observations 1.1, 1.2 items 1–7).
2. **Sanitization & Validation**: Because `validateContentType` checks `ASCII_CONTROL_CHAR_REGEX` before `CONTENT_TYPE_REGEX`, `createPresignedDownloadUrl` replaces `/[\x00-\x1f\x7f"\\/]/g` with `_`, and `getPublicAssetUrl` rejects `?` and `#`, all scoped injection vectors (`\x07`, `\x00`, `\r`, `\n`, `"`, `\`, `/`, `?`, `#`) are neutralized and Node `http` serves sanitized `Content-Disposition` headers cleanly (Observations 1.1, 1.2 items 8–9, 14).
3. **Full S3 Roundtrip & Access Controls**: Live Express routes + AWS SDK v3 S3 presigning/commands execute end-to-end against an HTTP S3 endpoint with strict `400`/`403`/`404`/`503` enforcement and byte-for-byte integrity (Observations 1.2 items 10–18).
4. **Low-Severity Adversarial Caveat**: `createPresignedDownloadUrl` (`server/services/r2Storage.ts:666`) strips ASCII control characters (`0x00-0x1F`, `0x7F`) but leaves non-Latin1 Unicode characters (`> 0xFF`, e.g., `–` U+2013 or emoji) inside `filename="..."`. While this does not violate any M1 Iteration 3 acceptance criterion, an HTTP/1.1 server using Node `http` `setHeader` to echo `ResponseContentDisposition` verbatim will throw `ERR_INVALID_CHAR`. Future hardening (e.g., ASCII-safe `filename="..."` fallback + RFC 6266 `filename*=UTF-8''${encodeURIComponent(safeName)}`) is recommended but non-blocking.

---

## 3. Caveats

- **Integrity mode (`demo`)**: Did not read any files under `tests/` (`tests/r2/**` or existing tests), and did not read or expose `.env`.
- **External services**: Tests ran against an ephemeral local HTTP S3 server and isolated `%TEMP%` `file:` SQLite databases; live Cloudflare R2 and remote Turso Cloud were not contacted.
- **Low-severity robustness note**: Non-Latin1 (`> 0xFF`) `downloadFilename` values cause `ERR_INVALID_CHAR` if echoed verbatim by a Node `http` server (see Logic Chain #4).

---

## 4. Conclusion

**Verdict: `APPROVE`**. All Milestone M1 Iteration 3 remediations (live CSP headers across all 6 directives in `server/index.ts` and `api/index.ts`, R2 content-type/key/disposition/public-URL sanitization and validation in `server/services/r2Storage.ts`, and full S3 presign/upload/download/delete/404/`p12/`-403/unconfigured-503 roundtrip behavior) passed empirical verification with zero build, lint, or type-check errors.

---

## 5. Verification Method

1. Re-run repository static/build/dry-run checks:
   - `npm run lint` (expect exit `0`)
   - `.\node_modules\.bin\tsc --noEmit --target ES2022 --module NodeNext --moduleResolution NodeNext --skipLibCheck --esModuleInterop server/services/r2Storage.ts server/routes/r2Storage.ts scripts/upload-assets-to-r2.ts` (expect exit `0`)
   - `npm run build` (expect exit `0`)
   - `node ./node_modules/tsx/dist/cli.mjs scripts/upload-assets-to-r2.ts --dry-run` (expect exit `0`, `totalFiles=11, failed=0`)
2. Inspect `server/index.ts:27-61`, `api/index.ts:25-59`, `server/services/r2Storage.ts:107-149,647-692,826-852`, and `server/routes/r2Storage.ts:30-161`.
3. **Invalidation conditions**:
   - Any non-zero exit code on the commands above.
   - Any of the 6 CSP directives missing R2 origins or failing deduplication/invalid-URL filtering.
   - Any scoped control char (`\x07`, `\x00`, `\r`, `\n`), `?`/`#`, `p12/` `403`, unconfigured `503`, or S3 roundtrip assertion failing.
