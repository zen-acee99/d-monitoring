# Handoff Report — M1 Iteration 3 Minor Hardening Investigation (`explorer_m1_it3_2`)

**Summary:** All 4 minor security/validation hardening items in `server/services/r2Storage.ts` and `scripts/upload-assets-to-r2.ts` are localized, backward-compatible for all valid inputs and the 11 existing `public/` assets, and require no new constants or helper functions. Below are exact line-referenced `before -> after` edits and verification steps.

**Handoff Type:** Hard (Task complete; ready for worker implementation)

---

## 1. Observation

### 1.1 `createPresignedDownloadUrl` (`server/services/r2Storage.ts:647-692`)
- At `server/services/r2Storage.ts:664-669`:
  ```ts
    const trimmedName = input.downloadFilename.trim();
    if (trimmedName) {
      const safeName = trimmedName.replace(/["\r\n\\/]/g, "_");
      responseContentDisposition = `attachment; filename="${safeName}"`;
    }
  ```
- Only `"`, `\r`, `\n`, `\`, and `/` are replaced with `_`. Non-CRLF ASCII control characters (`\x00-\x1f`, `\x7f`, such as `\x07` or `\x00`) survive into `ResponseContentDisposition`, which causes Node HTTP servers serving the presigned response header to throw `ERR_INVALID_CHAR` (observed in `challenger_m1_it2_1_v2/handoff.md:54,74`).
- `grep_search` across `server/` shows `createPresignedDownloadUrl` is only called in `server/routes/r2Storage.ts:67,93`.

### 1.2 `validateContentType` (`server/services/r2Storage.ts:107-149`)
- `ASCII_CONTROL_CHAR_REGEX` is already defined at `server/services/r2Storage.ts:43`:
  ```ts
  const ASCII_CONTROL_CHAR_REGEX = /[\x00-\x1f\x7f]/;
  ```
- At `server/services/r2Storage.ts:116-119`:
  ```ts
  const trimmed = rawContentType.trim();
  if (/[\r\n\0]/.test(trimmed) || !CONTENT_TYPE_REGEX.test(trimmed)) {
    throw new R2StorageError(`Invalid contentType "${trimmed}".`, 400);
  }
  ```
- Checking `/[\r\n\0]/` instead of `ASCII_CONTROL_CHAR_REGEX` allows other ASCII control chars (e.g. `\x07`) inside quoted MIME parameters (such as `'application/pdf; name="bad\x07.pdf"'`), even though `baseMime` strips parameters (observed in `reviewer_m1_it2_1/handoff.md:66` and `challenger_m1_it2_1_v2/handoff.md:23,75`).
- `grep_search` across `server/` shows `validateContentType` is called at `server/services/r2Storage.ts:602` (`createPresignedUploadUrl`) and `server/services/r2Storage.ts:702` (`putObjectBuffer`), and exported for callers such as `scripts/upload-assets-to-r2.ts`.

### 1.3 `getPublicAssetUrl` (`server/services/r2Storage.ts:826-850`)
- At `server/services/r2Storage.ts:826-838`:
  ```ts
  export function getPublicAssetUrl(assetPath: string): string | null {
    if (typeof assetPath !== "string") return null;
    if (ASCII_CONTROL_CHAR_REGEX.test(assetPath)) return null;
    const trimmed = assetPath.trim().replace(/^\/+/, "");
    if (
      !trimmed ||
      ENCODED_TRAVERSAL_REGEX.test(trimmed) ||
      trimmed.includes("..") ||
      trimmed.includes("\\")
    ) {
      return null;
    }
  ```
- By contrast, `validateSafeInputString` (`server/services/r2Storage.ts:460-474`) and `validateObjectKey` (`server/services/r2Storage.ts:557-571`) also reject `?` (`value.includes("?")`) and `#` (`value.includes("#")`).
- `grep_search` across `server/`, `scripts/`, `api/`, and `src/` shows `getPublicAssetUrl` is only called at `scripts/upload-assets-to-r2.ts:114`.

### 1.4 `scripts/upload-assets-to-r2.ts` (`lines 4-10, 107-153`)
- Imports at `scripts/upload-assets-to-r2.ts:4-10` do not include `validateObjectKey` or `validateContentType`.
- In the file loop (`scripts/upload-assets-to-r2.ts:107-153`), when `dryRun` is `true` (`lines 116-122`), the script logs and `continue`s before calling `putObjectBuffer`, so neither `validateObjectKey(key)` nor `validateContentType("assets", contentType, { allowSvgInAssets: true })` runs during `--dry-run` (observed in `reviewer_m1_it2_2/handoff.md:96-100`).
- Additionally, in live mode with `--skip-existing` (`lines 125-135`), `headObject(key)` validates `key` via `validateObjectKey`, but `validateContentType` was only reached if the object did not already exist and `putObjectBuffer` ran.
- `find_by_name` on `public/` shows 11 regular files (`.pdf`, `.png`, `.ttf`, including `fonts/*.ttf` and `signatures/rene-jane-r-buena-signature.png`), all of which produce valid `assets/...` keys and allowed `assets` MIME types (`application/pdf`, `image/png`, `font/ttf`).
- Both `validateObjectKey` (`server/services/r2Storage.ts:547-596`) and `validateContentType` (`server/services/r2Storage.ts:107-149`) are pure functions requiring zero R2 environment variables.
- Baseline checks run on current repo: `npm run lint` (`tsc --noEmit`) exited `0`; targeted NodeNext `tsc --noEmit` on `server/services/r2Storage.ts server/routes/r2Storage.ts scripts/upload-assets-to-r2.ts` exited `0`.

---

## 2. Logic Chain

1. **Item 1 (`server/services/r2Storage.ts:666`)**: Replacing `/["\r\n\\/]/g` with `/[\x00-\x1f\x7f"\\/]/g` (without a `+` quantifier) preserves identical character-for-character output for existing inputs like `'report"bad\r\nname.pdf'` -> `'report_bad__name.pdf'`, while replacing every remaining ASCII control character (`\x00-\x1f`, `\x7f`) with `_` so `ResponseContentDisposition` never emits an invalid HTTP header value (`ERR_INVALID_CHAR`).
2. **Item 2 (`server/services/r2Storage.ts:117`)**: Replacing `/[\r\n\0]/.test(trimmed)` with `ASCII_CONTROL_CHAR_REGEX.test(trimmed)` reuses the file's existing constant (`line 43`) and aligns `validateContentType` with `validateSafeInputString` (`line 462`), `buildObjectKey` (`lines 486, 508`), `validateObjectKey` (`line 558`), and `getPublicAssetUrl` (`line 828`). Valid MIME strings (`application/pdf`, `application/pdf; charset=utf-8`, etc.) contain no ASCII control chars after `.trim()`, so valid requests are unaffected while control-char-smuggled parameters like `name="bad\x07.pdf"` now fail closed with `400`.
3. **Item 3 (`server/services/r2Storage.ts:830-837`)**: Adding `trimmed.includes("?") || trimmed.includes("#")` to `getPublicAssetUrl` matches `validateSafeInputString` (`lines 465-466`) and `validateObjectKey` (`lines 561-562`), returning `null` for query/fragment injection while leaving all clean `public/` asset paths (`assets/fonts/Roboto-Regular.ttf`, `dict-logo.png`, etc.) unchanged.
4. **Item 4 (`scripts/upload-assets-to-r2.ts:4-10, 116-152`)**: Calling `validateObjectKey(key)` and `validateContentType("assets", contentType, { allowSvgInAssets: true })` inside a `try/catch` block before `if (dryRun)` ensures:
   - Both `--dry-run` and live mode (including `--skip-existing`) validate object keys and MIME types without needing R2 credentials.
   - Any invalid filename or unsupported extension (mapped by `getMimeType` to `application/octet-stream`, which is disallowed in `"assets"`) logs `[FAILED] ${key}: ...`, increments `failed`, prints the summary, and exits `1` via `if (failed > 0) process.exit(1);` (`lines 159-161`).
   - `.svg` files in `public/` continue to pass validation (`allowSvgInAssets: true`), matching `putObjectBuffer` at `line 142`.

---

## 3. Exact Proposed `before -> after` Edits

### Edit 1 — `server/services/r2Storage.ts:116-119` (`validateContentType`)

**Before:**
```ts
  const trimmed = rawContentType.trim();
  if (/[\r\n\0]/.test(trimmed) || !CONTENT_TYPE_REGEX.test(trimmed)) {
    throw new R2StorageError(`Invalid contentType "${trimmed}".`, 400);
  }
```

**After:**
```ts
  const trimmed = rawContentType.trim();
  if (ASCII_CONTROL_CHAR_REGEX.test(trimmed) || !CONTENT_TYPE_REGEX.test(trimmed)) {
    throw new R2StorageError(`Invalid contentType "${trimmed}".`, 400);
  }
```

### Edit 2 — `server/services/r2Storage.ts:664-669` (`createPresignedDownloadUrl`)

**Before:**
```ts
    const trimmedName = input.downloadFilename.trim();
    if (trimmedName) {
      const safeName = trimmedName.replace(/["\r\n\\/]/g, "_");
      responseContentDisposition = `attachment; filename="${safeName}"`;
    }
```

**After:**
```ts
    const trimmedName = input.downloadFilename.trim();
    if (trimmedName) {
      const safeName = trimmedName.replace(/[\x00-\x1f\x7f"\\/]/g, "_");
      responseContentDisposition = `attachment; filename="${safeName}"`;
    }
```

### Edit 3 — `server/services/r2Storage.ts:829-837` (`getPublicAssetUrl`)

**Before:**
```ts
  const trimmed = assetPath.trim().replace(/^\/+/, "");
  if (
    !trimmed ||
    ENCODED_TRAVERSAL_REGEX.test(trimmed) ||
    trimmed.includes("..") ||
    trimmed.includes("\\")
  ) {
    return null;
  }
```

**After:**
```ts
  const trimmed = assetPath.trim().replace(/^\/+/, "");
  if (
    !trimmed ||
    ENCODED_TRAVERSAL_REGEX.test(trimmed) ||
    trimmed.includes("..") ||
    trimmed.includes("\\") ||
    trimmed.includes("?") ||
    trimmed.includes("#")
  ) {
    return null;
  }
```

### Edit 4 — `scripts/upload-assets-to-r2.ts:4-10` and `116-152`

**Before (`lines 4-10`):**
```ts
import {
  requireR2Config,
  putObjectBuffer,
  headObject,
  getPublicAssetUrl,
  R2StorageError,
} from "../server/services/r2Storage.js";
```

**After (`lines 4-10`):**
```ts
import {
  requireR2Config,
  putObjectBuffer,
  headObject,
  getPublicAssetUrl,
  validateObjectKey,
  validateContentType,
  R2StorageError,
} from "../server/services/r2Storage.js";
```

**Before (`lines 116-153`):**
```ts
    if (dryRun) {
      console.log(
        `[DRY-RUN] ${key} | ${sizeBytes} B | ${contentType} | Cache-Control: ${cacheControl} | URL: ${publicUrl ?? "(R2_PUBLIC_URL not set)"}`
      );
      totalBytes += sizeBytes;
      continue;
    }

    try {
      if (skipExisting) {
        const existing = await headObject(key);
        if (existing.exists && existing.contentLength === sizeBytes) {
          console.log(
            `[SKIPPED] ${key} (${sizeBytes} B, matches existing) -> ${publicUrl ?? key}`
          );
          skipped += 1;
          totalBytes += sizeBytes;
          continue;
        }
      }

      const res = await putObjectBuffer({
        key,
        body,
        contentType,
        cacheControl,
        allowSvgInAssets: true,
      });
      console.log(
        `[UPLOADED] ${key} (${res.sizeBytes} B, ${contentType}) -> ${res.publicUrl ?? key}`
      );
      uploaded += 1;
      totalBytes += sizeBytes;
    } catch (err: any) {
      console.error(`[FAILED] ${key}: ${err?.message || err}`);
      failed += 1;
    }
  }
```

**After (`lines 116-153`):**
```ts
    try {
      const validatedKey = validateObjectKey(key);
      const validatedContentType = validateContentType("assets", contentType, {
        allowSvgInAssets: true,
      });

      if (dryRun) {
        console.log(
          `[DRY-RUN] ${validatedKey} | ${sizeBytes} B | ${validatedContentType} | Cache-Control: ${cacheControl} | URL: ${publicUrl ?? "(R2_PUBLIC_URL not set)"}`
        );
        totalBytes += sizeBytes;
        continue;
      }

      if (skipExisting) {
        const existing = await headObject(validatedKey);
        if (existing.exists && existing.contentLength === sizeBytes) {
          console.log(
            `[SKIPPED] ${validatedKey} (${sizeBytes} B, matches existing) -> ${publicUrl ?? validatedKey}`
          );
          skipped += 1;
          totalBytes += sizeBytes;
          continue;
        }
      }

      const res = await putObjectBuffer({
        key: validatedKey,
        body,
        contentType: validatedContentType,
        cacheControl,
        allowSvgInAssets: true,
      });
      console.log(
        `[UPLOADED] ${validatedKey} (${res.sizeBytes} B, ${validatedContentType}) -> ${res.publicUrl ?? validatedKey}`
      );
      uploaded += 1;
      totalBytes += sizeBytes;
    } catch (err: any) {
      console.error(`[FAILED] ${key}: ${err?.message || err}`);
      failed += 1;
    }
  }
```

---

## 4. Caveats

- **Read-only / `demo` integrity constraints**: Zero repository files were modified; zero files under `tests/` and zero `.env` files were read.
- **`validateContentType` internal HTAB (`\t`)**: Using `ASCII_CONTROL_CHAR_REGEX` (`[\x00-\x1f\x7f]`) rejects horizontal tabs (`\x09`) inside MIME parameter separators (e.g., `application/pdf;\tcharset=utf-8`), whereas leading/trailing tabs are trimmed before the regex check. Standard `type/subtype; param=value` strings use spaces (`0x20`).
- **`createPresignedDownloadUrl` non-ASCII (`> \x7f`)**: Replacing `[\x00-\x1f\x7f"\\/]` handles all ASCII control characters, quotes, and slashes; non-ASCII Unicode filenames (> `\x7f`) are outside this scope and unchanged.
- **`upload-assets-to-r2.ts` `validateObjectKey` vs internal spaces**: `validateObjectKey` rejects leading/trailing whitespace, control chars, `?`, `#`, `..`, `\\`, `//`, and encoded traversal (`%2e%2e`, `%2f`, `%5c`), while allowing internal spaces in existing filenames (no existing `public/` file has spaces).

---

## 5. Conclusion

All 4 minor hardening items are safe, minimal, and backward-compatible. Implementing the 4 exact edits in `server/services/r2Storage.ts` (`lines 117, 666, 835-836`) and `scripts/upload-assets-to-r2.ts` (`lines 4-10, 116-153`) resolves all remaining M1 Iteration 2 minor sanitization/dry-run validation notes with zero breaking changes to existing M1 contracts.

---

## 6. Verification Method

After applying the 4 edits:
1. Run `npm run lint` -> expect exit code `0`.
2. Run `./node_modules/.bin/tsc --noEmit --target ES2022 --module NodeNext --moduleResolution NodeNext --skipLibCheck --esModuleInterop server/services/r2Storage.ts server/routes/r2Storage.ts scripts/upload-assets-to-r2.ts` -> expect exit code `0`.
3. Run `npm run build` -> expect exit code `0`.
4. Run `npx tsx scripts/upload-assets-to-r2.ts --dry-run` -> expect exit code `0` and summary `totalFiles=11, uploaded=0, skipped=0, failed=0, totalBytes=5738751`.
5. Run an ephemeral `%TEMP%` verification check (deleted after run) verifying:
   - `validateContentType("dtr-pdfs", 'application/pdf; name="bad\x07.pdf"')` throws `R2StorageError` (`statusCode: 400`), while `validateContentType("dtr-pdfs", "Application/PDF; charset=utf-8")` returns `"application/pdf"`.
   - `createPresignedDownloadUrl({ key: "dtr-pdfs/test.pdf", downloadFilename: 'good\x07\x00"bad\r\nname.pdf' })` produces a URL whose `response-content-disposition` query parameter contains `attachment; filename="good___bad__name.pdf"` with no ASCII control characters, and an HTTP GET against a mock server does not fail with `ERR_INVALID_CHAR`.
   - `getPublicAssetUrl("dict-logo.png?v=1")` and `getPublicAssetUrl("dict-logo.png#frag")` return `null`, while `getPublicAssetUrl("fonts/Roboto-Regular.ttf")` returns `${R2_PUBLIC_URL}/assets/fonts/Roboto-Regular.ttf`.
   - Running `scripts/upload-assets-to-r2.ts --dry-run` against a temporary copy of `public/` containing a `.html` file or `?`-named file exits with code `1` and logs `[FAILED]`, while a valid `.svg` in `public/` succeeds under `--dry-run`.
- **Invalidation conditions**: Any non-zero exit from `npm run lint`, targeted `tsc`, `npm run build`, or `upload-assets-to-r2.ts --dry-run` on the repo's 11 `public/` files; any ASCII control character surviving into `ResponseContentDisposition`; `validateContentType` accepting `\x07` in parameters; `getPublicAssetUrl` returning non-`null` for `?` or `#`; or `--dry-run` exiting `0` when `public/` contains a `.html`/`.txt` file or invalid key.
