# Handoff Report — M1 Iteration 2 Explorer 3 (`explorer_m1_it2_3`)

**Summary**: Both minor hardening improvements flagged by `challenger_m1_2` and `reviewer_m1_2` are directly confirmed in `server/schema.ts` and `server/index.ts`. Exact line-referenced edits (`ensureIndexExists(sql)` helper for `server/schema.ts` and `${r2CspOrigins}` in `frame-src` at `server/index.ts:51`) are specified below.

---

## 1. Observation

### 1.1 `server/schema.ts` — Grouped `CREATE INDEX IF NOT EXISTS` Blocks
- **`ensureColumnExists` helper (`server/schema.ts:304-326`)**:
  - Lines `304-326` define `async function ensureColumnExists(tableName: string, columnName: string, columnDefinition: string): Promise<void>` immediately above `export async function initDatabase()` (`line 328`).
- **`dtr_generator` (`server/schema.ts:540-547`)**:
  - Lines `540-542` run `ensureColumnExists` for `p12_r2_key`, `signature_r2_key`, and `storage_provider`.
  - Lines `543-547` wrap all three index creations in a single `try/catch`:
    ```ts
      try {
        await db.execute(`CREATE INDEX IF NOT EXISTS idx_dtr_generator_user_id ON dtr_generator(user_Id);`);
        await db.execute(`CREATE INDEX IF NOT EXISTS idx_dtr_generator_p12_r2_key ON dtr_generator(p12_r2_key);`);
        await db.execute(`CREATE INDEX IF NOT EXISTS idx_dtr_generator_storage_provider ON dtr_generator(storage_provider);`);
      } catch {}
    ```
- **`dtr_storage` (`server/schema.ts:647-658`)**:
  - Lines `647-652` run `ensureColumnExists` for `pdf_r2_key`, `pdf_r2_url`, `signature_r2_key`, `employee_signature_r2_key`, `supervisor_signature_r2_key`, and `storage_provider`.
  - Lines `653-658` wrap all four index creations in a single `try/catch`:
    ```ts
      try {
        await db.execute(`CREATE INDEX IF NOT EXISTS idx_dtr_storage_module_status ON dtr_storage(module, status);`);
        await db.execute(`CREATE INDEX IF NOT EXISTS idx_dtr_storage_user_id ON dtr_storage(user_id);`);
        await db.execute(`CREATE INDEX IF NOT EXISTS idx_dtr_storage_pdf_r2_key ON dtr_storage(pdf_r2_key);`);
        await db.execute(`CREATE INDEX IF NOT EXISTS idx_dtr_storage_storage_provider ON dtr_storage(storage_provider);`);
      } catch {}
    ```
  - In `challenger_m1_2/handoff.md:38-42`, a stripped legacy `dtr_storage` table omitting `status` caused `idx_dtr_storage_module_status` (`line 654`) to throw and jump to `catch {}` (`line 658`), skipping `idx_dtr_storage_user_id`, `idx_dtr_storage_pdf_r2_key`, and `idx_dtr_storage_storage_provider`.
- **`signing_workspace_documents` (`server/schema.ts:749-759`)**:
  - Lines `749-752` run `ensureColumnExists` for `pdf_r2_key`, `pdf_r2_url`, `signature_r2_key`, and `storage_provider`.
  - Lines `753-759` wrap all five index creations in a single `try/catch`:
    ```ts
      try {
        await db.execute(`CREATE INDEX IF NOT EXISTS idx_sw_docs_status ON signing_workspace_documents(status);`);
        await db.execute(`CREATE INDEX IF NOT EXISTS idx_sw_docs_uploaded_at ON signing_workspace_documents(uploaded_at);`);
        await db.execute(`CREATE INDEX IF NOT EXISTS idx_sw_docs_target ON signing_workspace_documents(target_personnel);`);
        await db.execute(`CREATE INDEX IF NOT EXISTS idx_sw_docs_pdf_r2_key ON signing_workspace_documents(pdf_r2_key);`);
        await db.execute(`CREATE INDEX IF NOT EXISTS idx_sw_docs_storage_provider ON signing_workspace_documents(storage_provider);`);
      } catch {}
    ```
- **Additional non-R2 observation (`server/schema.ts:779-783`)**:
  - `user_presence` also groups three `CREATE INDEX IF NOT EXISTS` statements (`idx_user_presence_email`, `idx_user_presence_online`, `idx_user_presence_active`) in a single `try/catch` (`lines 779-783`).

### 1.2 `server/index.ts` — `frame-src` CSP Parity with `api/index.ts`
- **`server/index.ts:27-38` & `41-54`**:
  - `getR2CspOrigins()` (`lines 27-38`) returns `["https://*.r2.dev", "https://*.r2.cloudflarestorage.com", r2PublicOrigin].filter(Boolean).join(" ")`, where `r2PublicOrigin` is parsed safely via `new URL(process.env.R2_PUBLIC_URL).origin`.
  - Line `42` computes `const r2CspOrigins = getR2CspOrigins();`.
  - Line `51` sets `Content-Security-Policy`:
    ```ts
        `default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' https:; style-src 'self' 'unsafe-inline' https:; img-src 'self' data: blob: https:; font-src 'self' data: https:; connect-src 'self' https: wss: ws:; frame-src 'self' blob: data: https:; object-src 'self' blob: data: ${r2CspOrigins} https:; child-src 'self' blob: data: ${r2CspOrigins} https:; frame-ancestors 'self';`
    ```
  - `object-src` and `child-src` include `${r2CspOrigins}`, whereas `frame-src` omits `${r2CspOrigins}` (`frame-src 'self' blob: data: https:;`).
- **Parity reference (`api/index.ts:49`)**:
  - `api/index.ts:49` explicitly includes `${r2CspOrigins}` in `frame-src`, `object-src`, and `child-src`:
    `frame-src 'self' blob: data: https://accounts.google.com https://*.firebaseapp.com ${r2CspOrigins}; object-src 'self' blob: data: ${r2CspOrigins}; child-src 'self' blob: data: ${r2CspOrigins};`
- **`reviewer_m1_2/handoff.md:79-83`**:
  - Noted that while `https:` permits HTTPS R2 origins, a local HTTP `R2_PUBLIC_URL` (e.g., `http://127.0.0.1:9000` in dev/test) is allowed by `object-src`/`child-src` in `server/index.ts:51` but blocked by `frame-src`.

---

## 2. Logic Chain

1. In SQLite/libSQL (`server/schema.ts`), `CREATE INDEX IF NOT EXISTS` fails with `no such column` if any referenced column does not exist on a pre-existing legacy table. When multiple `CREATE INDEX` statements share one `try { ... } catch {}` block (`lines 543-547`, `653-658`, `753-759`), a failure on an early non-R2 index (e.g., `idx_dtr_storage_module_status` on a stripped legacy `dtr_storage` table missing `status`) aborts execution of the rest of the `try` block, preventing subsequent R2 indexes (`idx_dtr_storage_pdf_r2_key`, `idx_dtr_storage_storage_provider`, etc.) from being created even though `ensureColumnExists` (`lines 540-542`, `647-652`, `749-752`) just ensured those R2 columns exist.
2. Extracting a small `ensureIndexExists(sql: string): Promise<void>` helper right after `ensureColumnExists` (`line 326`) and calling it per `CREATE INDEX IF NOT EXISTS` statement isolates every index creation in its own `try/catch`, preserving silent tolerance for missing legacy columns while guaranteeing all valid R2 (and non-R2) indexes are still created.
3. In `server/index.ts:51`, `r2CspOrigins` already resolves `R2_PUBLIC_URL`'s exact origin (`http://` or `https://`). Adding `${r2CspOrigins}` to `frame-src` alongside `https:` (`frame-src 'self' blob: data: ${r2CspOrigins} https:;`) aligns `frame-src` with `object-src` and `child-src` on the same line and achieves parity with `api/index.ts:49` for local HTTP S3/R2 origins in dev/test.

---

## 3. Caveats

- Read-only inspection only; no source files were modified and no tests or commands were executed by this explorer.
- Per Integrity Mode `demo` rules, no files under `tests/` were read, and `.env` was not read.
- `server/schema.ts:779-783` (`user_presence`) uses the same grouped `try/catch` pattern for three non-R2 indexes (`idx_user_presence_email`, `idx_user_presence_online`, `idx_user_presence_active`). It is not required for the M1 R2 indexes, though converting it to `ensureIndexExists` is optional if full file consistency is desired.

---

## 4. Conclusion — Exact Line-Referenced Edits

Both improvements are minimal, strictly scoped to M1-owned files (`server/schema.ts` and `server/index.ts`), and preserve existing behavior on standard schemas while hardening edge cases.

### Edit 1 — `server/schema.ts`

1. **Add `ensureIndexExists` helper immediately after `ensureColumnExists` (`server/schema.ts:326`)**:
   - **Before (`lines 324-328`)**:
     ```ts
         }
       }
     }

     export async function initDatabase() {
     ```
   - **After**:
     ```ts
         }
       }
     }

     async function ensureIndexExists(sql: string): Promise<void> {
       try {
         await db.execute(sql);
       } catch {
         // Legacy table variants may lack an older non-R2 column; do not abort subsequent indexes.
       }
     }

     export async function initDatabase() {
     ```

2. **Split `dtr_generator` indexes (`server/schema.ts:543-547`)**:
   - **Before (`lines 543-547`)**:
     ```ts
       try {
         await db.execute(`CREATE INDEX IF NOT EXISTS idx_dtr_generator_user_id ON dtr_generator(user_Id);`);
         await db.execute(`CREATE INDEX IF NOT EXISTS idx_dtr_generator_p12_r2_key ON dtr_generator(p12_r2_key);`);
         await db.execute(`CREATE INDEX IF NOT EXISTS idx_dtr_generator_storage_provider ON dtr_generator(storage_provider);`);
       } catch {}
     ```
   - **After**:
     ```ts
       await ensureIndexExists(`CREATE INDEX IF NOT EXISTS idx_dtr_generator_user_id ON dtr_generator(user_Id);`);
       await ensureIndexExists(`CREATE INDEX IF NOT EXISTS idx_dtr_generator_p12_r2_key ON dtr_generator(p12_r2_key);`);
       await ensureIndexExists(`CREATE INDEX IF NOT EXISTS idx_dtr_generator_storage_provider ON dtr_generator(storage_provider);`);
     ```

3. **Split `dtr_storage` indexes (`server/schema.ts:653-658`)**:
   - **Before (`lines 653-658`)**:
     ```ts
       try {
         await db.execute(`CREATE INDEX IF NOT EXISTS idx_dtr_storage_module_status ON dtr_storage(module, status);`);
         await db.execute(`CREATE INDEX IF NOT EXISTS idx_dtr_storage_user_id ON dtr_storage(user_id);`);
         await db.execute(`CREATE INDEX IF NOT EXISTS idx_dtr_storage_pdf_r2_key ON dtr_storage(pdf_r2_key);`);
         await db.execute(`CREATE INDEX IF NOT EXISTS idx_dtr_storage_storage_provider ON dtr_storage(storage_provider);`);
       } catch {}
     ```
   - **After**:
     ```ts
       await ensureIndexExists(`CREATE INDEX IF NOT EXISTS idx_dtr_storage_module_status ON dtr_storage(module, status);`);
       await ensureIndexExists(`CREATE INDEX IF NOT EXISTS idx_dtr_storage_user_id ON dtr_storage(user_id);`);
       await ensureIndexExists(`CREATE INDEX IF NOT EXISTS idx_dtr_storage_pdf_r2_key ON dtr_storage(pdf_r2_key);`);
       await ensureIndexExists(`CREATE INDEX IF NOT EXISTS idx_dtr_storage_storage_provider ON dtr_storage(storage_provider);`);
     ```

4. **Split `signing_workspace_documents` indexes (`server/schema.ts:753-759`)**:
   - **Before (`lines 753-759`)**:
     ```ts
       try {
         await db.execute(`CREATE INDEX IF NOT EXISTS idx_sw_docs_status ON signing_workspace_documents(status);`);
         await db.execute(`CREATE INDEX IF NOT EXISTS idx_sw_docs_uploaded_at ON signing_workspace_documents(uploaded_at);`);
         await db.execute(`CREATE INDEX IF NOT EXISTS idx_sw_docs_target ON signing_workspace_documents(target_personnel);`);
         await db.execute(`CREATE INDEX IF NOT EXISTS idx_sw_docs_pdf_r2_key ON signing_workspace_documents(pdf_r2_key);`);
         await db.execute(`CREATE INDEX IF NOT EXISTS idx_sw_docs_storage_provider ON signing_workspace_documents(storage_provider);`);
       } catch {}
     ```
   - **After**:
     ```ts
       await ensureIndexExists(`CREATE INDEX IF NOT EXISTS idx_sw_docs_status ON signing_workspace_documents(status);`);
       await ensureIndexExists(`CREATE INDEX IF NOT EXISTS idx_sw_docs_uploaded_at ON signing_workspace_documents(uploaded_at);`);
       await ensureIndexExists(`CREATE INDEX IF NOT EXISTS idx_sw_docs_target ON signing_workspace_documents(target_personnel);`);
       await ensureIndexExists(`CREATE INDEX IF NOT EXISTS idx_sw_docs_pdf_r2_key ON signing_workspace_documents(pdf_r2_key);`);
       await ensureIndexExists(`CREATE INDEX IF NOT EXISTS idx_sw_docs_storage_provider ON signing_workspace_documents(storage_provider);`);
     ```

### Edit 2 — `server/index.ts`

- **Include `${r2CspOrigins}` in `frame-src` (`server/index.ts:51`)**:
  - **Before (`lines 49-52`)**:
    ```ts
      res.setHeader(
        "Content-Security-Policy",
        `default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' https:; style-src 'self' 'unsafe-inline' https:; img-src 'self' data: blob: https:; font-src 'self' data: https:; connect-src 'self' https: wss: ws:; frame-src 'self' blob: data: https:; object-src 'self' blob: data: ${r2CspOrigins} https:; child-src 'self' blob: data: ${r2CspOrigins} https:; frame-ancestors 'self';`
      );
    ```
  - **After (`lines 49-52`)**:
    ```ts
      res.setHeader(
        "Content-Security-Policy",
        `default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' https:; style-src 'self' 'unsafe-inline' https:; img-src 'self' data: blob: https:; font-src 'self' data: https:; connect-src 'self' https: wss: ws:; frame-src 'self' blob: data: ${r2CspOrigins} https:; object-src 'self' blob: data: ${r2CspOrigins} https:; child-src 'self' blob: data: ${r2CspOrigins} https:; frame-ancestors 'self';`
      );
    ```

---

## 5. Verification Method

After applying the two edits above in `c:\Users\Ace\Desktop\Project\DICT Sys\dict-monitoring`:
1. **Type-check**:
   - Run `npm run lint` → must exit with code `0`.
2. **Stripped legacy schema index isolation check (`server/schema.ts`)**:
   - Against an isolated temp SQLite DB (`TURSO_DATABASE_URL=file:<temp-path>`), create minimal `dtr_storage` omitting `status` (plus minimal `dtr_generator` omitting `user_Id` and `signing_workspace_documents` omitting `status`), run `initDatabase()` twice, and assert via `PRAGMA index_list(...)` that `idx_dtr_storage_user_id`, `idx_dtr_storage_pdf_r2_key`, `idx_dtr_storage_storage_provider`, `idx_dtr_generator_p12_r2_key`, `idx_dtr_generator_storage_provider`, `idx_sw_docs_pdf_r2_key`, and `idx_sw_docs_storage_provider` are all created idempotently.
3. **`server/index.ts` `frame-src` CSP check**:
   - Start `server/index.ts` on an ephemeral port with `R2_PUBLIC_URL=http://127.0.0.1:9000` and `TURSO_DATABASE_URL=file:<temp-path>`, fetch `GET /api/storage/status`, and assert the `Content-Security-Policy` header's `frame-src` directive contains `https://*.r2.dev`, `https://*.r2.cloudflarestorage.com`, `http://127.0.0.1:9000`, and `https:`.
4. **Invalidation conditions**:
   - Any TypeScript error from `npm run lint`, any R2 index missing after `initDatabase()` on a stripped legacy table, or `frame-src` in `server/index.ts` missing `${r2CspOrigins}`.
