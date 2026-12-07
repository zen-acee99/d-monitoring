# Cloudflare R2 E2E Test Infrastructure (`TEST_INFRA.md`)

## 1. R2 E2E Test Philosophy

This test suite is an **opaque-box, requirement-driven, 4-tier End-to-End (E2E) verification suite** derived strictly from `ORIGINAL_REQUEST.md` and `PROJECT.md`.

### Core Principles
1. **Strict Isolation from Production**:
   - All tests execute against an **ephemeral SQLite database** (`file:<tempdir>/test.db`) and an **ephemeral local S3-compatible HTTP server** (`http://127.0.0.1:<port>`).
   - `TURSO_DATABASE_URL` is forced to the temporary `file:` URI and `isRemoteTurso === false` is asserted as a hard pre-flight invariant before any database operation runs.
   - No real Cloudflare R2 network calls or Turso Cloud connections ever occur.
2. **Opaque-Box Contract Verification**:
   - Tests validate HTTP status codes, JSON payload contracts, SQLite schema/data persistence, cryptographic PDF signature validity, static asset URL resolution, CSP/deployment headers, and S3 object storage side effects as specified in `PROJECT.md` and `ORIGINAL_REQUEST.md`.
   - Zero dependency on pre-existing `tests/` files.
3. **Origin Bandwidth & Payload Ceiling Proof**:
   - The harness instruments the Express HTTP server to measure exact ingress/egress byte counts for every `/api/*` request and response, proving that multi-MB PDFs transfer directly between client and R2 (`PUT`/`GET` on `mockR2Server`) rather than transiting Vercel/Express origin (`< 4.5 MB` serverless limit).
4. **Authentic Protocols & Cryptography**:
   - Uses real `@aws-sdk/client-s3` / SigV4 presigned URLs over HTTP, real `pdf-lib` PDF buffers, real `node-forge` PKCS#12 (`.p12`) certificates, and real PNG buffers.

---

## 2. Feature Inventory (`F1`–`F8` from `PROJECT.md`)

| ID | Feature | Scope & Contract Summary |
|----|---------|--------------------------|
| **F1** | R2 Configuration & Env Validation | Validate `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME`, `R2_PUBLIC_URL`, optional `R2_ENDPOINT`, `R2_PRESIGN_EXPIRES_SECONDS`, `VITE_R2_PUBLIC_URL`; completeness of `.env.example` & `src/vite-env.d.ts`. |
| **F2** | Core R2 Storage Service & Presign API | `/api/storage/status`, `/api/storage/presign-upload`, `/api/storage/presign-download` (`POST` & `GET`), `/api/storage/object` (`HEAD`/`DELETE`), private vs public URL rules, path traversal & validation errors (`400`/`403`/`503`). |
| **F3** | Database Schema Migration for R2 Keys | Non-destructive `ensureColumnExists` migrations adding `*_r2_key`, `*_r2_url`, and `storage_provider` columns to `dtr_storage`, `signing_workspace_documents`, and `dtr_generator`. |
| **F4** | Deployment Headers & Static Asset Sync Script | CSP headers in `api/index.ts`, `server/index.ts`, `vercel.json.bak`, `netlify.toml` permitting R2 origins; `scripts/upload-assets-to-r2.ts` syncing `public/` assets (~5.2–5.5 MiB) to R2 under `assets/`. |
| **F5** | DTR Storage & Signing Workspace Backend Migration | R2 key persistence on `dtr-storage` and `signing-workspace`, server-side offload of legacy `pdfDataUrl`, presigned URL return instead of inline base64, legacy `pdf_data` read fallback, `database-capacity` metrics, safe shared-key deletion. |
| **F6** | PNPKI Keystore & Server-Side PDF Signing R2 Integration | Private `p12/` R2 keystore upload & `signatures/` image upload via `dtr-generator`, redaction of `.p12` bytes/URLs in `GET /`, server-side `POST /api/dtr-generator/sign-pdf` supporting `sourceR2Key` -> `targetR2Key` / `uploadToR2`. |
| **F7** | Frontend Direct-to-R2 Upload, Viewing & Download | `src/services/r2Client.ts` & `src/services/api.ts` presigned PUT uploads, R2 key sharing without duplicate uploads, direct R2 GET preview/ZIP downloads across DTR & Signing Workspace UI flows. |
| **F8** | Static & Large Asset Offloading to R2 Public URLs | Resolution of static PDFs, TTF fonts, PNG logos, and signature PNGs via `VITE_R2_PUBLIC_URL` (with safe local fallback when unset, trailing-slash normalization, and removal of `?v=Date.now()` cache-busting). |

---

## 3. Test Architecture

```
tests/r2/
├── mockR2Server.ts       # Ephemeral Node http S3-compatible server + request/byte telemetry + self-test
├── fixtures.ts           # Real PDF (pdf-lib), PKCS#12 (.p12 via node-forge), PNG, & seeded admin user builders
├── testHarness.ts        # Isolated SQLite DB + Express app mount + origin byte tracker + assertions
├── tier1.features.ts     # Tier 1: Feature coverage (>= 5 tests/feature, >= 40 tests total)
├── tier2.boundaries.ts   # Tier 2: Boundary, error & security cases (>= 5 tests/feature, >= 40 tests total)
├── tier3.combinations.ts # Tier 3: Cross-feature pairwise combinations (>= 8 tests)
├── tier4.scenarios.ts    # Tier 4: Real-world multi-step E2E scenarios (>= 5 scenarios)
└── run-e2e.ts            # Single entry runner executing Tiers 0–4 with structured summary & exit code
```

### Ephemeral Local S3-Compatible HTTP Server (`tests/r2/mockR2Server.ts`)
- Built solely on Node's `node:http`, `node:crypto`, and `node:url`.
- Supports **both path-style** (`http://127.0.0.1:<port>/<bucket>/<key>`) and **virtual-hosted style** (`Host: <bucket>.*`), plus **public bucket URLs** (`R2_PUBLIC_URL=http://127.0.0.1:<port>/<bucket>`).
- Implements S3 HTTP operations:
  - `PUT /<bucket>/<key>` (handles standard `Content-Length`, `Transfer-Encoding: chunked`, and `aws-chunked` streaming payloads; records `Content-Type`, `ETag`, byte count).
  - `GET /<bucket>/<key>` (supports `response-content-disposition`, `Range`, returns `404 NoSuchKey` XML when absent).
  - `HEAD /<bucket>/<key>` (`200` with metadata headers or `404`).
  - `DELETE /<bucket>/<key>` and `POST /<bucket>?delete` (`204` / `<DeleteResult>` XML).
  - `GET /<bucket>?list-type=2&prefix=...` (`ListObjectsV2` XML response).
- Records full telemetry (`method`, `bucket`, `key`, `bodyBytes`, `isPresigned`, `headers`, `query`) so tests can assert:
  - Direct client <-> R2 transfers occurred (`isPresigned === true`, `bodyBytes > 0`).
  - Zero large base64 payloads transited Express origin.

### Isolated Express & SQLite Harness (`tests/r2/testHarness.ts`)
1. Creates a fresh temp directory `os.tmpdir()/dict-r2-e2e-<uuid>/`.
2. Sets `process.env.TURSO_DATABASE_URL = "file:<tempdir>/test.db"` and `process.env.TURSO_AUTH_TOKEN = ""` before importing `server/db.ts`.
3. Sets `R2_ENDPOINT=http://127.0.0.1:<mockPort>`, `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME`, `R2_PUBLIC_URL=http://127.0.0.1:<mockPort>/<bucket>`, `R2_PRESIGN_EXPIRES_SECONDS=900`.
4. Verifies `isRemoteTurso === false` and calls `initDatabase()`.
5. Wraps the Express app (`api/index.ts`) in a local `http.Server` with ingress/egress byte tracking.

---

## 4. 4-Tier Coverage Thresholds

| Tier | Description | Minimum Threshold | Target Count |
|------|-------------|-------------------|--------------|
| **Tier 0** | Ephemeral S3 Server Self-Test | Must pass 100% | 6 assertions |
| **Tier 1** | Feature Coverage (`F1`–`F8`) | `>= 5` tests per feature (`>= 40` total) | 48 tests (6 per feature) |
| **Tier 2** | Boundary & Corner Cases (`F1`–`F8`) | `>= 5` tests per feature (`>= 40` total) | 44 tests (>= 5 per feature) |
| **Tier 3** | Cross-Feature Pairwise Combinations | `>= 8` pairwise tests | 10 tests |
| **Tier 4** | Real-World Application Scenarios | `>= 5` end-to-end scenarios | 6 scenarios |
| **Total** | **Full E2E Suite** | **>= 93 tests (100% pass in M4)** | **108+ tests** |

---

## 5. Running the Suite

```bash
# Run full 4-tier E2E suite (single entry runner)
npx tsx tests/r2/run-e2e.ts

# Run ephemeral local S3 HTTP server self-test independently
npx tsx tests/r2/mockR2Server.ts --self-test
```

Exit code is `0` when all tests pass, and non-zero (`1`) on any assertion failure or unhandled error.
