import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";
import {
  E2ETestHarness,
  PROJECT_ROOT,
  RegisteredTest,
  assert,
  assertEqual,
  assertIncludes,
} from "./testHarness.js";
import {
  createTestP12Bundle,
  createTestPdfBuffer,
  createTestPdfDataUrl,
  createTestPngDataUrl,
  verifySignedPdfBytes,
} from "./fixtures.js";

const execFileAsync = promisify(execFile);

function readProjectFile(relPath: string): string {
  const full = path.join(PROJECT_ROOT, relPath);
  assert(fs.existsSync(full), `Expected file to exist: ${relPath}`);
  return fs.readFileSync(full, "utf8");
}

export const tier1Tests: RegisteredTest[] = [
  // =========================================================================
  // F1: R2 Configuration & Env Validation (6 tests)
  // =========================================================================
  {
    id: "T1-F1-01",
    tier: "Tier 1",
    feature: "F1",
    name: ".env.example documents all required and optional R2 environment variables",
    fn: async () => {
      const envEx = readProjectFile(".env.example");
      for (const v of [
        "R2_ACCOUNT_ID",
        "R2_ACCESS_KEY_ID",
        "R2_SECRET_ACCESS_KEY",
        "R2_BUCKET_NAME",
        "R2_PUBLIC_URL",
        "R2_ENDPOINT",
        "R2_PRESIGN_EXPIRES_SECONDS",
        "VITE_R2_PUBLIC_URL",
      ]) {
        assertIncludes(envEx, v, `.env.example must document ${v}`);
      }
    },
  },
  {
    id: "T1-F1-02",
    tier: "Tier 1",
    feature: "F1",
    name: "src/vite-env.d.ts declares VITE_R2_PUBLIC_URL on ImportMetaEnv",
    fn: async () => {
      const viteEnv = readProjectFile("src/vite-env.d.ts");
      assertIncludes(viteEnv, "VITE_R2_PUBLIC_URL", "vite-env.d.ts must declare VITE_R2_PUBLIC_URL");
    },
  },
  {
    id: "T1-F1-03",
    tier: "Tier 1",
    feature: "F1",
    name: "GET /api/storage/status reports active Cloudflare R2 configuration",
    fn: async (h: E2ETestHarness) => {
      const res = await h.apiFetch("/api/storage/status");
      assertEqual(res.status, 200, "GET /api/storage/status status");
      assert(res.json, "Response must be JSON");
      assertEqual(res.json.configured, true, "configured should be true");
      assertEqual(res.json.provider, "cloudflare-r2", "provider should be cloudflare-r2");
      assertEqual(res.json.bucket, h.mockR2.defaultBucket, "bucket should match R2_BUCKET_NAME");
      assertEqual(res.json.publicUrlConfigured, true, "publicUrlConfigured should be true");
      assert(Array.isArray(res.json.missingVars) && res.json.missingVars.length === 0, "missingVars should be empty");
    },
  },
  {
    id: "T1-F1-04",
    tier: "Tier 1",
    feature: "F1",
    name: "R2_ENDPOINT custom override routes S3 presigned URLs to local S3 endpoint",
    fn: async (h: E2ETestHarness) => {
      const res = await h.apiFetch("/api/storage/presign-upload", {
        method: "POST",
        body: JSON.stringify({
          filename: "endpoint-test.pdf",
          contentType: "application/pdf",
          folder: "dtr-pdfs",
        }),
      });
      assertEqual(res.status, 200, "presign-upload status");
      assertIncludes(
        String(res.json?.uploadUrl || ""),
        `127.0.0.1:${h.mockR2.getPort()}`,
        "uploadUrl must target custom R2_ENDPOINT"
      );
    },
  },
  {
    id: "T1-F1-05",
    tier: "Tier 1",
    feature: "F1",
    name: "R2_PRESIGN_EXPIRES_SECONDS controls expiresIn returned by presign endpoints",
    fn: async (h: E2ETestHarness) => {
      await h.withEnv({ R2_PRESIGN_EXPIRES_SECONDS: "420" }, async () => {
        const res = await h.apiFetch("/api/storage/presign-upload", {
          method: "POST",
          body: JSON.stringify({
            filename: "ttl-check.pdf",
            contentType: "application/pdf",
            folder: "dtr-pdfs",
          }),
        });
        assertEqual(res.status, 200, "presign-upload status");
        assertEqual(Number(res.json?.expiresIn), 420, "expiresIn should reflect R2_PRESIGN_EXPIRES_SECONDS");
      });
    },
  },
  {
    id: "T1-F1-06",
    tier: "Tier 1",
    feature: "F1",
    name: "GET /api/storage/status never exposes access key ID or secret access key",
    fn: async (h: E2ETestHarness) => {
      const res = await h.apiFetch("/api/storage/status");
      assertEqual(res.status, 200, "status 200");
      assert(!res.text.includes(h.defaultEnv.R2_ACCESS_KEY_ID), "Must never expose R2_ACCESS_KEY_ID");
      assert(!res.text.includes(h.defaultEnv.R2_SECRET_ACCESS_KEY), "Must never expose R2_SECRET_ACCESS_KEY");
    },
  },

  // =========================================================================
  // F2: Core R2 Storage Service & Presign API (6 tests)
  // =========================================================================
  {
    id: "T1-F2-01",
    tier: "Tier 1",
    feature: "F2",
    name: "POST /api/storage/presign-upload + direct HTTP PUT stores PDF in R2",
    fn: async (h: E2ETestHarness) => {
      const pdfBuf = await createTestPdfBuffer("T1-F2-01 Direct PUT");
      const presign = await h.apiFetch("/api/storage/presign-upload", {
        method: "POST",
        body: JSON.stringify({
          filename: "dtr-sample.pdf",
          contentType: "application/pdf",
          folder: "dtr-pdfs",
          sizeBytes: pdfBuf.length,
        }),
      });
      assertEqual(presign.status, 200, "presign-upload 200");
      assertEqual(presign.json.method, "PUT", "method must be PUT");
      assert(typeof presign.json.uploadUrl === "string" && presign.json.uploadUrl.length > 0, "uploadUrl present");
      assert(String(presign.json.key).startsWith("dtr-pdfs/"), "key must be under dtr-pdfs/");

      const putRes = await fetch(presign.json.uploadUrl, {
        method: "PUT",
        headers: presign.json.headers || { "Content-Type": "application/pdf" },
        body: pdfBuf,
      });
      assert(putRes.ok, `Direct PUT to R2 failed with ${putRes.status}`);
      assert(h.mockR2.hasObject(presign.json.key), "Object must exist in mock R2 server");
      assert(h.mockR2.getObject(presign.json.key)!.body.equals(pdfBuf), "Stored bytes must match uploaded PDF");
    },
  },
  {
    id: "T1-F2-02",
    tier: "Tier 1",
    feature: "F2",
    name: "POST /api/storage/presign-download + direct HTTP GET retrieves exact bytes",
    fn: async (h: E2ETestHarness) => {
      const pdfBuf = await createTestPdfBuffer("T1-F2-02 Download");
      const key = "dtr-pdfs/t1-f2-02-download.pdf";
      h.mockR2.seedObject(key, pdfBuf, "application/pdf");

      const dl = await h.apiFetch("/api/storage/presign-download", {
        method: "POST",
        body: JSON.stringify({ key, downloadFilename: "DTR_Download.pdf" }),
      });
      assertEqual(dl.status, 200, "presign-download POST 200");
      assertEqual(dl.json.key, key, "key echoed");
      assert(Number(dl.json.expiresIn) > 0, "expiresIn positive");

      const getRes = await fetch(dl.json.downloadUrl);
      assertEqual(getRes.status, 200, "presigned GET status");
      const downloaded = Buffer.from(await getRes.arrayBuffer());
      assert(downloaded.equals(pdfBuf), "Downloaded bytes must equal uploaded PDF");
    },
  },
  {
    id: "T1-F2-03",
    tier: "Tier 1",
    feature: "F2",
    name: "GET /api/storage/presign-download?key=... supports query parameter presigning",
    fn: async (h: E2ETestHarness) => {
      const pngBuf = Buffer.from("iVBORw0KGgo=", "base64");
      const key = "signatures/t1-f2-03-sig.png";
      h.mockR2.seedObject(key, pngBuf, "image/png");

      const dl = await h.apiFetch(`/api/storage/presign-download?key=${encodeURIComponent(key)}`);
      assertEqual(dl.status, 200, "presign-download GET 200");
      assert(typeof dl.json.downloadUrl === "string" && dl.json.downloadUrl.includes("X-Amz-Signature"), "SigV4 URL");
      const fetched = await fetch(dl.json.downloadUrl);
      assertEqual(fetched.status, 200, "GET via presigned downloadUrl");
    },
  },
  {
    id: "T1-F2-04",
    tier: "Tier 1",
    feature: "F2",
    name: "POST /api/storage/presign-upload with folder='assets' returns publicUrl under R2_PUBLIC_URL",
    fn: async (h: E2ETestHarness) => {
      const res = await h.apiFetch("/api/storage/presign-upload", {
        method: "POST",
        body: JSON.stringify({
          filename: "dict-logo.png",
          contentType: "image/png",
          folder: "assets",
        }),
      });
      assertEqual(res.status, 200, "assets presign-upload 200");
      assert(typeof res.json.publicUrl === "string" && res.json.publicUrl.length > 0, "publicUrl must be non-null for assets");
      assertEqual(
        res.json.publicUrl,
        `${h.defaultEnv.R2_PUBLIC_URL}/${res.json.key}`,
        "publicUrl must resolve under R2_PUBLIC_URL"
      );
    },
  },
  {
    id: "T1-F2-05",
    tier: "Tier 1",
    feature: "F2",
    name: "HEAD /api/storage/object verifies uploaded object existence and metadata",
    fn: async (h: E2ETestHarness) => {
      const buf = await createTestPdfBuffer("T1-F2-05 HEAD");
      const key = "dtr-pdfs/head-check.pdf";
      h.mockR2.seedObject(key, buf, "application/pdf");

      const headRes = await h.apiFetch(`/api/storage/object?key=${encodeURIComponent(key)}`, {
        method: "HEAD",
      });
      assert(
        headRes.status === 200 || headRes.status === 204,
        `HEAD /api/storage/object expected 200/204, got ${headRes.status}`
      );
    },
  },
  {
    id: "T1-F2-06",
    tier: "Tier 1",
    feature: "F2",
    name: "DELETE /api/storage/object deletes object from R2",
    fn: async (h: E2ETestHarness) => {
      const buf = await createTestPdfBuffer("T1-F2-06 DELETE");
      const key = "dtr-pdfs/delete-check.pdf";
      h.mockR2.seedObject(key, buf, "application/pdf");
      assert(h.mockR2.hasObject(key), "Seeded object exists before delete");

      const delRes = await h.apiFetch(`/api/storage/object?key=${encodeURIComponent(key)}`, {
        method: "DELETE",
      });
      assert(delRes.status === 200 || delRes.status === 204, `DELETE expected 200/204, got ${delRes.status}`);
      assert(!h.mockR2.hasObject(key), "Object must be removed from R2 after DELETE");
    },
  },

  // =========================================================================
  // F3: Database Schema Migration for R2 Keys (6 tests)
  // =========================================================================
  {
    id: "T1-F3-01",
    tier: "Tier 1",
    feature: "F3",
    name: "dtr_storage table has all required R2 columns with default storage_provider='turso'",
    fn: async (h: E2ETestHarness) => {
      const info = await h.db.execute("PRAGMA table_info(dtr_storage);");
      const cols = new Map<string, any>();
      for (const r of info.rows) cols.set(String(r.name), r);

      for (const expected of [
        "pdf_r2_key",
        "pdf_r2_url",
        "signature_r2_key",
        "employee_signature_r2_key",
        "supervisor_signature_r2_key",
        "storage_provider",
      ]) {
        assert(cols.has(expected), `dtr_storage missing column ${expected}`);
      }
      const spDefault = String(cols.get("storage_provider")?.dflt_value || "");
      assertIncludes(spDefault, "turso", "storage_provider default should be 'turso'");
    },
  },
  {
    id: "T1-F3-02",
    tier: "Tier 1",
    feature: "F3",
    name: "signing_workspace_documents table has required R2 columns",
    fn: async (h: E2ETestHarness) => {
      const info = await h.db.execute("PRAGMA table_info(signing_workspace_documents);");
      const colNames = new Set(info.rows.map((r: any) => String(r.name)));
      for (const expected of ["pdf_r2_key", "pdf_r2_url", "signature_r2_key", "storage_provider"]) {
        assert(colNames.has(expected), `signing_workspace_documents missing column ${expected}`);
      }
    },
  },
  {
    id: "T1-F3-03",
    tier: "Tier 1",
    feature: "F3",
    name: "dtr_generator table has required R2 columns",
    fn: async (h: E2ETestHarness) => {
      const info = await h.db.execute("PRAGMA table_info(dtr_generator);");
      const colNames = new Set(info.rows.map((r: any) => String(r.name)));
      for (const expected of ["p12_r2_key", "signature_r2_key", "storage_provider"]) {
        assert(colNames.has(expected), `dtr_generator missing column ${expected}`);
      }
    },
  },
  {
    id: "T1-F3-04",
    tier: "Tier 1",
    feature: "F3",
    name: "initDatabase() is idempotent across repeated invocations",
    fn: async (h: E2ETestHarness) => {
      await h.db.execute({
        sql: `INSERT OR REPLACE INTO dtr_storage (id, employee_name, pdf_filename, pdf_r2_key, storage_provider)
              VALUES ('idemp-1', 'TEST USER', 'test.pdf', 'dtr-pdfs/idemp.pdf', 'cloudflare-r2')`,
        args: [],
      });
      const schemaMod = await import(pathToFileURL(path.join(PROJECT_ROOT, "server/schema.ts")).href);
      await schemaMod.initDatabase();

      const row = await h.db.execute("SELECT pdf_r2_key, storage_provider FROM dtr_storage WHERE id = 'idemp-1'");
      assertEqual(row.rows.length, 1, "Existing row preserved after re-init");
      assertEqual(row.rows[0].pdf_r2_key, "dtr-pdfs/idemp.pdf", "pdf_r2_key preserved");
      assertEqual(row.rows[0].storage_provider, "cloudflare-r2", "storage_provider preserved");
    },
  },
  {
    id: "T1-F3-05",
    tier: "Tier 1",
    feature: "F3",
    name: "Legacy Turso rows retain storage_provider='turso' and pdf_data intact",
    fn: async (h: E2ETestHarness) => {
      const legacyDataUrl = await createTestPdfDataUrl("Legacy Row");
      await h.db.execute({
        sql: `INSERT INTO dtr_storage (id, employee_name, pdf_filename, pdf_data)
              VALUES ('legacy-f3-1', 'LEGACY PERSON', 'legacy.pdf', ?)`,
        args: [legacyDataUrl],
      });
      const check = await h.db.execute("SELECT storage_provider, pdf_r2_key, pdf_data FROM dtr_storage WHERE id = 'legacy-f3-1'");
      assertEqual(check.rows[0].storage_provider, "turso", "Default storage_provider must be 'turso'");
      assertEqual(check.rows[0].pdf_r2_key, null, "pdf_r2_key must be null for legacy row");
      assertEqual(check.rows[0].pdf_data, legacyDataUrl, "Legacy pdf_data intact");
    },
  },
  {
    id: "T1-F3-06",
    tier: "Tier 1",
    feature: "F3",
    name: "R2 columns accept NULL when records contain only metadata or legacy fields",
    fn: async (h: E2ETestHarness) => {
      await h.db.execute({
        sql: `INSERT INTO signing_workspace_documents (id, file_name, pdf_r2_key, pdf_r2_url, signature_r2_key)
              VALUES ('sw-null-r2', 'meta.pdf', NULL, NULL, NULL)`,
        args: [],
      });
      const res = await h.db.execute("SELECT storage_provider FROM signing_workspace_documents WHERE id = 'sw-null-r2'");
      assertEqual(res.rows[0].storage_provider, "turso", "Default storage_provider is turso");
    },
  },

  // =========================================================================
  // F4: Deployment Headers & Static Asset Sync Script (6 tests)
  // =========================================================================
  {
    id: "T1-F4-01",
    tier: "Tier 1",
    feature: "F4",
    name: "api/index.ts HTTP response CSP allows R2 origins for fetch, images, fonts, and PDF frames",
    fn: async (h: E2ETestHarness) => {
      const res = await h.apiFetch("/api/health");
      const csp = res.headers.get("content-security-policy") || "";
      assert(csp.length > 0, "Content-Security-Policy header must be present");
      assertIncludes(csp, "https:", "CSP must allow https: origins for R2");
      for (const directive of ["img-src", "font-src", "connect-src", "frame-src"]) {
        assertIncludes(csp, directive, `CSP must define ${directive}`);
      }
    },
  },
  {
    id: "T1-F4-02",
    tier: "Tier 1",
    feature: "F4",
    name: "server/index.ts defines CSP allowing R2 origins and mounts /api/storage",
    fn: async () => {
      const srvSrc = readProjectFile("server/index.ts");
      assertIncludes(srvSrc, "Content-Security-Policy", "server/index.ts must set CSP");
      assertIncludes(srvSrc, "/api/storage", "server/index.ts must mount /api/storage");
    },
  },
  {
    id: "T1-F4-03",
    tier: "Tier 1",
    feature: "F4",
    name: "vercel.json.bak and netlify.toml include CSP directives compatible with R2 assets",
    fn: async () => {
      const vercel = readProjectFile("vercel.json.bak");
      const netlify = readProjectFile("netlify.toml");
      assertIncludes(vercel, "Content-Security-Policy", "vercel.json.bak must configure CSP");
      assertIncludes(netlify, "Content-Security-Policy", "netlify.toml must configure CSP");
    },
  },
  {
    id: "T1-F4-04",
    tier: "Tier 1",
    feature: "F4",
    name: "scripts/upload-assets-to-r2.ts exists and contains no syntax errors",
    fn: async () => {
      const scriptPath = path.join(PROJECT_ROOT, "scripts/upload-assets-to-r2.ts");
      assert(fs.existsSync(scriptPath), "scripts/upload-assets-to-r2.ts must exist");
      const esbuild = await import("esbuild");
      const res = await esbuild.build({
        entryPoints: [scriptPath],
        bundle: false,
        write: false,
        platform: "node",
        format: "esm",
      });
      assert(res.outputFiles.length > 0, "esbuild must compile scripts/upload-assets-to-r2.ts cleanly");
    },
  },
  {
    id: "T1-F4-05",
    tier: "Tier 1",
    feature: "F4",
    name: "scripts/upload-assets-to-r2.ts uploads public/ static assets to local R2 endpoint",
    fn: async (h: E2ETestHarness) => {
      const scriptPath = path.join(PROJECT_ROOT, "scripts/upload-assets-to-r2.ts");
      assert(fs.existsSync(scriptPath), "scripts/upload-assets-to-r2.ts must exist");

      await h.runTsxScript("scripts/upload-assets-to-r2.ts");

      const keys = h.mockR2.listKeys("");
      assert(keys.length >= 9, `Expected at least 9 public/ assets uploaded to R2, got ${keys.length}: ${keys.join(", ")}`);
      assert(keys.some((k) => k.endsWith("dict-logo.png")), "dict-logo.png must be uploaded");
      assert(keys.some((k) => k.endsWith("Roboto-Regular.ttf")), "Roboto-Regular.ttf must be uploaded");
      assert(keys.some((k) => k.endsWith("rene-jane-r-buena-signature.png")), "signature PNG must be uploaded");
    },
  },
  {
    id: "T1-F4-06",
    tier: "Tier 1",
    feature: "F4",
    name: "Uploaded static assets in R2 match public/ byte-for-byte with proper Content-Type",
    fn: async (h: E2ETestHarness) => {
      await h.runTsxScript("scripts/upload-assets-to-r2.ts");
      const keys = h.mockR2.listKeys("");
      const logoKey = keys.find((k) => k.endsWith("dict-logo.png"));
      assert(logoKey, "dict-logo.png key must exist in R2");
      const r2Obj = h.mockR2.getObject(logoKey);
      const diskBytes = fs.readFileSync(path.join(PROJECT_ROOT, "public/dict-logo.png"));
      assert(r2Obj && r2Obj.body.equals(diskBytes), "R2 dict-logo.png bytes must match disk");
      assertIncludes(r2Obj.contentType, "image/png", "dict-logo.png Content-Type must be image/png");
    },
  },

  // =========================================================================
  // F5: DTR Storage & Signing Workspace Backend Migration (6 tests)
  // =========================================================================
  {
    id: "T1-F5-01",
    tier: "Tier 1",
    feature: "F5",
    name: "POST /api/dtr-storage stores pdfR2Key and omits multi-MB pdf_data in SQLite",
    fn: async (h: E2ETestHarness) => {
      const pdfBuf = await createTestPdfBuffer("T1-F5-01 DTR R2");
      const key = "dtr-pdfs/t1-f5-01.pdf";
      h.mockR2.seedObject(key, pdfBuf, "application/pdf");

      const post = await h.apiFetch("/api/dtr-storage", {
        method: "POST",
        body: JSON.stringify({
          id: "dtr-r2-01",
          employeeName: "ACE MATA MALTO",
          module: "PROVINCIAL",
          province: "Camarines Sur",
          pdfFileName: "DTR_Ace.pdf",
          pdfR2Key: key,
          storageProvider: "cloudflare-r2",
        }),
      });
      assertEqual(post.status, 200, "POST /api/dtr-storage status");
      assertEqual(post.json?.record?.pdfR2Key, key, "Returned record must have pdfR2Key");
      assertEqual(post.json?.record?.storageProvider, "cloudflare-r2", "storageProvider is cloudflare-r2");

      const dbRow = await h.db.execute("SELECT pdf_r2_key, pdf_data, storage_provider FROM dtr_storage WHERE id = 'dtr-r2-01'");
      assertEqual(dbRow.rows[0].pdf_r2_key, key, "DB pdf_r2_key stored");
      assert(!dbRow.rows[0].pdf_data, "DB pdf_data must remain empty/null when stored in R2");
    },
  },
  {
    id: "T1-F5-02",
    tier: "Tier 1",
    feature: "F5",
    name: "GET /api/dtr-storage/:id returns working presigned pdfUrl and omits inline pdfDataUrl",
    fn: async (h: E2ETestHarness) => {
      const pdfBuf = await createTestPdfBuffer("T1-F5-02 Get R2");
      const key = "dtr-pdfs/t1-f5-02.pdf";
      h.mockR2.seedObject(key, pdfBuf, "application/pdf");

      await h.apiFetch("/api/dtr-storage", {
        method: "POST",
        body: JSON.stringify({
          id: "dtr-r2-02",
          employeeName: "JUAN DELA CRUZ",
          pdfFileName: "DTR_Juan.pdf",
          pdfR2Key: key,
        }),
      });

      const getRes = await h.apiFetch("/api/dtr-storage/dtr-r2-02");
      assertEqual(getRes.status, 200, "GET /api/dtr-storage/:id 200");
      assertEqual(getRes.json.record.pdfR2Key, key, "pdfR2Key returned");
      assert(!getRes.json.record.pdfDataUrl, "Inline pdfDataUrl must be omitted for R2 record");
      assert(typeof getRes.json.record.pdfUrl === "string" && getRes.json.record.pdfUrl.startsWith("http"), "pdfUrl presigned URL returned");

      const dl = await fetch(getRes.json.record.pdfUrl);
      assertEqual(dl.status, 200, "Direct fetch of pdfUrl succeeds");
      assert(Buffer.from(await dl.arrayBuffer()).equals(pdfBuf), "Downloaded PDF matches R2 object");
    },
  },
  {
    id: "T1-F5-03",
    tier: "Tier 1",
    feature: "F5",
    name: "GET /api/dtr-storage lean list returns R2 key/URL references without pdf_data",
    fn: async (h: E2ETestHarness) => {
      const key = "dtr-pdfs/t1-f5-03.pdf";
      const sigKey = "signatures/t1-f5-03.png";
      h.mockR2.seedObject(key, await createTestPdfBuffer("T1-F5-03"), "application/pdf");
      h.mockR2.seedObject(sigKey, Buffer.from("iVBORw0KGgo=", "base64"), "image/png");

      await h.apiFetch("/api/dtr-storage", {
        method: "POST",
        body: JSON.stringify({
          id: "dtr-r2-03",
          employeeName: "MARIA CLARA",
          pdfFileName: "DTR_Maria.pdf",
          pdfR2Key: key,
          signatureR2Key: sigKey,
        }),
      });

      const listRes = await h.apiFetch("/api/dtr-storage");
      assertEqual(listRes.status, 200, "GET /api/dtr-storage 200");
      const rec = listRes.json.records.find((r: any) => r.id === "dtr-r2-03");
      assert(rec, "Record found in list");
      assertEqual(rec.pdfR2Key, key, "pdfR2Key present in list");
      assertEqual(rec.signatureR2Key, sigKey, "signatureR2Key present in list");
      assert(!rec.pdfDataUrl, "pdfDataUrl omitted in list");
    },
  },
  {
    id: "T1-F5-04",
    tier: "Tier 1",
    feature: "F5",
    name: "POST & GET /api/signing-workspace accepts pdfR2Key without pdfDataUrl and serves presigned pdfUrl",
    fn: async (h: E2ETestHarness) => {
      const pdfBuf = await createTestPdfBuffer("T1-F5-04 SW R2");
      const key = "signing-workspace/t1-f5-04.pdf";
      h.mockR2.seedObject(key, pdfBuf, "application/pdf");

      const post = await h.apiFetch("/api/signing-workspace", {
        method: "POST",
        body: JSON.stringify({
          id: "sw-r2-04",
          fileName: "AR_Test.pdf",
          fileSize: `${pdfBuf.length} B`,
          pdfR2Key: key,
          targetPersonnel: "ACE MATA MALTO",
        }),
      });
      assertEqual(post.status, 200, "POST /api/signing-workspace with pdfR2Key must succeed");

      const getRes = await h.apiFetch("/api/signing-workspace/sw-r2-04");
      assertEqual(getRes.status, 200, "GET /api/signing-workspace/:id 200");
      assertEqual(getRes.json.document.pdfR2Key, key, "pdfR2Key preserved");
      assert(typeof getRes.json.document.pdfUrl === "string", "presigned pdfUrl returned");
      const dl = await fetch(getRes.json.document.pdfUrl);
      assert(Buffer.from(await dl.arrayBuffer()).equals(pdfBuf), "Presigned GET returns exact PDF");
    },
  },
  {
    id: "T1-F5-05",
    tier: "Tier 1",
    feature: "F5",
    name: "POST /api/dtr-storage and /api/signing-workspace auto-offload legacy pdfDataUrl to R2",
    fn: async (h: E2ETestHarness) => {
      const dataUrl = await createTestPdfDataUrl("T1-F5-05 Auto Offload");
      const dtrPost = await h.apiFetch("/api/dtr-storage", {
        method: "POST",
        body: JSON.stringify({
          id: "dtr-offload-05",
          employeeName: "OFFLOAD USER",
          pdfFileName: "Offload_DTR.pdf",
          pdfDataUrl: dataUrl,
        }),
      });
      assertEqual(dtrPost.status, 200, "POST /api/dtr-storage offload 200");
      const dtrKey = dtrPost.json?.record?.pdfR2Key;
      assert(typeof dtrKey === "string" && dtrKey.length > 0, "pdfR2Key populated after offload");
      assert(h.mockR2.hasObject(dtrKey), "Offloaded PDF must exist in R2");

      const swPost = await h.apiFetch("/api/signing-workspace", {
        method: "POST",
        body: JSON.stringify({
          id: "sw-offload-05",
          fileName: "Offload_SW.pdf",
          pdfDataUrl: dataUrl,
        }),
      });
      assertEqual(swPost.status, 200, "POST /api/signing-workspace offload 200");
      const swRow = await h.db.execute("SELECT pdf_r2_key, pdf_data FROM signing_workspace_documents WHERE id = 'sw-offload-05'");
      assert(swRow.rows[0].pdf_r2_key, "SW pdf_r2_key populated after offload");
      assert(!swRow.rows[0].pdf_data, "SW pdf_data not bloated in SQLite");
    },
  },
  {
    id: "T1-F5-06",
    tier: "Tier 1",
    feature: "F5",
    name: "DELETE /api/dtr-storage/:id and /api/signing-workspace/:id clean up unshared R2 objects",
    fn: async (h: E2ETestHarness) => {
      const key1 = "dtr-pdfs/del-dtr-06.pdf";
      const key2 = "signing-workspace/del-sw-06.pdf";
      h.mockR2.seedObject(key1, await createTestPdfBuffer("del1"), "application/pdf");
      h.mockR2.seedObject(key2, await createTestPdfBuffer("del2"), "application/pdf");

      await h.apiFetch("/api/dtr-storage", {
        method: "POST",
        body: JSON.stringify({ id: "del-dtr-06", employeeName: "DEL ONE", pdfFileName: "d1.pdf", pdfR2Key: key1 }),
      });
      await h.apiFetch("/api/signing-workspace", {
        method: "POST",
        body: JSON.stringify({ id: "del-sw-06", fileName: "d2.pdf", pdfR2Key: key2 }),
      });

      const r1 = await h.apiFetch("/api/dtr-storage/del-dtr-06", { method: "DELETE" });
      const r2 = await h.apiFetch("/api/signing-workspace/del-sw-06", { method: "DELETE" });
      assertEqual(r1.status, 200, "DELETE dtr-storage 200");
      assertEqual(r2.status, 200, "DELETE signing-workspace 200");
      assert(!h.mockR2.hasObject(key1), "Unshared DTR R2 object removed on delete");
      assert(!h.mockR2.hasObject(key2), "Unshared SW R2 object removed on delete");
    },
  },

  // =========================================================================
  // F6: PNPKI Keystore & Server-Side PDF Signing R2 Integration (6 tests)
  // =========================================================================
  {
    id: "T1-F6-01",
    tier: "Tier 1",
    feature: "F6",
    name: "POST /api/dtr-generator stores .p12 in private p12/ R2 key and signature PNG in signatures/ R2 key",
    fn: async (h: E2ETestHarness) => {
      await h.seedTestUser("usr-f6-01", "ACE MATA MALTO", "ace.f6@dict.gov.ph");
      const p12 = createTestP12Bundle("ACE MATA MALTO", "PnpkiTest1!");
      const sigDataUrl = createTestPngDataUrl();

      const res = await h.apiFetch("/api/dtr-generator", {
        method: "POST",
        body: JSON.stringify({
          id: "dtr-sig-usr-f6-01",
          user_Id: "usr-f6-01",
          Name: "ACE MATA MALTO",
          p12: p12.p12DataUrl,
          p12_filename: "ace_malto.p12",
          p12_filesize: p12.p12Buffer.length,
          p12_password: p12.password,
          image_digiSigned: sigDataUrl,
        }),
      });
      assert(res.status === 200 || res.status === 201, `POST /api/dtr-generator expected 200/201, got ${res.status}`);

      const row = await h.db.execute("SELECT p12_r2_key, signature_r2_key, p12, storage_provider FROM dtr_generator WHERE id = 'dtr-sig-usr-f6-01'");
      assertEqual(row.rows.length, 1, "Profile saved in DB");
      const p12Key = String(row.rows[0].p12_r2_key || "");
      const sigKey = String(row.rows[0].signature_r2_key || "");
      assert(p12Key.startsWith("p12/"), `p12_r2_key must be under p12/, got ${p12Key}`);
      assert(sigKey.startsWith("signatures/"), `signature_r2_key must be under signatures/, got ${sigKey}`);
      assert(h.mockR2.hasObject(p12Key), "Encrypted/raw .p12 stored in R2");
      assert(h.mockR2.hasObject(sigKey), "Signature image stored in R2");
      assert(!row.rows[0].p12, "Raw base64 p12 column must not be stored in SQLite when R2 is active");
    },
  },
  {
    id: "T1-F6-02",
    tier: "Tier 1",
    feature: "F6",
    name: "GET /api/dtr-generator returns signatureUrl & signatureR2Key and omits .p12 bytes/URL in bulk list",
    fn: async (h: E2ETestHarness) => {
      await h.seedTestUser("usr-f6-02", "ACE MATA MALTO", "ace.f602@dict.gov.ph");
      const p12 = createTestP12Bundle("ACE MATA MALTO", "PnpkiTest1!");
      await h.apiFetch("/api/dtr-generator", {
        method: "POST",
        body: JSON.stringify({
          id: "dtr-sig-usr-f6-02",
          user_Id: "usr-f6-02",
          Name: "ACE MATA MALTO",
          p12: p12.p12DataUrl,
          p12_filename: "ace.p12",
          p12_password: p12.password,
          image_digiSigned: createTestPngDataUrl(),
        }),
      });

      const listRes = await h.apiFetch("/api/dtr-generator");
      assertEqual(listRes.status, 200, "GET /api/dtr-generator 200");
      const rec = listRes.json.records.find((r: any) => r.id === "dtr-sig-usr-f6-02");
      assert(rec, "Record present in list");
      assertEqual(rec.p12, null, "p12 must be null in unscoped GET /");
      assert(!rec.p12Url && !rec.p12PresignedUrl, "Must never expose presigned URL for p12");
      assert(rec.signatureR2Key, "signatureR2Key returned");
      assert(typeof rec.signatureUrl === "string" && rec.signatureUrl.startsWith("http"), "signatureUrl returned");
    },
  },
  {
    id: "T1-F6-03",
    tier: "Tier 1",
    feature: "F6",
    name: "GET /api/dtr-generator/:id resolves profile metadata from R2-backed record without exposing .p12 URL",
    fn: async (h: E2ETestHarness) => {
      await h.seedTestUser("usr-f6-03", "RENE JANE BUENA", "rene.f603@dict.gov.ph");
      const p12 = createTestP12Bundle("RENE JANE BUENA", "PnpkiTest1!");
      await h.apiFetch("/api/dtr-generator", {
        method: "POST",
        body: JSON.stringify({
          id: "dtr-sig-usr-f6-03",
          user_Id: "usr-f6-03",
          Name: "RENE JANE BUENA",
          p12: p12.p12DataUrl,
          p12_filename: "rene.p12",
          p12_password: p12.password,
          image_digiSigned: createTestPngDataUrl(),
        }),
      });

      const single = await h.apiFetch("/api/dtr-generator/dtr-sig-usr-f6-03");
      assertEqual(single.status, 200, "GET /api/dtr-generator/:id 200");
      assertEqual(single.json.record.hasP12, true, "hasP12 must be true");
      assert(single.json.record.signatureUrl, "signatureUrl present");
    },
  },
  {
    id: "T1-F6-04",
    tier: "Tier 1",
    feature: "F6",
    name: "POST /api/dtr-generator/sign-pdf supports sourceR2Key -> targetR2Key server-side signing",
    fn: async (h: E2ETestHarness) => {
      await h.seedTestUser("usr-f6-04", "ACE MATA MALTO", "ace.f604@dict.gov.ph");
      const p12 = createTestP12Bundle("ACE MATA MALTO", "PnpkiTest1!");
      await h.apiFetch("/api/dtr-generator", {
        method: "POST",
        body: JSON.stringify({
          id: "dtr-sig-usr-f6-04",
          user_Id: "usr-f6-04",
          Name: "ACE MATA MALTO",
          p12: p12.p12DataUrl,
          p12_filename: "ace.p12",
          p12_password: p12.password,
          image_digiSigned: createTestPngDataUrl(),
        }),
      });

      const unsignedPdf = await createTestPdfBuffer("T1-F6-04 Unsigned DTR");
      const sourceKey = "signing-workspace/unsigned-f6-04.pdf";
      const targetKey = "signing-workspace/signed-f6-04.pdf";
      h.mockR2.seedObject(sourceKey, unsignedPdf, "application/pdf");

      const signRes = await h.apiFetch("/api/dtr-generator/sign-pdf", {
        method: "POST",
        body: JSON.stringify({
          user_Id: "usr-f6-04",
          profileId: "dtr-sig-usr-f6-04",
          sourceR2Key: sourceKey,
          targetR2Key: targetKey,
          uploadToR2: true,
        }),
      });
      assertEqual(signRes.status, 200, `sign-pdf failed: ${signRes.text}`);
      assertEqual(signRes.json.success, true, "sign-pdf success");
      assertEqual(signRes.json.signedR2Key, targetKey, "signedR2Key matches targetR2Key");
      assert(typeof signRes.json.signedPdfUrl === "string", "signedPdfUrl returned");
      assert(!signRes.json.signedPdfBase64, "signedPdfBase64 omitted when signing R2->R2");
      assert(h.mockR2.hasObject(targetKey), "Signed PDF uploaded to R2 targetR2Key");
    },
  },
  {
    id: "T1-F6-05",
    tier: "Tier 1",
    feature: "F6",
    name: "Signed PDF stored in R2 by sign-pdf contains valid PKCS#7 ByteRange & Contents",
    fn: async (h: E2ETestHarness) => {
      await h.seedTestUser("usr-f6-05", "ACE MATA MALTO", "ace.f605@dict.gov.ph");
      const p12 = createTestP12Bundle("ACE MATA MALTO", "PnpkiTest1!");
      await h.apiFetch("/api/dtr-generator", {
        method: "POST",
        body: JSON.stringify({
          id: "dtr-sig-usr-f6-05",
          user_Id: "usr-f6-05",
          Name: "ACE MATA MALTO",
          p12: p12.p12DataUrl,
          p12_filename: "ace.p12",
          p12_password: p12.password,
          image_digiSigned: createTestPngDataUrl(),
        }),
      });

      const sourceKey = "signing-workspace/unsigned-f6-05.pdf";
      const targetKey = "signing-workspace/signed-f6-05.pdf";
      h.mockR2.seedObject(sourceKey, await createTestPdfBuffer("T1-F6-05 PKCS7"), "application/pdf");

      const signRes = await h.apiFetch("/api/dtr-generator/sign-pdf", {
        method: "POST",
        body: JSON.stringify({
          user_Id: "usr-f6-05",
          profileId: "dtr-sig-usr-f6-05",
          sourceR2Key: sourceKey,
          targetR2Key: targetKey,
          uploadToR2: true,
        }),
      });
      assertEqual(signRes.status, 200, `sign-pdf failed: ${signRes.text}`);

      const signedObj = h.mockR2.getObject(targetKey);
      assert(signedObj, "Signed PDF object must exist in R2");
      const check = verifySignedPdfBytes(signedObj.body);
      assert(check.isPdf, "Signed output must be a valid %PDF-");
      assert(check.hasByteRange, "Signed PDF must contain /ByteRange");
      assert(check.hasPkcs7Contents, "Signed PDF must contain PKCS#7 /Contents signature");
    },
  },
  {
    id: "T1-F6-06",
    tier: "Tier 1",
    feature: "F6",
    name: "POST /api/dtr-generator/sign-pdf with uploadToR2=true generates target key if targetR2Key omitted",
    fn: async (h: E2ETestHarness) => {
      await h.seedTestUser("usr-f6-06", "ACE MATA MALTO", "ace.f606@dict.gov.ph");
      const p12 = createTestP12Bundle("ACE MATA MALTO", "PnpkiTest1!");
      await h.apiFetch("/api/dtr-generator", {
        method: "POST",
        body: JSON.stringify({
          id: "dtr-sig-usr-f6-06",
          user_Id: "usr-f6-06",
          Name: "ACE MATA MALTO",
          p12: p12.p12DataUrl,
          p12_filename: "ace.p12",
          p12_password: p12.password,
        }),
      });

      const sourceKey = "dtr-pdfs/src-auto-key.pdf";
      h.mockR2.seedObject(sourceKey, await createTestPdfBuffer("Auto key test"), "application/pdf");

      const signRes = await h.apiFetch("/api/dtr-generator/sign-pdf", {
        method: "POST",
        body: JSON.stringify({
          user_Id: "usr-f6-06",
          profileId: "dtr-sig-usr-f6-06",
          sourceR2Key: sourceKey,
          uploadToR2: true,
        }),
      });
      assertEqual(signRes.status, 200, "sign-pdf auto-key 200");
      assert(typeof signRes.json.signedR2Key === "string" && signRes.json.signedR2Key.length > 0, "signedR2Key generated");
      assert(h.mockR2.hasObject(signRes.json.signedR2Key), "Auto-keyed signed PDF stored in R2");
    },
  },

  // =========================================================================
  // F7: Frontend Direct-to-R2 Upload, Viewing & Download (6 tests)
  // =========================================================================
  {
    id: "T1-F7-01",
    tier: "Tier 1",
    feature: "F7",
    name: "src/services/r2Client.ts compiles cleanly and exports presigned upload/download functions",
    fn: async (h: E2ETestHarness) => {
      const mod = await h.loadFrontendModule("src/services/r2Client.ts", {
        VITE_R2_PUBLIC_URL: h.defaultEnv.VITE_R2_PUBLIC_URL,
      });
      const fnNames = Object.keys(mod).filter((k) => typeof mod[k] === "function");
      assert(fnNames.length >= 2, `Expected exported helper functions in r2Client.ts, got: ${fnNames.join(", ")}`);
    },
  },
  {
    id: "T1-F7-02",
    tier: "Tier 1",
    feature: "F7",
    name: "Frontend direct-to-R2 upload flow sends PDF directly to mockR2Server bypassing Express body",
    fn: async (h: E2ETestHarness) => {
      h.clearTraffic();
      const pdfBuf = await createTestPdfBuffer("T1-F7-02 Client Direct Upload", 600 * 1024);

      const presign = await h.apiFetch("/api/storage/presign-upload", {
        method: "POST",
        body: JSON.stringify({
          filename: "client-direct.pdf",
          contentType: "application/pdf",
          folder: "dtr-pdfs",
          sizeBytes: pdfBuf.length,
        }),
      });
      assertEqual(presign.status, 200, "presign-upload 200");

      const putRes = await fetch(presign.json.uploadUrl, {
        method: "PUT",
        headers: presign.json.headers || { "Content-Type": "application/pdf" },
        body: pdfBuf,
      });
      assertEqual(putRes.status, 200, "direct PUT 200");

      const maxExpressReq = Math.max(...h.traffic.map((t) => t.reqBytes), 0);
      assert(maxExpressReq < 2048, `Express request body should be tiny JSON (<2KB), got ${maxExpressReq} bytes`);
      assert(h.mockR2.getTotalPutBytes() >= pdfBuf.length, "Full PDF bytes landed directly in R2");
    },
  },
  {
    id: "T1-F7-03",
    tier: "Tier 1",
    feature: "F7",
    name: "src/services/api.ts integrates R2 key/URL contracts for DTR storage, signing workspace, and signing",
    fn: async () => {
      const apiSrc = readProjectFile("src/services/api.ts");
      assertIncludes(apiSrc, "pdfR2Key", "api.ts must support pdfR2Key");
      assertIncludes(apiSrc, "sourceR2Key", "api.ts must support sourceR2Key");
      assertIncludes(apiSrc, "targetR2Key", "api.ts must support targetR2Key");
    },
  },
  {
    id: "T1-F7-04",
    tier: "Tier 1",
    feature: "F7",
    name: "src/data/dtrStorage.ts DtrStorageRecord interface includes R2 key/URL fields",
    fn: async () => {
      const dataSrc = readProjectFile("src/data/dtrStorage.ts");
      assertIncludes(dataSrc, "pdfR2Key", "dtrStorage.ts must define pdfR2Key");
      assertIncludes(dataSrc, "pdfUrl", "dtrStorage.ts must define pdfUrl");
    },
  },
  {
    id: "T1-F7-05",
    tier: "Tier 1",
    feature: "F7",
    name: "Frontend DTR & Signing Workspace components use R2 direct upload and pdfUrl viewing",
    fn: async () => {
      const files = [
        "src/pages/SigningWorkspace.tsx",
        "src/components/dtr/DtrUploadModal.tsx",
        "src/components/dtr/DtrPdfModal.tsx",
        "src/components/dtr/DtrStorageView.tsx",
        "src/pages/DtrGenerator.tsx",
      ];
      for (const f of files) {
        const content = readProjectFile(f);
        assert(
          content.includes("r2Client") || content.includes("pdfR2Key") || content.includes("pdfUrl") || content.includes("sourceR2Key") || content.includes("presign"),
          `${f} must integrate R2 client / keys / URLs`
        );
      }
    },
  },
  {
    id: "T1-F7-06",
    tier: "Tier 1",
    feature: "F7",
    name: "SystemSettings.tsx includes R2 storage status / capacity integration",
    fn: async () => {
      const sysSrc = readProjectFile("src/pages/settings/SystemSettings.tsx");
      assert(
        sysSrc.includes("storage") || sysSrc.includes("R2") || sysSrc.includes("cloudflare"),
        "SystemSettings.tsx must reference R2 storage status or capacity"
      );
    },
  },

  // =========================================================================
  // F8: Static & Large Asset Offloading to R2 Public URLs (6 tests)
  // =========================================================================
  {
    id: "T1-F8-01",
    tier: "Tier 1",
    feature: "F8",
    name: "Static asset URL resolver resolves public/ paths to VITE_R2_PUBLIC_URL when configured",
    fn: async (h: E2ETestHarness) => {
      const mod = await h.loadFrontendModule("src/services/r2Client.ts", {
        VITE_R2_PUBLIC_URL: "https://pub-test123.r2.dev",
      });
      const resolver =
        mod.resolveAssetUrl ||
        mod.getAssetUrl ||
        mod.resolveR2AssetUrl ||
        mod.getPublicAssetUrl;
      assert(typeof resolver === "function", "r2Client.ts must export a static asset URL resolver function");
      const url = resolver("/dict-logo.png");
      assert(
        url === "https://pub-test123.r2.dev/assets/dict-logo.png" || url === "https://pub-test123.r2.dev/dict-logo.png",
        `Unexpected resolved asset URL: ${url}`
      );
    },
  },
  {
    id: "T1-F8-02",
    tier: "Tier 1",
    feature: "F8",
    name: "Static asset URL resolver falls back safely to local path when VITE_R2_PUBLIC_URL is unset",
    fn: async (h: E2ETestHarness) => {
      const mod = await h.loadFrontendModule("src/services/r2Client.ts", {
        VITE_R2_PUBLIC_URL: "",
      });
      const resolver =
        mod.resolveAssetUrl ||
        mod.getAssetUrl ||
        mod.resolveR2AssetUrl ||
        mod.getPublicAssetUrl;
      assert(typeof resolver === "function", "r2Client.ts must export a static asset URL resolver function");
      assertEqual(resolver("/dict-logo.png"), "/dict-logo.png", "Fallback should preserve local path");
    },
  },
  {
    id: "T1-F8-03",
    tier: "Tier 1",
    feature: "F8",
    name: "AceDtrCombiner.tsx uses asset URL resolver and removes ?v=Date.now() cache-busting",
    fn: async () => {
      const src = readProjectFile("src/pages/AceDtrCombiner.tsx");
      assert(!src.includes("Date.now()"), "AceDtrCombiner.tsx must NOT use ?v=Date.now() cache-busting");
      assert(
        src.includes("r2Client") || src.includes("VITE_R2_PUBLIC_URL") || src.includes("AssetUrl"),
        "AceDtrCombiner.tsx must resolve sample PDFs via R2 asset helper"
      );
    },
  },
  {
    id: "T1-F8-04",
    tier: "Tier 1",
    feature: "F8",
    name: "dtrVectorPdf.ts resolves TTF fonts and DICT logo via R2 public URL helper",
    fn: async () => {
      const src = readProjectFile("src/utils/dtrVectorPdf.ts");
      assert(
        src.includes("r2Client") || src.includes("VITE_R2_PUBLIC_URL") || src.includes("AssetUrl"),
        "dtrVectorPdf.ts must resolve fonts/logos via R2 asset helper"
      );
    },
  },
  {
    id: "T1-F8-05",
    tier: "Tier 1",
    feature: "F8",
    name: "reneJaneAutoSign.ts and SigningWorkspace.tsx resolve signature/logo assets via R2 helper",
    fn: async () => {
      const rj = readProjectFile("src/utils/reneJaneAutoSign.ts");
      const sw = readProjectFile("src/pages/SigningWorkspace.tsx");
      assert(
        rj.includes("r2Client") || rj.includes("VITE_R2_PUBLIC_URL") || rj.includes("AssetUrl"),
        "reneJaneAutoSign.ts must use R2 asset helper"
      );
      assert(
        sw.includes("r2Client") || sw.includes("VITE_R2_PUBLIC_URL") || sw.includes("AssetUrl"),
        "SigningWorkspace.tsx must use R2 asset helper"
      );
    },
  },
  {
    id: "T1-F8-06",
    tier: "Tier 1",
    feature: "F8",
    name: "Login, Sidebar, GatePassModule, FreeWifiReportModal, and UniversalReportModal use R2 asset resolution",
    fn: async () => {
      const components = [
        "src/pages/Login.tsx",
        "src/components/layout/Sidebar.tsx",
        "src/components/gatepass/GatePassModule.tsx",
        "src/components/freewifi/FreeWifiReportModal.tsx",
        "src/components/reports/UniversalReportModal.tsx",
      ];
      for (const comp of components) {
        const src = readProjectFile(comp);
        assert(
          src.includes("r2Client") || src.includes("VITE_R2_PUBLIC_URL") || src.includes("AssetUrl"),
          `${comp} must resolve static images via R2 asset helper`
        );
      }
    },
  },
];
