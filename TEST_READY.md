# E2E Test Suite Ready (`TEST_READY.md`)

## Runner Command

```bash
npx tsx tests/r2/run-e2e.ts
```

Independent ephemeral S3 server self-test:
```bash
npx tsx tests/r2/mockR2Server.ts --self-test
```

Exit code: `0` when all tests pass, `1` on any failure.

---

## Coverage Summary Table

| Tier | Description | Target | Implemented | Status |
|------|-------------|--------|-------------|--------|
| **Tier 0** | Ephemeral Local S3 HTTP Server Self-Test (`mockR2Server.ts`) | 6 assertions | **6** | Verified Passing (`6/6`) |
| **Tier 1** | Feature Coverage (`F1`–`F8`, `>= 5` per feature, `>= 40` total) | `>= 40` tests | **48** (6 per feature) | Ready for M4 Execution |
| **Tier 2** | Boundary, Validation & Security Cases (`F1`–`F8`, `>= 5` per feature, `>= 40` total) | `>= 40` tests | **44** (`>= 5` per feature) | Ready for M4 Execution |
| **Tier 3** | Cross-Feature Pairwise Combinations (`>= 8` pairwise tests) | `>= 8` tests | **10** | Ready for M4 Execution |
| **Tier 4** | Real-World Application Scenarios (`>= 5` scenarios) | `>= 5` scenarios | **6** | Ready for M4 Execution |
| **Total** | **Full 4-Tier R2 E2E Suite** | **>= 93 tests** | **108 tests + 6 Tier-0 checks** | **Type-Checked & Ready** |

---

## Feature Checklist (`F1`–`F8` from `PROJECT.md`)

| Feature | Description | Tier 1 | Tier 2 | Tier 3/4 Coverage |
|---------|-------------|--------|--------|-------------------|
| **F1** | R2 Configuration & Env Validation (`.env.example`, `vite-env.d.ts`, `/api/storage/status`, `R2_ENDPOINT`, `R2_PRESIGN_EXPIRES_SECONDS`, no secret leaks) | 6 | 6 | `T3-06` |
| **F2** | Core R2 Storage Service & Presign API (`presign-upload`, `presign-download` POST/GET, `object` HEAD/DELETE, `assets` publicUrl, private folder `null`, `403` on `p12/`, `400` traversal) | 6 | 6 | `T3-01`, `T3-02`, `T3-03`, `T3-06`, `T3-08`, `T4-01`, `T4-02`, `T4-03` |
| **F3** | Database Schema Migration for R2 Keys (`dtr_storage`, `signing_workspace_documents`, `dtr_generator` columns, idempotent `initDatabase()`, legacy `'turso'` default) | 6 | 5 | `T3-04`, `T3-10`, `T4-06` |
| **F4** | Deployment Headers & Static Asset Sync Script (Express CSP `api/index.ts` & `server/index.ts`, `vercel.json.bak`, `netlify.toml`, `scripts/upload-assets-to-r2.ts` sync & idempotency) | 6 | 5 | `T3-07`, `T4-04` |
| **F5** | DTR Storage & Signing Workspace Backend Migration (R2 key storage, legacy `pdfDataUrl` offload, presigned `pdfUrl`, legacy `pdf_data` fallback, `database-capacity`, shared-key delete safety) | 6 | 6 | `T3-01`, `T3-03`, `T3-04`, `T3-05`, `T3-06`, `T3-09`, `T4-01`, `T4-02`, `T4-05`, `T4-06` |
| **F6** | PNPKI Keystore & Server-Side PDF Signing R2 Integration (`.p12` -> `p12/`, signature PNG -> `signatures/`, `GET /` redaction, `sign-pdf` `sourceR2Key` -> `targetR2Key`, PKCS#7 verification) | 6 | 6 | `T3-02`, `T3-03`, `T3-08`, `T3-10`, `T4-01`, `T4-03` |
| **F7** | Frontend Direct-to-R2 Upload, Viewing & Download (`src/services/r2Client.ts`, `src/services/api.ts`, `src/data/dtrStorage.ts`, DTR & Signing Workspace components, zero origin base64 transit) | 6 | 5 | `T3-09`, `T4-01`, `T4-02` |
| **F8** | Static & Large Asset Offloading to R2 Public URLs (`VITE_R2_PUBLIC_URL`, local fallback, trailing-slash normalization, removal of `?v=Date.now()` cache-busting across `src/` components) | 6 | 5 | `T3-07`, `T4-04` |

---

## Test Files Inventory (`tests/r2/`)
- `tests/r2/mockR2Server.ts` — Ephemeral local S3-compatible Node `http` server (`PUT`/`GET`/`HEAD`/`DELETE`/`ListObjectsV2`, `aws-chunked`, SigV4 presigned tracking, byte telemetry, self-test)
- `tests/r2/fixtures.ts` — Real `pdf-lib` PDFs (including >4.5 MB fixtures), `node-forge` 2048-bit PKCS#12 (`.p12`) certificates, PNG buffers, PKCS#7 signature verifier
- `tests/r2/testHarness.ts` — Isolated temporary SQLite DB (`file:<tempdir>/test.db`) with `!isRemoteTurso` invariant, Express origin byte-counting proxy (`api/index.ts`), `esbuild` frontend Vite module loader
- `tests/r2/tier1.features.ts` — 48 Tier 1 feature tests
- `tests/r2/tier2.boundaries.ts` — 44 Tier 2 boundary & security tests
- `tests/r2/tier3.combinations.ts` — 10 Tier 3 cross-feature pairwise tests
- `tests/r2/tier4.scenarios.ts` — 6 Tier 4 real-world E2E scenarios
- `tests/r2/run-e2e.ts` — Single entry runner (`npx tsx tests/r2/run-e2e.ts`)
