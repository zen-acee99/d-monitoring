# Handoff Report: Milestone M2 / Feature F5 (Part 1) — `server/routes/dtrStorage.ts` Cloudflare R2 Migration Blueprint

**Summary**: `server/routes/dtrStorage.ts` (801 lines) currently stores and returns inline `pdf_data` and `*_signature_image` base64 blobs in Turso across 8 routes (`GET /events`, `GET /`, `GET /database-capacity`, `GET /:id`, `POST /batch`, `POST /`, `PATCH /:id`, `DELETE /:id`). All required R2 columns (`pdf_r2_key`, `pdf_r2_url`, `signature_r2_key`, `employee_signature_r2_key`, `supervisor_signature_r2_key`, `storage_provider`) are already migrated in `server/schema.ts`, and core R2 primitives exist in `server/services/r2Storage.ts`. This blueprint specifies exact line-referenced changes, helper signatures, `400`/`403`/`503` error handling, shared-key delete safety across `dtr_storage` and `signing_workspace_documents`, and additive `database-capacity` metrics.

---

## 1. Observation

### 1.1 Schema & Existing R2 Infrastructure (M1 Completed)
- `server/schema.ts:578-625` & `657-666`: `dtr_storage` already includes:
  - `pdf_r2_key TEXT`
  - `pdf_r2_url TEXT`
  - `signature_r2_key TEXT`
  - `employee_signature_r2_key TEXT`
  - `supervisor_signature_r2_key TEXT`
  - `storage_provider TEXT DEFAULT 'turso'`
  - Indexes `idx_dtr_storage_pdf_r2_key` and `idx_dtr_storage_storage_provider`.
- `server/schema.ts:731-765`: `signing_workspace_documents` already includes `pdf_r2_key`, `pdf_r2_url`, `signature_r2_key`, `storage_provider`.
- `server/schema.ts:535-557`: `dtr_generator` already includes `p12_r2_key`, `signature_r2_key`, `storage_provider`.
- `server/services/r2Storage.ts`:
  - `R2StorageError(message, statusCode, missingVars?)` (`:151-161`)
  - `getR2ConfigStatus()` (`:278-308`), `isR2Configured()` (`:310-312`), `requireR2Config()` (`:314-367`, throws `R2StorageError(..., 503, status.missingVars)`)
  - `normalizeR2Url(raw)` (`:252-265`)
  - `buildObjectKey(folderInput, filenameInput, entityIdInput?)` (`:476-545`)
  - `validateObjectKey(rawKey)` (`:547-596`, throws `400` `R2StorageError` on invalid keys/traversal; **note**: allows `"p12"` folder!)
  - `createPresignedDownloadUrl({ key, downloadFilename?, expiresIn? })` (`:647-692`, rejects `p12/` with `403`, adds `ResponseContentDisposition: attachment` ONLY when `downloadFilename` is provided)
  - `putObjectBuffer({ key, body, contentType, cacheControl?, metadata? })` (`:694-724`, validates key + MIME, calls `getR2Client()` -> `requireR2Config()` -> `503` if unconfigured; returns `{ key, etag, sizeBytes, publicUrl }`)
  - `deleteObject(rawKey)` (`:809-824`)
- `server/routes/r2Storage.ts:14-28, 114-119, 146-151`: Domain/route convention rejects `p12/` keys with HTTP `403` and delegates `R2StorageError` status codes (`400`, `403`, `503`).

### 1.2 Current `server/routes/dtrStorage.ts` Inventory & Behavior
1. `DTR_STORAGE_LEAN_FIELDS` (`:9-19`): Lists non-`pdf_data` columns, missing all 6 R2 columns.
2. `broadcastDtrRealtimeEvent` (`:21-39`): Strips `pdfDataUrl` and `pdf_data` from SSE payloads; also imported by `server/generate-ralph-dtr.ts:4, 767`.
3. `GET /events` (`:42-68`): SSE stream.
4. `GET /` (`:134-196`): Queries `dtr_storage` with `module`, `province`, `user_id`, `status`, `search`, and `include_pdf === "true"`. Maps rows synchronously via `formatDtrStorageRow` (`:70-131`), which always sets `pdfDataUrl: row.pdf_data || undefined` and has no R2 fields.
5. `GET /database-capacity` (`:199-258`): Registered before `GET /:id`. Computes Turso SQLite `PRAGMA page_count`, `PRAGMA page_size`, `PRAGMA freelist_count`, and `SELECT COUNT(*) as count, COALESCE(SUM(length(pdf_data)), 0) as total_pdf_bytes FROM dtr_storage`. Consumed by `src/pages/AceDtrCombiner.tsx:109-157` using `DatabaseCapacity` (`src/services/api.ts:1119-1144`).
6. `GET /:id` (`:261-278`): Executes `SELECT * FROM dtr_storage WHERE id = ?` and formats with `formatDtrStorageRow`.
7. `POST /batch` (`:281-499`): Registered before `POST /`. Pre-fetches `pdf_filename` (`:300-308`), builds synchronous `INSERT ... ON CONFLICT(id) DO UPDATE` statements, writes `body.pdfDataUrl || body.pdf_data || null` directly to `pdf_data`, hardcodes fallback `pdfFileSize` `"325 KB"`, runs `db.batch(..., "write")` with individual fallback, broadcasts SSE on `isLastChunk`.
8. `POST /` (`:502-735`): Resolves `cleanUserId` (including `administration` lookup `:511-521`), resolves `finalFileName` (`:552-568`), writes `pdf_data` and `*_signature_image` directly to Turso, constructs `formattedRecord` in-memory (`:676-717`) with `pdfDataUrl: undefined`, broadcasts SSE, returns JSON.
9. `PATCH /:id` (`:738-778`): Only updates `status` and `remarks`; selects `DTR_STORAGE_LEAN_FIELDS`, formats row, broadcasts `UPDATE`, returns `404` if missing.
10. `DELETE /:id` (`:781-800`): Executes `DELETE FROM dtr_storage WHERE id = ?`, broadcasts `DELETE`, returns `200`. There is **no** batch delete endpoint in `dtrStorage.ts`.

### 1.3 Cross-Table & Frontend Callers
- `src/pages/SigningWorkspace.tsx:4824, 4912, 5171, 5379, 5544, 5690, 5924`: Replicates documents to **both** `signing_workspace_documents` and `dtr_storage` using the **same `id`** (and in M3, shared `pdf_r2_key` / `signature_r2_key`), and deletes from `dtrStorageApi.deleteRecord(id)` (`:5171, 5924`).
- `src/data/dtrStorage.ts:248-259`: `updateDtrRecord` calls `dtrStorageApi.saveRecord(updatedRecord)` with an existing `DtrStorageItem` from client state (which may carry `signatureUrl` as an `https://` URL).
- `src/components/dtr/DtrPdfModal.tsx:75-87` and `src/components/dtr/DtrStorageView.tsx:814, 961`: Call `dtrStorageApi.getRecord(id)` (`GET /:id`) for PDF preview/download.
- `src/components/dtr/DtrStorageView.tsx:1273-1277`: Calls `PATCH /:id` with only `{ status, remarks }`.

---

## 2. Logic Chain

1. **Lean & Full Read Contracts (`GET /`, `GET /:id`, `PATCH /:id`, `POST /`)**:
   - Because `DTR_STORAGE_LEAN_FIELDS` (`:9-19`) is shared by `GET /` and `PATCH /:id`, adding `pdf_r2_key, pdf_r2_url, signature_r2_key, employee_signature_r2_key, supervisor_signature_r2_key, storage_provider` to `DTR_STORAGE_LEAN_FIELDS` ensures every non-blob read carries R2 metadata.
   - Because `createPresignedDownloadUrl` (`r2Storage.ts:647`) is `async` and computes HMAC-SHA256 locally without network I/O, making `formatDtrStorageRow(row, options)` `async` allows `GET /`, `GET /:id`, `POST /`, and `PATCH /:id` to attach `pdfUrl`, `signatureUrl`, `employeeSignatureUrl`, and `supervisorSignatureUrl` when R2 keys exist and `isR2Configured()` is true (gracefully returning `undefined` or `pdf_r2_url` if unconfigured, never crashing `GET` on legacy rows).
   - Omitting `downloadFilename` when calling `createPresignedDownloadUrl({ key })` ensures presigned URLs do NOT force `Content-Disposition: attachment`, keeping them compatible with both `<iframe>` inline preview and `fetch()` downloads.
   - Computing `storageProvider = row.storage_provider || (hasAnyR2Key ? "r2" : "turso")` and returning `pdfDataUrl: includePdf && storageProvider !== "r2" && !row.pdf_r2_key ? (row.pdf_data || undefined) : undefined` guarantees R2-backed records never emit `pdfDataUrl` while legacy `'turso'` rows retain read compatibility on `GET /:id` and `GET /?include_pdf=true`.
   - Similarly, omitting `signatureImage`, `employeeSignatureImage`, and `supervisorSignatureImage` whenever their corresponding `*_r2_key` is set keeps `GET /` lean per `PROJECT.md:68`, while preserving `hasP12`, `employeeHasP12`, `supervisorHasP12` and legacy base64 fallback when no R2 key exists.

2. **Write Validation, Offloading, & `503` Enforcement (`POST /`, `POST /batch`, `PATCH /:id`)**:
   - Running `validateObjectKey` (`400`) and explicit `!key.startsWith("p12/")` (`403`) on all incoming R2 keys BEFORE `requireR2Config()` (`503`) matches `server/services/r2Storage.ts` and prevents private `.p12` keystores from ever being attached to `dtr_storage`.
   - Per `PROJECT.md:10`, new uploads/offloads must NOT fall back to Turso base64 when R2 env vars are missing: whenever a write payload supplies `pdfDataUrl`/`pdf_data`, a signature data URL/base64 image, any `*_r2_key`, or `storageProvider === "r2"`, calling `requireR2Config()` / `putObjectBuffer()` raises `R2StorageError(..., 503, missingVars)`.
   - Conversely, metadata-only requests (e.g., `PATCH /:id` with `{ status, remarks }`, or `POST /` with only `rows` JSON and no PDF/signature binary or R2 key) preserve existing `storage_provider` / `*_r2_key` / `pdf_data` without failing `503` if R2 is not involved.
   - When `pdfR2Key` is supplied alongside `pdfDataUrl` (client already uploaded directly to R2), `pdfR2Key` takes precedence: do NOT re-upload `pdfDataUrl` and set `pdf_data = NULL`.
   - When `pdfDataUrl` / signature data URLs are offloaded via `putObjectBuffer`, set `pdf_data = NULL` (and `*_signature_image = NULL` for offloaded slots) and `storage_provider = 'r2'`. On `ON CONFLICT(id) DO UPDATE`, clear `dtr_storage.pdf_data = NULL` when `excluded.storage_provider = 'r2' OR excluded.pdf_r2_key IS NOT NULL` so upgraded rows purge stale base64 from Turso.
   - In `POST /`, `body.employeeSignatureImage` previously defaulted to `body.signatureImage` (`:444, 665`). If `signatureImage` is offloaded to `signatureR2Key` and `employeeSignatureImage` is omitted or identical, reusing `signatureR2Key` avoids uploading duplicate PNGs to R2.
   - Guarding `parseDataUrlOrBase64` against `http://`, `https://`, `blob:`, and R2 key prefixes prevents `src/data/dtrStorage.ts:255` from accidentally treating a presigned `signatureUrl` as base64.

3. **Shared-Key Delete Safety (`DELETE /:id` & Replaced-Key Cleanup)**:
   - Because `SigningWorkspace.tsx` mirrors documents into both `signing_workspace_documents` and `dtr_storage` with shared `pdf_r2_key` / `signature_r2_key` (and `dtr_generator` may share `signature_r2_key`), `DELETE /:id` must:
     1. `SELECT` the target row's `pdf_r2_key, signature_r2_key, employee_signature_r2_key, supervisor_signature_r2_key` before deletion.
     2. Execute `DELETE FROM dtr_storage WHERE id = ?`.
     3. For each deduplicated non-empty, non-`p12/` key, query remaining references across `dtr_storage` (all 4 key columns), `signing_workspace_documents` (`pdf_r2_key`, `signature_r2_key`), and `dtr_generator` (`signature_r2_key` when `key.startsWith("signatures/")`).
     4. Call `deleteObject(key)` ONLY when total remaining references across all checked tables equal `0` and `isR2Configured()` is true.
   - Reusing the same `cleanupUnusedDtrR2Keys` helper when `POST /`, `POST /batch`, or `PATCH /:id` replaces an existing non-null `*_r2_key` with a different key prevents orphaned objects on re-sign while preserving shared keys.

4. **`GET /database-capacity` Metrics**:
   - `AceDtrCombiner.tsx:145-156` and `src/services/api.ts:1119-1144` rely on all 23 existing top-level fields, where `dtrStoragePdfBytes` (`SUM(length(pdf_data))`) measures Turso inline PDF consumption.
   - Keeping all existing fields intact and adding `dtrStorageR2RecordCount`, `dtrStorageTursoRecordCount`, `r2Storage`, and `storageBreakdown` (computed from SQLite counts + `getR2ConfigStatus()` + optional parsed `pdf_filesize` estimate for R2 rows) reports R2 vs Turso usage in O(1) SQL without violating M1/M2 write boundaries (`r2Storage.ts`) or failing with `503` when R2 is unconfigured.

---

## 3. Exact Implementation Blueprint (`server/routes/dtrStorage.ts`)

### 3.1 Imports (replace lines 1–3)
```ts
import { Router, Request, Response } from "express";
import { db } from "../db.js";
import {
  buildObjectKey,
  createPresignedDownloadUrl,
  deleteObject,
  getR2ConfigStatus,
  isR2Configured,
  normalizeR2Url,
  putObjectBuffer,
  requireR2Config,
  R2StorageError,
  validateObjectKey,
} from "../services/r2Storage.js";
```

### 3.2 Update `DTR_STORAGE_LEAN_FIELDS` (lines 9–19)
Add the 6 R2 columns from `server/schema.ts:616-621`:
```ts
export const DTR_STORAGE_LEAN_FIELDS = `
  id, user_id, employee_name, employee_id, position, employment_status,
  module, province, section_division, period_text, month, year, scope,
  regular_hours, saturday_hours, supervisor_name, supervisor_title,
  total_days_rendered, total_hours_rendered, undertime_hours, undertime_minutes, late_minutes,
  status, submitted_date, pdf_filename, pdf_filesize,
  pdf_r2_key, pdf_r2_url,
  has_p12, signature_image, signature_r2_key, signer_name,
  employee_signature_image, employee_signature_r2_key, employee_has_p12, employee_signer_name,
  supervisor_signature_image, supervisor_signature_r2_key, supervisor_has_p12,
  storage_provider,
  rows_json, doc_type, remarks, created_at, updated_at
`;
```

### 3.3 Helper Signatures & Exact Responsibilities (insert after `broadcastDtrRealtimeEvent` / before `formatDtrStorageRow`)

1. **`handleDtrRouteError(res: Response, error: unknown, fallbackMessage: string): Response`**
   - If `error instanceof R2StorageError`: return `res.status(error.statusCode).json({ success: false, error: error.message, ...(error.missingVars ? { missingVars: error.missingVars } : {}) })`.
   - Else log and return `res.status(500).json({ success: false, error: (error as any)?.message || fallbackMessage })`.

2. **`parseIncomingR2Key(rawKey: unknown, fieldLabel: string): string | null | undefined`**
   - If `rawKey === undefined` -> return `undefined`.
   - If `rawKey === null` or `(typeof rawKey === "string" && rawKey.trim() === "")` -> return `null`.
   - Call `const key = validateObjectKey(rawKey);` (throws `400` `R2StorageError`).
   - Enforce `if (key.startsWith("p12/")) { throw new R2StorageError(\`Forbidden private p12/ key in ${fieldLabel}.\`, 403); }`.
   - Return `key`.

3. **`parseOptionalR2Url(rawUrl: unknown, fieldLabel: string): string | null | undefined`**
   - If `rawUrl === undefined` -> return `undefined`.
   - If `rawUrl === null` or `(typeof rawUrl === "string" && rawUrl.trim() === "")` -> return `null`.
   - If `typeof rawUrl !== "string"` -> throw `new R2StorageError(\`Invalid ${fieldLabel}: must be a string URL.\`, 400)`.
   - `const normalized = normalizeR2Url(rawUrl);`
   - If `!normalized` -> throw `new R2StorageError(\`Invalid ${fieldLabel}: must be a valid http(s) URL.\`, 400)`.
   - Return `normalized`.

4. **`parseStorageProvider(raw: unknown): "r2" | "turso" | undefined`**
   - If `raw === undefined || raw === null || String(raw).trim() === ""` -> return `undefined`.
   - `const normalized = String(raw).trim().toLowerCase();`
   - If `normalized !== "r2" && normalized !== "turso"` -> throw `new R2StorageError(\`Invalid storageProvider "${raw}". Allowed: r2, turso.\`, 400)`.
   - Return `normalized`.

5. **`parseDataUrlOrBase64(rawValue: unknown, kind: "pdf" | "image"): { buffer: Buffer; contentType: string; extension: string } | null`**
   - If `typeof rawValue !== "string"` -> return `null`.
   - `const trimmed = rawValue.trim();`
   - If `!trimmed` or `/^(https?:|blob:)/i.test(trimmed)` -> return `null`.
   - If `/^(dtr-pdfs|signing-workspace|signatures|p12|assets)\//i.test(trimmed)` -> return `null` (already an object key, not raw binary).
   - Match `data:([^;,]+)(?:;[^,]*)?;base64,([A-Za-z0-9+/=\s]+)$/i`:
     - Extract `mime = match[1].trim().toLowerCase()`, decode `Buffer.from(match[2].replace(/\s+/g, ""), "base64")`.
     - If `buffer.length === 0` -> throw `new R2StorageError(\`Invalid empty base64 ${kind} payload.\`, 400)`.
     - Map extension: `application/pdf -> "pdf"`, `image/png -> "png"`, `image/jpeg -> "jpg"`, `image/webp -> "webp"`, else `"bin"` (invalid MIME will be rejected `400` by `putObjectBuffer` -> `validateContentType`).
   - If `trimmed.startsWith("data:")` without `;base64,` -> throw `new R2StorageError(\`Unsupported ${kind} data URL encoding; base64 is required.\`, 400)`.
   - Raw base64 fallback (strip whitespace, validate `/^[A-Za-z0-9+/=]+$/`):
     - If `kind === "pdf"`: decode buffer (verify non-empty; return `contentType: "application/pdf", extension: "pdf"`).
     - If `kind === "image"`: sniff magic bytes (`PNG` `89 50 4E 47` -> `image/png`, `JPEG` `FF D8 FF` -> `image/jpeg`, `WEBP` `RIFF....WEBP` -> `image/webp`); if unrecognized, throw `new R2StorageError("Unsupported raw base64 signature image format.", 400)`.

6. **`formatBytesReadable(bytes: number): string`**
   - `< 1024`: `${bytes} B`; `< 1024 * 1024`: `${Math.max(1, Math.round(bytes / 1024))} KB`; else `${(bytes / (1024 * 1024)).toFixed(2)} MB`.

7. **`parseReadableFileSizeToBytes(raw?: string | null): number`**
   - For `database-capacity` estimation of R2 objects from `pdf_filesize`: regex `/^([\d.,]+)\s*(B|KB|MB|GB)$/i` -> returns integer bytes (`0` if unparseable).

8. **`safePresignUrl(key?: string | null): Promise<string | undefined>`**
   - If `!key || key.startsWith("p12/") || !isR2Configured()` -> return `undefined`.
   - `try { const res = await createPresignedDownloadUrl({ key }); return res.downloadUrl; } catch (err) { console.warn(...); return undefined; }`
   - **Important**: Do NOT pass `downloadFilename` so the presigned URL renders inline in `<iframe>`/`<img>` and works for `fetch()`.

9. **`resolveDtrR2WriteFields(params)`**
   Signature:
   ```ts
   interface ResolvedDtrWriteFields {
     pdfR2Key: string | null | undefined;
     pdfR2Url: string | null | undefined;
     pdfData: string | null | undefined;
     pdfFileSizeOverride?: string;
     signatureR2Key: string | null | undefined;
     signatureImage: string | null | undefined;
     employeeSignatureR2Key: string | null | undefined;
     employeeSignatureImage: string | null | undefined;
     supervisorSignatureR2Key: string | null | undefined;
     supervisorSignatureImage: string | null | undefined;
     storageProvider: "r2" | "turso" | undefined;
   }

   async function resolveDtrR2WriteFields(params: {
     recordId: string;
     fileName: string;
     isSigningWorkspace: boolean;
     body: any;
     mode: "upsert" | "patch";
   }): Promise<ResolvedDtrWriteFields>
   ```
   Exact steps:
   1. Parse & validate all key/URL/provider inputs (`400`/`403` before `503`):
      - `pdfR2Key = parseIncomingR2Key(body.pdfR2Key ?? body.pdf_r2_key, "pdfR2Key")`
      - `pdfR2Url = parseOptionalR2Url(body.pdfR2Url ?? body.pdf_r2_url, "pdfR2Url")`
      - `signatureR2Key = parseIncomingR2Key(body.signatureR2Key ?? body.signature_r2_key, "signatureR2Key")`
      - `employeeSignatureR2Key = parseIncomingR2Key(body.employeeSignatureR2Key ?? body.employee_signature_r2_key, "employeeSignatureR2Key")`
      - `supervisorSignatureR2Key = parseIncomingR2Key(body.supervisorSignatureR2Key ?? body.supervisor_signature_r2_key, "supervisorSignatureR2Key")`
      - `explicitProvider = parseStorageProvider(body.storageProvider ?? body.storage_provider)`
   2. Parse legacy binary inputs:
      - `rawPdfInput = body.pdfDataUrl ?? body.pdf_data`
      - `parsedPdf = !pdfR2Key ? parseDataUrlOrBase64(rawPdfInput, "pdf") : null`
      - `rawSig = body.signatureImage ?? body.signature_image`
      - `parsedSig = !signatureR2Key ? parseDataUrlOrBase64(rawSig, "image") : null`
      - `rawEmpSig = body.employeeSignatureImage ?? body.employee_signature_image`
      - `parsedEmpSig = !employeeSignatureR2Key ? parseDataUrlOrBase64(rawEmpSig, "image") : null`
      - `rawSupSig = body.supervisorSignatureImage ?? body.supervisor_signature_image`
      - `parsedSupSig = !supervisorSignatureR2Key ? parseDataUrlOrBase64(rawSupSig, "image") : null`
      - Note: if `rawPdfInput` was a non-empty string that is NOT `http(s):`/`blob:`/`key` and `parsedPdf` is null (impossible since `parseDataUrlOrBase64` throws `400` on invalid `data:` or decodes base64; also guard if `typeof rawPdfInput === "string" && rawPdfInput.trim().length > 0 && !pdfR2Key && !parsedPdf` -> throw `400`).
   3. Determine if R2 is required by this write:
      - `const needsR2 = Boolean(pdfR2Key || signatureR2Key || employeeSignatureR2Key || supervisorSignatureR2Key || explicitProvider === "r2" || parsedPdf || parsedSig || parsedEmpSig || parsedSupSig);`
      - If `needsR2`: call `requireR2Config();` -> throws `503` `R2StorageError` with `missingVars` if R2 env vars are missing!
   4. Perform server-side offloads via `putObjectBuffer`:
      - If `parsedPdf`:
        `const folder = params.isSigningWorkspace ? "signing-workspace" : "dtr-pdfs";`
        `const key = buildObjectKey(folder, params.fileName || `${params.recordId}.pdf`, params.recordId);`
        `const putRes = await putObjectBuffer({ key, body: parsedPdf.buffer, contentType: parsedPdf.contentType });`
        `pdfR2Key = putRes.key; pdfR2Url = putRes.publicUrl; pdfFileSizeOverride = formatBytesReadable(putRes.sizeBytes);`
      - If `parsedSig`:
        `const key = buildObjectKey("signatures", `${params.recordId}-sig.${parsedSig.extension}`, params.recordId);`
        `const putRes = await putObjectBuffer({ key, body: parsedSig.buffer, contentType: parsedSig.contentType });`
        `signatureR2Key = putRes.key;`
      - Employee signature deduplication:
        - If `!employeeSignatureR2Key`:
          - If `parsedEmpSig && rawEmpSig && rawSig && rawEmpSig.trim() === rawSig.trim() && signatureR2Key`:
            `employeeSignatureR2Key = signatureR2Key;` (avoid duplicate R2 upload)
          - Else if `parsedEmpSig`:
            upload via `buildObjectKey("signatures", `${params.recordId}-emp-sig.${parsedEmpSig.extension}`, params.recordId)` + `putObjectBuffer` -> `employeeSignatureR2Key = putRes.key`.
          - Else if `params.mode === "upsert" && rawEmpSig === undefined && signatureR2Key`:
            `employeeSignatureR2Key = signatureR2Key;` (preserves existing `:444, 665` inheritance without storing base64).
      - If `parsedSupSig`:
        `const key = buildObjectKey("signatures", `${params.recordId}-sup-sig.${parsedSupSig.extension}`, params.recordId);`
        `const putRes = await putObjectBuffer({ key, body: parsedSupSig.buffer, contentType: parsedSupSig.contentType });`
        `supervisorSignatureR2Key = putRes.key;`
   5. Compute Turso columns to store (zero multi-MB base64 in Turso when R2 is used):
      - `pdfData`: `pdfR2Key ? null : (params.mode === "upsert" ? null : undefined)` (never write `rawPdfInput` to Turso `pdf_data`!)
      - `signatureImage`: `null` (when offloaded or `signatureR2Key` exists, or if `rawSig` was an `http(s)`/`blob:` URL; `undefined` in `"patch"` mode if not touched).
      - Same for `employeeSignatureImage` and `supervisorSignatureImage`.
      - `storageProvider`: `(pdfR2Key || signatureR2Key || employeeSignatureR2Key || supervisorSignatureR2Key || explicitProvider === "r2") ? "r2" : (params.mode === "upsert" ? (explicitProvider || "turso") : explicitProvider)`.

10. **`cleanupUnusedDtrR2Keys(candidateKeys: Iterable<string>): Promise<{ deleted: string[]; retained: string[] }>`**
    - Deduplicate non-empty keys (`Set<string>`).
    - Filter to keys that pass `validateObjectKey` and do NOT start with `"p12/"`.
    - If `!isR2Configured()` -> return `{ deleted: [], retained: validKeys }`.
    - For each `key`:
      ```ts
      const [dtrRef, swRef, genRef] = await Promise.all([
        db.execute({
          sql: `SELECT 1 FROM dtr_storage
                WHERE pdf_r2_key = ?
                   OR signature_r2_key = ?
                   OR employee_signature_r2_key = ?
                   OR supervisor_signature_r2_key = ?
                LIMIT 1`,
          args: [key, key, key, key],
        }),
        db.execute({
          sql: `SELECT 1 FROM signing_workspace_documents
                WHERE pdf_r2_key = ?
                   OR signature_r2_key = ?
                LIMIT 1`,
          args: [key, key],
        }),
        key.startsWith("signatures/")
          ? db.execute({
              sql: `SELECT 1 FROM dtr_generator WHERE signature_r2_key = ? LIMIT 1`,
              args: [key],
            })
          : Promise.resolve({ rows: [] as any[] }),
      ]);
      const stillReferenced = dtrRef.rows.length > 0 || swRef.rows.length > 0 || genRef.rows.length > 0;
      if (stillReferenced) {
        retained.push(key);
        continue;
      }
      try {
        await deleteObject(key);
        deleted.push(key);
      } catch (err) {
        console.warn(`[dtrStorage] Failed deleting unused R2 object "${key}":`, err);
        retained.push(key);
      }
      ```

11. **Updated `async function formatDtrStorageRow(row: any, options?: { includePdf?: boolean })`** (replaces `:70-131`):
    - `const includePdf = options?.includePdf === true;`
    - `const pdfR2Key = row.pdf_r2_key ? String(row.pdf_r2_key) : undefined;`
    - `const pdfR2Url = row.pdf_r2_url ? String(row.pdf_r2_url) : undefined;`
    - `const signatureR2Key = row.signature_r2_key ? String(row.signature_r2_key) : undefined;`
    - `const employeeSignatureR2Key = row.employee_signature_r2_key ? String(row.employee_signature_r2_key) : undefined;`
    - `const supervisorSignatureR2Key = row.supervisor_signature_r2_key ? String(row.supervisor_signature_r2_key) : undefined;`
    - `const hasAnyR2Key = Boolean(pdfR2Key || signatureR2Key || employeeSignatureR2Key || supervisorSignatureR2Key);`
    - `const storageProvider: "r2" | "turso" = row.storage_provider === "r2" || hasAnyR2Key ? "r2" : "turso";`
    - Presign URLs concurrently with `Promise.all`:
      - `pdfUrl = pdfR2Key ? ((await safePresignUrl(pdfR2Key)) ?? pdfR2Url) : undefined`
      - `rawSigUrl = await safePresignUrl(signatureR2Key)`
      - `employeeSignatureUrl = await safePresignUrl(employeeSignatureR2Key)`
      - `signatureUrl = rawSigUrl ?? employeeSignatureUrl`
      - `supervisorSignatureUrl = await safePresignUrl(supervisorSignatureR2Key)`
    - Legacy fallback discipline:
      - `pdfDataUrl`: `includePdf && storageProvider !== "r2" && !pdfR2Key ? (row.pdf_data || undefined) : undefined`
      - `signatureImage`: `(signatureR2Key || employeeSignatureR2Key) ? undefined : (row.signature_image || row.employee_signature_image || undefined)`
      - `employeeSignatureImage`: `employeeSignatureR2Key ? undefined : (row.employee_signature_image || undefined)`
      - `supervisorSignatureImage`: `supervisorSignatureR2Key ? undefined : (row.supervisor_signature_image || undefined)`
    - Returned fields added to object (`:78-130`):
      ```ts
      pdfR2Key,
      pdfR2Url,
      pdfUrl,
      signatureR2Key,
      signatureUrl,
      employeeSignatureR2Key,
      employeeSignatureUrl,
      supervisorSignatureR2Key,
      supervisorSignatureUrl,
      storageProvider,
      ```

---

### 3.4 Endpoint-by-Endpoint Changes

#### A. `GET /` (`server/routes/dtrStorage.ts:134-196`)
- Update SQL `SELECT` (`:139-149`) to:
  ```ts
  const includePdf = req.query.include_pdf === "true";
  const pdfField = includePdf
    ? "CASE WHEN storage_provider = 'r2' OR (pdf_r2_key IS NOT NULL AND pdf_r2_key != '') THEN NULL ELSE pdf_data END AS pdf_data,"
    : "";
  let sql = `SELECT ${pdfField} ${DTR_STORAGE_LEAN_FIELDS} FROM dtr_storage`;
  ```
- Line `:190`: `const records = await Promise.all(result.rows.map((row) => formatDtrStorageRow(row, { includePdf })));`

#### B. `GET /database-capacity` (`server/routes/dtrStorage.ts:199-258`)
- Keep all existing PRAGMA queries (`:201-217`) and all 23 existing response keys (`:229-253`) intact.
- Replace lines `:219-227` query with:
  ```ts
  let dtrStorageRecordCount = 0;
  let dtrStoragePdfBytes = 0;
  let dtrStorageR2RecordCount = 0;
  let dtrStorageTursoRecordCount = 0;
  let r2PdfObjectCount = 0;
  let r2SignatureObjectCount = 0;
  let estimatedR2Bytes = 0;
  try {
    const dtrStat = await db.execute(`
      SELECT
        COUNT(*) as count,
        COALESCE(SUM(length(pdf_data)), 0) as total_pdf_bytes,
        COALESCE(SUM(CASE WHEN storage_provider = 'r2' OR (pdf_r2_key IS NOT NULL AND pdf_r2_key != '') THEN 1 ELSE 0 END), 0) as r2_count,
        COALESCE(SUM(CASE WHEN (storage_provider IS NULL OR storage_provider = 'turso') AND (pdf_r2_key IS NULL OR pdf_r2_key = '') THEN 1 ELSE 0 END), 0) as turso_count,
        COALESCE(SUM(CASE WHEN pdf_r2_key IS NOT NULL AND pdf_r2_key != '' THEN 1 ELSE 0 END), 0) as r2_pdf_count,
        COALESCE(SUM(
          (CASE WHEN signature_r2_key IS NOT NULL AND signature_r2_key != '' THEN 1 ELSE 0 END) +
          (CASE WHEN employee_signature_r2_key IS NOT NULL AND employee_signature_r2_key != '' THEN 1 ELSE 0 END) +
          (CASE WHEN supervisor_signature_r2_key IS NOT NULL AND supervisor_signature_r2_key != '' THEN 1 ELSE 0 END)
        ), 0) as r2_sig_count
      FROM dtr_storage
    `);
    const row = dtrStat.rows[0] || {};
    dtrStorageRecordCount = Number(row.count) || 0;
    dtrStoragePdfBytes = Number(row.total_pdf_bytes) || 0;
    dtrStorageR2RecordCount = Number(row.r2_count) || 0;
    dtrStorageTursoRecordCount = Number(row.turso_count) || 0;
    r2PdfObjectCount = Number(row.r2_pdf_count) || 0;
    r2SignatureObjectCount = Number(row.r2_sig_count) || 0;

    const r2Sizes = await db.execute(`
      SELECT pdf_filesize FROM dtr_storage
      WHERE pdf_r2_key IS NOT NULL AND pdf_r2_key != ''
    `);
    for (const r of r2Sizes.rows) {
      estimatedR2Bytes += parseReadableFileSizeToBytes(r.pdf_filesize ? String(r.pdf_filesize) : null);
    }
  } catch {}
  const r2Status = getR2ConfigStatus();
  ```
- Append additive fields to the `res.json({...})` (`:229-253`):
  ```ts
  dtrStorageR2RecordCount,
  dtrStorageTursoRecordCount,
  r2Storage: {
    configured: r2Status.configured,
    provider: r2Status.provider,
    bucket: r2Status.bucket,
    r2RecordCount: dtrStorageR2RecordCount,
    tursoRecordCount: dtrStorageTursoRecordCount,
    pdfObjectCount: r2PdfObjectCount,
    signatureObjectCount: r2SignatureObjectCount,
    estimatedBytes: estimatedR2Bytes,
    estimatedMb: Number((estimatedR2Bytes / (1024 * 1024)).toFixed(2)),
  },
  storageBreakdown: {
    turso: {
      allocatedBytes,
      allocatedMb: Number((allocatedBytes / (1024 * 1024)).toFixed(2)),
      recordCount: dtrStorageTursoRecordCount,
      inlinePdfBytes: dtrStoragePdfBytes,
      inlinePdfMb: Number((dtrStoragePdfBytes / (1024 * 1024)).toFixed(2)),
    },
    r2: {
      configured: r2Status.configured,
      bucket: r2Status.bucket,
      recordCount: dtrStorageR2RecordCount,
      pdfObjectCount: r2PdfObjectCount,
      signatureObjectCount: r2SignatureObjectCount,
      estimatedBytes: estimatedR2Bytes,
      estimatedMb: Number((estimatedR2Bytes / (1024 * 1024)).toFixed(2)),
    },
  },
  ```

#### C. `GET /:id` (`server/routes/dtrStorage.ts:261-278`)
- Line `:273`: `return res.json({ success: true, record: await formatDtrStorageRow(result.rows[0], { includePdf: true }) });`
- Note: For `'r2'` rows, `formatDtrStorageRow` returns `pdfR2Key`, `pdfR2Url`, presigned `pdfUrl`, `signatureR2Key`, `signatureUrl`, `employeeSignatureR2Key`, `employeeSignatureUrl`, `supervisorSignatureR2Key`, `supervisorSignatureUrl`, `storageProvider: "r2"`, and omits `pdfDataUrl` (`undefined`). Only legacy `'turso'` rows with no `pdf_r2_key` receive `pdfDataUrl`.

#### D. `POST /batch` (`server/routes/dtrStorage.ts:281-499`)
- Pre-fetch (`:300-308`): Extend `SELECT` to:
  `SELECT id, pdf_filename, pdf_r2_key, signature_r2_key, employee_signature_r2_key, supervisor_signature_r2_key FROM dtr_storage WHERE id IN (${placeholders})`
  Store both `existingFileNamesMap` and `existingR2KeysMap`.
- Async item preparation (bounded concurrency, e.g., 5):
  - Resolve `recordId` and `resolvedBatchFileName` first (`:316-347`).
  - Call `await resolveDtrR2WriteFields({ recordId, fileName: resolvedBatchFileName, isSigningWorkspace, body, mode: "upsert" })`.
  - **Critical**: If `resolveDtrR2WriteFields` throws `R2StorageError` (`400`, `403`, `503`), abort the request and return `handleDtrRouteError(res, err, "Batch save error in dtr_storage")` (so missing R2 config returns HTTP `503`, invalid keys `400`, `p12/` `403`).
- Update `INSERT INTO dtr_storage` (`:350-453`) to include the 6 R2 columns (`pdf_r2_key, pdf_r2_url, signature_r2_key, employee_signature_r2_key, supervisor_signature_r2_key, storage_provider`) and update `ON CONFLICT(id) DO UPDATE SET`:
  ```sql
  pdf_filesize = COALESCE(excluded.pdf_filesize, dtr_storage.pdf_filesize),
  pdf_r2_key = COALESCE(excluded.pdf_r2_key, dtr_storage.pdf_r2_key),
  pdf_r2_url = COALESCE(excluded.pdf_r2_url, dtr_storage.pdf_r2_url),
  pdf_data = CASE
    WHEN excluded.storage_provider = 'r2' OR excluded.pdf_r2_key IS NOT NULL THEN NULL
    ELSE COALESCE(excluded.pdf_data, dtr_storage.pdf_data)
  END,
  signature_r2_key = COALESCE(excluded.signature_r2_key, dtr_storage.signature_r2_key),
  signature_image = CASE
    WHEN excluded.signature_r2_key IS NOT NULL THEN NULL
    ELSE COALESCE(excluded.signature_image, dtr_storage.signature_image)
  END,
  employee_signature_r2_key = COALESCE(excluded.employee_signature_r2_key, dtr_storage.employee_signature_r2_key),
  employee_signature_image = CASE
    WHEN excluded.employee_signature_r2_key IS NOT NULL THEN NULL
    ELSE COALESCE(excluded.employee_signature_image, dtr_storage.employee_signature_image)
  END,
  supervisor_signature_r2_key = COALESCE(excluded.supervisor_signature_r2_key, dtr_storage.supervisor_signature_r2_key),
  supervisor_signature_image = CASE
    WHEN excluded.supervisor_signature_r2_key IS NOT NULL THEN NULL
    ELSE COALESCE(excluded.supervisor_signature_image, dtr_storage.supervisor_signature_image)
  END,
  storage_provider = CASE
    WHEN excluded.pdf_r2_key IS NOT NULL
      OR excluded.signature_r2_key IS NOT NULL
      OR excluded.employee_signature_r2_key IS NOT NULL
      OR excluded.supervisor_signature_r2_key IS NOT NULL
      OR excluded.storage_provider = 'r2' THEN 'r2'
    ELSE COALESCE(dtr_storage.storage_provider, excluded.storage_provider, 'turso')
  END,
  ```
- After DB batch/fallback writes succeed, collect any replaced R2 keys (where `oldKey` in `existingR2KeysMap` differs from newly saved non-null `newKey`) and call `await cleanupUnusedDtrR2Keys(replacedKeys)` (best-effort).

#### E. `POST /` (`server/routes/dtrStorage.ts:502-735`)
- Extend the pre-existing lookup (`:555-558`) to:
  `SELECT pdf_filename, pdf_r2_key, signature_r2_key, employee_signature_r2_key, supervisor_signature_r2_key FROM dtr_storage WHERE id = ?`
  Save `existingRow` for both `finalFileName` and replaced-key cleanup.
- Resolve `finalFileName` (`:552-568`).
- Call `const r2Fields = await resolveDtrR2WriteFields({ recordId, fileName: finalFileName, isSigningWorkspace, body, mode: "upsert" });` (errors handled by `handleDtrRouteError` -> `400` / `403` / `503`).
- Update `INSERT ... ON CONFLICT(id) DO UPDATE SET` (`:571-674`) with the same R2 columns and `CASE` rules as `POST /batch` above.
- If `existingRow` had R2 keys that were replaced by different non-null keys in `r2Fields`, run `await cleanupUnusedDtrR2Keys(replacedKeys)`.
- Instead of manually building `formattedRecord` (`:676-717`) without DB-coalesced R2 columns, query back:
  ```ts
  const savedRes = await db.execute({
    sql: `SELECT ${DTR_STORAGE_LEAN_FIELDS} FROM dtr_storage WHERE id = ?`,
    args: [recordId],
  });
  const formattedRecord = savedRes.rows.length > 0
    ? await formatDtrStorageRow(savedRes.rows[0], { includePdf: false })
    : /* fallback object */;
  ```
- Broadcast `INSERT` SSE (`:720-724`) and return `{ success: true, message: ..., record: formattedRecord }`.

#### F. `PATCH /:id` (`server/routes/dtrStorage.ts:738-778`)
1. First fetch existing row:
   ```ts
   const existingRes = await db.execute({
     sql: `SELECT id, pdf_filename, module, pdf_r2_key, signature_r2_key, employee_signature_r2_key, supervisor_signature_r2_key
           FROM dtr_storage WHERE id = ? LIMIT 1`,
     args: [id],
   });
   if (existingRes.rows.length === 0) {
     return res.status(404).json({ success: false, error: "Record not found" });
   }
   const existingRow = existingRes.rows[0];
   ```
   (Returning `404` before `resolveDtrR2WriteFields` avoids uploading orphaned R2 objects for nonexistent records.)
2. Resolve R2/offload fields:
   - `const fileName = String(body.pdfFileName || body.pdf_filename || existingRow.pdf_filename || `${id}.pdf`);`
   - `const isSigningWorkspace = String(body.module || existingRow.module || "").toUpperCase() === "SIGNING_WORKSPACE";`
   - `const r2Fields = await resolveDtrR2WriteFields({ recordId: id, fileName, isSigningWorkspace, body, mode: "patch" });`
3. Build dynamic `UPDATE dtr_storage SET ... WHERE id = ?`:
   - Keep `status`, `remarks` (`COALESCE` / explicit when `!== undefined`).
   - Support optional `pdfFileName`, `pdfFileSize` (or `r2Fields.pdfFileSizeOverride`), `hasP12`, `signerName`, `employeeHasP12`, `employeeSignerName`, `supervisorHasP12`.
   - When `r2Fields.pdfR2Key !== undefined`: `pdf_r2_key = ?`, `pdf_data = NULL`, `storage_provider = 'r2'`.
   - When `r2Fields.pdfR2Url !== undefined`: `pdf_r2_url = ?`.
   - When `r2Fields.signatureR2Key !== undefined`: `signature_r2_key = ?`, `signature_image = NULL`, `storage_provider = 'r2'`.
   - When `r2Fields.employeeSignatureR2Key !== undefined`: `employee_signature_r2_key = ?`, `employee_signature_image = NULL`, `storage_provider = 'r2'`.
   - When `r2Fields.supervisorSignatureR2Key !== undefined`: `supervisor_signature_r2_key = ?`, `supervisor_signature_image = NULL`, `storage_provider = 'r2'`.
   - When `r2Fields.storageProvider !== undefined` (and not already set above): `storage_provider = ?`.
4. After `UPDATE`, collect any replaced R2 keys (where `existingRow.<col>` is non-empty and differs from non-null `r2Fields.<col>`) and call `await cleanupUnusedDtrR2Keys(replacedKeys)`.
5. Re-fetch `SELECT ${DTR_STORAGE_LEAN_FIELDS} FROM dtr_storage WHERE id = ?`, format with `await formatDtrStorageRow(updated.rows[0], { includePdf: false })`, broadcast `UPDATE` SSE, and return `{ success: true, record: formattedRecord }`.

#### G. `DELETE /:id` (`server/routes/dtrStorage.ts:781-800`)
1. Fetch candidate R2 keys before deleting:
   ```ts
   const existingRes = await db.execute({
     sql: `SELECT pdf_r2_key, signature_r2_key, employee_signature_r2_key, supervisor_signature_r2_key
           FROM dtr_storage WHERE id = ? LIMIT 1`,
     args: [id],
   });
   const candidateKeys: string[] = [];
   if (existingRes.rows.length > 0) {
     const row = existingRes.rows[0];
     for (const col of [
       row.pdf_r2_key,
       row.signature_r2_key,
       row.employee_signature_r2_key,
       row.supervisor_signature_r2_key,
     ]) {
       if (typeof col === "string" && col.trim()) {
         candidateKeys.push(col.trim());
       }
     }
   }
   ```
2. Delete row from `dtr_storage`:
   ```ts
   await db.execute({
     sql: "DELETE FROM dtr_storage WHERE id = ?",
     args: [id],
   });
   ```
3. Clean up only unreferenced R2 objects:
   ```ts
   const r2Cleanup = candidateKeys.length > 0
     ? await cleanupUnusedDtrR2Keys(candidateKeys)
     : { deleted: [], retained: [] };
   ```
4. Broadcast `DELETE` SSE (`:790-793`) and return `{ success: true, message: "DTR storage record deleted successfully", r2Cleanup }`.

---

## 4. Caveats
- **Legacy `POST /` without PDF or R2 keys**: Metadata-only `POST /` (e.g., structured DTR `rows_json` without `pdfDataUrl` and without `*_r2_key`) continues to save with `storage_provider = 'turso'` even if R2 is not configured; only requests supplying `pdfDataUrl`, signature data URLs, `*_r2_key`, or `storageProvider: "r2"` require R2 (`503`). If M2 strictly wants every `POST /` to require R2 regardless of payload, that single condition in `resolveDtrR2WriteFields` can be tightened, though `DtrUploadModal.tsx:273` can submit generated DTR rows without an uploaded PDF.
- **No batch delete endpoint in `dtrStorage.ts`**: Verified lines `1-801` contain only `DELETE /:id` (no `bulk-delete` route exists in `dtrStorage.ts`). If one is added later, reuse `cleanupUnusedDtrR2Keys`.
- **In-flight concurrent dual-write race**: `SigningWorkspace.tsx:5379, 5544, 5690` writes to `signing_workspace_documents` and `dtr_storage` sequentially/concurrently. Because `cleanupUnusedDtrR2Keys` runs after DB mutations and checks both tables, shared keys are preserved whenever either table still references them.
- **Database capacity R2 byte estimate**: Because `server/services/r2Storage.ts` is owned by M1 and does not expose `ListObjectsV2`, `database-capacity` reports exact R2 record/object counts from `dtr_storage` plus `estimatedBytes` parsed from `pdf_filesize`, alongside exact Turso PRAGMA and `SUM(length(pdf_data))` metrics.
- **Test files & `.env` not inspected**: Per `demo` integrity mode, no files under `tests/` or `.env` were read.

---

## 5. Conclusion
`server/routes/dtrStorage.ts` should be updated using the exact helper functions and endpoint modifications in Section 3 so that:
1. All writes (`POST /`, `POST /batch`, `PATCH /:id`) accept and validate R2 keys (`400` invalid, `403` `p12/`), offload legacy `pdfDataUrl` and signature data URLs to R2 via `putObjectBuffer`, store `NULL` in Turso base64 columns when R2 is active, and fail explicitly with `503` when R2 is unconfigured for uploads/offloads.
2. All reads (`GET /`, `GET /:id`, `GET /?include_pdf=true`, `POST /`, `PATCH /:id`) return R2 keys, presigned inline URLs (`pdfUrl`, `signatureUrl`, `employeeSignatureUrl`, `supervisorSignatureUrl`), and `storageProvider`, omitting `pdfDataUrl` for R2 records and keeping `pdf_data` read fallback strictly for legacy `'turso'` rows.
3. `GET /database-capacity` preserves all existing `DatabaseCapacity` fields while adding Turso vs R2 breakdown metrics.
4. `DELETE /:id` (and R2 key replacement on upserts/patches) checks `dtr_storage`, `signing_workspace_documents`, and `dtr_generator` before calling `deleteObject`, guaranteeing shared-key safety.

---

## 6. Verification Method
After implementing the changes in `server/routes/dtrStorage.ts`:
1. **TypeScript check & build** (from `c:\Users\Ace\Desktop\Project\DICT Sys\dict-monitoring`):
   - `npm run lint` (`tsc --noEmit`) — must pass with 0 errors.
   - `npm run build` — must succeed cleanly.
2. **Static & contract inspection** of `server/routes/dtrStorage.ts`:
   - Confirm `DTR_STORAGE_LEAN_FIELDS` includes all 6 R2 columns from `server/schema.ts:616-621`.
   - Confirm `GET /database-capacity` remains registered before `GET /:id`, and `POST /batch` remains registered before `POST /`.
   - Confirm `createPresignedDownloadUrl` is called without `downloadFilename` so inline PDF/image viewing works.
   - Confirm `p12/` keys are rejected with `403` and invalid keys with `400` before `requireR2Config()` (`503`).
   - Confirm `cleanupUnusedDtrR2Keys` queries both `dtr_storage` and `signing_workspace_documents` (plus `dtr_generator` for `signatures/`) after `DELETE FROM dtr_storage` and before `deleteObject`.
3. **Behavioral checks** (via local server or M4 E2E suite):
   - `POST /` with `pdfDataUrl` when R2 env vars are missing -> `503` with `missingVars`; `pdf_data` is not written to Turso.
   - `POST /` with `pdfR2Key: "p12/secret.p12"` -> `403`; with `"../bad"` -> `400`.
   - `POST /` & `POST /batch` with `pdfDataUrl` when R2 is configured -> uploads to R2, stores `pdf_r2_key` and `storage_provider = 'r2'`, leaves `pdf_data IS NULL`.
   - `GET /` (lean) & `GET /:id` / `GET /?include_pdf=true` -> `'r2'` rows return presigned `pdfUrl` & `signatureUrl` and omit `pdfDataUrl`; legacy `'turso'` rows return `pdfDataUrl` on `GET /:id` & `include_pdf=true`.
   - `DELETE /:id` on a row whose `pdf_r2_key` also exists in `signing_workspace_documents` -> DB row deleted, R2 object retained; deleting the last reference -> R2 object deleted.
