# Empirical Challenge Handoff Report — Milestone M2 Feature F6

**Agent**: `challenger_m2_2` (`teamwork_challenger`)  
**Parent**: `0ea75b70-8188-46ed-85a2-1ce856e6262d`  
**Verdict**: **APPROVE**  
**Overall Risk Assessment**: **LOW**

---

## 1. Observation

An isolated `%TEMP%` empirical challenge harness (`tsx --tsconfig tsconfig.json` executing against `api/index.ts`, an isolated `file:<temp>/isolated.db` SQLite database with `isRemoteTurso === false` and `initDatabase()`, and an ephemeral `127.0.0.1` HTTP S3 server) was executed using real 2048-bit RSA `node-forge` PKCS#12 (`.p12`/`.pfx`) certificates, valid zlib-encoded PNG and JPEG images, and `pdf-lib` PDFs. No files in `tests/` or `.env` were read, and no repository files were modified.

### Direct Runtime & Build Observations
1. **`POST /api/dtr-generator` (`server/routes/dtrGenerator.ts:373-840`)**:
   - **Unconfigured R2**: With R2 env vars cleared, returned HTTP `503` with `success: false` and `missingVars` listing all 5 required env vars (`R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME`, `R2_PUBLIC_URL`).
   - **Pre-503 Key Validation**: Invalid `p12R2Key` (`"dtr-pdfs/wrong-folder.p12"`) returned HTTP `400`, and `signatureR2Key: "p12/stolen.p12"` returned HTTP `403` even when R2 was unconfigured.
   - **Configured R2 (PNG + `.p12`)**: Returned HTTP `201`. Uploaded `.p12` under `p12/` and PNG under `signatures/` (`Content-Type: image/png`) with byte-for-byte fidelity in the S3 store. Direct SQL query on `dtr_generator` confirmed `p12 === null`, `image_digiSigned === null`, `storage_provider === "r2"`, `p12_r2_key` and `signature_r2_key` populated, and `p12_password` encrypted (`enc:...`). Response returned `p12: null`, `p12_password: ""`, `image_digiSigned: null`, `hasP12: true`, `storageProvider: "r2"`.
   - **`image/jpg` Normalization & Raw Base64 `.pfx`**: Uploading `data:image/jpg;base64,...` with raw base64 `.pfx` succeeded (`201`), normalizing `image/jpg` -> `image/jpeg` in `parseBase64DataUrl` (`dtrGenerator.ts:50`) and storing under `signatures/*.jpg` with `Content-Type: image/jpeg`.

2. **`GET /api/dtr-generator` & `GET /api/dtr-generator/:id` (`server/routes/dtrGenerator.ts:289-370`)**:
   - `GET /`: Every returned record had `p12 === null`, `p12_password === ""`, `hasP12 === true`, `storageProvider === "r2"`, `signatureR2Key`, and a presigned `signatureUrl`. `p12R2Key` was omitted (`includeP12R2Key: false`), and the serialized JSON body contained zero `p12/` keys or presigned `.p12` URLs. HTTP `GET` on `signatureUrl` returned HTTP `200` with exact PNG bytes.
   - `GET /:id`: Returned `p12 === null`, `p12_password === ""`, `hasP12 === true`, `signatureR2Key`, fetchable presigned `signatureUrl`, `storageProvider === "r2"`, and zero presigned `.p12` URLs.
   - `GET /api/storage/presign-download?key=<p12_r2_key>` returned HTTP `403`.

3. **`POST /api/dtr-generator/p12-identity` & `POST /api/dtr-generator/sign-pdf` (`server/routes/dtrGenerator.ts:843-1402`, `server/services/pnpkiSigningService.ts:1054-2030`)**:
   - **`p12-identity`**: With `{ profileId }`, resolved `.p12` from `p12_r2_key` in S3 and returned exact `commonName` (`"Juan Dela Cruz"`), `serialNumber` (`"01a1b2c3"`), and `sha256Fingerprint`.
   - **`sign-pdf` Pass 1 (`sourceR2Key` -> `targetR2Key`)**: Read source PDF, `.p12`, and signature PNG from S3; returned HTTP `200` with `signedR2Key`, presigned `signedPdfUrl`, `sizeBytes: 35927`, and `signedPdfBase64 === undefined` (omitted by default). Fetching `signedPdfUrl` and running `node-forge` + Node `crypto` verification confirmed 1 `/ByteRange` covering the entire PDF (`0` to `EOF`), exact `messageDigest` match, and valid RSA signature under Cert A.
   - **Incremental 2nd & 3rd Signature Passes**:
     - Pass 2 signed `dtr-pdfs/challenge-signed-pass1.pdf` incrementally using Cert B (Maria Clara Santos, JPEG signature), returning HTTP `200` (`sizeBytes: 103194`) with **zero `ReferenceError` on `uniqueRects`** (`pnpkiSigningService.ts:1282-1292`). Verified 2 `/Type /Sig` dictionaries and 2 `/ByteRange` entries; both Cert A (Pass 1) and Cert B (Pass 2) `messageDigest` and RSA signatures verified cryptographically.
     - Pass 3 signed the 2-signature PDF a 3rd time (`sizeBytes: 170688`), yielding 3 `/Type /Sig` dictionaries with all 3 PKCS#7 signatures cryptographically verified.
   - **Adversarial `sign-pdf` Inputs**: `sourceR2Key` pointing to `p12/...` returned HTTP `403`; missing `sourceR2Key` returned HTTP `404`; `sourceR2Key` under `signing-workspace/` defaulted output folder to `signing-workspace/`; `uploadToR2: true` with `pdfBase64` uploaded to R2; `includeBase64: true` included `signedPdfBase64`.
   - **Legacy `'turso'` Rows & Fuzzy Lookups**: Seeded legacy `'turso'` row (`storage_provider = 'turso'`, base64 `p12` and `image_digiSigned`) succeeded on both `p12-identity` and `sign-pdf` even with R2 unconfigured (`503` bypassed when no R2 keys/uploads requested). Fuzzy `profileId` matching (`"Pedro Penduko"` on `'turso'` row and `"Juan Dela Cruz"` on `'r2'` row) and `signerName` lookup (`"Roberto Cruz"` on supervisor row) succeeded via `(p12 IS NOT NULL OR p12_r2_key IS NOT NULL)`.

4. **`DELETE /api/dtr-generator/:id`, Key Replacement & Clear Flags (`server/routes/dtrGenerator.ts:166-218, 680-788, 1405-1436`)**:
   - Replacing `.p12` and signature via `POST /api/dtr-generator` deleted the old unreferenced `p12/` and `signatures/` objects from S3.
   - `clear_p12: true` + `clear_signature: true` deleted both unreferenced R2 objects and set `hasP12: false`, `hasImageDigiSigned: false`.
   - `DELETE /api/dtr-generator/:id` on standalone record deleted both unreferenced `p12/` and `signatures/` objects from S3.
   - `DELETE /api/dtr-generator/:id` when `signature_r2_key` was referenced by `dtr_storage.signature_r2_key`, `dtr_storage.employee_signature_r2_key`, or `signing_workspace_documents.signature_r2_key` deleted the unreferenced `p12/` object and **retained** the shared `signatures/` object in S3.
   - Adversarial check: sending a presigned `https://` `signatureUrl` back in `image_digiSigned` during a name update preserved `signature_r2_key` without deleting or overwriting it.

5. **Typecheck**: `npm run lint` (`tsc --noEmit`) exited with code `0`.

---

## 2. Logic Chain

1. All F6 endpoints enforce fail-closed R2 configuration (`503` with `missingVars`) after input/scope validation (`400`/`403`) and never leak raw `.p12` bytes, `p12_password`, or presigned `.p12` URLs in `GET /`, `GET /:id`, or `POST /` responses.
2. Server-side signing (`sign-pdf`) reads source PDFs, `.p12` keystores, and signature images directly from R2, writes signed PDFs back to R2, and omits `signedPdfBase64` by default — keeping multi-MB payloads off Vercel responses while preserving legacy `'turso'` fallback.
3. Moving `uniqueRects` above `sigDictObjNums` in `appendSignatureIncremental` (`pnpkiSigningService.ts:1282-1292`) resolved the TDZ `ReferenceError`, confirmed empirically across 2-pass and 3-pass incremental signing with full `node-forge` PKCS#7 + `/ByteRange` verification.
4. Reference-counted cleanup (`safeDeleteP12R2Key`, `safeDeleteSignatureR2Key`) deletes DB state first and checks `dtr_generator`, `dtr_storage`, and `signing_workspace_documents` before removing S3 objects, preventing dangling references on shared signatures.

---

## 3. Caveats

- **Low-severity observation (pre-existing auth gate)**: When calling `POST /api/dtr-generator/sign-pdf` with `profileId: "dtr-sig-sup-01"` where `sup-01` (and the row's `Name`) is NOT registered in `administration`/`users`/`DEFAULT_USERS`, the registered-user gate (`server/routes/dtrGenerator.ts:1022-1091`) returns HTTP `403` before reaching the `dtr-sig-sup-01` fallback at `:1214`. This matches the intentional security control restricting signing to registered personnel; registered supervisors and `signerName`-based lookups (`:1190`) succeed.
- Tests ran against an isolated `%TEMP%` SQLite DB and ephemeral local HTTP S3 server (both removed after verification) rather than live Turso Cloud or Cloudflare R2.
- Per integrity mode `demo`, no files in `tests/` or `.env` were read.

---

## 4. Conclusion

**Verdict: `APPROVE`**. Milestone M2 Feature F6 (`server/routes/dtrGenerator.ts` and `server/services/pnpkiSigningService.ts`) passes all empirical functional, cryptographic, security/privacy, backward-compatibility, and reference-counted cleanup checks.

---

## 5. Verification Method

1. From `c:\Users\Ace\Desktop\Project\DICT Sys\dict-monitoring`:
   - `npm run lint` -> exit code `0`.
2. Re-run an isolated `%TEMP%` Express (`api/index.ts`) + local S3 server harness with `TURSO_DATABASE_URL=file:<temp>` (`isRemoteTurso === false`, `initDatabase()`) exercising:
   - `POST /api/dtr-generator` (unconfigured R2 `503` + `missingVars`; configured R2 `p12/` + `signatures/` upload with `image/jpg` -> `image/jpeg` normalization and `NULL` DB binary columns),
   - `GET /api/dtr-generator` & `GET /:id` (`p12 === null`, no presigned `.p12` URL, fetchable `signatureUrl`),
   - `POST /api/dtr-generator/p12-identity` & `POST /api/dtr-generator/sign-pdf` (R2 `sourceR2Key` -> `targetR2Key`, PKCS#7 `/ByteRange` verification, 2nd-pass incremental signing, legacy `'turso'` fallback),
   - `DELETE /api/dtr-generator/:id` & key replacement (unreferenced delete vs shared `dtr_storage` / `signing_workspace_documents` retention).
3. **Invalidation conditions**: Any non-null `p12` or presigned `p12/` URL in `GET` responses, any `ReferenceError` on incremental 2nd-pass signing, any PKCS#7 `/ByteRange` verification failure, or deletion of R2 signature objects still referenced by `dtr_storage` or `signing_workspace_documents`.
