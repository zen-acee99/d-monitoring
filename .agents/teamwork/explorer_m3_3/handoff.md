# Handoff Report: Milestone M3 Part 3 — Feature F8 (Static & Large Asset Offloading to `VITE_R2_PUBLIC_URL` + Remaining M3 Components)

**Core Summary:** All 11 static files under `public/` are uploaded by `scripts/upload-assets-to-r2.ts` to R2 keys under `assets/<relPath>`, and every frontend static asset reference across 10 `src/` files—plus `?v=` cache-busting removal in `AceDtrCombiner.tsx`, `signatureUrl`/`crossOrigin` support in `GatePassModule.tsx`, and `signedPdfUrl`/`signatureUrl` fallbacks in `dtrVectorPdf.ts` and `reneJaneAutoSign.ts`—can migrate cleanly to `resolveStaticAssetUrl(...)` in `src/services/r2Client.ts`.

---

## 1. Observation

### 1.1 `public/` Directory Inventory & R2 Key Mapping
Verified via `find_by_name` on `public/` and `view_file` on `scripts/upload-assets-to-r2.ts:109-116` and `server/services/r2Storage.ts:826-852`:

| Local `public/` Path | Size (Bytes) | R2 Object Key (`scripts/upload-assets-to-r2.ts:111`) | Cache-Control (`scripts/upload-assets-to-r2.ts:36-42`) | Referenced In |
|---|---|---|---|---|
| `AR_Ace_M._Malto_September_2026.pdf` | 1,861,104 | `assets/AR_Ace_M._Malto_September_2026.pdf` | `public, max-age=86400, stale-while-revalidate=604800` | `src/pages/AceDtrCombiner.tsx:187,205,211,250` |
| `DTR_Ace_M._Malto_September_2026.pdf` | 278,963 | `assets/DTR_Ace_M._Malto_September_2026.pdf` | `public, max-age=86400, stale-while-revalidate=604800` | `src/pages/AceDtrCombiner.tsx:186,204,210,232` |
| `DTR_RALPH_DELA_TORRE_September_2026.pdf` | 216,233 | `assets/DTR_RALPH_DELA_TORRE_September_2026.pdf` | `public, max-age=86400, stale-while-revalidate=604800` | Not referenced in `src/` (synced to R2 only) |
| `bagong-pilipinas-logo.png` | 571,376 | `assets/bagong-pilipinas-logo.png` | `public, max-age=86400, stale-while-revalidate=604800` | `Login.tsx:252`, `FreeWifiReportModal.tsx:625`, `UniversalReportModal.tsx:610` |
| `dict-logo.png` | 247,354 | `assets/dict-logo.png` | `public, max-age=86400, stale-while-revalidate=604800` | `Login.tsx:240`, `Sidebar.tsx:171`, `GatePassModule.tsx:1260`, `FreeWifiReportModal.tsx:601`, `UniversalReportModal.tsx:586`, `index.html:6-7` |
| `favicon.png` | 247,354 | `assets/favicon.png` | `public, max-age=86400, stale-while-revalidate=604800` | Not referenced in `src/` or `index.html` |
| `fonts/NotoSerif-Italic.ttf` | (font) | `assets/fonts/NotoSerif-Italic.ttf` | `public, max-age=31536000, immutable` | `src/utils/dtrVectorPdf.ts:109` |
| `fonts/NotoSerif-Regular.ttf` | (font) | `assets/fonts/NotoSerif-Regular.ttf` | `public, max-age=31536000, immutable` | `src/utils/dtrVectorPdf.ts:108`, `src/pages/SigningWorkspace.tsx:248` |
| `fonts/Roboto-Bold.ttf` | (font) | `assets/fonts/Roboto-Bold.ttf` | `public, max-age=31536000, immutable` | `src/utils/dtrVectorPdf.ts:107`, `src/pages/SigningWorkspace.tsx:249` |
| `fonts/Roboto-Regular.ttf` | (font) | `assets/fonts/Roboto-Regular.ttf` | `public, max-age=31536000, immutable` | `src/utils/dtrVectorPdf.ts:106` |
| `signatures/rene-jane-r-buena-signature.png` | (png) | `assets/signatures/rene-jane-r-buena-signature.png` | `public, max-age=86400, stale-while-revalidate=604800` | `src/utils/reneJaneAutoSign.ts:634` |

Additionally, `grep_search` across `src/` found two references to `/image.png` (`src/pages/Login.tsx:225` and `src/pages/Dashboard.tsx:182`), which does **not** currently exist in `public/`.

### 1.2 Environment, CSP, and Backend Contracts Verified
- `src/vite-env.d.ts:12`: `readonly VITE_R2_PUBLIC_URL?: string;` is already declared.
- `.env.example:40`: `VITE_R2_PUBLIC_URL=""` is documented as optional (falls back to local `public/` paths when unset).
- `server/services/r2Storage.ts:847-851`: `getPublicAssetUrl` normalizes `assetPath` under `assets/${trimmed}` and returns `${publicUrl}/${normalizedKey}`, while blocking `R2_PRIVATE_FOLDERS` (`dtr-pdfs`, `signing-workspace`, `signatures`, `p12` at lines 29-34).
- `api/index.ts:25-57`, `netlify.toml:30`, `vercel.json.bak:33`: CSP already permits `https://*.r2.dev`, `https://*.r2.cloudflarestorage.com`, `https:`, `img-src`, `font-src`, `connect-src`, `frame-src`, `object-src`, `child-src`.
- `server/routes/dtrGenerator.ts:253-257`: `formatDtrGeneratorRow` returns `signatureR2Key`, `signatureUrl` (presigned R2 GET URL), `storageProvider`, and `image_digiSigned: signatureR2Key ? null : (row.image_digiSigned || null)`.
- `server/routes/dtrGenerator.ts:1373-1384`: `POST /api/dtr-generator/sign-pdf` returns `{ success, signedR2Key, signedPdfUrl, expiresIn, sizeBytes, ...(wantBase64 ? { signedPdfBase64 } : {}), ... }` when `shouldUploadToR2` is true, and `{ success, signedPdfBase64, ... }` otherwise.
- `server/routes/dtrStorage.ts:717-745`: `GET /api/dtr-storage/database-capacity` already returns `dtrStorageR2RecordCount`, `dtrStorageTursoRecordCount`, `r2Storage` (`{ configured, provider, bucket, r2RecordCount, tursoRecordCount, pdfObjectCount, signatureObjectCount, estimatedBytes, estimatedMb }`), and `storageBreakdown`.

### 1.3 File-by-File Observations in `src/`
1. **`src/utils/dtrVectorPdf.ts`**:
   - Lines `105-110`: `preloadFonts()` fetches `"/fonts/Roboto-Regular.ttf"`, `"/fonts/Roboto-Bold.ttf"`, `"/fonts/NotoSerif-Regular.ttf"`, `"/fonts/NotoSerif-Italic.ttf"`.
   - Lines `593, 686` (`generateDtrVectorPdf`), `2542-2556` (`signUploadedArPdfBytes`), `4715-4722` (`signUploadedPdfBytes`): all assume `signatureImage` is a `data:image/...` or base64 string (calling `atob`/`base64ToUint8Array`/`doc.addImage`), which will fail if a caller passes an `https://` `signatureUrl` from `dtrGeneratorApi`.
   - Lines `1094-1096`, `1123-1125`, `2529-2534`, `2633-2643`, `4696-4700`: all 5 `dtrGeneratorApi.signPdfDocument(...)` call sites read `signResult.signedPdfBase64` only, ignoring `signResult.signedPdfUrl` if returned.
2. **`src/utils/reneJaneAutoSign.ts`**:
   - Line `634`: fallback client visual stamp executes `const resp = await fetch("/signatures/rene-jane-r-buena-signature.png");`.
   - Lines `621-624`: `signResult.signedPdfBase64` only (no `signResult.signedPdfUrl` fallback).
3. **`src/pages/SigningWorkspace.tsx`**:
   - Lines `248-249` (`generateWorkspaceFallbackPdfBytes`):
     - `const fontBytes = await fetch('/fonts/NotoSerif-Regular.ttf').then(res => res.arrayBuffer());`
     - `const boldFontBytes = await fetch('/fonts/Roboto-Bold.ttf').then(res => res.arrayBuffer());`
4. **`src/pages/AceDtrCombiner.tsx`**:
   - Line `83`: `const [pdfTimestamp, setPdfTimestamp] = useState(Date.now());`
   - Lines `186-187`: `dtrPdfFilename = "DTR_Ace_M._Malto_September_2026.pdf"`, `arPdfFilename = "AR_Ace_M._Malto_September_2026.pdf"`.
   - Lines `204-205`: `signedDtrBlobUrl || \`/${dtrPdfFilename}?v=${pdfTimestamp}\`` and `signedArBlobUrl || \`/${arPdfFilename}?v=${pdfTimestamp}\``.
   - Lines `210-211`: `signedDtrBlobUrl || \`/${dtrPdfFilename}\`` and `signedArBlobUrl || \`/${arPdfFilename}\``.
   - Lines `217, 300`: `setPdfTimestamp(Date.now())`.
   - Lines `232, 250`: `fetch(\`/${dtrPdfFilename}?v=${Date.now()}\`)` and `fetch(\`/${arPdfFilename}?v=${Date.now()}\`)`.
   - Lines `1028-1032`: `<iframe src={currentPdfUrl} ... />`.
   - Lines `928-945`, `1485-1680`: `dbCapacity` UI displays only Turso metrics (`dtrPdfMb`), not `dbCapacity.r2Storage` (which M2 added to `/api/dtr-storage/database-capacity`).
5. **`src/pages/Login.tsx`**:
   - Line `225`: `className="... bg-[url('/image.png')] ..."`
   - Line `240`: `src="/dict-logo.png"`
   - Line `252`: `src="/bagong-pilipinas-logo.png"`
6. **`src/pages/Dashboard.tsx`**:
   - Line `182`: `imgSrc={project.id === "ilcdb" ? "/image.png" : undefined}`
7. **`src/components/layout/Sidebar.tsx`**:
   - Line `171`: `src="/dict-logo.png"`
8. **`src/components/gatepass/GatePassModule.tsx`**:
   - Line `473`: `(r) => r.hasP12 || r.p12 || r.image_digiSigned || r.hasImageDigiSigned`
   - Line `477`: `if (!fullRecord.image_digiSigned && (fullRecord.hasImageDigiSigned || fullRecord.hasP12))`
   - Line `530`: `? userCs48Profile?.image_digiSigned || null`
   - Line `636-641`: `html2canvas(sheetRef.current, { scale: 2.5, useCORS: true, ... })`
   - Line `1260`: `src="/dict-logo.png"` (inside `sheetRef`)
   - Lines `1652, 1664`: `<img src={effectiveSignatureImage} ... />` (inside `sheetRef`)
9. **`src/components/freewifi/FreeWifiReportModal.tsx`**:
   - Line `601`: `src="/dict-logo.png"`
   - Line `625`: `src="/bagong-pilipinas-logo.png"`
   - Line `285`: `printFreeWifiReport(printableRef.current.innerHTML, reportTitle)` (`window.open("", "_blank")`, `src/utils/freewifiReportGenerator.ts:262-325`).
10. **`src/components/reports/UniversalReportModal.tsx`**:
    - Line `586`: `src="/dict-logo.png"`
    - Line `610`: `src="/bagong-pilipinas-logo.png"`
    - Line `331`: `printUniversalReport(printableRef.current.innerHTML, reportTitle)` (`window.open("", "_blank")`, `src/utils/universalReportGenerator.ts:183-233`).

---

## 2. Logic Chain

1. **R2 Asset Path Contract (`scripts/upload-assets-to-r2.ts:110-116` + `server/services/r2Storage.ts:847-851`)**:
   - All `public/<relPath>` files are stored in R2 under `assets/<relPath>`.
   - Therefore, when `VITE_R2_PUBLIC_URL` is configured (valid `http:`/`https:` origin, trailing slash trimmed), `resolveStaticAssetUrl(assetPath)` MUST produce `${baseUrl}/assets/${relPath}` (normalizing optional leading `/` and optional leading `assets/` so callers can pass `"/dict-logo.png"`, `"dict-logo.png"`, `"/fonts/Roboto-Regular.ttf"`, `"/signatures/rene-jane-r-buena-signature.png"`, or `dtrPdfFilename`).
   - When `VITE_R2_PUBLIC_URL` is unset, empty, or invalid, `resolveStaticAssetUrl(assetPath)` MUST return `/${relPath}` so local `public/` serving continues to work identically.
   - Because `p12/`, `dtr-pdfs/`, `signing-workspace/` (and non-static `signatures/<userId>/...`) are private R2 folders (`server/services/r2Storage.ts:29-34, 841-845`), `resolveStaticAssetUrl` must reject or avoid mapping private keys to `VITE_R2_PUBLIC_URL`, while explicitly permitting the static `public/` asset `signatures/rene-jane-r-buena-signature.png` -> `assets/signatures/rene-jane-r-buena-signature.png` (matching `explorer_m3_1/BRIEFING.md:40`).
2. **Edge Caching Hygiene (`AceDtrCombiner.tsx` + `scripts/upload-assets-to-r2.ts:36-42`)**:
   - `scripts/upload-assets-to-r2.ts` uploads static PDFs with `Cache-Control: public, max-age=86400, stale-while-revalidate=604800` and fonts with `immutable`.
   - `AceDtrCombiner.tsx:204-205, 232, 250` appends `?v=${pdfTimestamp}` and `?v=${Date.now()}`, which defeats Cloudflare R2 / CDN edge caching by creating a unique cache key on every render/click. Removing `?v=` from `currentPdfUrl` and `fetch(...)` restores cache hits, while moving `pdfRefreshKey` to React's `<iframe key={...}>` preserves the Refresh button's iframe reload behavior.
3. **CORS & Print Compatibility (`GatePassModule.tsx`, `FreeWifiReportModal.tsx`, `UniversalReportModal.tsx`)**:
   - `GatePassModule.tsx:636` invokes `html2canvas` with `useCORS: true`. When `dict-logo.png` (line `1260`) or `effectiveSignatureImage` (lines `1652, 1664`) comes from `VITE_R2_PUBLIC_URL` or a presigned R2 `signatureUrl`, adding `crossOrigin="anonymous"` on those `<img>` tags prevents canvas tainting during PDF export (provided R2 bucket CORS allows `GET` from the app origin, as documented in `.env.example:25`).
   - `GatePassModule.tsx:473, 477, 530` currently ignores `signatureUrl` when `image_digiSigned` is `null` (which `server/routes/dtrGenerator.ts:256` sets whenever `signature_r2_key` exists). Updating those 3 lines fixes personnel signature preview/PDF stamping in Gate Pass.
   - `FreeWifiReportModal` and `UniversalReportModal` print via `window.open("", "_blank")` (`about:blank`); when `VITE_R2_PUBLIC_URL` is set, `resolveStaticAssetUrl` yields an absolute `https://...` URL, which loads cleanly in blank print popups too.
4. **Signing Utility Resilience (`dtrVectorPdf.ts` & `reneJaneAutoSign.ts`)**:
   - `dtrVectorPdf.ts` and `reneJaneAutoSign.ts` call `dtrGeneratorApi.signPdfDocument` and currently require `signResult.signedPdfBase64`. Supporting `signResult.signedPdfUrl` fallback prevents regressions if callers or defaults ever return an R2 URL. Similarly, resolving non-`data:` `signatureImage` URLs to `data:` URLs at the start of async signing functions in `dtrVectorPdf.ts` prevents `atob()` crashes when an R2 `signatureUrl` is passed.

---

## 3. Exact Blueprint (Line-Referenced Edits)

### 3.0 Shared Helper Contract in `src/services/r2Client.ts` (Owned by M3 Part 1, Consumed by All F8 Files)
```ts
const PRIVATE_KEY_PREFIXES = ["p12/", "dtr-pdfs/", "signing-workspace/"];
const STATIC_SIGNATURE_WHITELIST = new Set(["signatures/rene-jane-r-buena-signature.png"]);

export function getPublicR2BaseUrl(): string | null {
  const raw = (import.meta.env.VITE_R2_PUBLIC_URL || "").trim().replace(/\/+$/, "");
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    return raw;
  } catch {
    return null;
  }
}

export function resolveStaticAssetUrl(assetPath: string): string {
  if (typeof assetPath !== "string") return "";
  const trimmed = assetPath.trim();
  if (!trimmed) return "";
  if (/^https?:\/\//i.test(trimmed) || trimmed.startsWith("data:") || trimmed.startsWith("blob:")) {
    return trimmed;
  }
  const stripped = trimmed.replace(/^\/+/, "");
  if (
    /[\x00-\x1f\x7f]/.test(stripped) ||
    /(%2e%2e|\.%2e|%2e\.|%2f|%5c)/i.test(stripped) ||
    stripped.includes("..") ||
    stripped.includes("\\") ||
    stripped.includes("?") ||
    stripped.includes("#")
  ) {
    throw new Error(`Invalid static asset path: ${assetPath}`);
  }

  const relPath = stripped.startsWith("assets/") ? stripped.slice("assets/".length) : stripped;
  if (!relPath) return "";

  // Never expose private R2 object prefixes via public CDN URL
  if (
    PRIVATE_KEY_PREFIXES.some((p) => relPath === p.slice(0, -1) || relPath.startsWith(p)) ||
    (relPath.startsWith("signatures/") && !STATIC_SIGNATURE_WHITELIST.has(relPath))
  ) {
    throw new Error(`Private R2 folder cannot be resolved as a public static asset: ${assetPath}`);
  }

  const baseUrl = getPublicR2BaseUrl();
  if (!baseUrl) {
    return `/${relPath}`;
  }
  return `${baseUrl}/assets/${relPath}`;
}
```

---

### 3.1 `src/utils/dtrVectorPdf.ts`
1. **Import `resolveStaticAssetUrl`** (top of file, after line `5`):
   ```ts
   import { resolveStaticAssetUrl } from "@/services/r2Client";
   ```
2. **Preload fonts via `resolveStaticAssetUrl`** (lines `105-110`):
   - **Before**:
     ```ts
     const [rReg, rBold, nReg, nItalic] = await Promise.all([
       fetch("/fonts/Roboto-Regular.ttf").then((r) => (r.ok ? r.arrayBuffer() : null)),
       fetch("/fonts/Roboto-Bold.ttf").then((r) => (r.ok ? r.arrayBuffer() : null)),
       fetch("/fonts/NotoSerif-Regular.ttf").then((r) => (r.ok ? r.arrayBuffer() : null)),
       fetch("/fonts/NotoSerif-Italic.ttf").then((r) => (r.ok ? r.arrayBuffer() : null)),
     ]);
     ```
   - **After**:
     ```ts
     const [rReg, rBold, nReg, nItalic] = await Promise.all([
       fetch(resolveStaticAssetUrl("/fonts/Roboto-Regular.ttf")).then((r) => (r.ok ? r.arrayBuffer() : null)),
       fetch(resolveStaticAssetUrl("/fonts/Roboto-Bold.ttf")).then((r) => (r.ok ? r.arrayBuffer() : null)),
       fetch(resolveStaticAssetUrl("/fonts/NotoSerif-Regular.ttf")).then((r) => (r.ok ? r.arrayBuffer() : null)),
       fetch(resolveStaticAssetUrl("/fonts/NotoSerif-Italic.ttf")).then((r) => (r.ok ? r.arrayBuffer() : null)),
     ]);
     ```
3. **Resilient helpers for R2 `signatureUrl` & `signedPdfUrl` responses** (near line `33`):
   ```ts
   async function resolveSignatureImageToDataUrl(src?: string | null): Promise<string | undefined> {
     if (!src) return undefined;
     if (src.startsWith("data:")) return src;
     if (/^(https?:\/\/|blob:|\/)/i.test(src)) {
       try {
         const resp = await fetch(src);
         if (!resp.ok) return undefined;
         const mime = (resp.headers.get("content-type") || "image/png").split(";")[0].trim();
         if (mime.includes("text/html")) return undefined;
         const buf = await resp.arrayBuffer();
         return `data:${mime || "image/png"};base64,${arrayBufferToBase64(buf)}`;
       } catch {
         return undefined;
       }
     }
     return src;
   }

   async function extractSignedPdfBytes(signResult: {
     success: boolean;
     signedPdfBase64?: string;
     signedPdfUrl?: string;
   }): Promise<Uint8Array | null> {
     if (!signResult.success) return null;
     if (signResult.signedPdfBase64) {
       return base64ToUint8Array(signResult.signedPdfBase64);
     }
     if (signResult.signedPdfUrl) {
       const resp = await fetch(signResult.signedPdfUrl);
       if (resp.ok) {
         return new Uint8Array(await resp.arrayBuffer());
       }
     }
     return null;
   }
   ```
   - Apply `resolveSignatureImageToDataUrl` at the start of `getSignedDtrVectorPdfBytes` (around line `881`, resolving `signatureImage`, `config.employeeSignatureImage`, `config.supervisorSignatureImage`), `signUploadedArPdfBytes` (around line `2481`), and `signUploadedPdfBytes` (around line `4566`).
   - Apply `extractSignedPdfBytes` at lines `1094-1096`, `1123-1125`, `2529-2534`, `2633-2643`, and `4696-4700`.

---

### 3.2 `src/utils/reneJaneAutoSign.ts`
1. **Import `resolveStaticAssetUrl`** (after line `2`):
   ```ts
   import { resolveStaticAssetUrl } from "@/services/r2Client";
   ```
2. **Resolve signature fallback PNG via R2 public URL** (line `634`):
   - **Before**:
     ```ts
     const resp = await fetch("/signatures/rene-jane-r-buena-signature.png");
     ```
   - **After**:
     ```ts
     const resp = await fetch(resolveStaticAssetUrl("/signatures/rene-jane-r-buena-signature.png"));
     ```
3. **Support `signedPdfUrl` fallback if `signedPdfBase64` is omitted** (lines `621-627`):
   - **Before**:
     ```ts
     if (signResult.success && signResult.signedPdfBase64) {
       finalBytes = base64ToUint8Array(signResult.signedPdfBase64);
       isCryptographic = true;
     } else if (signResult.error) {
     ```
   - **After**:
     ```ts
     if (signResult.success && signResult.signedPdfBase64) {
       finalBytes = base64ToUint8Array(signResult.signedPdfBase64);
       isCryptographic = true;
     } else if (signResult.success && signResult.signedPdfUrl) {
       const signedResp = await fetch(signResult.signedPdfUrl);
       if (!signedResp.ok) throw new Error(`Failed to fetch signed PDF (${signedResp.status})`);
       finalBytes = new Uint8Array(await signedResp.arrayBuffer());
       isCryptographic = true;
     } else if (signResult.error) {
     ```

---

### 3.3 `src/pages/SigningWorkspace.tsx`
1. **Import `resolveStaticAssetUrl`** (with other `@/services/*` imports near top of file).
2. **Resolve fallback PDF fonts via `resolveStaticAssetUrl`** (lines `248-249`):
   - **Before**:
     ```ts
     const fontBytes = await fetch('/fonts/NotoSerif-Regular.ttf').then(res => res.arrayBuffer());
     const boldFontBytes = await fetch('/fonts/Roboto-Bold.ttf').then(res => res.arrayBuffer());
     ```
   - **After**:
     ```ts
     const fontBytes = await fetch(resolveStaticAssetUrl('/fonts/NotoSerif-Regular.ttf')).then(res => res.arrayBuffer());
     const boldFontBytes = await fetch(resolveStaticAssetUrl('/fonts/Roboto-Bold.ttf')).then(res => res.arrayBuffer());
     ```

---

### 3.4 `src/pages/AceDtrCombiner.tsx`
1. **Import `resolveStaticAssetUrl`** (after line `43`):
   ```ts
   import { resolveStaticAssetUrl } from "@/services/r2Client";
   ```
2. **Replace `pdfTimestamp` URL query cache-buster with React `pdfRefreshKey`** (line `83`, `217`, `300`, `1028`):
   - Line `83` Before: `const [pdfTimestamp, setPdfTimestamp] = useState(Date.now());`
   - Line `83` After: `const [pdfRefreshKey, setPdfRefreshKey] = useState(0);`
   - Line `217` Before: `setPdfTimestamp(Date.now());` -> After: `setPdfRefreshKey((k) => k + 1);`
   - Line `300` Before: `setPdfTimestamp(Date.now());` -> After: `setPdfRefreshKey((k) => k + 1);`
   - Line `1028-1032` After: add `key={\`${selectedDoc}-${pdfRefreshKey}\`}` to `<iframe ... />` so Refresh still reloads the viewer without appending `?v=` to the R2 URL.
3. **Resolve static DTR & AR PDFs via `resolveStaticAssetUrl` and remove `?v=`** (lines `201-212`, `232`, `250`):
   - Lines `201-212` **Before**:
     ```ts
     const currentPdfUrl = isUploadedDoc && activeUploadedFile
       ? activeUploadedFile.blobUrl || ""
       : selectedDoc === "DTR"
       ? signedDtrBlobUrl || `/${dtrPdfFilename}?v=${pdfTimestamp}`
       : signedArBlobUrl || `/${arPdfFilename}?v=${pdfTimestamp}`;

     const currentDownloadUrl = isUploadedDoc && activeUploadedFile
       ? activeUploadedFile.blobUrl || ""
       : selectedDoc === "DTR"
       ? signedDtrBlobUrl || `/${dtrPdfFilename}`
       : signedArBlobUrl || `/${arPdfFilename}`;
     ```
   - Lines `201-212` **After**:
     ```ts
     const staticDtrUrl = resolveStaticAssetUrl(dtrPdfFilename);
     const staticArUrl = resolveStaticAssetUrl(arPdfFilename);

     const currentPdfUrl = isUploadedDoc && activeUploadedFile
       ? activeUploadedFile.blobUrl || ""
       : selectedDoc === "DTR"
       ? signedDtrBlobUrl || staticDtrUrl
       : signedArBlobUrl || staticArUrl;

     const currentDownloadUrl = isUploadedDoc && activeUploadedFile
       ? activeUploadedFile.blobUrl || ""
       : selectedDoc === "DTR"
       ? signedDtrBlobUrl || staticDtrUrl
       : signedArBlobUrl || staticArUrl;
     ```
   - Line `232` **Before**: `const dtrResp = await fetch(\`/${dtrPdfFilename}?v=${Date.now()}\`);`
   - Line `232` **After**: `const dtrResp = await fetch(resolveStaticAssetUrl(dtrPdfFilename));`
   - Line `250` **Before**: `const arResp = await fetch(\`/${arPdfFilename}?v=${Date.now()}\`);`
   - Line `250` **After**: `const arResp = await fetch(resolveStaticAssetUrl(arPdfFilename));`
4. **R2 Storage Breakdown Display (Optional/Additive in Tab 3, lines `1485-1680`)**:
   - `dbCapacity?.r2Storage` (returned by `GET /api/dtr-storage/database-capacity`) can be surfaced in a summary card alongside Turso metrics (e.g., showing `r2Storage.r2RecordCount` records / `r2Storage.estimatedMb` MB offloaded to R2 vs `dtrStorageTursoRecordCount` legacy rows) once `DatabaseCapacity` in `src/services/api.ts:1119-1144` includes the optional `r2Storage` and `storageBreakdown` fields.

---

### 3.5 `src/pages/Login.tsx`
1. **Import `resolveStaticAssetUrl`** (after line `8`):
   ```ts
   import { resolveStaticAssetUrl } from "@/services/r2Client";
   ```
2. **Background & Official Logos** (lines `224-255`):
   - Line `224-227` **Before**:
     ```tsx
     <div 
       className="absolute inset-0 bg-[url('/image.png')] bg-cover bg-center bg-no-repeat opacity-30 pointer-events-none mix-blend-screen" 
       aria-hidden="true"
     />
     ```
   - Line `224-227` **After** (Tailwind arbitrary `bg-[url(...)]` cannot interpolate dynamic JS runtime URLs):
     ```tsx
     <div
       className="absolute inset-0 bg-cover bg-center bg-no-repeat opacity-30 pointer-events-none mix-blend-screen"
       style={{ backgroundImage: `url('${resolveStaticAssetUrl("/image.png")}')` }}
       aria-hidden="true"
     />
     ```
   - Line `240` **Before**: `src="/dict-logo.png"` -> **After**: `src={resolveStaticAssetUrl("/dict-logo.png")}`
   - Line `252` **Before**: `src="/bagong-pilipinas-logo.png"` -> **After**: `src={resolveStaticAssetUrl("/bagong-pilipinas-logo.png")}`

---

### 3.6 `src/pages/Dashboard.tsx`
1. **Import `resolveStaticAssetUrl`** (after line `14`):
   ```ts
   import { resolveStaticAssetUrl } from "@/services/r2Client";
   ```
2. **KPI Card Image** (line `182`):
   - **Before**: `imgSrc={project.id === "ilcdb" ? "/image.png" : undefined}`
   - **After**: `imgSrc={project.id === "ilcdb" ? resolveStaticAssetUrl("/image.png") : undefined}`

---

### 3.7 `src/components/layout/Sidebar.tsx`
1. **Import `resolveStaticAssetUrl`** (after line `14`):
   ```ts
   import { resolveStaticAssetUrl } from "@/services/r2Client";
   ```
2. **Sidebar Brand Logo** (line `171`):
   - **Before**: `src="/dict-logo.png"`
   - **After**: `src={resolveStaticAssetUrl("/dict-logo.png")}`

---

### 3.8 `src/components/gatepass/GatePassModule.tsx`
1. **Import `resolveStaticAssetUrl`** (with `@/services/*` imports near top of file).
2. **R2 `signatureUrl` Support for Personnel Signatures** (lines `473`, `477`, `530`):
   - Line `473` **Before**:
     ```ts
     (r) => r.hasP12 || r.p12 || r.image_digiSigned || r.hasImageDigiSigned
     ```
   - Line `473` **After**:
     ```ts
     (r) => r.hasP12 || r.p12 || r.signatureUrl || r.signatureR2Key || r.image_digiSigned || r.hasImageDigiSigned
     ```
   - Line `477` **Before**:
     ```ts
     if (!fullRecord.image_digiSigned && (fullRecord.hasImageDigiSigned || fullRecord.hasP12)) {
     ```
   - Line `477` **After**:
     ```ts
     if (!fullRecord.signatureUrl && !fullRecord.image_digiSigned && (fullRecord.hasImageDigiSigned || fullRecord.hasP12)) {
     ```
   - Line `530` **Before**:
     ```ts
     ? userCs48Profile?.image_digiSigned || null
     ```
   - Line `530` **After**:
     ```ts
     ? userCs48Profile?.signatureUrl || userCs48Profile?.image_digiSigned || null
     ```
3. **Header Logo + `html2canvas` CORS Support** (lines `1259-1263`, `1652`, `1664`):
   - Line `1259-1263` **Before**:
     ```tsx
     <img
       src="/dict-logo.png"
       alt="DICT Official Logo"
       className="h-16 w-16 object-contain shrink-0"
     />
     ```
   - Line `1259-1263` **After**:
     ```tsx
     <img
       src={resolveStaticAssetUrl("/dict-logo.png")}
       alt="DICT Official Logo"
       crossOrigin="anonymous"
       className="h-16 w-16 object-contain shrink-0"
     />
     ```
   - Lines `1652` and `1664`: add `crossOrigin="anonymous"` to `<img src={effectiveSignatureImage} ... />` so `html2canvas` (`useCORS: true` at line `638`) renders presigned R2 `signatureUrl` images cleanly without canvas tainting.

---

### 3.9 `src/components/freewifi/FreeWifiReportModal.tsx`
1. **Import `resolveStaticAssetUrl`** (with `@/services/*` imports near top of file).
2. **Official Dual Logos** (lines `601`, `625`):
   - Line `601` **Before**: `src="/dict-logo.png"` -> **After**: `src={resolveStaticAssetUrl("/dict-logo.png")}`
   - Line `625` **Before**: `src="/bagong-pilipinas-logo.png"` -> **After**: `src={resolveStaticAssetUrl("/bagong-pilipinas-logo.png")}`

---

### 3.10 `src/components/reports/UniversalReportModal.tsx`
1. **Import `resolveStaticAssetUrl`** (with `@/services/*` imports near top of file).
2. **Official Dual Logos** (lines `586`, `610`):
   - Line `586` **Before**: `src="/dict-logo.png"` -> **After**: `src={resolveStaticAssetUrl("/dict-logo.png")}`
   - Line `610` **Before**: `src="/bagong-pilipinas-logo.png"` -> **After**: `src={resolveStaticAssetUrl("/bagong-pilipinas-logo.png")}`

---

## 4. Caveats

1. **`/image.png` Missing from `public/`**: `Login.tsx:225` and `Dashboard.tsx:182` reference `/image.png`, which does not exist in `public/`. Resolving it via `resolveStaticAssetUrl("/image.png")` preserves parity (pointing to `${VITE_R2_PUBLIC_URL}/assets/image.png` when set, `/image.png` when unset), and it will 404 in both environments unless an `image.png` asset is added to `public/` and synced to R2.
2. **`index.html` Favicon (`index.html:6-7`)**: `index.html` uses `<link rel="icon" type="image/png" href="/dict-logo.png" />` and `<link rel="apple-touch-icon" href="/dict-logo.png" />`. Static HTML cannot safely use `%VITE_R2_PUBLIC_URL%/assets/dict-logo.png` because when `VITE_R2_PUBLIC_URL` is unset/empty that would emit `/assets/dict-logo.png` (which 404s locally). Leaving `index.html:6-7` as `/dict-logo.png` (or updating `document.querySelector('link[rel="icon"]')` at runtime in `main.tsx` only when `getPublicR2BaseUrl()` is non-null) avoids breaking local builds.
3. **Cross-Origin `<a download>` in `AceDtrCombiner.tsx:651-663`**: Browsers ignore the HTML5 `download` attribute on cross-origin `<a href="https://pub-xxxx.r2.dev/...">` links unless fetched as a Blob or served with `Content-Disposition: attachment`. When `signedDtrBlobUrl` / `signedArBlobUrl` is present it uses a same-origin `blob:` URL; for unsigned static PDFs on R2, clicking Download will open/stream from R2 unless an onClick Blob download helper is added.
4. **R2 CORS Requirement**: `fetch(...)` for fonts/PDFs/signatures and `<img crossOrigin="anonymous">` for `html2canvas` require the Cloudflare R2 bucket CORS policy to allow `GET` (and `PUT` for uploads) from the frontend origin, as noted in `.env.example:25`.
5. **Untouched `public/` Assets**: `public/DTR_RALPH_DELA_TORRE_September_2026.pdf` and `public/favicon.png` are synced to R2 (`assets/...`) by `scripts/upload-assets-to-r2.ts`, but have no callers in `src/`.

---

## 5. Conclusion

All F8 static asset offloading and remaining M3 component updates are completely scoped across `src/services/r2Client.ts` (`resolveStaticAssetUrl`) and the 10 `src/` files above:
- Every `public/` font, logo, sample PDF, and signature PNG switches cleanly to `${VITE_R2_PUBLIC_URL}/assets/<relPath>` when `VITE_R2_PUBLIC_URL` is set, and falls back to `/<relPath>` when unset.
- Query-string cache-busting (`?v=${pdfTimestamp}` and `?v=${Date.now()}`) is eliminated in `AceDtrCombiner.tsx` so Cloudflare R2 edge caching works as intended.
- `GatePassModule.tsx`, `dtrVectorPdf.ts`, and `reneJaneAutoSign.ts` gain full compatibility with R2 presigned `signatureUrl` / `signedPdfUrl` responses and cross-origin `html2canvas` rendering.

---

## 6. Verification Method

After implementing M3 Part 1 (`r2Client.ts`) and Part 3 (F8):
1. **Typecheck & Build**:
   ```bash
   npm run lint
   npm run build
   ```
   Confirm exit code `0` with no TypeScript or Vite bundling errors.
2. **Dry-Run Static Asset Sync Verification**:
   ```bash
   npx tsx scripts/upload-assets-to-r2.ts --dry-run
   ```
   Confirm every `assets/<relPath>` key matches what `resolveStaticAssetUrl("/<relPath>")` produces.
3. **Source Grep Audit** (ensure no hardcoded `public/` asset paths or `?v=` cache-busters remain in `src/`):
   - Search `src/` for `"/fonts/`, `"/signatures/`, `"/dict-logo.png"`, `"/bagong-pilipinas-logo.png"`, `"/image.png"`, and `?v=` — expected `0` raw un-wrapped matches (outside `r2Client.ts` comments/whitelist if any).
4. **Runtime Dual-Mode Check**:
   - With `VITE_R2_PUBLIC_URL` unset: verify `resolveStaticAssetUrl("/dict-logo.png") === "/dict-logo.png"`, `resolveStaticAssetUrl("/fonts/Roboto-Regular.ttf") === "/fonts/Roboto-Regular.ttf"`, and `AceDtrCombiner` PDF viewer loads `/DTR_Ace_M._Malto_September_2026.pdf` without `?v=`.
   - With `VITE_R2_PUBLIC_URL="https://pub-example.r2.dev/"`: verify `resolveStaticAssetUrl("/dict-logo.png") === "https://pub-example.r2.dev/assets/dict-logo.png"`, `resolveStaticAssetUrl("/signatures/rene-jane-r-buena-signature.png") === "https://pub-example.r2.dev/assets/signatures/rene-jane-r-buena-signature.png"`, private prefixes (`"p12/x.p12"`, `"dtr-pdfs/x.pdf"`, `"signing-workspace/x.pdf"`, `"signatures/usr-1/sig.png"`) throw/reject, and `GatePassModule` PDF export completes without `html2canvas` tainted-canvas errors.
   - **Invalidation conditions**: Any failure of `npm run lint`, `npm run build`, leftover `?v=` on static asset fetches, or broken image/font/PDF loads in either `VITE_R2_PUBLIC_URL` set or unset mode invalidates completion.
