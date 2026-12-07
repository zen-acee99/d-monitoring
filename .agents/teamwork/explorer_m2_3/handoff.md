# Handoff Report — M2 Explorer 3 (`explorer_m2_3`): Feature F6 (`server/routes/dtrGenerator.ts` & `server/services/pnpkiSigningService.ts`)

**Summary**: `server/routes/dtrGenerator.ts` currently stores and reads raw `.p12` keystores and signature images as Turso base64 strings (`p12`, `image_digiSigned`), filters lookups by `p12 IS NOT NULL`, and only accepts/returns base64 PDFs on `POST /sign-pdf`, while `server/services/pnpkiSigningService.ts:1269` has a live `TS2448` / runtime TDZ bug (`uniqueRects` used before its declaration at line `1315`). Below is the complete, line-referenced implementation blueprint to migrate both files to Cloudflare R2 (`p12/` private keystores, `signatures/` images, `sourceR2Key` -> `targetR2Key` server-to-R2 signing) while preserving legacy `'turso'` read fallback and strictly forbidding client exposure of `.p12` bytes or presigned `.p12` URLs.

---

## 1. Observation

### 1.1 Existing Schema (`server/schema.ts`)
- `server/schema.ts:535-558`: `dtr_generator` already includes M1-added columns and indexes:
  - `p12 TEXT`, `p12_filename TEXT`, `p12_filesize INTEGER`, `p12_password TEXT`, `image_digiSigned TEXT`
  - `p12_r2_key TEXT` (`line 545`, `ensureColumnExists` at `line 552`)
  - `signature_r2_key TEXT` (`line 546`, `ensureColumnExists` at `line 553`)
  - `storage_provider TEXT DEFAULT 'turso'` (`line 547`, `ensureColumnExists` at `line 554`)
  - Indexes (`lines 555-557`): `idx_dtr_generator_user_id`, `idx_dtr_generator_p12_r2_key`, `idx_dtr_generator_storage_provider`.

### 1.2 Available M1 R2 Primitives (`server/services/r2Storage.ts`)
- `isR2Configured(): boolean` (`line 310`), `requireR2Config(): ResolvedR2Config` (`line 314`, throws `R2StorageError(..., 503, missingVars)` when missing/invalid).
- `R2StorageError` (`lines 151-161`): carries `statusCode` and optional `missingVars`.
- `validateFolder(folder)` (`line 414`) and `validateObjectKey(rawKey)` (`line 547`): validates against `R2_ALLOWED_FOLDERS` (`"dtr-pdfs"`, `"signing-workspace"`, `"signatures"`, `"p12"`, `"assets"`) and rejects traversal/control chars (`400`).
- `buildObjectKey(folder, filename, entityId?)` (`line 476`): builds `${folder}/${safeEntityId}/${ts}-${rand}-${safeFilename}` for private folders.
- `R2_ALLOWED_CONTENT_TYPES_BY_FOLDER` (`lines 73-101`):
  - `p12`: `"application/x-pkcs12"`, `"application/pkcs12"`, `"application/octet-stream"`.
  - `signatures`: `"image/png"`, `"image/jpeg"`, `"image/webp"` (note: `"image/jpg"` is NOT in the set and `"image/svg+xml"` is rejected at `line 130-138`).
  - `dtr-pdfs`: `"application/pdf"`.
  - `signing-workspace`: `"application/pdf"`, `.doc`, `.docx`.
- `putObjectBuffer(input)` (`line 694`), `getObjectBuffer(rawKey)` (`line 752`, throws `404` `R2StorageError` if missing), `deleteObject(rawKey)` (`line 809`).
- `createPresignedDownloadUrl({ key, downloadFilename?, expiresIn? })` (`line 647`): explicitly rejects `p12/` keys with `403` (`lines 652-657`).

### 1.3 Current `server/routes/dtrGenerator.ts` (768 lines)
- **Imports (`lines 1-11`)**: No R2 service imports yet.
- **`formatDtrGeneratorRow(row, includeP12 = true)` (`lines 16-32`)**:
  - Returns `p12: includeP12 ? (row.p12 || null) : null` (`line 21`), `hasP12: Boolean(row.p12)` (`line 26`), `image_digiSigned: row.image_digiSigned || null` (`line 27`), `hasImageDigiSigned: Boolean(row.image_digiSigned)` (`line 28`).
  - Does not return `signatureR2Key`, `signatureUrl`, or `storageProvider`.
- **`GET /` (`lines 60-101`)**:
  - Sets `includeP12 = Boolean(user_Id)` (`line 85`), so `GET /?user_Id=...` currently returns raw `p12` base64 (`row.p12`)!
- **`GET /:id` (`lines 104-134`)**:
  - Calls `formatDtrGeneratorRow(result.rows[0])` (`lines 116, 126`) with default `includeP12 = true`, returning raw `p12` base64!
- **`POST /` (`lines 137-361`)**:
  - Only create/update route in `dtrGenerator.ts` (no `PUT`/`PATCH` routes exist).
  - Accepts `{ id, user_Id, Name, p12, p12_filename, p12_filesize, p12_password, image_digiSigned, clear_p12, email }` (`line 139`).
  - Validates `Name` (`line 141`), `p12` string length (`<= 14_000_000`) and `.p12`/`.pfx` extension (`lines 155-165`), `image_digiSigned` length (`<= 7_000_000`, `lines 167-174`).
  - Auto-resolves `cleanUserId` from `getSignerIdentityFromP12(cleanP12, rawPwd)` (`lines 177-193`) or `Name` (`lines 195-205`), then verifies user exists in `administration` / `users` / `DEFAULT_USERS` (`lines 207-262`, `403` if unregistered).
  - `UPDATE` (`lines 281-317`) and `INSERT` (`lines 332-345`) write raw `p12` and `image_digiSigned` directly to Turso and ignore R2 columns.
- **`POST /p12-identity` (`lines 364-425`)**:
  - Queries `dtr_generator` by `id = ? OR user_Id = ?` (`lines 378-381`) and only reads `row.p12` (`lines 385-387`), ignoring `row.p12_r2_key`.
- **`POST /sign-pdf` (`lines 428-742`)**:
  - Requires `pdfBase64` (`lines 451-453`); does not accept `sourceR2Key`, `targetR2Key`, `uploadToR2`, or `targetFolder`.
  - Resolves `.p12` and `image_digiSigned` across 4 lookup paths (`lines 563-638`):
    - Path 1 (`lines 565-580`): by `profileId || user_Id` -> reads `row.p12` and `row.image_digiSigned` only.
    - Path 2 (`lines 582-597`): `WHERE p12 IS NOT NULL AND ...` (`line 583`) + fuzzy `matchNames`.
    - Path 3 (`lines 602-618`): `WHERE (Name LIKE ? OR user_Id LIKE ?) AND p12 IS NOT NULL LIMIT 1` (`line 604`).
    - Path 4 (`lines 621-637`): `WHERE id = 'dtr-sig-sup-01' AND p12 IS NOT NULL LIMIT 1` (`line 623`).
  - Calls `signPdfBuffer(Buffer.from(pdfBase64, "base64"), p12ToUse, passwordToUse, ...)` (`lines 696-715`) and always returns `signedPdfBase64` (`line 719`).
- **`DELETE /:id` (`lines 745-767`)**:
  - Deletes row from `dtr_generator` (`lines 757-760`) without deleting any R2 objects.

### 1.4 Current `server/services/pnpkiSigningService.ts` (2015 lines) & Typecheck
- Running `npx tsc --noEmit --target ES2022 --module NodeNext --moduleResolution NodeNext --skipLibCheck --esModuleInterop server/routes/dtrGenerator.ts server/services/pnpkiSigningService.ts` produced:
  - `server/services/pnpkiSigningService.ts(1269,3): error TS2448: Block-scoped variable 'uniqueRects' used before its declaration.`
- Inspection of `server/services/pnpkiSigningService.ts`:
  - `line 1269`: `uniqueRects.forEach(() => { ... })` executes inside `appendSignatureIncremental` before `const uniqueRects = ...` is declared at `line 1315` (`lines 1314-1324`).
  - `lines 122-225` (`getSignerIdentityFromP12`, `parseP12Certificate`) and `lines 1601-2014` (`signPdfBuffer`) only accept `p12Base64: string` and decode via `forge.util.decode64` (`line 127`) and `Buffer.from(cleanBase64, "base64")` (`line 1990`).
  - `appendSignatureIncremental` (`line 1229`) checks `visualOptions.signatureImage.includes("image/jpeg") || ...` and calls `tempDoc.embedPng(imgBuf)` when `!isJpg`; `signPdfBuffer` (`lines 1791-1794`) handles both PNG and JPG base64/data URLs.

### 1.5 Frontend Caller Expectations (`src/` — Read-Only Verification)
- `DtrGenerator.tsx:500-530, 1072-1123`, `SystemSettings.tsx:505-542`, `GatePassModule.tsx:472-495`: all handle `p12 === null` when `hasP12 === true` and `p12_filename` is present, and call `dtrGeneratorApi.getP12Identity({ profileId, user_Id })` instead of parsing `.p12` client-side.
- `SystemSettings.tsx:671-679` (`handleClearSignatureImage`) and `DtrGenerator.tsx:799-808, 1141-1151` pass `image_digiSigned: null` when they don't have a signature image (even during `clear_p12`), so `image_digiSigned: null` must remain non-destructive (`COALESCE`) unless an explicit clear flag (`clear_signature` / `clear_image`) is sent.

---

## 2. Logic Chain

1. **Enforce R2-first writes & `503` on missing R2 config (`POST /`)**:
   - Per `PROJECT.md:10` and `PROJECT.md:73`, all new `.p12` and signature image uploads go to R2 (`p12/` and `signatures/`), and missing R2 configuration must return HTTP `503` via `requireR2Config()` (`r2Storage.ts:314`).
   - Running input validation (`400`) and `requireR2Config()` (`503`) before DB persistence ensures unconfigured environments fail explicitly with `503` (`{ success: false, error, missingVars }`).
   - Decoding base64/data-URL `.p12` and signature payloads into `Buffer`s and calling `putObjectBuffer` stores binary objects in R2 while writing `NULL` to `p12` and `image_digiSigned` in Turso (`storage_provider = 'r2'`).
   - Normalizing `"image/jpg"` -> `"image/jpeg"` and sniffing magic bytes when no `data:` MIME prefix exists avoids `validateContentType` `400` rejections in `r2Storage.ts:80, 140-146`.

2. **Never leak `.p12` material (`GET /`, `GET /:id`, `POST /`)**:
   - `PROJECT.md:8, 74` and `r2Storage.ts:652` establish that `p12/` objects are strictly server-only.
   - Therefore `formatDtrGeneratorRow` must ALWAYS return `p12: null`, must NEVER call `createPresignedDownloadUrl` on `p12_r2_key`, and must NEVER return `p12Url` or raw `.p12` bytes.
   - Setting `hasP12: Boolean(row.p12_r2_key || row.p12)` preserves compatibility with all frontend checks (`DtrGenerator.tsx`, `SystemSettings.tsx`, `GatePassModule.tsx`, `SigningWorkspace.tsx`, `dtrVectorPdf.ts`).
   - Returning `signatureR2Key`, presigned `signatureUrl` (via `createPresignedDownloadUrl` when `row.signature_r2_key` is present and `isR2Configured()`), and `storageProvider` satisfies `GET /` & `GET /:id` contracts while keeping `image_digiSigned` fallback for legacy `'turso'` rows.

3. **R2-first + Turso-fallback resolution for identity & signing (`POST /p12-identity`, `POST /sign-pdf`)**:
   - Updating the 3 `WHERE ... p12 IS NOT NULL` queries in `dtrGenerator.ts:583, 604, 623` to `(p12 IS NOT NULL OR p12_r2_key IS NOT NULL)` prevents R2-backed profiles (where `p12` is `NULL`) from becoming invisible during name/supervisor/fuzzy lookups.
   - Resolving `.p12` via `getObjectBuffer(row.p12_r2_key)` first and falling back to `row.p12` (and `row.signature_r2_key` -> data URL first, falling back to `row.image_digiSigned`) supports both R2 and legacy Turso rows cleanly.
   - Extending `pnpkiSigningService.ts` (`getSignerIdentityFromP12`, `parseP12Certificate`, `signPdfBuffer`) to accept `string | Buffer` eliminates unnecessary `Buffer -> base64 -> Buffer` conversions on server-side R2 signing.

4. **Server-to-R2 PDF signing (`POST /sign-pdf`)**:
   - When `sourceR2Key` is supplied, reading the source PDF via `getObjectBuffer` (rejecting `p12/` and `signatures/` source keys) and writing `signedBuffer` directly to R2 via `putObjectBuffer` keeps multi-MB PDFs off Vercel's 4.5 MB JSON request/response path (`PROJECT.md:5, 8, 75`).
   - Returning `{ success: true, signedR2Key, signedPdfUrl, expiresIn, sizeBytes, signerName, ... }` and omitting `signedPdfBase64` when uploaded to R2 (unless `includeBase64 === true` / `returnBase64 === true`) keeps responses lean while still supporting legacy `pdfBase64` callers when neither `sourceR2Key`, `targetR2Key`, nor `uploadToR2` is set.

5. **Fix `uniqueRects` TDZ / `TS2448` (`pnpkiSigningService.ts:1269`) and safe R2 `DELETE` cleanup**:
   - Moving the pure computation of `uniqueRects` (`lines 1314-1324`) above `line 1267` fixes both `TS2448` and the runtime `ReferenceError` on incremental signing (`appendSignatureIncremental`).
   - On `DELETE /:id` (and on key replacement/`clear_p12` in `POST /`), checking reference counts across `dtr_generator` (for `p12_r2_key` / `signature_r2_key`) and `dtr_storage` + `signing_workspace_documents` (for `signature_r2_key`) before calling `deleteObject` prevents breaking other records that share a key.

---

## 3. Caveats

- Integrity mode `demo`: no files under `tests/` (`tests/r2/**` or existing tests) or `.env` were read.
- `server/routes/dtrStorage.ts` and `server/routes/signingWorkspace.ts` are explored separately by `explorer_m2_1` and `explorer_m2_2`; cross-table shared-key deletion checks on `signature_r2_key` assume the M1 schema columns (`dtr_storage.signature_r2_key`, `dtr_storage.employee_signature_r2_key`, `dtr_storage.supervisor_signature_r2_key`, `signing_workspace_documents.signature_r2_key`) from `server/schema.ts:618-620, 751`.
- Notice `server/routes/dtrGenerator.ts` has no `PUT` or `PATCH` routes; `POST /` is the sole upsert endpoint.
- Existing `M3` frontend files (`SigningWorkspace.tsx:4467`, `dtrVectorPdf.ts`, `DtrGenerator.tsx`, `SystemSettings.tsx`) are out of M2 write scope (`PROJECT.md:79-80`); M2 changes in `dtrGenerator.ts` must keep backwards compatibility with legacy `pdfBase64` callers until M3 updates them.
- In `pnpkiSigningService.ts:1334`, `const parentFieldNum = isMultiWidget ? nextFreeObj++ : 0;` is currently unused (comment at `line 1438` notes signatures are independent); removing that dead allocation is optional and low-risk.

---

## 4. Conclusion — Exact Implementation Blueprint

### Part A: `server/services/pnpkiSigningService.ts`

1. **Fix `TS2448` / TDZ `ReferenceError` in `appendSignatureIncremental` (`lines 1265-1324`)**:
   - Move `seenRectKeys` and `uniqueRects` computation (`lines 1314-1324`) to immediately after `let nextFreeObj = maxObj + 1;` (`line 1265`) and before `// 1. Signature Dictionary Objects` (`line 1267`):
     ```ts
     let nextFreeObj = maxObj + 1;

     // Deduplicate signature bounding boxes up front (needed for both Sig dicts and Widget annots)
     const seenRectKeys = new Set<string>();
     const uniqueRects: { minX: number; minY: number; maxX: number; maxY: number; bboxW: number; bboxH: number }[] = [];
     const rawList = (sigRects && sigRects.length > 0) ? sigRects : [[98, 218, 122, 26] as [number, number, number, number]];
     for (const r of rawList) {
       const box = normalizeSignatureBoundingBox(r);
       const key = `${box.minX},${box.minY},${box.maxX},${box.maxY}`;
       if (!seenRectKeys.has(key)) {
         seenRectKeys.add(key);
         uniqueRects.push(box);
       }
     }

     // 1. Signature Dictionary Objects (one for each rect)
     const sigDictObjNums: number[] = [];
     uniqueRects.forEach(() => { ... });
     ```
   - Keep `const newWidgetRefs: string[] = [];` at `line 1313` and remove the now-moved `seenRectKeys`/`uniqueRects`/`rawList` loop (`lines 1314-1324`).

2. **Accept `string | Buffer` for `.p12` input (`lines 122-130`, `223-225`, `1601-1622`, `1989-1992`)**:
   - Add helper above `getSignerIdentityFromP12` (`line 117`):
     ```ts
     function p12InputToBuffer(p12Input: string | Buffer): Buffer {
       if (Buffer.isBuffer(p12Input)) {
         if (p12Input.length === 0) {
           throw new Error("Empty .p12 certificate buffer.");
         }
         return p12Input;
       }
       const cleanBase64 = String(p12Input || "").replace(/^data:.*?;base64,/, "").trim();
       if (!cleanBase64) {
         throw new Error("Empty .p12 certificate data.");
       }
       return Buffer.from(cleanBase64, "base64");
     }
     ```
   - Update `getSignerIdentityFromP12(p12Input: string | Buffer, password?: string): SignerIdentity` (`lines 122-129`):
     ```ts
     const p12Buf = p12InputToBuffer(p12Input);
     const p12Der = p12Buf.toString("binary");
     const p12Asn1 = forge.asn1.fromDer(p12Der);
     const p12 = forge.pkcs12.pkcs12FromAsn1(p12Asn1, false, password || "");
     ```
   - Update `parseP12Certificate(p12Input: string | Buffer, password?: string)` (`line 223`).
   - Update `signPdfBuffer(pdfBuffer: Buffer, p12Input: string | Buffer, password?: string, options?: ...)` (`lines 1601-1604`):
     - Line `1621`: `const signerIdentity = getSignerIdentityFromP12(p12Input, password);`
     - Lines `1989-1992`:
       ```ts
       const p12DerBuffer = p12InputToBuffer(p12Input);
       const signer = new P12Signer(p12DerBuffer, { passphrase: password || "" });
       ```
   - *(Optional)* Also accept `signatureImage?: string | Buffer` in `signPdfBuffer` and `appendSignatureIncremental`: if `Buffer.isBuffer(signatureImage)`, convert once or decode directly via `embedPng`/`embedJpg` depending on PNG magic bytes (`0x89 0x50 0x4E 0x47`).

---

### Part B: `server/routes/dtrGenerator.ts`

#### B.1 New Imports (`lines 1-12`)
```ts
import {
  isR2Configured,
  requireR2Config,
  validateFolder,
  validateObjectKey,
  buildObjectKey,
  putObjectBuffer,
  getObjectBuffer,
  deleteObject,
  createPresignedDownloadUrl,
  R2StorageError,
} from "../services/r2Storage.js";
```

#### B.2 Shared Helpers to Add (`after line 13`)
1. **`handleDtrGeneratorError(res: Response, error: unknown, fallbackMessage: string)`**:
   - If `error instanceof R2StorageError`: return `res.status(error.statusCode).json({ success: false, error: error.message, ...(error.missingVars ? { missingVars: error.missingVars } : {}) })`.
   - Else return `res.status(500).json({ success: false, error: (error as any)?.message || fallbackMessage })`.

2. **`parseBase64DataUrl(raw: string, defaultMime: string): { buffer: Buffer; mimeType: string }`**:
   - Matches `^data:([^;]+);base64,(.+)$` (dotall) -> strips whitespace, decodes `Buffer.from(b64, "base64")`.
   - Normalizes `image/jpg` -> `image/jpeg`.
   - When no `data:` prefix is present, sniffs magic bytes for images (`89 50 4E 47` -> `image/png`, `FF D8 FF` -> `image/jpeg`, `52 49 46 46 .. 57 45 42 50` -> `image/webp`) or uses `defaultMime`.

3. **`bufferToImageDataUrl(buffer: Buffer, contentType?: string): string`**:
   - Normalizes `contentType` (fallback by magic bytes, default `"image/png"`) and returns `data:${mime};base64,${buffer.toString("base64")}`.

4. **`validateScopedR2Key(rawKey: unknown, expectedPrefixes: string[], label: string, forbidP12Status = 400): string`**:
   - Calls `const key = validateObjectKey(rawKey);` (`400` on invalid/traversal).
   - If `key.startsWith("p12/") && !expectedPrefixes.includes("p12/")`: throws `new R2StorageError(\`Forbidden ${label}: private p12 keys cannot be accessed here.\`, forbidP12Status)`.
   - If `!expectedPrefixes.some((p) => key.startsWith(p))`: throws `new R2StorageError(\`Invalid ${label}: must reside under ${expectedPrefixes.join(" or ")}.\`, 400)`.
   - Returns `key`.

5. **`resolveRowSigningAssets(row: any, opts: { needP12: boolean; needSigImg: boolean }): Promise<{ p12Data?: string | Buffer; sigImage?: string }>`**:
   - For `.p12` (when `opts.needP12`):
     - If `row.p12_r2_key`: call `const obj = await getObjectBuffer(String(row.p12_r2_key)); p12Data = obj.buffer;`
     - Else if `row.p12`: `p12Data = String(row.p12);` (legacy Turso fallback).
   - For signature image (when `opts.needSigImg`):
     - If `row.signature_r2_key`: call `const imgObj = await getObjectBuffer(String(row.signature_r2_key)); sigImage = bufferToImageDataUrl(imgObj.buffer, imgObj.contentType);`
     - Else if `row.image_digiSigned`: `sigImage = String(row.image_digiSigned);` (legacy Turso fallback).

6. **Shared-Reference Cleanup Helpers (`safeDeleteP12R2Key(key)` and `safeDeleteSignatureR2Key(key)`)**:
   - Both return immediately if `!key || !isR2Configured()`.
   - `safeDeleteP12R2Key(key)`:
     - Query `SELECT COUNT(*) as cnt FROM dtr_generator WHERE p12_r2_key = ?`.
     - If `cnt === 0`, `try { await deleteObject(key); } catch (e) { console.warn("[dtrGenerator] R2 delete p12 warning:", e); }`.
   - `safeDeleteSignatureR2Key(key)`:
     - Check reference counts across:
       1. `SELECT COUNT(*) as cnt FROM dtr_generator WHERE signature_r2_key = ?`
       2. `SELECT COUNT(*) as cnt FROM dtr_storage WHERE signature_r2_key = ? OR employee_signature_r2_key = ? OR supervisor_signature_r2_key = ?`
       3. `SELECT COUNT(*) as cnt FROM signing_workspace_documents WHERE signature_r2_key = ?`
     - Only if all counts sum to `0`, `try { await deleteObject(key); } catch (e) { console.warn("[dtrGenerator] R2 delete signature warning:", e); }`.

#### B.3 `formatDtrGeneratorRow(row: any, options?: { includeP12R2Key?: boolean })` (`lines 16-32`)
Make `async function formatDtrGeneratorRow(row: any, options?: { includeP12R2Key?: boolean })`:
- **Security invariant**:
  - `p12: null` ALWAYS (never return `row.p12` bytes/base64 in `GET /`, `GET /:id`, or `POST /`).
  - NEVER generate or return any presigned URL for `p12_r2_key`.
- Compute:
  - `const storageProvider = row.storage_provider || (row.p12_r2_key || row.signature_r2_key ? "r2" : "turso");`
  - `const signatureR2Key = row.signature_r2_key || null;`
  - `let signatureUrl: string | null = null;`
    If `signatureR2Key && isR2Configured()`:
    `try { signatureUrl = (await createPresignedDownloadUrl({ key: signatureR2Key })).downloadUrl; } catch (e) { console.warn("[dtrGenerator] Failed to presign signatureUrl:", e); }`
  - Returned object fields:
    ```ts
    {
      id: row.id,
      user_Id: row.user_Id || "",
      Name: row.Name || "",
      p12: null,
      p12_filename: row.p12_filename || null,
      p12_filesize: Number(row.p12_filesize) || 0,
      p12_password: "",
      hasP12Password: Boolean(row.p12_password),
      hasP12: Boolean(row.p12_r2_key || row.p12),
      ...(options?.includeP12R2Key ? { p12R2Key: row.p12_r2_key || null } : {}),
      signatureR2Key,
      signatureUrl,
      storageProvider,
      image_digiSigned: signatureR2Key ? null : (row.image_digiSigned || null),
      hasImageDigiSigned: Boolean(signatureR2Key || row.image_digiSigned),
      created_at: row.created_at,
      updated_at: row.updated_at,
    }
    ```

#### B.4 `GET /` (`lines 60-101`) & `GET /:id` (`lines 104-134`)
- **`GET /` (`lines 85-86`)**:
  - Remove `const includeP12 = Boolean(user_Id);`.
  - Use `let records = await Promise.all(result.rows.map((row: any) => formatDtrGeneratorRow(row, { includeP12R2Key: false })));`.
  - Keep existing `Name` fuzzy filter (`lines 88-94`).
- **`GET /:id` (`lines 116, 126`)**:
  - `return res.json({ success: true, record: await formatDtrGeneratorRow(result.rows[0], { includeP12R2Key: true }) });` (same for `matched` at `line 126`; `p12` remains `null` and no `p12Url` is ever returned).

#### B.5 `POST /` (`lines 137-361`)
1. **Extract body fields (`line 139`)**:
   - Add `p12R2Key`, `p12_r2_key`, `signatureR2Key`, `signature_r2_key`, `clear_signature`, `clear_image`.
   - `const providedP12R2Key = req.body.p12R2Key ?? req.body.p12_r2_key;`
   - `const providedSignatureR2Key = req.body.signatureR2Key ?? req.body.signature_r2_key;`
   - `const clearSignatureFlag = Boolean(clear_signature || clear_image);`
2. **Validate inputs (`lines 141-174`, `400` on invalid)**:
   - `Name` required (`line 141`).
   - Validate `cleanP12` length/extension (`lines 155-165`); also decode `p12Parsed = parseBase64DataUrl(cleanP12, "application/x-pkcs12")` and verify `p12Parsed.buffer.length > 0 && p12Parsed.buffer.length <= 10 * 1024 * 1024`.
   - Validate `cleanImage` length (`lines 167-174`); decode `imgParsed = parseBase64DataUrl(cleanImage, "image/png")` and check `imgParsed.buffer.length > 0 && imgParsed.buffer.length <= 5 * 1024 * 1024` and `imgParsed.mimeType` is in `["image/png", "image/jpeg", "image/webp"]` (`400` otherwise).
   - If `providedP12R2Key`: validate via `validateScopedR2Key(providedP12R2Key, ["p12/"], "p12R2Key")` (`400`).
   - If `providedSignatureR2Key`: validate via `validateScopedR2Key(providedSignatureR2Key, ["signatures/"], "signatureR2Key")` (`400`).
3. **Require R2 (`503`)**:
   - Call `requireR2Config();` right after `400` input validation (before DB/user registration lookup so missing R2 env vars deterministically return `503` `{ success: false, error, missingVars }`).
4. **Resolve `cleanUserId` (`lines 177-262`)**:
   - If `!cleanUserId`:
     - If `p12Parsed && cleanP12Password`: call `getSignerIdentityFromP12(p12Parsed.buffer, decryptP12Password(cleanP12Password))`.
     - Else if `validatedP12R2Key && cleanP12Password`: fetch `const r2P12 = await getObjectBuffer(validatedP12R2Key);` and call `getSignerIdentityFromP12(r2P12.buffer, decryptP12Password(cleanP12Password))`.
     - Then existing `Name` lookup (`lines 195-205`) and registration check (`lines 207-262`, returning `403` if unregistered).
5. **Upload new `.p12` / signature image to R2 (`putObjectBuffer`)**:
   - For `.p12`:
     - If `p12Parsed`:
       - `const targetP12Key = validatedP12R2Key || buildObjectKey("p12", cleanP12Filename || "keystore.p12", cleanUserId);`
       - `const p12ContentType = ["application/x-pkcs12", "application/pkcs12", "application/octet-stream"].includes(p12Parsed.mimeType) ? p12Parsed.mimeType : "application/x-pkcs12";`
       - `await putObjectBuffer({ key: targetP12Key, body: p12Parsed.buffer, contentType: p12ContentType });`
       - `finalP12R2Key = targetP12Key; finalP12Filesize = cleanP12Filesize || p12Parsed.buffer.byteLength; finalP12Filename = cleanP12Filename || targetP12Key.split("/").pop() || "keystore.p12";`
     - Else if `validatedP12R2Key`:
       - `finalP12R2Key = validatedP12R2Key;`
       - `finalP12Filename = cleanP12Filename || validatedP12R2Key.split("/").pop() || "keystore.p12";`
       - `finalP12Filesize = cleanP12Filesize;`
   - For signature image:
     - If `imgParsed`:
       - `const ext = imgParsed.mimeType === "image/jpeg" ? "jpg" : imgParsed.mimeType === "image/webp" ? "webp" : "png";`
       - `const targetSigKey = validatedSignatureR2Key || buildObjectKey("signatures", \`signature.${ext}\`, cleanUserId);`
       - `await putObjectBuffer({ key: targetSigKey, body: imgParsed.buffer, contentType: imgParsed.mimeType });`
       - `finalSignatureR2Key = targetSigKey;`
     - Else if `validatedSignatureR2Key`:
       - `finalSignatureR2Key = validatedSignatureR2Key;`
6. **Persist in Turso without base64 blobs (`lines 279-356`)**:
   - Check `existingRecord` (`lines 267-277`).
   - **Update branch (`lines 279-329`)**:
     - If `clear_p12`:
       - `p12 = NULL, p12_r2_key = NULL, p12_filename = NULL, p12_filesize = 0, p12_password = NULL`
       - Update `signature_r2_key = COALESCE(?, signature_r2_key)` (or `NULL` if `clearSignatureFlag`), `image_digiSigned = CASE WHEN ? IS NOT NULL OR ? = 1 THEN NULL ELSE image_digiSigned END`, `storage_provider = CASE WHEN COALESCE(?, signature_r2_key) IS NOT NULL THEN 'r2' ELSE 'turso' END`.
       - After DB update: if `existingRecord.p12_r2_key` existed, call `await safeDeleteP12R2Key(String(existingRecord.p12_r2_key))`.
     - Else:
       - If `finalP12R2Key` is set -> write `p12 = NULL, p12_r2_key = finalP12R2Key` (never write `p12` base64 to Turso!). Otherwise keep `p12 = existingRecord.p12`, `p12_r2_key = existingRecord.p12_r2_key`.
       - If `clearSignatureFlag` -> write `signature_r2_key = NULL, image_digiSigned = NULL`. Else if `finalSignatureR2Key` is set -> write `signature_r2_key = finalSignatureR2Key, image_digiSigned = NULL` (never write `image_digiSigned` base64 to Turso!). Else keep existing `signature_r2_key` / `image_digiSigned`.
       - Set `storage_provider = (nextP12R2Key || nextSignatureR2Key) ? 'r2' : (existingRecord.storage_provider || 'turso')`.
       - After DB update: if `existingRecord.p12_r2_key && finalP12R2Key && existingRecord.p12_r2_key !== finalP12R2Key`, call `await safeDeleteP12R2Key(String(existingRecord.p12_r2_key))`. Same for `existingRecord.signature_r2_key` via `safeDeleteSignatureR2Key` when replaced or cleared.
   - **Insert branch (`lines 331-356`)**:
     - `INSERT INTO dtr_generator (id, user_Id, Name, p12, p12_filename, p12_filesize, p12_password, image_digiSigned, p12_r2_key, signature_r2_key, storage_provider, created_at, updated_at) VALUES (?, ?, ?, NULL, ?, ?, ?, NULL, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`
     - `storage_provider` = `(finalP12R2Key || finalSignatureR2Key) ? "r2" : "r2"` (or `"r2"` when R2 objects stored, `"turso"` if metadata-only with no files).
   - Return `await formatDtrGeneratorRow(row, { includeP12R2Key: true })` (status `200` on update, `201` on insert).

#### B.6 `POST /p12-identity` (`lines 364-425`)
- In `lines 383-391`:
  - Replace direct `row.p12` read with `const { p12Data } = await resolveRowSigningAssets(row, { needP12: !p12ToUse, needSigImg: false }); if (!p12ToUse && p12Data) p12ToUse = p12Data;`.
  - Keep `passwordToUse` decryption (`lines 388-390`).
  - In `catch` (`lines 418-424`): if `error instanceof R2StorageError`, return `handleDtrGeneratorError(res, error, ...)` (`503`/`404`/`400`), otherwise keep `400` for `.p12` parse/password failures.

#### B.7 `POST /sign-pdf` (`lines 428-742`)
1. **Extract new body fields (`lines 430-449`)**:
   - Add `sourceR2Key`, `targetR2Key`, `uploadToR2`, `targetFolder`, `targetFilename`, `outputFilename`, `signatureR2Key`, `includeBase64`, `returnBase64`.
2. **Validate PDF source & R2 output config (`lines 451-453`)**:
   - `const hasSourceKey = typeof sourceR2Key === "string" && sourceR2Key.trim().length > 0;`
   - `const hasPdfBase64 = typeof pdfBase64 === "string" && pdfBase64.trim().length > 0;`
   - If `!hasSourceKey && !hasPdfBase64`: return `400` `{ success: false, error: "Missing sourceR2Key or pdfBase64" }`.
   - `const shouldUploadToR2 = uploadToR2 !== false && Boolean(uploadToR2 || hasSourceKey || targetR2Key);`
   - If `hasSourceKey`:
     - `const validatedSourceKey = validateScopedR2Key(sourceR2Key, ["dtr-pdfs/", "signing-workspace/", "assets/"], "sourceR2Key", 403);`
   - If `targetR2Key`:
     - `const validatedTargetKey = validateScopedR2Key(targetR2Key, ["dtr-pdfs/", "signing-workspace/"], "targetR2Key", 400);`
   - Else if `shouldUploadToR2 && targetFolder`:
     - `const folderCheck = validateFolder(targetFolder);`
     - If `folderCheck !== "dtr-pdfs" && folderCheck !== "signing-workspace"`: return `400`.
   - If `signatureR2Key`:
     - `const validatedSigImgKey = validateScopedR2Key(signatureR2Key, ["signatures/", "assets/"], "signatureR2Key", 403);`
   - If `hasSourceKey || shouldUploadToR2 || validatedSigImgKey`:
     - Call `requireR2Config();` (`503` if R2 is unconfigured).
3. **Resolve `.p12` and signature image from DB + R2 (`lines 556-638`)**:
   - If `!sigImgToUse && !skipVisualText && validatedSigImgKey`:
     - `const imgObj = await getObjectBuffer(validatedSigImgKey); sigImgToUse = bufferToImageDataUrl(imgObj.buffer, imgObj.contentType);`
   - **Update all 3 `p12 IS NOT NULL` SQL queries (`lines 583, 604, 623`)** to `(p12 IS NOT NULL OR p12_r2_key IS NOT NULL)`:
     - `line 583`: `"SELECT * FROM dtr_generator WHERE (p12 IS NOT NULL OR p12_r2_key IS NOT NULL) AND (user_Id IS NULL OR user_Id NOT LIKE 'g-%') AND id NOT LIKE 'dtr-sig-g-%'"`
     - `line 604`: `"SELECT * FROM dtr_generator WHERE (Name LIKE ? OR user_Id LIKE ?) AND (p12 IS NOT NULL OR p12_r2_key IS NOT NULL) LIMIT 1"`
     - `line 623`: `"SELECT * FROM dtr_generator WHERE id = 'dtr-sig-sup-01' AND (p12 IS NOT NULL OR p12_r2_key IS NOT NULL) LIMIT 1"`
   - In all 4 lookup branches (`lines 570-580`, `586-596`, `608-617`, `627-636`), replace `row.p12` / `row.image_digiSigned` reads with:
     ```ts
     const assets = await resolveRowSigningAssets(row, {
       needP12: !p12ToUse,
       needSigImg: !sigImgToUse && !skipVisualText,
     });
     if (!p12ToUse && assets.p12Data) p12ToUse = assets.p12Data;
     if (!sigImgToUse && !skipVisualText && assets.sigImage) sigImgToUse = assets.sigImage;
     ```
4. **Load `pdfBuffer` (`line 696`)**:
   - If `validatedSourceKey`:
     - `const sourcePdfObj = await getObjectBuffer(validatedSourceKey);`
     - `pdfBuffer = sourcePdfObj.buffer;`
   - Else:
     - `const cleanPdfB64 = String(pdfBase64).replace(/^data:application\/pdf;base64,/i, "").trim();`
     - `pdfBuffer = Buffer.from(cleanPdfB64, "base64");`
   - If `!pdfBuffer || pdfBuffer.length === 0`: return `400` `{ success: false, error: "Source PDF is empty." }`.
5. **Sign and write to R2 (`lines 699-734`)**:
   - `const { signedBuffer, signerName: signedBy, certificateInfo, signerIdentity } = await signPdfBuffer(pdfBuffer, p12ToUse, passwordToUse, { ... });`
   - If `shouldUploadToR2`:
     - Infer folder if `validatedTargetKey` is not provided:
       - `targetFolder` (validated above) -> else if `validatedSourceKey?.startsWith("signing-workspace/")` -> `"signing-workspace"` -> else `"dtr-pdfs"`.
     - Infer filename: `outputFilename || targetFilename || (validatedSourceKey ? \`signed-${validatedSourceKey.split("/").pop()}\` : "signed-document.pdf")`.
     - `const finalTargetKey = validatedTargetKey || buildObjectKey(resolvedFolder, resolvedFilename, candidateUserId || profileId || undefined);`
     - `await putObjectBuffer({ key: finalTargetKey, body: signedBuffer, contentType: "application/pdf" });`
     - `const dl = await createPresignedDownloadUrl({ key: finalTargetKey });`
     - `const wantBase64 = Boolean(includeBase64 || returnBase64);`
     - Return `res.json({ success: true, signedR2Key: finalTargetKey, signedPdfUrl: dl.downloadUrl, expiresIn: dl.expiresIn, sizeBytes: signedBuffer.length, ...(wantBase64 ? { signedPdfBase64: signedBuffer.toString("base64") } : {}), signerName: effectiveSignerName || signedBy, targetSignatory: requestedTarget || undefined, certificateInfo, signerIdentity: { ... } })`.
   - Else (legacy `pdfBase64` with no R2 flags): return existing `{ success: true, signedPdfBase64: signedBuffer.toString("base64"), signerName, ... }` unchanged.
   - In `catch` (`lines 735-741`): use `handleDtrGeneratorError(res, error, ...)` so `R2StorageError` returns `503`/`404`/`403`/`400` properly.

#### B.8 `DELETE /:id` (`lines 745-767`)
- Fetch `row = check.rows[0]` before deleting (`lines 748-755`).
- Delete DB row (`lines 757-760`).
- Clean up R2 objects safely:
  - If `row.p12_r2_key`: `await safeDeleteP12R2Key(String(row.p12_r2_key));`
  - If `row.signature_r2_key`: `await safeDeleteSignatureR2Key(String(row.signature_r2_key));`
- Return `{ success: true, message: "Digital signature profile deleted" }`.

---

## 5. Verification Method

1. **TypeScript verification (including `server/` under `NodeNext`)**:
   - Run project lint: `npm run lint` (checks `src/`).
   - Run server `tsc` check targeting modified files (must pass with **0 errors**, confirming `TS2448` at `pnpkiSigningService.ts:1269` is resolved):
     ```bash
     npx tsc --noEmit --target ES2022 --module NodeNext --moduleResolution NodeNext --skipLibCheck --esModuleInterop server/services/pnpkiSigningService.ts server/routes/dtrGenerator.ts
     ```
     *(Note: ignore `src/data/userStore.ts(1,26): TS2307` if `@/` alias isn't passed, or pass `--baseUrl . --paths "{\"@/*\":[\"src/*\"]}"` to check cleanly with zero errors.)*
2. **Build verification**:
   - `npm run build`
3. **Behavioral / API verification checklist**:
   - **Unconfigured R2 (`503`)**: Clear R2 env vars and invoke `POST /api/dtr-generator` (with `.p12`/signature) and `POST /api/dtr-generator/sign-pdf` (with `sourceR2Key` or `uploadToR2: true`) -> assert HTTP `503` with `missingVars`.
   - **Keystore & Signature Upload (`POST /`)**: With active R2 / local S3 mock, `POST /api/dtr-generator` with `.p12` + PNG signature -> assert `p12_r2_key` starts with `p12/`, `signature_r2_key` starts with `signatures/`, `storage_provider = 'r2'`, Turso `p12` & `image_digiSigned` columns are `NULL`, and response omits raw `.p12` bytes.
   - **Read & Security Isolation (`GET /`, `GET /:id`)**: Assert `signatureR2Key`, presigned `signatureUrl`, `storageProvider`, and `hasP12: true` are returned, while `p12` is `null` and NO presigned `.p12` URL is present.
   - **Identity & Server-to-R2 Signing (`POST /p12-identity`, `POST /sign-pdf`)**:
     - `POST /api/dtr-generator/p12-identity` with `{ profileId }` resolves `.p12` from `p12_r2_key` and extracts CN/serial/fingerprint.
     - `POST /api/dtr-generator/sign-pdf` with `{ sourceR2Key, profileId, targetFolder: "signing-workspace" }` signs the PDF in `pnpkiSigningService.ts`, writes signed PDF to R2 (`signedR2Key`), returns presigned `signedPdfUrl`, and omits `signedPdfBase64`.
     - Run a second incremental `sign-pdf` call on the already-signed `signedR2Key` to confirm `appendSignatureIncremental` executes without `ReferenceError` on `uniqueRects`.
     - Verify legacy `'turso'` rows still resolve via `POST /p12-identity` and `POST /sign-pdf`.
   - **Delete Cleanup (`DELETE /:id`)**: Assert R2 objects are deleted when unreferenced, and preserved when referenced by another row.
4. **Invalidation conditions**:
   - Any `GET /` or `GET /:id` response returning non-null `.p12` bytes/base64 or a presigned `p12/` URL invalidates the security requirement.
   - Any `POST /` write storing base64 blobs in Turso `p12` or `image_digiSigned` when R2 is active invalidates F6 offloading.
   - Any `TS2448` or `ReferenceError: Cannot access 'uniqueRects' before initialization` during incremental signing invalidates the `pnpkiSigningService.ts` fix.
