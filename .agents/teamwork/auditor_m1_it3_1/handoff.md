# Forensic Audit Report & Handoff — Milestone M1 Iteration 3 (`auditor_m1_it3_1`)

**Handoff Type:** Hard  
**Work Product:** Milestone M1 Iteration 3 (`server/services/r2Storage.ts`, `server/routes/r2Storage.ts`, `server/index.ts`, `api/index.ts`, `scripts/upload-assets-to-r2.ts`, `server/schema.ts`, `src/vite-env.d.ts`, `.env.example`, `package.json`)  
**Profile:** General Project (`demo` mode verified directly from `.agents/teamwork/ORIGINAL_REQUEST.md`)  
**Verdict:** **CLEAN**

---

## Phase Results

- **1. No Fake/Stub/Facade Storage:** **PASS** — `server/services/r2Storage.ts` (`lines 2-9, 372-400, 598-824`) uses `@aws-sdk/client-s3` (`S3Client`, `PutObjectCommand`, `GetObjectCommand`, `HeadObjectCommand`, `DeleteObjectCommand`) and `@aws-sdk/s3-request-presigner` (`getSignedUrl`) with real MIME/key/control-char/path-traversal validation and `503` on missing/invalid config. `server/routes/r2Storage.ts` (`lines 14-161`) exposes `/status`, `/presign-upload`, `POST/GET /presign-download`, `GET /object`, and `DELETE /object`, mounted at `/api/storage` in `server/index.ts:284` and `api/index.ts:276`. Both `server/index.ts:27-61` and `api/index.ts:25-59` implement `getR2CspOrigins()` and inject `${r2CspOrigins}` into all 6 CSP directives (`img-src`, `font-src`, `connect-src`, `frame-src`, `object-src`, `child-src`).
- **2. No Hardcoded Credentials / Bypass:** **PASS** — `grep_search` across `server/`, `src/`, `scripts/`, and `api/` found zero hardcoded R2 credentials, account IDs, bucket names, or `r2.dev`/`pub-` asset URLs (only CSP wildcard origins `https://*.r2.dev` and `https://*.r2.cloudflarestorage.com` in `server/index.ts:29-30` and `api/index.ts:27-28`, and dynamic template ``https://${accountId}.r2.cloudflarestorage.com`` in `server/services/r2Storage.ts:296,345,355`). Missing or invalid R2 configuration fails with HTTP `503`.
- **3. No Secret Leakage:** **PASS** — `dist/assets/*.js` contains zero occurrences of `@aws-sdk`, `s3-request-presigner`, `R2_SECRET_ACCESS_KEY`, `R2_ACCESS_KEY_ID`, `R2_ACCOUNT_ID`, `r2.cloudflarestorage.com`, `r2.dev`, or `pub-`. `/api/storage/status`, presigned responses, and error payloads leak zero credentials or `@aws-sdk` strings. `p12/` returns `403` on `POST /api/storage/presign-download`, `GET /api/storage/presign-download`, `GET /api/storage/object`, and `DELETE /api/storage/object`; `getPublicAssetUrl("p12/...")` returns `null`; `publicUrl` is `null` for all private folders (`dtr-pdfs`, `signing-workspace`, `signatures`, `p12`) and populated only for `assets`.
- **4. Authentic Verification Claims:** **PASS** — Independently executed `npm run lint` (exit `0`), targeted NodeNext `tsc --noEmit` (exit `0`), `npm run build` (exit `0`), `npx tsx scripts/upload-assets-to-r2.ts --dry-run` (exit `0`, `totalFiles=11, uploaded=0, skipped=0, failed=0, totalBytes=5738751`), and an isolated `%TEMP%` smoke test (`FORENSIC_SMOKE_TEST_PASSED`, `TEMP_CLEANUP_EXISTS=False`).
- **5. Write Ownership & No Pre-Populated Artifacts:** **PASS** — Zero `*result*`, `*output*`, `*attestation*`, or `*.log` files exist outside `node_modules`/`.agents`. M2 files (`server/routes/dtrStorage.ts`, `server/routes/signingWorkspace.ts`, `server/routes/dtrGenerator.ts`, `server/services/pnpkiSigningService.ts`, last modified 2026-11-11 to 2026-11-18 UTC) and M3 files (`src/**` excluding `src/vite-env.d.ts`, no modifications since before 2026-11-25 UTC) contain zero R2 edits or references.

---

## 1. Observation

### 1.1 Source Code & Ownership Observations
- `.agents/teamwork/ORIGINAL_REQUEST.md` (`line 8`) specifies `Integrity mode: demo` and prohibits reading test source code before implementing.
- `server/services/r2Storage.ts`:
  - `validateContentType` (`lines 107-149`) uses `ASCII_CONTROL_CHAR_REGEX` (`line 43`, `/[\x00-\x1f\x7f]/`) and `CONTENT_TYPE_REGEX` (`line 40-41`), blocks active/script MIME types (`lines 46-71, 123-128`), and gates `image/svg+xml` behind `folder === "assets" && options.allowSvgInAssets === true` (`lines 130-138`).
  - `createPresignedUploadUrl` (`lines 598-645`) signs a real `PutObjectCommand` via `getSignedUrl` and sets `publicUrl = folder === "assets" ? `${config.publicUrl}/${key}` : null` (`line 633`).
  - `createPresignedDownloadUrl` (`lines 647-692`) blocks `p12/` keys with HTTP `403` (`lines 652-657`) and sanitizes `downloadFilename` with `/[\x00-\x1f\x7f"\\/]/g` (`line 666`).
  - `getPublicAssetUrl` (`lines 826-852`) rejects control chars, `..`, `\`, `?`, `#` (`lines 828-839`), and all `R2_PRIVATE_FOLDERS` (`lines 841-845`).
- `server/index.ts` (`lines 27-61`) and `api/index.ts` (`lines 25-59`):
  - `getR2CspOrigins()` builds a `Set<string>` seeded with `https://*.r2.dev` and `https://*.r2.cloudflarestorage.com`, adding parsed `origin` values from `R2_PUBLIC_URL` and `R2_ENDPOINT` for `http:`/`https:` URLs with `origin !== "null"`.
  - Both emit `${r2CspOrigins}` in `img-src`, `font-src`, `connect-src`, `frame-src`, `object-src`, and `child-src`.
- `scripts/upload-assets-to-r2.ts` (`lines 118-160`): calls `validateObjectKey(key)` and `validateContentType("assets", contentType, { allowSvgInAssets: true })` prior to `if (dryRun)`.
- `server/schema.ts` (`lines 328-338`): `ensureIndexExists` logs `console.warn("[schema] ensureIndexExists warning:", ...)` when `!msg.includes("no such column")`.
- Write ownership & timestamps:
  - `src/` files modified on/after 2026-11-25: only `src/vite-env.d.ts` (`11/25/2026 8:04:50 AM UTC`).
  - `server/`, `api/`, `scripts/` files modified on/after 2026-11-25: `server/index.ts`, `server/schema.ts`, `server/routes/r2Storage.ts`, `server/services/r2Storage.ts`, `api/index.ts`, `scripts/upload-assets-to-r2.ts`.
  - M2 files (`dtrStorage.ts`, `signingWorkspace.ts`, `dtrGenerator.ts`, `pnpkiSigningService.ts`) have `LastWriteTimeUtc` between `11/11/2026` and `11/18/2026` and zero `r2Storage`/`r2Client`/`R2_` matches.

### 1.2 Raw Tool Outputs (Evidence)

1. **`npm run lint`** (`task-46`):
   ```
   Command exited with code 0.
   > react-example@0.0.0 lint
   > node --max-old-space-size=4096 ./node_modules/typescript/bin/tsc --noEmit
   ```

2. **Targeted NodeNext `tsc --noEmit`** (`task-47`):
   ```
   Command: .\node_modules\.bin\tsc --noEmit --target ES2022 --module NodeNext --moduleResolution NodeNext --skipLibCheck --esModuleInterop server/services/r2Storage.ts server/routes/r2Storage.ts scripts/upload-assets-to-r2.ts
   Command exited with code 0.
   No output from the command.
   ```

3. **`npm run build`** (`task-53`):
   ```
   Command exited with code 0.
   ✓ 2982 modules transformed.
   dist/index.html                        0.75 kB │ gzip:     0.39 kB
   dist/assets/index-BNeZ9DbU.css       229.20 kB │ gzip:    33.95 kB
   dist/assets/purify.es-CAi2OJFm.js     30.47 kB │ gzip:    11.73 kB
   dist/assets/index.es-Cw71Lr4Q.js     159.72 kB │ gzip:    53.54 kB
   dist/assets/index-Dc6nUU8V.js      5,627.27 kB │ gzip: 1,688.64 kB
   ✓ built in 54.19s
   ```

4. **`npx tsx scripts/upload-assets-to-r2.ts --dry-run`**:
   ```
   Command exited with code 0.
   [R2 Asset Sync] Running in --dry-run mode (no uploads will be performed).
   ... (11 files listed under assets/) ...
   [R2 Asset Sync] Summary: totalFiles=11, uploaded=0, skipped=0, failed=0, totalBytes=5738751
   ```

5. **Bundle & Source Leakage Scans**:
   - `Select-String -Path "dist\assets\*.js" -Pattern "@aws-sdk|R2_SECRET_ACCESS_KEY|R2_ACCESS_KEY_ID|R2_ACCOUNT_ID|r2\.cloudflarestorage\.com|s3-request-presigner"` -> exit `0`, no matches.
   - `Select-String -Path "dist\assets\*.js" -Pattern "r2\.dev|pub-"` -> exit `0`, no matches.
   - `grep_search` across `src/`, `scripts/`, `server/`, `api/` -> zero hardcoded credentials, account IDs, bucket names, or `pub-` URLs.

6. **Pre-populated Artifacts & Ownership Scan**:
   - `Get-ChildItem ... | Where-Object { $_.Name -match 'result|output|attestation|\.log$' }` (excluding `node_modules`, `.agents`, `dist`) -> exit `0`, no output.
   - `Get-ChildItem -Path "src" -Recurse -File | Where-Object { $_.LastWriteTimeUtc -ge [datetime]"2026-11-25T00:00:00Z" }` -> only `src\vite-env.d.ts`.

7. **Independent `%TEMP%` Smoke Test (`task-68`, isolated `cwd` in `%TEMP%`, temp SQLite `file:` DB, ephemeral HTTP S3 server, live `api/index.ts` & `server/index.ts`)**:
   ```
   Command exited with code 0.
   ◇ injected env (0) from .env
   PASS: schema.ts R2 columns created on fresh temp SQLite DB
   PASS: missing/invalid R2 config fails cleanly with 503
   PASS: Ephemeral S3 presign/PUT/HEAD/GET/DELETE roundtrip, 403 p12, null publicUrl, sanitization, no secret leakage
   PASS: api/index.ts live HTTP CSP check across all 6 directives
   PASS: server/index.ts live HTTP CSP check across all 6 directives
   PASS: upload-assets-to-r2.ts --dry-run allows .svg and rejects .html
   FORENSIC_SMOKE_TEST_PASSED
   TEMP_CLEANUP_EXISTS=False
   ```

---

## 2. Logic Chain

1. From Observation 1.1 and 1.2.5, all R2 operations delegate to authentic `@aws-sdk/client-s3` and `@aws-sdk/s3-request-presigner` primitives without hardcoded credentials, stubbed responses, or client bundle leakage.
2. From Observation 1.2.7, runtime HTTP endpoints (`/api/storage/status`, `presign-upload`, `presign-download`, `object`) fail closed with `503` when R2 config is missing/invalid, enforce `403` on `p12/` and `null` `publicUrl` on private folders, complete real SigV4 `PUT`/`HEAD`/`GET`/`DELETE` roundtrips against an ephemeral S3 server, and emit deduplicated R2 origins across all 6 CSP directives in both `api/index.ts` and `server/index.ts`.
3. From Observation 1.1 and 1.2.1–1.2.6, all build/lint/type-check/dry-run claims reproduce cleanly, zero pre-populated result/log artifacts exist, and M2/M3 deliverables remain unmodified.
4. Under `demo` mode (`ORIGINAL_REQUEST.md`), zero prohibited patterns or violations are present.

---

## 3. Caveats

- **Audit Boundaries (`demo` mode & read-only constraints):** Files under `tests/` and `.env` were never read, printed, or modified.
- **External Network Scope:** Live Cloudflare R2 and remote Turso Cloud calls were not executed; verification used an ephemeral local HTTP S3 server and temporary `%TEMP%` SQLite `file:` databases (cleaned up after execution, `TEMP_CLEANUP_EXISTS=False`).
- **Informational Note:** Static hosting config templates `vercel.json.bak` and `netlify.toml` (not part of the Iteration 3 runtime remediation targets) list wildcard R2 origins on `frame-src`, `object-src`, `child-src` and broad `https:` on `img-src`, `font-src`, `connect-src`; runtime Express responses from `api/index.ts` and `server/index.ts` emit all 6 directives with `getR2CspOrigins()`.

---

## 4. Conclusion

**Verdict: CLEAN.** Milestone M1 Iteration 3 satisfies all 5 Forensic Integrity Checklist requirements under `demo` mode with zero integrity violations, zero secret leakage, and full write-ownership compliance.

---

## 5. Verification Method

1. Run `npm run lint` (expect exit `0`).
2. Run `.\node_modules\.bin\tsc --noEmit --target ES2022 --module NodeNext --moduleResolution NodeNext --skipLibCheck --esModuleInterop server/services/r2Storage.ts server/routes/r2Storage.ts scripts/upload-assets-to-r2.ts` (expect exit `0`).
3. Run `npm run build` (expect exit `0`) and confirm `Select-String -Path "dist\assets\*.js" -Pattern "@aws-sdk|R2_SECRET_ACCESS_KEY|R2_ACCESS_KEY_ID|R2_ACCOUNT_ID"` returns no matches.
4. Run `npx tsx scripts/upload-assets-to-r2.ts --dry-run` (expect exit `0`, `totalFiles=11, failed=0`).
5. **Invalidation conditions:** Any non-zero exit code on checks 1–4, any credentials/SDK strings in `dist/assets/*.js` or `/api/storage/*` payloads, `p12/` returning anything other than `403`, non-null `publicUrl` for private folders, or any modifications outside M1 ownership.
