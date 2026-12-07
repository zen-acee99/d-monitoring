# Handoff Report — M1 Iteration 2 Explorer 1 (`explorer_m1_it2_1`)

**Summary:** To resolve the M1 Gate failure (`reviewer_m1_1` Major Finding 1 & `challenger_m1_1` `REJECT`), `server/services/r2Storage.ts` should replace its syntax-only `CONTENT_TYPE_REGEX` check with a strict MIME normalization, dangerous-type blocklist, and per-folder allowlist validator (`validateContentType`) throwing `400 R2StorageError`. Crucially, `signing-workspace` must include `.docx`/`.doc` MIME types (`SigningWorkspace.tsx:2024` accepts `.pdf,.docx,.doc`), while `image/svg+xml` must be blocked on all `presign-upload` folders (including `signatures` and `assets`) and allowed at most via an explicit internal opt-in on `putObjectBuffer` for `scripts/upload-assets-to-r2.ts`.

---

## 1. Observation

### 1.1 Current Validation Gap in `server/services/r2Storage.ts`
- `server/services/r2Storage.ts:40-41`:
  ```ts
  const CONTENT_TYPE_REGEX =
    /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+(?:\s*;.*)?$/i;
  ```
- `server/services/r2Storage.ts:461-467` (`createPresignedUploadUrl`): Only checks `CONTENT_TYPE_REGEX.test(contentType)` and passes `contentType` directly to `PutObjectCommand` (`line 494`) and `headers["Content-Type"]` (`line 507`).
- `server/services/r2Storage.ts:566-568` (`putObjectBuffer`): Also only checks `CONTENT_TYPE_REGEX.test(input.contentType.trim())` and passes `input.contentType.trim()` to `PutObjectCommand` (`line 576`).
- `server/routes/r2Storage.ts:14-21, 44-61`: `POST /api/storage/presign-upload` delegates to `createPresignedUploadUrl` and forwards any `R2StorageError.statusCode` (`400`) via `handleR2RouteError`.

### 1.2 Real Frontend & Backend Upload Flows (`accept` Attributes & Consumers)
| Flow / File | Line(s) | Observed `accept` / Handling | Target R2 Folder |
|---|---|---|---|
| `src/components/dtr/DtrUploadModal.tsx` | `386`, `647` | `accept=".pdf,application/pdf"` | `dtr-pdfs` |
| `src/pages/AceDtrCombiner.tsx` | `614` | `accept=".pdf,application/pdf"` | `dtr-pdfs` |
| `src/pages/SigningWorkspace.tsx` | `1670` | `accept="application/pdf"` | `signing-workspace` |
| `src/pages/SigningWorkspace.tsx` | `2024` | `accept=".pdf,.docx,.doc"` | `signing-workspace` |
| `src/pages/SigningWorkspace.tsx` | `5241-5245`, `5291-5332` | Batch upload reads `.pdf`, `.docx`, `.doc` files via `fileToDataUrl` and sends to `signingWorkspaceApi.saveDocument` | `signing-workspace` |
| `server/routes/signingWorkspace.ts` | `241-252`, `350-360` | Enforces `pdfDataUrl` only when `fileName.toLowerCase().endsWith(".pdf")`; `.docx`/`.doc` records are accepted | `signing-workspace` |
| `src/pages/DtrGenerator.tsx` | `2927`, `2934`, `755-765` | Label says `PNG / JPG`; input has `accept="image/png,image/jpeg,image/webp,image/svg+xml"`; `handleSignatureImageUpload` reads raw `FileReader.readAsDataURL` without SVG rasterization | `signatures` |
| `src/pages/settings/SystemSettings.tsx` | `2825`, `2851`, `622-638` | `accept="image/png,image/jpeg"` | `signatures` |
| `server/services/pnpkiSigningService.ts` | `1229-1231`, `1793-1794` | Only embeds PNG/JPEG (`pdfDoc.embedPng` / `pdfDoc.embedJpg`); cannot embed SVG | `signatures` |
| `src/utils/dtrVectorPdf.ts` | `593`, `2551-2554`, `4737-4740` | Only embeds PNG/JPEG (`doc.addImage(..., "PNG")`, `pdfDoc.embedJpg`, `pdfDoc.embedPng`) | `signatures` |
| `src/pages/DtrGenerator.tsx` | `2808` | `accept=".p12,.pfx,application/x-pkcs12"` | `p12` |
| `src/pages/SigningWorkspace.tsx` | `3474` | `accept=".p12,.pfx"` | `p12` |
| `src/pages/settings/SystemSettings.tsx` | `2644`, `2670` | `accept=".p12,.pfx"` | `p12` |
| `src/pages/ProjectDetail.tsx` | `656` | `accept=".pdf,.csv,.xlsx,.xls,.json,application/pdf,text/csv,application/json"` (client-side data import only, not R2 storage) | N/A |
| `src/pages/settings/ProjectConfig.tsx` | `2575` | `accept=".pdf,.csv,.json,application/pdf,text/csv,application/json"` (client-side data import only, not R2 storage) | N/A |

### 1.3 Static Assets in `public/` & `scripts/upload-assets-to-r2.ts`
- `public/` directory listing (11 files total):
  - 3 PDFs: `AR_Ace_M._Malto_September_2026.pdf`, `DTR_Ace_M._Malto_September_2026.pdf`, `DTR_RALPH_DELA_TORRE_September_2026.pdf`
  - 3 PNGs: `bagong-pilipinas-logo.png`, `dict-logo.png`, `favicon.png`
  - 4 TTFs (`public/fonts/`): `NotoSerif-Italic.ttf`, `NotoSerif-Regular.ttf`, `Roboto-Bold.ttf`, `Roboto-Regular.ttf`
  - 1 PNG (`public/signatures/`): `rene-jane-r-buena-signature.png`
  - **0 SVG files** exist in `public/` (and `index.html:6-7` references `/dict-logo.png`).
- `scripts/upload-assets-to-r2.ts:14-32`:
  - Maps extensions in `MIME_TYPES`: `.pdf`, `.png`, `.jpg`, `.jpeg`, `.webp`, `.svg` (`"image/svg+xml"`), `.ico` (`"image/x-icon"`), `.ttf` (`"font/ttf"`), `.woff`, `.woff2`, `.otf`, `.json`.
  - Falls back to `"application/octet-stream"` at line 31 for unrecognized extensions.
  - Calls `putObjectBuffer({ key, body, contentType, cacheControl })` at lines 137–142.

---

## 2. Logic Chain

1. **Why syntax regex failed (`reviewer_m1_1` & `challenger_m1_1`)**: `CONTENT_TYPE_REGEX` only checks `type/subtype`, so `createPresignedUploadUrl` returns `200` for `application/x-msdownload`, `application/x-sh`, `text/html`, `application/javascript`, and `image/svg+xml` (including on public `assets/`, creating a stored-XSS/malware vector).
2. **Per-folder allowlist mapping**:
   - **`dtr-pdfs`**: Used exclusively for DTR and Accomplishment Report PDFs (`DtrUploadModal.tsx`, `AceDtrCombiner.tsx`, `DtrGenerator.tsx`). Permit only `application/pdf`.
   - **`signing-workspace`**: `SigningWorkspace.tsx:2024` explicitly exposes `accept=".pdf,.docx,.doc"` and `server/routes/signingWorkspace.ts:241,350` permits non-PDF `.docx`/`.doc` uploads. Blocking `.docx`/`.doc` would break a legitimate UI upload path, whereas `application/pdf`, `application/vnd.openxmlformats-officedocument.wordprocessingml.document` (`.docx`), and `application/msword` (`.doc`) are safe document formats (non-HTML/JS/executable) stored in a private folder (`publicUrl: null`).
   - **`signatures`**: `SystemSettings.tsx:2825,2851`, `pnpkiSigningService.ts:1229-1231,1793-1794`, and `dtrVectorPdf.ts:593,2551-2554` only support raster PNG/JPEG (plus WebP in `DtrGenerator.tsx:2934`). Although `DtrGenerator.tsx:2934` currently lists `image/svg+xml` in `accept`, `pnpkiSigningService.ts` and `dtrVectorPdf.ts` cannot embed SVG, and SVG is an XML format capable of executing `<script>`. Therefore `signatures` must allow `image/png`, `image/jpeg`, `image/webp` (and optionally `image/jpg` alias normalized to `image/jpeg` or explicitly allowed, though browsers send `image/jpeg`), and strictly exclude `image/svg+xml`. (In M3, `DtrGenerator.tsx:2934` should either drop `image/svg+xml` from `accept` or rasterize SVG to PNG before upload.)
   - **`p12`**: Browsers report `.p12`/`.pfx` files (`DtrGenerator.tsx:2808`, `SigningWorkspace.tsx:3474`, `SystemSettings.tsx:2644,2670`) as `application/x-pkcs12`, `application/pkcs12`, or `application/octet-stream` (when OS MIME mapping is absent). All three must be permitted for `p12` (which is already strictly server-only via `403` on all client download/head/delete routes and `publicUrl: null`).
   - **`assets`**: Currently holds `.pdf`, `.png`, `.ttf` in `public/`. Via `presign-upload`, `assets` should allow `application/pdf`, `image/png`, `image/jpeg`, `image/webp`, `image/x-icon`, `image/vnd.microsoft.icon`, `font/ttf`, `font/woff`, `font/woff2`, `font/otf`, `application/font-woff`, `application/x-font-ttf`, `application/json` — and **must NOT allow** `image/svg+xml`, `text/html`, `application/javascript`, `text/javascript`, or `application/octet-stream`.
3. **`presign-upload` vs `putObjectBuffer` distinction**:
   - `createPresignedUploadUrl` (exposed by `POST /api/storage/presign-upload`) is client-facing and MUST never allow `image/svg+xml` on any folder (including `assets`).
   - `putObjectBuffer` is an internal server-side helper (not exposed as an HTTP route). It should enforce the same per-folder allowlist by default (deriving folder from `validateObjectKey(input.key)`), with an optional `allowSvgInAssets?: boolean` flag (default `false`) that `scripts/upload-assets-to-r2.ts` can set to `true` when syncing trusted repository files into `assets/`. Thus, even direct calls to `putObjectBuffer` reject `image/svg+xml` by default, `presign-upload` always rejects `image/svg+xml`, and `scripts/upload-assets-to-r2.ts` retains `.svg` support if an SVG icon is ever added to `public/`.
4. **MIME parameter & casing normalization**:
   - Reject `\r`, `\n`, `\0` and malformed `; ...` parameters via strict `CONTENT_TYPE_REGEX`.
   - Extract `baseMime = trimmed.split(";")[0].trim().toLowerCase()`.
   - Check explicit `R2_BLOCKED_CONTENT_TYPES` first (defense-in-depth), then check `R2_ALLOWED_CONTENT_TYPES_BY_FOLDER[folder]`.
   - Use normalized `baseMime` for `PutObjectCommand.ContentType` and `headers["Content-Type"]` so R2 never receives smuggled parameters or uppercase/mixed-case variants.

---

## 3. Caveats

- **Integrity & Read-Only Rules Honored**: Did NOT read any file under `tests/` (`demo` integrity mode), did NOT read `.env`, and did NOT modify any source files.
- **No `image/jpg` alias vs canonical `image/jpeg`**: Browsers report `.jpg` files as `image/jpeg`. If any legacy API caller sends non-standard `image/jpg`, normalizing `"image/jpg"` -> `"image/jpeg"` or rejecting it depends on strictness; the proposed helper below maps `image/jpeg` (can optionally normalize `image/jpg` -> `image/jpeg` if desired, or keep strict IANA `image/jpeg`).
- **`DtrGenerator.tsx:2934` M3 follow-up**: Because `DtrGenerator.tsx:2934` still has `image/svg+xml` in its HTML `accept` attribute, M3 should update `DtrGenerator.tsx:2934` (remove `image/svg+xml` or rasterize to PNG) when migrating `DtrGenerator` to `r2Client.ts`.
- **Other M1 minor findings** noted by `reviewer_m1_1` / `challenger_m1_1` (e.g., ASCII control chars / `%2e%2e` in `validateObjectKey`, `R2_ACCOUNT_ID` hostname check, leading `/` in `buildObjectKey`, `Number.isInteger(sizeBytes)`) are outside this MIME policy scope and left for the M1 worker's discretion.

---

## 4. Conclusion

### 4.1 Folder-to-MIME Allowlist Matrix

| Folder | Visibility | Permitted MIME Types (`presign-upload`) | `putObjectBuffer` Difference |
|---|---|---|---|
| `dtr-pdfs` | Private (`publicUrl: null`) | `application/pdf` | Same |
| `signing-workspace` | Private (`publicUrl: null`) | `application/pdf`, `application/vnd.openxmlformats-officedocument.wordprocessingml.document`, `application/msword` | Same |
| `signatures` | Private (`publicUrl: null`) | `image/png`, `image/jpeg`, `image/webp` | Same (`image/svg+xml` disallowed) |
| `p12` | Private (`publicUrl: null`, `403` download/head/delete) | `application/x-pkcs12`, `application/pkcs12`, `application/octet-stream` | Same |
| `assets` | Public (`${R2_PUBLIC_URL}/assets/...`) | `application/pdf`, `image/png`, `image/jpeg`, `image/webp`, `image/x-icon`, `image/vnd.microsoft.icon`, `font/ttf`, `font/woff`, `font/woff2`, `font/otf`, `application/font-woff`, `application/x-font-ttf`, `application/json` | Allows `image/svg+xml` **only** when `allowSvgInAssets: true` is passed by trusted `scripts/upload-assets-to-r2.ts` |

**Explicitly blocked across ALL folders** (`400 R2StorageError`): `text/html`, `application/xhtml+xml`, `application/javascript`, `text/javascript`, `application/ecmascript`, `text/ecmascript`, `application/x-javascript`, `application/x-msdownload`, `application/x-dosexec`, `application/x-executable`, `application/x-sh`, `application/x-shellscript`, `application/x-csh`, `application/x-bat`, `application/x-msi`, `application/vnd.microsoft.portable-executable`, `application/x-elf`, `application/x-mach-binary`, `application/x-httpd-php`, `text/x-php`, `application/xml`, `text/xml`, and `image/svg+xml` (for all `presign-upload` calls).

### 4.2 Exact TypeScript Constants & Helper for `server/services/r2Storage.ts`

Replace `CONTENT_TYPE_REGEX` (`lines 40-41`) and add the constants + `validateContentType` helper:

```ts
const CONTENT_TYPE_REGEX =
  /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+(?:\s*;\s*[a-z0-9!#$&^_.+-]+\s*=\s*(?:"[^"\r\n]*"|[a-z0-9!#$&^_.+-]+))*\s*$/i;

export const R2_BLOCKED_CONTENT_TYPES: ReadonlySet<string> = new Set([
  "text/html",
  "application/xhtml+xml",
  "application/javascript",
  "text/javascript",
  "application/ecmascript",
  "text/ecmascript",
  "application/x-javascript",
  "application/x-msdownload",
  "application/x-dosexec",
  "application/x-executable",
  "application/x-sh",
  "application/x-shellscript",
  "application/x-csh",
  "application/x-bat",
  "application/x-msi",
  "application/vnd.microsoft.portable-executable",
  "application/x-elf",
  "application/x-mach-binary",
  "application/x-httpd-php",
  "text/x-php",
  "application/x-python-code",
  "text/x-python",
  "application/xml",
  "text/xml",
]);

export const R2_ALLOWED_CONTENT_TYPES_BY_FOLDER: Record<R2Folder, ReadonlySet<string>> = {
  "dtr-pdfs": new Set(["application/pdf"]),
  "signing-workspace": new Set([
    "application/pdf",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "application/msword",
  ]),
  signatures: new Set(["image/png", "image/jpeg", "image/webp"]),
  p12: new Set([
    "application/x-pkcs12",
    "application/pkcs12",
    "application/octet-stream",
  ]),
  assets: new Set([
    "application/pdf",
    "image/png",
    "image/jpeg",
    "image/webp",
    "image/x-icon",
    "image/vnd.microsoft.icon",
    "font/ttf",
    "font/woff",
    "font/woff2",
    "font/otf",
    "application/font-woff",
    "application/x-font-ttf",
    "application/json",
  ]),
};

export interface ValidateContentTypeOptions {
  allowSvgInAssets?: boolean;
}

export function validateContentType(
  folder: R2Folder,
  rawContentType: unknown,
  options: ValidateContentTypeOptions = {}
): string {
  if (typeof rawContentType !== "string" || !rawContentType.trim()) {
    throw new R2StorageError("contentType is required and must be a valid MIME type.", 400);
  }

  const trimmed = rawContentType.trim();
  if (/[\r\n\0]/.test(trimmed) || !CONTENT_TYPE_REGEX.test(trimmed)) {
    throw new R2StorageError(`Invalid contentType "${trimmed}".`, 400);
  }

  const baseMime = trimmed.split(";")[0].trim().toLowerCase();

  if (R2_BLOCKED_CONTENT_TYPES.has(baseMime)) {
    throw new R2StorageError(
      `Disallowed contentType "${baseMime}": executable, script, HTML, and active XML types are forbidden.`,
      400
    );
  }

  if (baseMime === "image/svg+xml") {
    if (folder === "assets" && options.allowSvgInAssets === true) {
      return baseMime;
    }
    throw new R2StorageError(
      `Disallowed contentType "image/svg+xml" for folder "${folder}".`,
      400
    );
  }

  const allowedSet = R2_ALLOWED_CONTENT_TYPES_BY_FOLDER[folder];
  if (!allowedSet || !allowedSet.has(baseMime)) {
    throw new R2StorageError(
      `Disallowed contentType "${baseMime}" for folder "${folder}". Allowed: ${Array.from(allowedSet).join(", ")}`,
      400
    );
  }

  return baseMime;
}
```

### 4.3 Call-Site Wiring (`server/services/r2Storage.ts` & `scripts/upload-assets-to-r2.ts`)

1. **`PutObjectBufferInput` (`server/services/r2Storage.ts:106-112`)**:
   Add optional `allowSvgInAssets?: boolean;`.
2. **`createPresignedUploadUrl` (`server/services/r2Storage.ts:459-467, 494, 507`)**:
   Replace lines 461–467 with:
   ```ts
   const contentType = validateContentType(folder, input.contentType);
   ```
   (Runs before `getR2Client()`, so invalid/disallowed MIME types return `400` even if R2 env vars are unconfigured; `contentType` is normalized `baseMime` and passed to `PutObjectCommand` and `headers["Content-Type"]`.)
3. **`putObjectBuffer` (`server/services/r2Storage.ts:562-576`)**:
   Derive `const folder = key.split("/")[0] as R2Folder;` right after `validateObjectKey(input.key)`, then replace lines 566–568 with:
   ```ts
   const contentType = validateContentType(folder, input.contentType, {
     allowSvgInAssets: input.allowSvgInAssets,
   });
   ```
   And pass `ContentType: contentType` at line 576.
4. **`scripts/upload-assets-to-r2.ts:137-142`**:
   Pass `allowSvgInAssets: true` in `putObjectBuffer({ key, body, contentType, cacheControl, allowSvgInAssets: true })`.

---

## 5. Verification Method

1. **Typecheck & Build**:
   - `npm run lint` -> Exit code `0`.
   - `./node_modules/.bin/tsc --noEmit --target ES2022 --module NodeNext --moduleResolution NodeNext --skipLibCheck --esModuleInterop server/services/r2Storage.ts server/routes/r2Storage.ts scripts/upload-assets-to-r2.ts` -> Exit code `0`.
   - `npm run build` -> Exit code `0`.
   - `npx tsx scripts/upload-assets-to-r2.ts --dry-run` -> Exit code `0` (`11` files).
2. **Runtime Verification (`npx tsx` / API probe against `POST /api/storage/presign-upload` and `createPresignedUploadUrl`)**:
   - **Rejected (`400 R2StorageError`)**:
     - `application/x-msdownload` in `dtr-pdfs`, `p12`, `assets` -> `400`
     - `application/x-sh`, `application/x-dosexec`, `application/x-executable` -> `400`
     - `text/html`, `application/javascript`, `text/javascript` in `assets` & `dtr-pdfs` -> `400`
     - `image/svg+xml` in `signatures` AND in `assets` via `presign-upload` -> `400`
     - `image/png` in `dtr-pdfs` -> `400` (cross-folder mismatch)
     - `application/pdf; evil` or `"application/pdf\r\nX-Evil: 1"` -> `400`
   - **Accepted (`200`)**:
     - `application/pdf` (and `"Application/PDF"`) in `dtr-pdfs` -> `200`, `headers["Content-Type"] === "application/pdf"`, `publicUrl === null`
     - `application/pdf`, `application/vnd.openxmlformats-officedocument.wordprocessingml.document`, `application/msword` in `signing-workspace` -> `200`, `publicUrl === null`
     - `image/png`, `image/jpeg`, `image/webp` in `signatures` -> `200`, `publicUrl === null`
     - `application/x-pkcs12`, `application/pkcs12`, `application/octet-stream` in `p12` -> `200`, `publicUrl === null`
     - `image/png`, `font/ttf`, `application/pdf`, `application/json` in `assets` -> `200`, `publicUrl` non-null
   - **`putObjectBuffer` verification**:
     - `putObjectBuffer({ key: "assets/icon.svg", contentType: "image/svg+xml", body: Buffer.from("<svg/>") })` -> `400`
     - `putObjectBuffer({ key: "assets/icon.svg", contentType: "image/svg+xml", body: Buffer.from("<svg/>"), allowSvgInAssets: true })` -> succeeds
3. **Invalidation conditions**: Any executable/HTML/JS MIME type or `image/svg+xml` returning `200` from `POST /api/storage/presign-upload`, or any legitimate `.pdf` / `.docx` / `.doc` / `.png` / `.jpg` / `.webp` / `.p12` / `.ttf` flow returning `400` in its designated folder.
