# Handoff Report — `explorer_m2_2` (Feature F5 Part 2: `server/routes/signingWorkspace.ts`)

**Summary:** `server/routes/signingWorkspace.ts` currently stores and serves multi-MB base64 `pdf_data` and `signature_image` blobs directly in Turso across `GET /`, `GET /:id`, `POST /`, `POST /batch`, and `PUT /:id` (with no `PATCH /:id` handler and no R2 cleanup on `DELETE /:id` or `POST /bulk-delete`). Migrating it to Cloudflare R2 requires validating incoming `pdfR2Key`/`signatureR2Key` (rejecting `p12/` with `403`), offloading `pdfDataUrl`/image data URLs via `putObjectBuffer` (failing `503` if R2 is unconfigured), returning presigned `pdfUrl`/`signatureUrl` while omitting inline `pdfDataUrl` for R2-backed rows, extending `dtr_storage` fallback/self-heal for `pdf_r2_key`, and performing cross-table reference checks (`signing_workspace_documents`, `dtr_storage`, `dtr_generator`) before deleting any R2 object.

---

## 1. Observation

### 1.1 Current `server/routes/signingWorkspace.ts` Endpoints & Behavior
- `broadcastSigningWorkspaceEvent` (`server/routes/signingWorkspace.ts:9-29`): Strips `pdfDataUrl` and `pdf_data` from `event.record` before broadcasting to `sseClients` (`server/routes/signingWorkspace.ts:7`).
- `GET /events` (`server/routes/signingWorkspace.ts:32-55`): SSE stream registered before `/:id`.
- `formatSigningDocRow(row, includePdf = false)` (`server/routes/signingWorkspace.ts:57-99`): Maps `signing_workspace_documents` columns; returns `pdfDataUrl: includePdf ? (row.pdf_data || undefined) : undefined` (line 90) and `signatureImage: row.signature_image || undefined` (line 95). Does not include any R2 columns.
- `GET /` (`server/routes/signingWorkspace.ts:102-148`): Selects `id, file_name, ..., ${pdfField} ..., signature_image, created_at, updated_at` without `pdf_r2_key`, `pdf_r2_url`, `signature_r2_key`, or `storage_provider` (lines 108-113). When `include_pdf=true`, fetches `pdf_data` for all rows.
- `GET /:id` (`server/routes/signingWorkspace.ts:151-217`):
  - Queries `SELECT * FROM signing_workspace_documents WHERE id = ? LIMIT 1` (lines 154-157).
  - If not found in `signing_workspace_documents`, falls back to `SELECT * FROM dtr_storage WHERE id = ? LIMIT 1` (lines 162-187), returning `pdfDataUrl: dtrRow.pdf_data || undefined` (line 179), ignoring `dtrRow.pdf_r2_key` and `signature_r2_key`.
  - If found in `signing_workspace_documents` and `!document.pdfDataUrl` (line 194), queries `SELECT pdf_data FROM dtr_storage WHERE id = ? AND pdf_data IS NOT NULL AND length(pdf_data) > 0 LIMIT 1` (lines 196-199) and backfills `signing_workspace_documents.pdf_data` (lines 204-207).
- `POST /` (`server/routes/signingWorkspace.ts:220-320`):
  - Enforces `.pdf` requirement at lines 241-253 using `pdfData` only (`if (isPdfDoc && (!pdfData || String(pdfData).trim().length < 50))`) and checks existing `signing_workspace_documents.pdf_data` (line 244).
  - Executes `INSERT INTO signing_workspace_documents (...) ON CONFLICT(id) DO UPDATE SET ...` (lines 255-299), writing raw `pdf_data` and `signature_image` to Turso.
  - Returns minimal `savedDoc` (lines 301-315) without `pdfR2Key`, `pdfR2Url`, `pdfUrl`, `signatureR2Key`, `signatureUrl`, or `storageProvider`.
- `POST /batch` (`server/routes/signingWorkspace.ts:323-417`):
  - Loops over `req.body.documents` (lines 325-409), enforcing `.pdf` requirement via `pdfData` only (lines 350-360) and skipping missing items.
  - Executes `INSERT ... ON CONFLICT(id) DO UPDATE` per item (lines 362-406) writing `pdf_data` and `signature_image` directly to Turso.
- `PUT /:id` (`server/routes/signingWorkspace.ts:420-470`):
  - Updates `status`, `target_personnel`, `required_signers`, `signers_matrix`, `pdf_data`, `notes`, `signature_image` (lines 428-458).
  - Does NOT check if row exists (`404` not returned when 0 rows match), does NOT handle `scannedInfo`, `fileName`, `fileSize`, `province`, `sectionDivision`, `hasP12`, or any R2 fields.
  - **No `PATCH /:id` route exists** in `server/routes/signingWorkspace.ts`.
- `DELETE /:id` (`server/routes/signingWorkspace.ts:473-487`) and `POST /bulk-delete` (`server/routes/signingWorkspace.ts:490-514`):
  - Delete rows from `signing_workspace_documents` only; never inspect or delete R2 objects.

### 1.2 Available Schema Columns (`server/schema.ts`) & R2 Service (`server/services/r2Storage.ts`)
- `signing_workspace_documents` (`server/schema.ts:732-765`) already has:
  - `pdf_r2_key TEXT` (line 749, migrated at line 757)
  - `pdf_r2_url TEXT` (line 750, migrated at line 758)
  - `signature_r2_key TEXT` (line 751, migrated at line 759)
  - `storage_provider TEXT DEFAULT 'turso'` (line 752, migrated at line 760)
- `dtr_storage` (`server/schema.ts:579-666`) has:
  - `pdf_r2_key`, `pdf_r2_url`, `signature_r2_key`, `employee_signature_r2_key`, `supervisor_signature_r2_key`, `storage_provider` (lines 616-621, 657-662).
- `dtr_generator` (`server/schema.ts:536-557`) has:
  - `p12_r2_key`, `signature_r2_key`, `storage_provider` (lines 545-547, 552-554).
- `server/services/r2Storage.ts` exports:
  - `R2StorageError` (lines 151-161, carries `statusCode` and `missingVars`)
  - `normalizeR2Url(raw)` (lines 252-265)
  - `isR2Configured()` (lines 310-312) and `requireR2Config()` (lines 314-367, throws `503` with `missingVars`)
  - `buildObjectKey(folder, filename, entityId)` (lines 476-545)
  - `validateObjectKey(rawKey)` (lines 547-596, throws `400` on traversal/invalid folder)
  - `createPresignedDownloadUrl({ key, downloadFilename, expiresIn })` (lines 647-692, throws `403` for `p12/`, `503` if unconfigured)
  - `putObjectBuffer({ key, body, contentType, ... })` (lines 694-724, validates key & MIME type against `R2_ALLOWED_CONTENT_TYPES_BY_FOLDER`, calls `getR2Client()` -> `requireR2Config()` -> throws `503` if unconfigured)
  - `deleteObject(rawKey)` (lines 809-824)

### 1.3 Cross-Table & Client Call Context (`src/services/api.ts`, `src/pages/SigningWorkspace.tsx`, `server/routes/dtrStorage.ts`)
- `src/services/api.ts:1303-1428` (`signingWorkspaceApi`): Calls `GET /signing-workspace`, `GET /signing-workspace/:id`, `POST /signing-workspace`, `POST /signing-workspace/batch`, `PUT /signing-workspace/:id`, `DELETE /signing-workspace/:id`, `POST /signing-workspace/bulk-delete`, `EventSource(.../signing-workspace/events)`.
- `src/pages/SigningWorkspace.tsx` routinely mirrors the **same document `id`** into BOTH `signing_workspace_documents` and `dtr_storage`:
  - Upload (`src/pages/SigningWorkspace.tsx:5318-5379`): Calls `signingWorkspaceApi.saveDocument` and `dtrStorageApi.saveRecord` with the same `id` and PDF payload.
  - Signing (`src/pages/SigningWorkspace.tsx:4805-4826`, `5686-5698`): Calls both APIs with the same `id`.
  - Delete single (`src/pages/SigningWorkspace.tsx:5923-5924`) and bulk delete (`src/pages/SigningWorkspace.tsx:5165-5173`): Deletes from `signingWorkspaceApi` first, then deletes the same `id` from `dtrStorageApi`.

---

## 2. Logic Chain

1. **Why cross-table shared-key delete safety is mandatory:** Because `SigningWorkspace.tsx:5165-5173` and `5923-5924` store and delete identical document IDs (and therefore shared R2 keys, including via `GET /:id` self-heal backfilling `pdf_r2_key` from `dtr_storage`) across `signing_workspace_documents` and `dtr_storage`, deleting an R2 object unconditionally inside `DELETE /api/signing-workspace/:id` or `POST /api/signing-workspace/bulk-delete` would break the `dtr_storage` copy. Therefore, `signingWorkspace.ts` must collect candidate keys before deleting DB rows, delete the `signing_workspace_documents` row(s) first, and then delete an R2 key only if zero rows in `signing_workspace_documents`, `dtr_storage` (`pdf_r2_key`, `signature_r2_key`, `employee_signature_r2_key`, `supervisor_signature_r2_key`), and `dtr_generator` (`signature_r2_key`, `p12_r2_key`) reference that key.
2. **Why `PUT /:id` and `PATCH /:id` must share a unified update handler:** `signingWorkspace.ts:420` only registers `PUT /:id`, whereas domain callers/REST conventions also use `PATCH /:id` (like `dtrStorage.ts:738`) for partial status/signer/R2-key updates. Extracting `handleUpdateSigningDocument` and registering both `.put("/:id", ...)` and `.patch("/:id", ...)` handles both verbs consistently and allows querying the existing row first (`404` if missing, displaced R2 key cleanup if replaced).
3. **Why server-side offloading must fail explicitly with `503` when R2 is unconfigured:** `PROJECT.md:10` states all new uploads use R2 and fail explicitly with `503` if R2 env vars are missing. In `POST /`, `POST /batch`, and `PUT/PATCH /:id`, calling `putObjectBuffer` (for `pdfDataUrl` or `signatureImage` data URLs) or `requireR2Config()` (when registering a new `pdfR2Key`/`signatureR2Key`) automatically raises `R2StorageError` with `statusCode: 503` and `missingVars`—while metadata-only updates to an existing row (no new `pdfDataUrl` and no new `pdfR2Key`) must NOT invoke `requireR2Config()` so status/signer updates on legacy rows continue to work.
4. **Why `pdfDataUrl` must be omitted whenever `pdf_r2_key` exists:** `PROJECT.md:69-71` and `GET /` / `GET /:id` require omitting multi-MB inline `pdfDataUrl` when stored in R2. Using `CASE WHEN pdf_r2_key IS NULL OR pdf_r2_key = '' THEN pdf_data ELSE NULL END AS pdf_data` in `GET /` (when `include_pdf=true`) and returning `pdfDataUrl: undefined` whenever `row.pdf_r2_key` is truthy ensures zero base64 payload leakage even if a legacy row has both columns populated.

---

## 3. Implementation Blueprint for `server/routes/signingWorkspace.ts`

### 3.1 Imports & Helpers to Add (top of `server/routes/signingWorkspace.ts`, after line 2)

Import from `../services/r2Storage.js`:
```ts
import {
  R2StorageError,
  buildObjectKey,
  createPresignedDownloadUrl,
  deleteObject,
  isR2Configured,
  normalizeR2Url,
  putObjectBuffer,
  requireR2Config,
  validateObjectKey,
} from "../services/r2Storage.js";
```

Helper signatures & exact logic:

1. **`handleSigningWorkspaceError(res: Response, error: unknown, context: string)`**
   - If `error instanceof R2StorageError`: return `res.status(error.statusCode).json({ success: false, error: error.message, ...(error.missingVars ? { missingVars: error.missingVars } : {}) })`.
   - Otherwise log and return `res.status(500).json({ success: false, error: (error as any)?.message || context })`.

2. **`validateSigningR2Key(rawKey: unknown, fieldName: string): string | null`**
   - If `rawKey === undefined || rawKey === null || String(rawKey).trim() === ""` -> return `null`.
   - Call `const key = validateObjectKey(rawKey);` (throws `R2StorageError(..., 400)` on path traversal, invalid folder, whitespace, etc.).
   - Reject `p12/`:
     ```ts
     if (key.startsWith("p12/")) {
       throw new R2StorageError(
         `Invalid ${fieldName}: private 'p12/' keys are forbidden in signing workspace.`,
         403
       );
     }
     ```
   - Return `key`.

3. **`validateOptionalR2Url(rawUrl: unknown, fieldName: string): string | null`**
   - If `rawUrl === undefined || rawUrl === null || String(rawUrl).trim() === ""` -> return `null`.
   - If `typeof rawUrl !== "string"` -> throw `new R2StorageError(\`Invalid ${fieldName}: must be a URL string.\`, 400)`.
   - Call `const normalized = normalizeR2Url(rawUrl);`
   - If `!normalized` -> throw `new R2StorageError(\`Invalid ${fieldName}: must be a valid http(s) URL.\`, 400)`.
   - Return `normalized`.

4. **`normalizeStorageProvider(rawProvider: unknown, hasR2Key: boolean): "cloudflare-r2" | "turso" | null`**
   - If `hasR2Key` -> return `"cloudflare-r2"`.
   - If `rawProvider === undefined || rawProvider === null || String(rawProvider).trim() === ""` -> return `null`.
   - Lowercase trimmed string: accept `"cloudflare-r2"` (or normalize `"r2"` -> `"cloudflare-r2"`) and `"turso"`; otherwise throw `new R2StorageError(\`Invalid storageProvider "${rawProvider}".\`, 400)`.

5. **`parseDataUrlToBuffer(raw: unknown, defaultMime = "application/pdf"): { buffer: Buffer; contentType: string } | null`**
   - Must handle both `data:<mime>[;...];base64,<payload>` and raw base64 strings (excluding `http://`, `https://`, `blob:` URLs).
   - If `rawMime === "application/octet-stream"`, normalize `contentType` to `defaultMime`.
   - Return `null` if empty/invalid or decoded `buffer.byteLength === 0`.

6. **`extensionForMime(mime: string, fallback = "png"): string`**
   - Map `"image/png"` -> `"png"`, `"image/jpeg"` -> `"jpg"`, `"image/webp"` -> `"webp"`, `"application/pdf"` -> `"pdf"`, else `fallback`.

7. **`tryPresignDownloadUrl(rawKey?: string | null, downloadFilename?: string): Promise<string | null>`**
   - If `!rawKey` -> return `null`.
   - Validate via `validateObjectKey(rawKey)` inside `try/catch`; if `key.startsWith("p12/")` or `!isR2Configured()` -> return `null`.
   - Call `const { downloadUrl } = await createPresignedDownloadUrl({ key, downloadFilename });` and return `downloadUrl` (catching errors and returning `null` so a missing env var on `GET` does not crash listing).

8. **`isR2KeyReferenced(key: string): Promise<boolean>`**
   - Query 1 (`signing_workspace_documents`):
     `SELECT 1 FROM signing_workspace_documents WHERE pdf_r2_key = ? OR signature_r2_key = ? LIMIT 1` (`args: [key, key]`)
   - Query 2 (`dtr_storage`):
     `SELECT 1 FROM dtr_storage WHERE pdf_r2_key = ? OR signature_r2_key = ? OR employee_signature_r2_key = ? OR supervisor_signature_r2_key = ? LIMIT 1` (`args: [key, key, key, key]`)
   - Query 3 (`dtr_generator`):
     `SELECT 1 FROM dtr_generator WHERE signature_r2_key = ? OR p12_r2_key = ? LIMIT 1` (`args: [key, key]`)
   - Return `true` if any query returns `rows.length > 0`, else `false`.

9. **`cleanupUnreferencedR2Keys(rawKeys: Iterable<string | null | undefined>): Promise<{ deleted: string[]; retained: string[] }>`**
   - Deduplicate non-empty keys in a `Set<string>`.
   - If `keys.size === 0` or `!isR2Configured()`, return `{ deleted: [], retained: Array.from(keys) }`.
   - For each `rawKey`:
     - Validate via `validateObjectKey(rawKey)` inside `try/catch`; skip invalid or `key.startsWith("p12/")`.
     - If `await isR2KeyReferenced(key)`: push to `retained`, continue.
     - Otherwise `await deleteObject(key)` inside `try/catch`; push to `deleted` (log warning on R2 failure without aborting remaining keys or failing the already-committed DB operation).

10. **`offloadPdfAndSignatureToR2(...)` (shared write helper for `POST /`, `POST /batch`, `PUT/PATCH /:id`)**
    - Inputs: `{ id, fileName, isPdfDoc, pdfR2Key, pdfR2Url, pdfData, signatureR2Key, signatureImage, storageProvider }`.
    - Step A: Validate `pdfR2Key` and `signatureR2Key` via `validateSigningR2Key` (`400` / `403`), `pdfR2Url` via `validateOptionalR2Url` (`400`).
    - Step B: If `pdfR2Key` or `signatureR2Key` is non-null, call `requireR2Config()` (`503` if R2 env vars are missing).
    - Step C: If `!pdfR2Key && pdfData && String(pdfData).trim().length > 0`:
      - Parse `pdfData` via `parseDataUrlToBuffer(pdfData, "application/pdf")`.
      - If `!parsed` (when `isPdfDoc` or non-trivial `pdfData` was supplied): throw `new R2StorageError("Invalid pdfDataUrl: expected valid base64 PDF payload.", 400)`.
      - `const targetKey = buildObjectKey("signing-workspace", fileName, id);`
      - `const putRes = await putObjectBuffer({ key: targetKey, body: parsed.buffer, contentType: parsed.contentType });` (throws `503` if unconfigured; `400` if MIME blocked/disallowed by `signing-workspace`).
      - Set `finalPdfR2Key = putRes.key`, `finalPdfR2Url = putRes.publicUrl`, `finalPdfData = null`, `finalStorageProvider = "cloudflare-r2"`.
    - Step D: Else if `pdfR2Key`:
      - Set `finalPdfR2Key = pdfR2Key`, `finalPdfR2Url = pdfR2Url`, `finalPdfData = null`, `finalStorageProvider = "cloudflare-r2"`.
    - Step E: If `!signatureR2Key && signatureImage && String(signatureImage).trim().startsWith("data:")`:
      - Parse via `parseDataUrlToBuffer(signatureImage, "image/png")`.
      - If `!parsed`: throw `new R2StorageError("Invalid signatureImage data URL.", 400)`.
      - `const sigKey = buildObjectKey("signatures", \`${id}-signature.${extensionForMime(parsed.contentType)}\`, id);`
      - `const putSig = await putObjectBuffer({ key: sigKey, body: parsed.buffer, contentType: parsed.contentType });`
      - Set `finalSignatureR2Key = putSig.key`, `finalSignatureImage = null`.
    - Step F: Else if `signatureR2Key`:
      - Set `finalSignatureR2Key = signatureR2Key`, `finalSignatureImage = null`.

---

### 3.2 Endpoint-by-Endpoint Changes (`server/routes/signingWorkspace.ts`)

1. **`broadcastSigningWorkspaceEvent` (`lines 9-29`)**:
   - Keep stripping `pdfDataUrl` and `pdf_data` (`lines 17-20`); also strip `signatureImage` / `signature_image` if oversized data URL, while preserving `pdfR2Key`, `pdfR2Url`, `signatureR2Key`, `storageProvider`.

2. **`formatSigningDocRowAsync(row: any, includePdf = false)` (replaces `lines 57-99`)**:
   - Parse `required_signers`, `signers_matrix`, `scanned_info` as before (`lines 58-77`).
   - Extract `const pdfR2Key = row.pdf_r2_key ? String(row.pdf_r2_key) : null;` and `const signatureR2Key = row.signature_r2_key ? String(row.signature_r2_key) : null;`.
   - Resolve `pdfUrl = await tryPresignDownloadUrl(pdfR2Key)` and `signatureUrl = await tryPresignDownloadUrl(signatureR2Key)`.
   - Return all existing fields plus:
     - `pdfR2Key`, `pdfR2Url: row.pdf_r2_url || null`, `pdfUrl`
     - `signatureR2Key`, `signatureUrl`
     - `storageProvider: row.storage_provider || (pdfR2Key ? "cloudflare-r2" : "turso")`
     - `pdfDataUrl: includePdf && !pdfR2Key ? (row.pdf_data || undefined) : undefined` (omits inline `pdfDataUrl` whenever stored in R2)
     - `signatureImage: !signatureR2Key ? (row.signature_image || undefined) : undefined`

3. **`GET /` (`lines 102-148`)**:
   - Update `pdfField` (`line 106`):
     `const pdfField = includePdf ? "CASE WHEN pdf_r2_key IS NULL OR pdf_r2_key = '' THEN pdf_data ELSE NULL END AS pdf_data," : "";`
   - Update `SELECT` (`lines 108-113`) to include `pdf_r2_key, pdf_r2_url, signature_r2_key, storage_provider`.
   - Map rows with `await Promise.all(result.rows.map((r) => formatSigningDocRowAsync(r, includePdf)))`.

4. **`GET /:id` (`lines 151-217`)**:
   - **Not in `signing_workspace_documents` -> `dtr_storage` fallback (`lines 159-189`):**
     - Extract `dtrPdfR2Key = dtrRow.pdf_r2_key ? String(dtrRow.pdf_r2_key) : null`.
     - Extract `dtrSigR2Key = dtrRow.signature_r2_key ? String(dtrRow.signature_r2_key) : (dtrRow.employee_signature_r2_key ? String(dtrRow.employee_signature_r2_key) : null)`.
     - Presign `pdfUrl = await tryPresignDownloadUrl(dtrPdfR2Key)` and `signatureUrl = await tryPresignDownloadUrl(dtrSigR2Key)`.
     - Return `restoredDoc` with `pdfR2Key: dtrPdfR2Key`, `pdfR2Url: dtrRow.pdf_r2_url || null`, `pdfUrl`, `signatureR2Key: dtrSigR2Key`, `signatureUrl`, `storageProvider: dtrRow.storage_provider || (dtrPdfR2Key ? "cloudflare-r2" : "turso")`, `pdfDataUrl: dtrPdfR2Key ? undefined : (dtrRow.pdf_data || undefined)`, `signatureImage: dtrSigR2Key ? undefined : (dtrRow.signature_image || dtrRow.employee_signature_image || undefined)`.
   - **Found in `signing_workspace_documents` (`lines 191-212`):**
     - `const document = await formatSigningDocRowAsync(result.rows[0], true);`
     - Fallback when `!document.pdfR2Key && !document.pdfDataUrl` (`line 194`):
       - Query `SELECT pdf_r2_key, pdf_r2_url, pdf_data, signature_r2_key, signature_image, storage_provider FROM dtr_storage WHERE id = ? LIMIT 1`.
       - If `dtrRow.pdf_r2_key`:
         - Set `document.pdfR2Key = String(dtrRow.pdf_r2_key)`, `document.pdfR2Url = dtrRow.pdf_r2_url ? String(dtrRow.pdf_r2_url) : null`, `document.pdfUrl = await tryPresignDownloadUrl(document.pdfR2Key)`, `document.storageProvider = String(dtrRow.storage_provider || "cloudflare-r2")`, `document.pdfDataUrl = undefined`.
         - Self-heal: `UPDATE signing_workspace_documents SET pdf_r2_key = ?, pdf_r2_url = ?, storage_provider = ? WHERE id = ?` (fire-and-forget `.catch(() => {})`).
       - Else if `dtrRow.pdf_data && String(dtrRow.pdf_data).length > 0`:
         - Keep legacy fallback & self-heal (`lines 200-208`).
       - If `!document.signatureR2Key && !document.signatureImage && dtrRow.signature_r2_key`:
         - Populate `document.signatureR2Key = String(dtrRow.signature_r2_key)` and `document.signatureUrl = await tryPresignDownloadUrl(document.signatureR2Key)`.

5. **`POST /` (`lines 220-320`)**:
   - Read `pdfR2Key` (`body.pdfR2Key ?? body.pdf_r2_key`), `pdfR2Url` (`body.pdfR2Url ?? body.pdf_r2_url`), `signatureR2Key` (`body.signatureR2Key ?? body.signature_r2_key`), `storageProvider` (`body.storageProvider ?? body.storage_provider`).
   - Run `validateSigningR2Key` on `pdfR2Key` and `signatureR2Key` BEFORE `.pdf` check so invalid/`p12/` keys immediately fail with `400`/`403`.
   - Fetch existing row (`SELECT id, pdf_data, pdf_r2_key, signature_r2_key FROM signing_workspace_documents WHERE id = ? LIMIT 1`) once before `.pdf` validation and upsert.
   - Strict `.pdf` check (`lines 241-253`):
     - Satisfied if `validatedPdfR2Key` is present OR (`pdfData` is present and valid with `String(pdfData).trim().length >= 50`) OR (`existingRow` has `pdf_r2_key` or `pdf_data`).
     - Otherwise return `400` (`"A valid pdfR2Key or binary PDF stream (pdfDataUrl) is required when registering a new PDF document."`).
   - Run `offloadPdfAndSignatureToR2(...)` (uploads `pdfDataUrl` to `signing-workspace/` and `signatureImage` data URL to `signatures/` via `putObjectBuffer`, throwing `503` if R2 is unconfigured).
   - Update `INSERT INTO signing_workspace_documents (...) ON CONFLICT(id) DO UPDATE SET ...` (`lines 255-299`) to include `pdf_r2_key, pdf_r2_url, signature_r2_key, storage_provider`:
     - On conflict:
       - `pdf_r2_key = COALESCE(excluded.pdf_r2_key, signing_workspace_documents.pdf_r2_key)`
       - `pdf_r2_url = CASE WHEN excluded.pdf_r2_key IS NOT NULL AND excluded.pdf_r2_key != '' THEN excluded.pdf_r2_url ELSE COALESCE(excluded.pdf_r2_url, signing_workspace_documents.pdf_r2_url) END`
       - `pdf_data = CASE WHEN excluded.pdf_r2_key IS NOT NULL AND excluded.pdf_r2_key != '' THEN NULL WHEN excluded.pdf_data IS NOT NULL AND length(excluded.pdf_data) > 0 THEN excluded.pdf_data ELSE signing_workspace_documents.pdf_data END`
       - `signature_r2_key = COALESCE(excluded.signature_r2_key, signing_workspace_documents.signature_r2_key)`
       - `signature_image = CASE WHEN excluded.signature_r2_key IS NOT NULL AND excluded.signature_r2_key != '' THEN NULL ELSE COALESCE(excluded.signature_image, signing_workspace_documents.signature_image) END`
       - `storage_provider = CASE WHEN excluded.pdf_r2_key IS NOT NULL AND excluded.pdf_r2_key != '' THEN COALESCE(excluded.storage_provider, 'cloudflare-r2') ELSE COALESCE(excluded.storage_provider, signing_workspace_documents.storage_provider) END`
   - If `existingRow?.pdf_r2_key` changed to a different `finalPdfR2Key` (or `signature_r2_key` changed), call `await cleanupUnreferencedR2Keys(displacedKeys)`.
   - Re-read saved row and format via `formatSigningDocRowAsync(savedRow, false)` (or construct full response with `pdfR2Key`, `pdfR2Url`, presigned `pdfUrl`, `signatureR2Key`, `signatureUrl`, `storageProvider`, omitting `pdfDataUrl`), broadcast `INSERT`, and return `{ success: true, document }`.

6. **`POST /batch` (`lines 323-417`)**:
   - Validate all `pdfR2Key` / `signatureR2Key` / `pdfR2Url` / `storageProvider` fields on every item (throwing `400`/`403` on invalid/`p12/` keys via `handleSigningWorkspaceError`).
   - Check `.pdf` requirement per item (`validatedPdfR2Key` OR valid `pdfData` OR existing row with `pdf_r2_key`/`pdf_data`; skip if missing on brand new doc, matching lines 350-360).
   - Offload `pdfDataUrl` and `signatureImage` data URLs via `offloadPdfAndSignatureToR2` (`503` if R2 unconfigured).
   - Use the same R2-aware `INSERT ... ON CONFLICT(id) DO UPDATE` SQL as `POST /`.
   - Clean up displaced R2 keys if any existing row's R2 key was replaced.
   - Return `{ success: true, count: savedRecords.length, saved: savedRecords }` where each item in `savedRecords` includes `id`, `fileName`, `status`, `uploadedAt`, `pdfR2Key`, `pdfR2Url`, `pdfUrl`, `signatureR2Key`, `signatureUrl`, `storageProvider`.

7. **`PUT /:id` and new `PATCH /:id` (`lines 420-470`)**:
   - Extract `async function handleUpdateSigningDoc(req: Request, res: Response)` and bind both:
     - `signingWorkspaceRouter.put("/:id", handleUpdateSigningDoc);`
     - `signingWorkspaceRouter.patch("/:id", handleUpdateSigningDoc);`
   - Query `SELECT * FROM signing_workspace_documents WHERE id = ? LIMIT 1` first; if `rows.length === 0`, return `404 { success: false, error: "Document not found" }`.
   - Validate incoming `pdfR2Key`, `signatureR2Key` (`400`/`403`), `pdfR2Url` (`400`), `storageProvider` (`400`).
   - If `pdfR2Key` or `signatureR2Key` is supplied, call `requireR2Config()` (`503` if unconfigured).
   - If `!pdfR2Key` and non-empty `pdfDataUrl`/`pdf_data` is supplied: offload via `putObjectBuffer` using `buildObjectKey("signing-workspace", body.fileName || body.file_name || existing.file_name || "Document.pdf", id)` -> sets `pdf_r2_key`, `pdf_r2_url`, `pdf_data = NULL`, `storage_provider = 'cloudflare-r2'`.
   - If `pdfR2Key` is supplied: sets `pdf_r2_key = ?`, `pdf_r2_url = ?`, `pdf_data = NULL`, `storage_provider = 'cloudflare-r2'`.
   - If `!signatureR2Key` and `signatureImage`/`signature_image` is a `data:` URL: offload to `signatures/` via `putObjectBuffer` -> sets `signature_r2_key`, `signature_image = NULL`.
   - Also allow optional partial updates for `fileName`/`file_name`, `fileSize`/`file_size`, `scannedInfo`/`scanned_info`, `province`, `sectionDivision`/`section_division`, `hasP12`/`has_p12`, `uploadedBy`/`uploaded_by` alongside existing `status`, `targetPersonnel`, `requiredSigners`, `signers`, `notes`.
   - Track displaced `existing.pdf_r2_key` / `existing.signature_r2_key` and run `await cleanupUnreferencedR2Keys(displacedKeys)` after `UPDATE`.
   - Re-fetch updated row, format with `formatSigningDocRowAsync(updatedRow, true)`, broadcast `UPDATE`, and return `{ success: true, id, document }`.

8. **`DELETE /:id` (`lines 473-487`)**:
   - Query `SELECT pdf_r2_key, signature_r2_key FROM signing_workspace_documents WHERE id = ? LIMIT 1` BEFORE deleting.
   - Execute `DELETE FROM signing_workspace_documents WHERE id = ?`.
   - Run `const r2Cleanup = await cleanupUnreferencedR2Keys([row?.pdf_r2_key, row?.signature_r2_key])`.
   - Broadcast `DELETE` and return `{ success: true, deleted: id, r2Cleanup }`.

9. **`POST /bulk-delete` (`lines 490-514`)**:
   - If `all`:
     - Query `SELECT pdf_r2_key, signature_r2_key FROM signing_workspace_documents WHERE (pdf_r2_key IS NOT NULL AND pdf_r2_key != '') OR (signature_r2_key IS NOT NULL AND signature_r2_key != '')` BEFORE deleting.
     - Execute `DELETE FROM signing_workspace_documents`.
     - Run `const r2Cleanup = await cleanupUnreferencedR2Keys(candidateKeys)`.
     - Broadcast `BULK_DELETE` and return `{ success: true, message: "All documents deleted", r2Cleanup }`.
   - If `Array.isArray(ids) && ids.length > 0`:
     - Normalize `const cleanIds = ids.map((x) => String(x)).filter(Boolean);` (if empty, return `400`).
     - Query `SELECT pdf_r2_key, signature_r2_key FROM signing_workspace_documents WHERE id IN (${placeholders})` BEFORE deleting.
     - Execute `DELETE FROM signing_workspace_documents WHERE id IN (${placeholders})`.
     - Run `const r2Cleanup = await cleanupUnreferencedR2Keys(candidateKeys)`.
     - Broadcast `BULK_DELETE` and return `{ success: true, count: cleanIds.length, r2Cleanup }`.

---

## 4. Edge Cases & Caveats

### Edge Cases Covered
1. **Shared-key safety across `signing_workspace_documents`, `dtr_storage`, and `dtr_generator`:** Because `SigningWorkspace.tsx:5165-5173` and `5923-5924` delete `signingWorkspaceApi` before `dtrStorageApi`, `signingWorkspace.ts` MUST NOT delete an R2 key while `dtr_storage` (any of `pdf_r2_key`, `signature_r2_key`, `employee_signature_r2_key`, `supervisor_signature_r2_key`) or `dtr_generator` (`signature_r2_key`, `p12_r2_key`) or another `signing_workspace_documents` row still holds that key. (Note: `dtrStorage.ts` from M2 part 1 must perform the symmetric check back against `signing_workspace_documents`.)
2. **Legacy Turso rows when R2 is unconfigured vs new uploads:**
   - Reading legacy rows (`GET /`, `GET /:id`) or updating metadata-only fields (`status`, `notes`, `signers`) on an existing legacy row succeeds even if R2 is unconfigured (`isR2Configured() === false`), because `tryPresignDownloadUrl` returns `null` instead of throwing.
   - Creating/updating with `pdfDataUrl`, `pdfR2Key`, or `signatureR2Key` when R2 is unconfigured explicitly fails with `503` (`missingVars` included).
3. **`p12/` rejection:** Both `pdfR2Key` and `signatureR2Key` reject keys starting with `p12/` with `403` on writes, and `tryPresignDownloadUrl` refuses to presign `p12/` keys on reads.
4. **Raw base64 vs `data:` URLs & `application/octet-stream`:** `parseDataUrlToBuffer` handles both `data:application/pdf;base64,...` and raw base64 strings, normalizing `application/octet-stream` to `application/pdf` (or `image/png` for signatures) so `validateContentType("signing-workspace", ...)` accepts standard browser-generated PDF data URLs while still blocking dangerous MIME types like `text/html`.
5. **Batch partial failure vs validation failure:** In `POST /batch`, invalid R2 keys (`400`), `p12/` keys (`403`), or unconfigured R2 during offload (`503`) abort immediately with the appropriate 4xx/5xx error rather than silently succeeding with `count: 0`.
6. **Concurrent `signDocumentItem` race (`SigningWorkspace.tsx:4805-4826`):** `SigningWorkspace.tsx` fires `signingWorkspaceApi.saveDocument` and `dtrStorageApi.saveRecord` concurrently. When `POST /` updates a document with a newly signed R2 key, `cleanupUnreferencedR2Keys` safely preserves the old key if `dtr_storage` still references it, avoiding broken reads on in-flight requests.

### Caveats
- Integrity mode (`demo`) prohibited reading `tests/**` and `.env`; verification commands below are derived from `package.json` and API contract inspection without executing runtime tests against live R2.
- `dtrStorage.ts` (`explorer_m2_1`) is out of write scope for this handoff; ensure the implementer keeps `dtrStorage.ts`'s `DELETE` cleanup symmetric (checking `signing_workspace_documents.pdf_r2_key` and `signing_workspace_documents.signature_r2_key`).

---

## 5. Conclusion

`server/routes/signingWorkspace.ts` can be cleanly migrated to Cloudflare R2 without breaking any existing frontend callers (`src/services/api.ts`, `src/pages/SigningWorkspace.tsx`) by introducing R2 validation/offloading/presigning/cleanup helpers, updating `GET /` & `GET /:id` (with `dtr_storage.pdf_r2_key` fallback & self-heal, omitting `pdfDataUrl` for R2 rows), updating `POST /`, `POST /batch`, `PUT /:id` + new `PATCH /:id` (validating keys, rejecting `p12/`, offloading `pdfDataUrl` via `putObjectBuffer`, returning `503` when R2 is unconfigured), and guarding `DELETE /:id` & `POST /bulk-delete` with cross-table reference checks across `signing_workspace_documents`, `dtr_storage`, and `dtr_generator`.

---

## 6. Verification Method

1. **Typecheck & Build:**
   - Run `npm run lint` (`tsc --noEmit` per `package.json:20`) — must pass with 0 TypeScript errors.
   - Run `npm run build` (`vite build` per `package.json:17`) — must succeed.
2. **Route & Contract Verification (via local server or test harness):**
   - **Unconfigured R2 (`503`):** Unset `R2_*` env vars -> `POST /api/signing-workspace` with `{ fileName: "test.pdf", pdfDataUrl: "data:application/pdf;base64,JVBERi0xLjQK..." }` and `POST /api/signing-workspace` with `{ fileName: "test.pdf", pdfR2Key: "signing-workspace/a/b.pdf" }` both return HTTP `503` with `missingVars`. Legacy `GET /api/signing-workspace` and `GET /api/signing-workspace/:id` for existing `pdf_data` rows still return `200`.
   - **Key Validation & `p12/` Rejection:** `POST /`, `POST /batch`, `PUT /:id`, `PATCH /:id` with `pdfR2Key: "../secret.pdf"` -> `400`; with `pdfR2Key: "p12/cert.p12"` or `signatureR2Key: "p12/cert.p12"` -> `403`.
   - **Offload & Presigned Read:** `POST /` with `pdfDataUrl` when R2 is configured -> stores `pdf_r2_key` (`signing-workspace/...`), `pdf_data = NULL`, `storage_provider = 'cloudflare-r2'`. Subsequent `GET /` and `GET /:id` return `pdfR2Key`, presigned `pdfUrl`, `storageProvider: "cloudflare-r2"`, and `pdfDataUrl === undefined` (even with `?include_pdf=true`).
   - **Cross-table `dtr_storage` Fallback & Shared-Key Delete Safety:**
     - Insert row in `dtr_storage` only (with `pdf_r2_key`), call `GET /api/signing-workspace/:id` -> returns presigned `pdfUrl` and `pdfR2Key` without `pdfDataUrl`.
     - Insert row in both `signing_workspace_documents` and `dtr_storage` sharing the same `pdf_r2_key` -> `DELETE /api/signing-workspace/:id` deletes DB row in `signing_workspace_documents` and **retains** the R2 object (`headObject` still exists). Then delete from `dtr_storage` (or test standalone `signing_workspace_documents` row) -> R2 object is deleted.
   - **`PATCH /:id` & `PUT /:id`:** Update `status` and `pdfR2Key` via both `PUT` and `PATCH` -> `200` with updated document; non-existent ID -> `404`.
3. **Invalidation Conditions:**
   - Any code path writing non-null `pdf_data` when `pdf_r2_key` is present, returning `pdfDataUrl` on `GET /` or `GET /:id` for an R2-backed document, silently falling back to Turso `pdf_data` on new uploads when R2 is unconfigured, or deleting an R2 key still referenced in `dtr_storage` / `dtr_generator` invalidates this milestone.
