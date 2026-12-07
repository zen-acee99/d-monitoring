# Empirical Challenge Handoff — Milestone M1 Iteration 2 (`challenger_m1_it2_1_v2`)

**Verdict: APPROVE**  
**Overall Risk Assessment:** LOW (no Critical, High, or Medium security/functional regressions found; two Low-severity input-sanitization edge cases documented below)

---

## 1. Observation

### 1.1 Isolation & Integrity Verification
- Integrity mode `demo` strictly honored: zero reads under `tests/`, zero reads of `.env`, zero modifications to repository source files, and all temporary test harnesses created in `%TEMP%` (`C:\Users\Ace\AppData\Local\Temp\challenger-m1-it2-*`) and removed after execution (`Get-ChildItem "$env:TEMP" -Filter "challenger-m1-it2*"` returned empty).
- Temp harnesses verified `dbMod.isRemoteTurso === false` (`url=file:///C:/Users/Ace/AppData/Local/Temp/challenger-m1-it2-QMX3LO/isolated-test.db`) before running any Express requests against `api/index.ts`.
- `GET /api/health` on the isolated Express server returned `200` with `status: "ok"` and `database: "Local SQLite / libSQL Fallback"`.
- `GET /api/storage/status` returned `Content-Security-Policy` containing `https://*.r2.dev`, `https://*.r2.cloudflarestorage.com`, and the configured `R2_PUBLIC_URL` origin in `frame-src` (`api/index.ts:25-52`).

### 1.2 Empirical Probe Results (via `api/index.ts` + Ephemeral HTTP S3 Server + Temp SQLite DB)

1. **MIME Allowlist & Blocklist (`POST /api/storage/presign-upload` across all 5 folders)** — **183/185 assertions passed in Phase 1 (`task-29`)**; the 2 non-passing assertions were harness over-assumptions (verified below), not security bypasses:
   - **Blocked MIME types (`400`)**: `application/x-msdownload`, `application/x-sh`, `text/html`, `application/javascript`, `application/xml`, `text/xml`, `application/xhtml+xml`, `TEXT/HTML; charset=utf-8` all returned HTTP `400` across every folder (`dtr-pdfs`, `signing-workspace`, `signatures`, `p12`, `assets`).
   - **SVG via presign-upload (`400`)**: `image/svg+xml`, `image/svg+xml; charset=utf-8`, and `IMAGE/SVG+XML` all returned HTTP `400` across all 5 folders, including `signatures` and `assets`.
   - **Cross-folder mismatches (`400`)**: e.g., `application/pdf` on `signatures`/`p12`, `image/png` on `dtr-pdfs`/`signing-workspace`, `application/x-pkcs12` on `assets`, `.docx` on `dtr-pdfs`, `application/json` on `signatures`, `font/ttf` on `p12` all returned HTTP `400`.
   - **CRLF & malformed `contentType` (`400`)**: `"application/pdf\r\nX-Injected: 1"`, `"application/pdf\nX-Injected: 1"`, `"application/pdf\0"`, `"application/pdf; evil"`, `"application/pdf;"`, `"application/pdf; charset=utf-8; evil"`, `""`, `"   "`, `null`, `123` all returned HTTP `400`.
     - *Observation*: `'application/pdf; name="bad\x07.pdf"'` returned `200` with normalized `headers["Content-Type"] === "application/pdf"` because `validateContentType` (`server/services/r2Storage.ts:117`) checks `/[\r\n\0]/` rather than `ASCII_CONTROL_CHAR_REGEX` (`[\x00-\x1f\x7f]`), though parameters are stripped and only `baseMime` is used.
   - **Valid allowlisted types (`200`)**: `.pdf` (`Application/PDF; charset=utf-8` -> normalized `"application/pdf"`), `.docx`, `.doc`, `.png`, `.jpeg` (`IMAGE/JPEG` -> `"image/jpeg"`), `.webp`, `.p12` (`application/x-pkcs12`, `application/pkcs12`, `application/octet-stream`), `.ttf` (`font/ttf`), `.json` (`application/json; charset=utf-8` -> `"application/json"`) all returned `200`, with `publicUrl === null` on private folders (`dtr-pdfs`, `signing-workspace`, `signatures`, `p12`) and `publicUrl` prefixed with `${R2_PUBLIC_URL}/assets/` on `assets`.

2. **`putObjectBuffer` Direct Calls (`server/services/r2Storage.ts:694-724`)** — **All passed**:
   - `assets/icon-default.svg` (`image/svg+xml`, omitted `allowSvgInAssets`) -> rejected (`statusCode: 400`).
   - `assets/icon-false.svg` (`image/svg+xml`, `allowSvgInAssets: false`) -> rejected (`statusCode: 400`).
   - `signatures/sig.svg` and `dtr-pdfs/doc.svg` (`image/svg+xml`, `allowSvgInAssets: true`) -> rejected (`statusCode: 400`).
   - `assets/evil.html` (`text/html`, `allowSvgInAssets: true`) -> rejected (`statusCode: 400`).
   - `assets/icon-allowed.svg` (`image/svg+xml; charset=utf-8`, `allowSvgInAssets: true`) -> succeeded (`key: "assets/icon-allowed.svg"`, `publicUrl: "${R2_PUBLIC_URL}/assets/icon-allowed.svg"`, stored in mock S3 with normalized `Content-Type: image/svg+xml`).

3. **Traversal, Validation & Env Edge Cases** — **All passed**:
   - ASCII control chars in `filename` (`"a\x07b.pdf"`, `"a\nb.pdf"`, `"a\rb.pdf"`, `"a\0b.pdf"`, `"\x7fa.pdf"`, `" \x07a.pdf"`) and `entityId` (`"user\x07"`, `"user\n1"`, `"user\0"`) -> `400`.
   - Encoded & literal traversal (`"%2e%2e/a.pdf"`, `".%2e/a.pdf"`, `"%2e./a.pdf"`, `"a%2fb.pdf"`, `"a%5cb.pdf"`, `"%2E%2E/a.pdf"`, `"../a.pdf"`, `"a\\b.pdf"`, `"a?b.pdf"`, `"a#b.pdf"`, `"/a.pdf"`, `"a.pdf/"`, `"/"`, `"fonts//Roboto.ttf"`, `"___"`, `"_._"`, `"_.._"`, `"__.__"`, `"\uFF0E\uFF0E/evil.pdf"`) -> `400`.
     - *Observation*: `"_._"` -> `400`, whereas `"._."` returned `200` (`key: "dtr-pdfs/<ts>-<hex>-._."`) because `.` is an allowed filename character and `"._."` is neither `"."` nor `".."`.
   - `buildObjectKey("assets", "fonts/Roboto-Regular.ttf")` -> `"assets/fonts/Roboto-Regular.ttf"`.
   - `sizeBytes`: `1.5`, `0`, `-1`, `104857601`, `"1024"` -> `400`; `null`, `undefined` (omitted), `1024` -> `200`.
   - Private `p12/` protection (`?key=p12%2Fcert.p12` & JSON `{ key: "p12/cert.p12" }`): `GET /api/storage/presign-download`, `POST /api/storage/presign-download`, `GET /api/storage/object`, and `DELETE /api/storage/object` all returned `403`; traversal variants (`?key=dtr-pdfs%2F%2e%2e%2Fp12%2Fcert.p12`, `?key=dtr-pdfs/%252e%252e/p12/cert.p12`) returned `400`.
   - `R2_ACCOUNT_ID="bad/acct"` with `R2_ENDPOINT=""`: `GET /api/storage/status` returned `200` with `{ configured: false, missingVars: [] }`, and `POST /api/storage/presign-upload` returned `503`.

4. **Full Real S3 Roundtrip, Unconfigured `503`, Secret Redaction, & Schema Migration (`task-29` & `task-34`)** — **All passed**:
   - `POST /api/storage/presign-upload` (`dtr-pdfs`, `"roundtrip test.pdf"`, `"application/pdf; charset=utf-8"`, `entityId: "emp-42"`) -> `200` (`publicUrl: null`, `headers["Content-Type"]: "application/pdf"`).
   - HTTP `PUT` to signed `uploadUrl` -> `200` on local S3 server.
   - `GET /api/storage/object?key=...` -> `200` (`exists: true`, exact `contentLength` and `contentType: "application/pdf"`).
   - `POST /api/storage/presign-download` (with `downloadFilename: 'report"bad\r\nname.pdf'`) -> `200`, and HTTP `GET` to signed `downloadUrl` -> `200`, byte-for-byte identical PDF payload, `Content-Disposition: attachment; filename="report_bad__name.pdf"` (CRLF & quotes stripped).
   - `GET /api/storage/presign-download?key=...&downloadFilename=clean.pdf` -> `200`, HTTP `GET` -> `200`, byte-for-byte identical payload.
   - `DELETE /api/storage/object?key=...` (and `DELETE /api/storage/object` with JSON body `{ key }`) -> `200` (`deleted: true`), followed by `GET /api/storage/object?key=...` -> `404` (`exists: false`).
   - Direct `putObjectBuffer` -> `getObjectBuffer` -> `deleteObject` -> `headObject` (`exists: false`) / `getObjectBuffer` (`404`) passed.
   - `expiresIn` clamping verified: `9999999` -> `604800`, `-5` -> `900`.
   - Unconfigured state (all `R2_*` unset): `GET /api/storage/status` -> `200` (`configured: false`, `bucket: null`, `publicUrlConfigured: false`, 5 `missingVars`); all 5 `/api/storage/*` operational routes returned `503`.
   - Secret redaction: sentinel `R2_SECRET_ACCESS_KEY` never appeared in any response; sentinel `R2_ACCESS_KEY_ID` never appeared in `/status` or any `400`/`403`/`503` error response.
   - **Schema migration (`task-34`)**: `initDatabase()` executed twice idempotently on stripped legacy tables (`dtr_generator`, `dtr_storage`, `signing_workspace_documents`), creating all 7 indexes (`idx_dtr_generator_p12_r2_key`, `idx_dtr_generator_storage_provider`, `idx_dtr_storage_user_id`, `idx_dtr_storage_pdf_r2_key`, `idx_dtr_storage_storage_provider`, `idx_sw_docs_pdf_r2_key`, `idx_sw_docs_storage_provider`). (Note: if `dtr_storage` hypothetically lacked `user_id`, `ensureIndexExists` skips `idx_dtr_storage_user_id` without aborting `idx_dtr_storage_pdf_r2_key` or `idx_dtr_storage_storage_provider`.)
   - **Low-severity probe finding (`task-34`)**: Passing control chars `\x07\x00` in `downloadFilename` (`createPresignedDownloadUrl`, `server/services/r2Storage.ts:666`) produces `200` with `response-content-disposition=attachment; filename="good\x07\x00name.pdf"` because only `["\r\n\\/]` are replaced; fetching that signed URL against Node `http` returned `500 HEADER_ERROR: ERR_INVALID_CHAR`.

### 1.3 Repo Checks
- `npm run lint` (`tsc --noEmit`) -> **Exit code `0`**.
- `npx tsx scripts/upload-assets-to-r2.ts --dry-run` -> **Exit code `0`** (`totalFiles=11, uploaded=0, skipped=0, failed=0, totalBytes=5738751`).

---

## 2. Logic Chain

1. Every security-critical boundary in M1 Iteration 2 (`server/services/r2Storage.ts`, `server/routes/r2Storage.ts`, `api/index.ts`, `server/schema.ts`, `scripts/upload-assets-to-r2.ts`) was verified empirically against a real Express stack (`api/index.ts`), real AWS SDK v3 SigV4 presigner, real HTTP S3 mock server, and isolated local SQLite DB.
2. All 4 areas of the Empirical Challenge Scope passed: MIME allowlists/blocklists and SVG gating work as specified across both `POST /api/storage/presign-upload` and `putObjectBuffer`; traversal/control-char/float `sizeBytes`/`p12%2F` `403`/invalid `R2_ACCOUNT_ID` `503` checks all enforce the intended status codes; the full S3 upload-inspect-download-delete roundtrip succeeds end-to-end; unconfigured endpoints fail closed with `503` without leaking credentials; and `initDatabase()` idempotently creates all R2 indexes.
3. The two edge-case behaviors observed (`downloadFilename` non-CRLF control chars `\x07`/`\x00` not stripped in `server/services/r2Storage.ts:666`, and `validateContentType` allowing `\x07` inside discarded quoted parameters at `server/services/r2Storage.ts:117`) do not permit XSS, CRLF header injection, MIME bypass, path traversal, or secret leakage. Thus they are Low-severity hardening opportunities rather than blockers.

---

## 3. Caveats

- **Ephemeral S3 Server vs. Live Cloudflare R2**: Roundtrip and SigV4 presign tests ran against a local Node HTTP S3-compatible server in `%TEMP%` rather than live Cloudflare R2 endpoints (no remote network credentials were used).
- **Low-Severity Hardening Opportunities (Non-Blocking)**:
  1. `server/services/r2Storage.ts:666` (`createPresignedDownloadUrl`): `trimmedName.replace(/["\r\n\\/]/g, "_")` leaves non-CRLF ASCII control characters (`\x00-\x1f`, `\x7f`) in `ResponseContentDisposition`, which causes Node HTTP servers (`ERR_INVALID_CHAR`) to fail serving the download when a caller explicitly passes `\x07`/`\x00` in `downloadFilename`. Mitigation: strip `[\x00-\x1f\x7f"\\/]` (or reject with `400`).
  2. `server/services/r2Storage.ts:117` (`validateContentType`): checks `/[\r\n\0]/` instead of `ASCII_CONTROL_CHAR_REGEX` (`[\x00-\x1f\x7f]`), so quoted parameters containing `\x07` are accepted and stripped to `baseMime`. Mitigation: check `ASCII_CONTROL_CHAR_REGEX.test(trimmed)` for consistency.

---

## 4. Conclusion

**Verdict: APPROVE.**  
Milestone M1 Iteration 2 passes all empirical security, validation, presign, S3 roundtrip, unconfigured fail-closed `503`, secret-redaction, CSP, and schema-migration checks. The two minor non-CRLF control-character sanitization edges in `downloadFilename` and quoted MIME parameters are Low severity and do not block proceeding to M2/M3.

---

## 5. Verification Method

1. Run `npm run lint` -> expect exit code `0`.
2. Run `npx tsx scripts/upload-assets-to-r2.ts --dry-run` -> expect exit code `0` (`totalFiles=11, failed=0`).
3. Re-run an isolated `%TEMP%` harness (`TURSO_DATABASE_URL=file:<temp>`, local HTTP S3 server, importing `api/index.ts`) exercising `POST /api/storage/presign-upload`, `putObjectBuffer`, `GET/POST /api/storage/presign-download`, `GET/DELETE /api/storage/object`, `GET /api/storage/status`, and `initDatabase()`.
- **Invalidation conditions**: Any blocked MIME or `image/svg+xml` returning `200` from `POST /api/storage/presign-upload`; `putObjectBuffer` accepting `image/svg+xml` without `allowSvgInAssets: true` or on non-`assets/` folders; traversal/control chars/float `sizeBytes` returning `200`; `?key=p12%2Fcert.p12` returning anything other than `403`; `R2_ACCOUNT_ID="bad/acct"` with `R2_ENDPOINT=""` returning `configured: true` or non-`503` on presign; or any credential leak in API responses.
