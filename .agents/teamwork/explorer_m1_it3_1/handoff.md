# Handoff Report — M1 Iteration 3 CSP Remediation (`explorer_m1_it3_1`)

**Core Summary:** Both `server/index.ts` (`lines 27-38, 51`) and `api/index.ts` (`lines 25-36, 49`) currently omit `process.env.R2_ENDPOINT` from `getR2CspOrigins()` and omit `${r2CspOrigins}` from `img-src`, `font-src`, and `connect-src` in their `Content-Security-Policy` headers; `netlify.toml:30` and `vercel.json.bak:33` already cover production HTTPS R2 origins via `https://*.r2.dev https://*.r2.cloudflarestorage.com` and `https:` and require no CSP changes.

**Handoff Type:** Hard (Investigation complete; ready for M1 Iteration 3 worker implementation)

---

## 1. Observation

### 1.1 `server/index.ts` (`lines 27-54`)
- `getR2CspOrigins()` (`server/index.ts:27-38`):
  ```ts
  function getR2CspOrigins(): string {
    const r2PublicOrigin = (() => {
      try {
        return process.env.R2_PUBLIC_URL ? new URL(process.env.R2_PUBLIC_URL).origin : "";
      } catch {
        return "";
      }
    })();
    return ["https://*.r2.dev", "https://*.r2.cloudflarestorage.com", r2PublicOrigin]
      .filter(Boolean)
      .join(" ");
  }
  ```
  Only parses `process.env.R2_PUBLIC_URL`; does not include `process.env.R2_ENDPOINT`, does not `.trim()`, does not restrict scheme to `http:`/`https:`, and does not deduplicate if `R2_PUBLIC_URL` matches another entry.
- Security headers middleware (`server/index.ts:49-52`, CSP template at line `51`):
  ```ts
  res.setHeader(
    "Content-Security-Policy",
    `default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' https:; style-src 'self' 'unsafe-inline' https:; img-src 'self' data: blob: https:; font-src 'self' data: https:; connect-src 'self' https: wss: ws:; frame-src 'self' blob: data: ${r2CspOrigins} https:; object-src 'self' blob: data: ${r2CspOrigins} https:; child-src 'self' blob: data: ${r2CspOrigins} https:; frame-ancestors 'self';`
  );
  ```
  `frame-src`, `object-src`, and `child-src` include `${r2CspOrigins}`, while `img-src`, `font-src`, and `connect-src` do **not**.

### 1.2 `api/index.ts` (`lines 25-52`)
- `getR2CspOrigins()` (`api/index.ts:25-36`):
  ```ts
  function getR2CspOrigins(): string {
    const r2PublicOrigin = (() => {
      try {
        return process.env.R2_PUBLIC_URL ? new URL(process.env.R2_PUBLIC_URL).origin : "";
      } catch {
        return "";
      }
    })();
    return ["https://*.r2.dev", "https://*.r2.cloudflarestorage.com", r2PublicOrigin]
      .filter(Boolean)
      .join(" ");
  }
  ```
  Identical gap to `server/index.ts:27-38`: omits `process.env.R2_ENDPOINT`, trimming, protocol filtering, and deduplication.
- Security headers middleware (`api/index.ts:47-50`, CSP template at line `49`):
  ```ts
  res.setHeader(
    "Content-Security-Policy",
    `default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' https://accounts.google.com https://apis.google.com https://www.gstatic.com; style-src 'self' 'unsafe-inline' https:; img-src 'self' data: blob: https:; font-src 'self' data: https:; connect-src 'self' https: wss: ws:; frame-src 'self' blob: data: https://accounts.google.com https://*.firebaseapp.com ${r2CspOrigins}; object-src 'self' blob: data: ${r2CspOrigins}; child-src 'self' blob: data: ${r2CspOrigins}; frame-ancestors 'self';`
  );
  ```
  `frame-src`, `object-src`, and `child-src` include `${r2CspOrigins}`, while `img-src`, `font-src`, and `connect-src` do **not**. Note that `netlify/functions/index.ts:1-4` wraps and exports `api/index.ts` directly.

### 1.3 `netlify.toml` (`line 30`) and `vercel.json.bak` (`line 33`)
- `netlify.toml:30`:
  ```toml
  Content-Security-Policy = "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' https://accounts.google.com https://apis.google.com https://www.gstatic.com; style-src 'self' 'unsafe-inline' https:; img-src 'self' data: blob: https:; font-src 'self' data: https:; connect-src 'self' https: wss: ws:; frame-src 'self' blob: data: https://accounts.google.com https://*.firebaseapp.com https://*.r2.dev https://*.r2.cloudflarestorage.com https:; object-src 'self' blob: data: https://*.r2.dev https://*.r2.cloudflarestorage.com https:; child-src 'self' blob: data: https://*.r2.dev https://*.r2.cloudflarestorage.com https:; frame-ancestors 'self';"
  ```
- `vercel.json.bak:33`:
  ```json
  "value": "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' https://accounts.google.com https://apis.google.com https://www.gstatic.com; style-src 'self' 'unsafe-inline' https:; img-src 'self' data: blob: https:; font-src 'self' data: https:; connect-src 'self' https: wss: ws:; frame-src 'self' blob: data: https://accounts.google.com https://*.firebaseapp.com https://*.r2.dev https://*.r2.cloudflarestorage.com https:; object-src 'self' blob: data: https://*.r2.dev https://*.r2.cloudflarestorage.com https:; child-src 'self' blob: data: https://*.r2.dev https://*.r2.cloudflarestorage.com https:; frame-ancestors 'self';"
  ```
- `grep_search` for `Content-Security-Policy` across the workspace (excluding `tests/`, `.agents/`, `node_modules/`, `dist/`) confirmed only these 4 files (`server/index.ts`, `api/index.ts`, `netlify.toml`, `vercel.json.bak`) define CSP headers.
- `server/services/r2Storage.ts:252-265` (`normalizeR2Url`) explicitly accepts both `https:` and `http:` URLs (`parsed.protocol !== "https:" && parsed.protocol !== "http:"`).

---

## 2. Logic Chain

1. **Why `getR2CspOrigins()` must parse both `R2_PUBLIC_URL` and `R2_ENDPOINT` (Observations 1.1, 1.2, 1.3)**:
   - `normalizeR2Url` (`server/services/r2Storage.ts:252-265`) allows `http://` origins for local/staging S3-compatible gateways (e.g., `http://127.0.0.1:9000` or MinIO).
   - Direct-to-R2 presigned `PUT`/`GET` calls target `R2_ENDPOINT` (or `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com` by default), whereas public asset/document fetches target `R2_PUBLIC_URL`. When `R2_ENDPOINT` is a custom non-`r2.cloudflarestorage.com` host or an `http://` emulator, omitting `R2_ENDPOINT` from `getR2CspOrigins()` causes `connect-src` (and `img-src`/`frame-src`) to block presigned requests.
   - Using a `Set<string>` initialized with `"https://*.r2.dev"` and `"https://*.r2.cloudflarestorage.com"`, parsing each of `[process.env.R2_PUBLIC_URL, process.env.R2_ENDPOINT]` after `.trim()`, checking `parsed.protocol === "https:" || parsed.protocol === "http:"` (and `parsed.origin !== "null"`), and wrapping `new URL(...)` in `try/catch` satisfies deduplication and invalid-URL safety.
2. **Why `img-src`, `font-src`, and `connect-src` must include `${r2CspOrigins}` (Observations 1.1, 1.2)**:
   - `https:` in `img-src`, `font-src`, and `connect-src` does not match `http://` origins (such as `http://127.0.0.1:9000`), and `reviewer_m1_it2_2/handoff.md` (`lines 74-83, 163`) blocked M1 Iteration 2 specifically because `img-src`, `font-src`, and `connect-src` omitted `${r2CspOrigins}`.
   - Adding `${r2CspOrigins}` to `img-src`, `font-src`, and `connect-src` while keeping all existing `'self'`, `data:`, `blob:`, `https:`, `wss:`, `ws:`, Google (`https://accounts.google.com`, `https://apis.google.com`, `https://www.gstatic.com`), and Firebase (`https://*.firebaseapp.com`) tokens ensures all 6 directives (`img-src`, `font-src`, `connect-src`, `frame-src`, `object-src`, `child-src`) include `${r2CspOrigins}` without regressing any existing capability.
3. **Why `netlify.toml` and `vercel.json.bak` need no CSP edits (Observation 1.3)**:
   - Both `netlify.toml:30` and `vercel.json.bak:33` are static platform header configs (unable to interpolate `process.env.R2_PUBLIC_URL` or `process.env.R2_ENDPOINT`).
   - They already include `https://*.r2.dev https://*.r2.cloudflarestorage.com https:` in `frame-src`, `object-src`, and `child-src`, and `https:` in `img-src`, `font-src`, and `connect-src` (which already permits all `https://*.r2.dev`, `https://*.r2.cloudflarestorage.com`, and custom HTTPS R2 domains). Note also that `vercel.json.bak` is currently an inactive backup file.

---

## 3. Caveats

- Read-only exploration under `demo` integrity mode: no repository files were modified, and `tests/` and `.env` were not read.
- `netlify.toml:30` and `vercel.json.bak:33` rely on `https:` in `img-src`, `font-src`, and `connect-src` rather than redundantly listing `https://*.r2.dev https://*.r2.cloudflarestorage.com` before `https:`. Adding those wildcards explicitly is optional/cosmetic and not functionally required because `https:` is a superset of all `https://` origins.
- On `api/index.ts:49`, `frame-src`, `object-src`, and `child-src` intentionally do **not** include broad `https:` (unlike `server/index.ts:51`); they rely on `${r2CspOrigins}` (plus Google/Firebase for `frame-src`), which is preserved as requested.

---

## 4. Conclusion — Exact Before → After Edits

### Edit 1: `server/index.ts` (`lines 27-38` and `line 51`)

#### 1A. `server/index.ts:27-38` (`getR2CspOrigins`)
**Before:**
```ts
function getR2CspOrigins(): string {
  const r2PublicOrigin = (() => {
    try {
      return process.env.R2_PUBLIC_URL ? new URL(process.env.R2_PUBLIC_URL).origin : "";
    } catch {
      return "";
    }
  })();
  return ["https://*.r2.dev", "https://*.r2.cloudflarestorage.com", r2PublicOrigin]
    .filter(Boolean)
    .join(" ");
}
```

**After:**
```ts
function getR2CspOrigins(): string {
  const origins = new Set<string>([
    "https://*.r2.dev",
    "https://*.r2.cloudflarestorage.com",
  ]);
  for (const rawUrl of [process.env.R2_PUBLIC_URL, process.env.R2_ENDPOINT]) {
    const trimmed = (rawUrl || "").trim();
    if (!trimmed) continue;
    try {
      const parsed = new URL(trimmed);
      if ((parsed.protocol === "https:" || parsed.protocol === "http:") && parsed.origin !== "null") {
        origins.add(parsed.origin);
      }
    } catch {
      // Ignore invalid URL values
    }
  }
  return Array.from(origins).join(" ");
}
```

#### 1B. `server/index.ts:49-52` (`Content-Security-Policy` at line `51`)
**Before:**
```ts
  res.setHeader(
    "Content-Security-Policy",
    `default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' https:; style-src 'self' 'unsafe-inline' https:; img-src 'self' data: blob: https:; font-src 'self' data: https:; connect-src 'self' https: wss: ws:; frame-src 'self' blob: data: ${r2CspOrigins} https:; object-src 'self' blob: data: ${r2CspOrigins} https:; child-src 'self' blob: data: ${r2CspOrigins} https:; frame-ancestors 'self';`
  );
```

**After:**
```ts
  res.setHeader(
    "Content-Security-Policy",
    `default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' https:; style-src 'self' 'unsafe-inline' https:; img-src 'self' data: blob: ${r2CspOrigins} https:; font-src 'self' data: ${r2CspOrigins} https:; connect-src 'self' ${r2CspOrigins} https: wss: ws:; frame-src 'self' blob: data: ${r2CspOrigins} https:; object-src 'self' blob: data: ${r2CspOrigins} https:; child-src 'self' blob: data: ${r2CspOrigins} https:; frame-ancestors 'self';`
  );
```

---

### Edit 2: `api/index.ts` (`lines 25-36` and `line 49`)

#### 2A. `api/index.ts:25-36` (`getR2CspOrigins`)
**Before:**
```ts
function getR2CspOrigins(): string {
  const r2PublicOrigin = (() => {
    try {
      return process.env.R2_PUBLIC_URL ? new URL(process.env.R2_PUBLIC_URL).origin : "";
    } catch {
      return "";
    }
  })();
  return ["https://*.r2.dev", "https://*.r2.cloudflarestorage.com", r2PublicOrigin]
    .filter(Boolean)
    .join(" ");
}
```

**After:**
```ts
function getR2CspOrigins(): string {
  const origins = new Set<string>([
    "https://*.r2.dev",
    "https://*.r2.cloudflarestorage.com",
  ]);
  for (const rawUrl of [process.env.R2_PUBLIC_URL, process.env.R2_ENDPOINT]) {
    const trimmed = (rawUrl || "").trim();
    if (!trimmed) continue;
    try {
      const parsed = new URL(trimmed);
      if ((parsed.protocol === "https:" || parsed.protocol === "http:") && parsed.origin !== "null") {
        origins.add(parsed.origin);
      }
    } catch {
      // Ignore invalid URL values
    }
  }
  return Array.from(origins).join(" ");
}
```

#### 2B. `api/index.ts:47-50` (`Content-Security-Policy` at line `49`)
**Before:**
```ts
  res.setHeader(
    "Content-Security-Policy",
    `default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' https://accounts.google.com https://apis.google.com https://www.gstatic.com; style-src 'self' 'unsafe-inline' https:; img-src 'self' data: blob: https:; font-src 'self' data: https:; connect-src 'self' https: wss: ws:; frame-src 'self' blob: data: https://accounts.google.com https://*.firebaseapp.com ${r2CspOrigins}; object-src 'self' blob: data: ${r2CspOrigins}; child-src 'self' blob: data: ${r2CspOrigins}; frame-ancestors 'self';`
  );
```

**After:**
```ts
  res.setHeader(
    "Content-Security-Policy",
    `default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' https://accounts.google.com https://apis.google.com https://www.gstatic.com; style-src 'self' 'unsafe-inline' https:; img-src 'self' data: blob: ${r2CspOrigins} https:; font-src 'self' data: ${r2CspOrigins} https:; connect-src 'self' ${r2CspOrigins} https: wss: ws:; frame-src 'self' blob: data: https://accounts.google.com https://*.firebaseapp.com ${r2CspOrigins}; object-src 'self' blob: data: ${r2CspOrigins}; child-src 'self' blob: data: ${r2CspOrigins}; frame-ancestors 'self';`
  );
```

---

### Config Check 3: `netlify.toml` (`line 30`) & `vercel.json.bak` (`line 33`)
- **Status:** No edits required. Both already cover `https://*.r2.dev https://*.r2.cloudflarestorage.com https:` in `frame-src`, `object-src`, and `child-src`, and `https:` in `img-src`, `font-src`, and `connect-src`.

---

## 5. Verification Method

After applying Edits 1 and 2:

1. **Static Inspection**:
   - View `server/index.ts` (around lines `27-60`) and `api/index.ts` (around lines `25-58`) and confirm:
     - `getR2CspOrigins()` parses both `process.env.R2_PUBLIC_URL` and `process.env.R2_ENDPOINT`, deduplicates with `Set`, ignores invalid/non-HTTP(S) URLs, and includes `https://*.r2.dev` and `https://*.r2.cloudflarestorage.com`.
     - `img-src`, `font-src`, `connect-src`, `frame-src`, `object-src`, and `child-src` all contain `${r2CspOrigins}` while preserving all existing directives.
2. **Project Build & Lint Checks**:
   - `npm run lint` (expect exit code `0`)
   - `npm run build` (expect exit code `0`)
   - `npx tsx scripts/upload-assets-to-r2.ts --dry-run` (expect exit code `0`, `totalFiles=11`)
   - `./node_modules/.bin/tsc --noEmit --target ES2022 --module NodeNext --moduleResolution NodeNext --skipLibCheck --esModuleInterop server/services/r2Storage.ts server/routes/r2Storage.ts scripts/upload-assets-to-r2.ts` (expect exit code `0`)
3. **Runtime CSP Header Verification (ephemeral or via `api/index.ts` import)**:
   - Using `tsx -e` (without creating repo files), import `api/index.ts` with `R2_PUBLIC_URL="http://127.0.0.1:9000/pub"`, `R2_ENDPOINT="http://127.0.0.1:9001"`, and verify that a request's `content-security-policy` header includes both `http://127.0.0.1:9000` and `http://127.0.0.1:9001` (once each, deduplicated when equal, and invalid URLs like `"not-a-url"` ignored) across all six directives (`img-src`, `font-src`, `connect-src`, `frame-src`, `object-src`, `child-src`).
4. **Invalidation Conditions**:
   - Any of `img-src`, `font-src`, `connect-src`, `frame-src`, `object-src`, or `child-src` missing `${r2CspOrigins}` in `server/index.ts` or `api/index.ts`.
   - `R2_ENDPOINT` origin missing or duplicated when equal to `R2_PUBLIC_URL`, or invalid URL causing an unhandled exception in `getR2CspOrigins()`.
   - Any regression in `npm run lint`, `npm run build`, or `upload-assets-to-r2.ts --dry-run`.
