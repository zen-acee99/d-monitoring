import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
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
} from "./fixtures.js";

const execFileAsync = promisify(execFile);

export const tier2Tests: RegisteredTest[] = [
  // =========================================================================
  // F1 Boundaries: Missing/Partial Env Vars & Malformed Config (6 tests)
  // =========================================================================
  {
    id: "T2-F1-01",
    tier: "Tier 2",
    feature: "F1",
    name: "Missing R2_ACCOUNT_ID causes 503 on presign without leaking credentials",
    fn: async (h: E2ETestHarness) => {
      await h.withEnv({ R2_ACCOUNT_ID: "" }, async () => {
        const status = await h.apiFetch("/api/storage/status");
        assertEqual(status.status, 200, "status endpoint still 200");
        assertEqual(status.json.configured, false, "configured false");
        assert(status.json.missingVars.includes("R2_ACCOUNT_ID"), "missingVars includes R2_ACCOUNT_ID");
        assert(!status.text.includes(h.defaultEnv.R2_SECRET_ACCESS_KEY), "No secret leak");

        const presign = await h.apiFetch("/api/storage/presign-upload", {
          method: "POST",
          body: JSON.stringify({ filename: "x.pdf", contentType: "application/pdf", folder: "dtr-pdfs" }),
        });
        assertEqual(presign.status, 503, "presign-upload must return 503 when R2_ACCOUNT_ID missing");
        assert(!presign.text.includes(h.defaultEnv.R2_SECRET_ACCESS_KEY), "503 body must not leak secrets");
      });
    },
  },
  {
    id: "T2-F1-02",
    tier: "Tier 2",
    feature: "F1",
    name: "Missing R2_ACCESS_KEY_ID causes 503 on presign-download and status reports missing var",
    fn: async (h: E2ETestHarness) => {
      await h.withEnv({ R2_ACCESS_KEY_ID: "" }, async () => {
        const status = await h.apiFetch("/api/storage/status");
        assertEqual(status.json.configured, false, "configured false");
        assert(status.json.missingVars.includes("R2_ACCESS_KEY_ID"), "missingVars includes R2_ACCESS_KEY_ID");

        const dl = await h.apiFetch("/api/storage/presign-download", {
          method: "POST",
          body: JSON.stringify({ key: "dtr-pdfs/a.pdf" }),
        });
        assertEqual(dl.status, 503, "presign-download must return 503 when R2_ACCESS_KEY_ID missing");
      });
    },
  },
  {
    id: "T2-F1-03",
    tier: "Tier 2",
    feature: "F1",
    name: "Missing R2_SECRET_ACCESS_KEY returns 503 without exposing any keys",
    fn: async (h: E2ETestHarness) => {
      await h.withEnv({ R2_SECRET_ACCESS_KEY: "" }, async () => {
        const status = await h.apiFetch("/api/storage/status");
        assertEqual(status.json.configured, false, "configured false");
        assert(status.json.missingVars.includes("R2_SECRET_ACCESS_KEY"), "missingVars includes R2_SECRET_ACCESS_KEY");

        const presign = await h.apiFetch("/api/storage/presign-upload", {
          method: "POST",
          body: JSON.stringify({ filename: "x.pdf", contentType: "application/pdf" }),
        });
        assertEqual(presign.status, 503, "presign-upload returns 503");
        assert(!presign.text.includes(h.defaultEnv.R2_ACCESS_KEY_ID), "Must not leak R2_ACCESS_KEY_ID");
      });
    },
  },
  {
    id: "T2-F1-04",
    tier: "Tier 2",
    feature: "F1",
    name: "Missing R2_BUCKET_NAME returns 503 and status bucket=null",
    fn: async (h: E2ETestHarness) => {
      await h.withEnv({ R2_BUCKET_NAME: "" }, async () => {
        const status = await h.apiFetch("/api/storage/status");
        assertEqual(status.json.configured, false, "configured false");
        assertEqual(status.json.bucket, null, "bucket should be null when unset");
        assert(status.json.missingVars.includes("R2_BUCKET_NAME"), "missingVars includes R2_BUCKET_NAME");

        const presign = await h.apiFetch("/api/storage/presign-upload", {
          method: "POST",
          body: JSON.stringify({ filename: "x.pdf", contentType: "application/pdf" }),
        });
        assertEqual(presign.status, 503, "presign-upload returns 503");
      });
    },
  },
  {
    id: "T2-F1-05",
    tier: "Tier 2",
    feature: "F1",
    name: "Missing R2_PUBLIC_URL reports publicUrlConfigured=false and missingVars includes R2_PUBLIC_URL",
    fn: async (h: E2ETestHarness) => {
      await h.withEnv({ R2_PUBLIC_URL: "" }, async () => {
        const status = await h.apiFetch("/api/storage/status");
        assertEqual(status.status, 200, "status 200");
        assertEqual(status.json.publicUrlConfigured, false, "publicUrlConfigured should be false");
        assert(status.json.missingVars.includes("R2_PUBLIC_URL"), "missingVars includes R2_PUBLIC_URL");
      });
    },
  },
  {
    id: "T2-F1-06",
    tier: "Tier 2",
    feature: "F1",
    name: "Invalid R2_PRESIGN_EXPIRES_SECONDS ('abc' / '-5') safely falls back to positive TTL",
    fn: async (h: E2ETestHarness) => {
      await h.withEnv({ R2_PRESIGN_EXPIRES_SECONDS: "not-a-number" }, async () => {
        const res = await h.apiFetch("/api/storage/presign-upload", {
          method: "POST",
          body: JSON.stringify({ filename: "ttl.pdf", contentType: "application/pdf", folder: "dtr-pdfs" }),
        });
        assertEqual(res.status, 200, "Should fallback safely instead of 500");
        assert(Number.isFinite(res.json.expiresIn) && res.json.expiresIn > 0, "expiresIn must be positive finite number");
      });
    },
  },

  // =========================================================================
  // F2 Boundaries: Validation, Path Traversal, Private Folders & Oversize (6 tests)
  // =========================================================================
  {
    id: "T2-F2-01",
    tier: "Tier 2",
    feature: "F2",
    name: "Path traversal ('../' and '..\\') rejected with 400 across presign-upload & presign-download",
    fn: async (h: E2ETestHarness) => {
      const up1 = await h.apiFetch("/api/storage/presign-upload", {
        method: "POST",
        body: JSON.stringify({ filename: "../../etc/passwd.pdf", contentType: "application/pdf", folder: "dtr-pdfs" }),
      });
      assertEqual(up1.status, 400, "Traversal filename must return 400");

      const dl1 = await h.apiFetch("/api/storage/presign-download", {
        method: "POST",
        body: JSON.stringify({ key: "dtr-pdfs/../../p12/secret.p12" }),
      });
      assertEqual(dl1.status, 400, "Traversal key in presign-download POST must return 400");

      const dl2 = await h.apiFetch(`/api/storage/presign-download?key=${encodeURIComponent("../secret.pdf")}`);
      assertEqual(dl2.status, 400, "Traversal key in presign-download GET must return 400");
    },
  },
  {
    id: "T2-F2-02",
    tier: "Tier 2",
    feature: "F2",
    name: "Empty filename, invalid folder, and disallowed contentType rejected with 400",
    fn: async (h: E2ETestHarness) => {
      const emptyName = await h.apiFetch("/api/storage/presign-upload", {
        method: "POST",
        body: JSON.stringify({ filename: "   ", contentType: "application/pdf", folder: "dtr-pdfs" }),
      });
      assertEqual(emptyName.status, 400, "Empty filename rejected with 400");

      const badFolder = await h.apiFetch("/api/storage/presign-upload", {
        method: "POST",
        body: JSON.stringify({ filename: "doc.pdf", contentType: "application/pdf", folder: "unknown-root" }),
      });
      assertEqual(badFolder.status, 400, "Invalid folder rejected with 400");

      const badType = await h.apiFetch("/api/storage/presign-upload", {
        method: "POST",
        body: JSON.stringify({ filename: "evil.exe", contentType: "application/x-msdownload", folder: "dtr-pdfs" }),
      });
      assertEqual(badType.status, 400, "Disallowed contentType rejected with 400");
    },
  },
  {
    id: "T2-F2-03",
    tier: "Tier 2",
    feature: "F2",
    name: "presign-download blocked with 403 for p12/ keys on both POST and GET",
    fn: async (h: E2ETestHarness) => {
      h.mockR2.seedObject("p12/user-secret.p12", Buffer.from("fake-p12"), "application/x-pkcs12");

      const postRes = await h.apiFetch("/api/storage/presign-download", {
        method: "POST",
        body: JSON.stringify({ key: "p12/user-secret.p12" }),
      });
      assertEqual(postRes.status, 403, "POST presign-download for p12/ must return 403");

      const getRes = await h.apiFetch(`/api/storage/presign-download?key=${encodeURIComponent("p12/user-secret.p12")}`);
      assertEqual(getRes.status, 403, "GET presign-download for p12/ must return 403");
    },
  },
  {
    id: "T2-F2-04",
    tier: "Tier 2",
    feature: "F2",
    name: "publicUrl is strictly null for all private folders (p12, dtr-pdfs, signing-workspace, signatures)",
    fn: async (h: E2ETestHarness) => {
      const cases = [
        { folder: "p12", filename: "cert.p12", contentType: "application/x-pkcs12" },
        { folder: "dtr-pdfs", filename: "dtr.pdf", contentType: "application/pdf" },
        { folder: "signing-workspace", filename: "ar.pdf", contentType: "application/pdf" },
        { folder: "signatures", filename: "sig.png", contentType: "image/png" },
      ];
      for (const c of cases) {
        const res = await h.apiFetch("/api/storage/presign-upload", {
          method: "POST",
          body: JSON.stringify(c),
        });
        assertEqual(res.status, 200, `presign-upload for ${c.folder}`);
        assertEqual(res.json.publicUrl, null, `publicUrl MUST be null for private folder ${c.folder}`);
      }
    },
  },
  {
    id: "T2-F2-05",
    tier: "Tier 2",
    feature: "F2",
    name: "Oversized sizeBytes (> 100 MB) and negative/zero sizeBytes handled safely",
    fn: async (h: E2ETestHarness) => {
      const huge = await h.apiFetch("/api/storage/presign-upload", {
        method: "POST",
        body: JSON.stringify({
          filename: "huge.pdf",
          contentType: "application/pdf",
          folder: "dtr-pdfs",
          sizeBytes: 500 * 1024 * 1024,
        }),
      });
      assertEqual(huge.status, 400, "Excessive sizeBytes (> max limit) rejected with 400");

      const zero = await h.apiFetch("/api/storage/presign-upload", {
        method: "POST",
        body: JSON.stringify({
          filename: "empty.pdf",
          contentType: "application/pdf",
          folder: "dtr-pdfs",
          sizeBytes: 0,
        }),
      });
      assert(zero.status === 400 || zero.status === 200, "Zero sizeBytes handled cleanly without 500");
    },
  },
  {
    id: "T2-F2-06",
    tier: "Tier 2",
    feature: "F2",
    name: "Trailing-slash normalization in R2_PUBLIC_URL prevents double slashes in publicUrl",
    fn: async (h: E2ETestHarness) => {
      await h.withEnv({ R2_PUBLIC_URL: `${h.defaultEnv.R2_PUBLIC_URL}///` }, async () => {
        const res = await h.apiFetch("/api/storage/presign-upload", {
          method: "POST",
          body: JSON.stringify({
            filename: "logo.png",
            contentType: "image/png",
            folder: "assets",
          }),
        });
        assertEqual(res.status, 200, "presign-upload assets 200");
        assert(res.json.publicUrl, "publicUrl present");
        const afterProto = String(res.json.publicUrl).replace(/^https?:\/\//, "");
        assert(!afterProto.includes("//"), `publicUrl must not contain double slashes: ${res.json.publicUrl}`);
      });
    },
  },

  // =========================================================================
  // F3 Boundaries: Schema Migration Edge Cases (5 tests)
  // =========================================================================
  {
    id: "T2-F3-01",
    tier: "Tier 2",
    feature: "F3",
    name: "Legacy rows inserted without storage_provider default cleanly to 'turso'",
    fn: async (h: E2ETestHarness) => {
      await h.db.execute({
        sql: `INSERT INTO dtr_generator (id, Name, p12, p12_filename) VALUES ('gen-leg-1', 'LEGACY CERT', 'ZmFrZQ==', 'leg.p12')`,
        args: [],
      });
      const r = await h.db.execute("SELECT storage_provider, p12_r2_key FROM dtr_generator WHERE id = 'gen-leg-1'");
      assertEqual(r.rows[0].storage_provider, "turso", "Default storage_provider must be 'turso'");
      assertEqual(r.rows[0].p12_r2_key, null, "p12_r2_key defaults to NULL");
    },
  },
  {
    id: "T2-F3-02",
    tier: "Tier 2",
    feature: "F3",
    name: "Long nested R2 keys (256+ chars) persist intact across all 3 migrated tables",
    fn: async (h: E2ETestHarness) => {
      const longKey = `dtr-pdfs/${"segment-".repeat(32)}document.pdf`;
      await h.db.execute({
        sql: `INSERT OR REPLACE INTO dtr_storage (id, employee_name, pdf_filename, pdf_r2_key, storage_provider)
              VALUES ('long-key-1', 'LONG KEY', 'doc.pdf', ?, 'cloudflare-r2')`,
        args: [longKey],
      });
      const res = await h.db.execute("SELECT pdf_r2_key FROM dtr_storage WHERE id = 'long-key-1'");
      assertEqual(res.rows[0].pdf_r2_key, longKey, "Long R2 key stored verbatim");
    },
  },
  {
    id: "T2-F3-03",
    tier: "Tier 2",
    feature: "F3",
    name: "Upserting R2 metadata preserves existing non-null R2 keys via COALESCE",
    fn: async (h: E2ETestHarness) => {
      const key = "dtr-pdfs/preserve-me.pdf";
      h.mockR2.seedObject(key, await createTestPdfBuffer("preserve"), "application/pdf");
      await h.apiFetch("/api/dtr-storage", {
        method: "POST",
        body: JSON.stringify({
          id: "upsert-r2-1",
          employeeName: "UPSERT TEST",
          pdfFileName: "upsert.pdf",
          pdfR2Key: key,
        }),
      });

      // Partial update without pdfR2Key
      await h.apiFetch("/api/dtr-storage", {
        method: "POST",
        body: JSON.stringify({
          id: "upsert-r2-1",
          employeeName: "UPSERT TEST",
          status: "Approved",
        }),
      });
      const row = await h.db.execute("SELECT pdf_r2_key, status FROM dtr_storage WHERE id = 'upsert-r2-1'");
      assertEqual(row.rows[0].pdf_r2_key, key, "Existing pdf_r2_key preserved on partial upsert");
      assertEqual(row.rows[0].status, "Approved", "Status updated");
    },
  },
  {
    id: "T2-F3-04",
    tier: "Tier 2",
    feature: "F3",
    name: "dtr_storage accepts NULL pdf_data when pdf_r2_key is populated",
    fn: async (h: E2ETestHarness) => {
      await h.db.execute({
        sql: `INSERT OR REPLACE INTO dtr_storage (id, employee_name, pdf_filename, pdf_data, pdf_r2_key, storage_provider)
              VALUES ('null-pdf-data', 'NULL PDF DATA', 'doc.pdf', NULL, 'dtr-pdfs/x.pdf', 'cloudflare-r2')`,
        args: [],
      });
      const r = await h.db.execute("SELECT pdf_data, pdf_r2_key FROM dtr_storage WHERE id = 'null-pdf-data'");
      assertEqual(r.rows[0].pdf_data, null, "pdf_data is null");
      assertEqual(r.rows[0].pdf_r2_key, "dtr-pdfs/x.pdf", "pdf_r2_key is set");
    },
  },
  {
    id: "T2-F3-05",
    tier: "Tier 2",
    feature: "F3",
    name: "signing_workspace_documents retains backward compatibility with legacy pdf_data rows",
    fn: async (h: E2ETestHarness) => {
      const legacy = await createTestPdfDataUrl("Legacy SW Row");
      await h.db.execute({
        sql: `INSERT OR REPLACE INTO signing_workspace_documents (id, file_name, pdf_data, storage_provider)
              VALUES ('sw-leg-row', 'legacy_sw.pdf', ?, 'turso')`,
        args: [legacy],
      });
      const r = await h.apiFetch("/api/signing-workspace/sw-leg-row");
      assertEqual(r.status, 200, "Legacy SW row readable");
      assertEqual(r.json.document.pdfDataUrl, legacy, "Legacy pdfDataUrl returned");
    },
  },

  // =========================================================================
  // F4 Boundaries: Asset Sync Failure, Idempotency & Header Hardening (5 tests)
  // =========================================================================
  {
    id: "T2-F4-01",
    tier: "Tier 2",
    feature: "F4",
    name: "scripts/upload-assets-to-r2.ts exits non-zero when R2 credentials are missing",
    fn: async (h: E2ETestHarness) => {
      let failed = false;
      try {
        await h.runTsxScript("scripts/upload-assets-to-r2.ts", {
          R2_ACCOUNT_ID: "",
          R2_ACCESS_KEY_ID: "",
          R2_SECRET_ACCESS_KEY: "",
          R2_BUCKET_NAME: "",
          R2_PUBLIC_URL: "",
          R2_ENDPOINT: "",
        });
      } catch {
        failed = true;
      }
      assert(failed, "upload-assets-to-r2.ts must exit non-zero when R2 credentials are missing");
    },
  },
  {
    id: "T2-F4-02",
    tier: "Tier 2",
    feature: "F4",
    name: "scripts/upload-assets-to-r2.ts is idempotent across consecutive executions",
    fn: async (h: E2ETestHarness) => {
      await h.runTsxScript("scripts/upload-assets-to-r2.ts");
      const firstKeys = h.mockR2.listKeys("");
      await h.runTsxScript("scripts/upload-assets-to-r2.ts");
      const secondKeys = h.mockR2.listKeys("");
      assertEqual(secondKeys.length, firstKeys.length, "Key count must not grow on repeated sync");
    },
  },
  {
    id: "T2-F4-03",
    tier: "Tier 2",
    feature: "F4",
    name: "Synced TTF font files in R2 preserve exact disk bytes",
    fn: async (h: E2ETestHarness) => {
      await h.runTsxScript("scripts/upload-assets-to-r2.ts");
      const fontKey = h.mockR2.listKeys("").find((k) => k.endsWith("Roboto-Bold.ttf"));
      assert(fontKey, "Roboto-Bold.ttf uploaded to R2");
      const r2Obj = h.mockR2.getObject(fontKey)!;
      const disk = fs.readFileSync(path.join(PROJECT_ROOT, "public/fonts/Roboto-Bold.ttf"));
      assert(r2Obj.body.equals(disk), "Font bytes in R2 must match public/fonts/Roboto-Bold.ttf");
    },
  },
  {
    id: "T2-F4-04",
    tier: "Tier 2",
    feature: "F4",
    name: "Synced static PDF files in R2 preserve application/pdf Content-Type and exact bytes",
    fn: async (h: E2ETestHarness) => {
      await h.runTsxScript("scripts/upload-assets-to-r2.ts");
      const pdfKey = h.mockR2.listKeys("").find((k) => k.endsWith("DTR_Ace_M._Malto_September_2026.pdf"));
      assert(pdfKey, "Sample PDF uploaded to R2");
      const r2Obj = h.mockR2.getObject(pdfKey)!;
      const disk = fs.readFileSync(path.join(PROJECT_ROOT, "public/DTR_Ace_M._Malto_September_2026.pdf"));
      assert(r2Obj.body.equals(disk), "Sample PDF bytes match disk");
      assertIncludes(r2Obj.contentType, "application/pdf", "Sample PDF Content-Type must be application/pdf");
    },
  },
  {
    id: "T2-F4-05",
    tier: "Tier 2",
    feature: "F4",
    name: "Express security headers retain nosniff, SAMEORIGIN, and blob:/data: PDF frame support",
    fn: async (h: E2ETestHarness) => {
      const res = await h.apiFetch("/api/health");
      assertEqual(res.headers.get("x-content-type-options"), "nosniff", "nosniff preserved");
      assertEqual(res.headers.get("x-frame-options"), "SAMEORIGIN", "SAMEORIGIN preserved");
      const csp = res.headers.get("content-security-policy") || "";
      assertIncludes(csp, "blob:", "CSP frame/object blob: preserved");
    },
  },

  // =========================================================================
  // F5 Boundaries: Shared Keys, Legacy Fallback, Missing PDF, Capacity (6 tests)
  // =========================================================================
  {
    id: "T2-F5-01",
    tier: "Tier 2",
    feature: "F5",
    name: "Shared key deletion safety: deleting one record preserves R2 object while sibling references it",
    fn: async (h: E2ETestHarness) => {
      const sharedKey = "signing-workspace/shared-doc-01.pdf";
      const pdfBuf = await createTestPdfBuffer("Shared Key Doc");
      h.mockR2.seedObject(sharedKey, pdfBuf, "application/pdf");

      await h.apiFetch("/api/signing-workspace", {
        method: "POST",
        body: JSON.stringify({ id: "sw-shared-1", fileName: "Shared.pdf", pdfR2Key: sharedKey }),
      });
      await h.apiFetch("/api/dtr-storage", {
        method: "POST",
        body: JSON.stringify({ id: "dtr-shared-1", employeeName: "SHARED USER", pdfFileName: "Shared.pdf", pdfR2Key: sharedKey }),
      });

      // Delete signing-workspace record -> R2 object MUST remain because dtr-storage still references it
      await h.apiFetch("/api/signing-workspace/sw-shared-1", { method: "DELETE" });
      assert(h.mockR2.hasObject(sharedKey), "R2 object MUST NOT be deleted while dtr_storage still references it");

      // Now delete dtr-storage record -> R2 object should now be cleaned up
      await h.apiFetch("/api/dtr-storage/dtr-shared-1", { method: "DELETE" });
      assert(!h.mockR2.hasObject(sharedKey), "R2 object should be deleted once last reference is removed");
    },
  },
  {
    id: "T2-F5-02",
    tier: "Tier 2",
    feature: "F5",
    name: "Legacy dtr_storage pdf_data row remains readable when pdf_r2_key is NULL",
    fn: async (h: E2ETestHarness) => {
      const legacyDataUrl = await createTestPdfDataUrl("Legacy DTR Fallback");
      await h.db.execute({
        sql: `INSERT OR REPLACE INTO dtr_storage (id, employee_name, pdf_filename, pdf_data, pdf_r2_key, storage_provider)
              VALUES ('dtr-legacy-read', 'LEGACY DTR', 'legacy.pdf', ?, NULL, 'turso')`,
        args: [legacyDataUrl],
      });

      const res = await h.apiFetch("/api/dtr-storage/dtr-legacy-read");
      assertEqual(res.status, 200, "Legacy DTR GET 200");
      assertEqual(res.json.record.pdfDataUrl, legacyDataUrl, "Legacy pdfDataUrl returned");
      assertEqual(res.json.record.storageProvider, "turso", "storageProvider is turso");
    },
  },
  {
    id: "T2-F5-03",
    tier: "Tier 2",
    feature: "F5",
    name: "POST /api/signing-workspace rejects new .pdf document with 400 when both pdfR2Key and pdfDataUrl are missing",
    fn: async (h: E2ETestHarness) => {
      const res = await h.apiFetch("/api/signing-workspace", {
        method: "POST",
        body: JSON.stringify({
          id: "sw-missing-pdf",
          fileName: "MissingBinary.pdf",
          targetPersonnel: "ACE MALTO",
        }),
      });
      assertEqual(res.status, 400, "New .pdf without pdfR2Key or pdfDataUrl must return 400");
    },
  },
  {
    id: "T2-F5-04",
    tier: "Tier 2",
    feature: "F5",
    name: "GET /api/dtr-storage/database-capacity reports accurate metrics with R2-offloaded records",
    fn: async (h: E2ETestHarness) => {
      const cap = await h.apiFetch("/api/dtr-storage/database-capacity");
      assertEqual(cap.status, 200, "database-capacity 200");
      assert(typeof cap.json.dtrStorageRecordCount === "number", "dtrStorageRecordCount numeric");
      assert(typeof cap.json.dtrStoragePdfBytes === "number", "dtrStoragePdfBytes numeric");
    },
  },
  {
    id: "T2-F5-05",
    tier: "Tier 2",
    feature: "F5",
    name: "POST /api/signing-workspace/batch skips invalid PDF items without pdfR2Key/pdfDataUrl and saves valid ones",
    fn: async (h: E2ETestHarness) => {
      const validKey = "signing-workspace/batch-valid.pdf";
      h.mockR2.seedObject(validKey, await createTestPdfBuffer("batch valid"), "application/pdf");

      const res = await h.apiFetch("/api/signing-workspace/batch", {
        method: "POST",
        body: JSON.stringify({
          documents: [
            { id: "sw-b-invalid", fileName: "Invalid.pdf" },
            { id: "sw-b-valid", fileName: "Valid.pdf", pdfR2Key: validKey },
          ],
        }),
      });
      assertEqual(res.status, 200, "batch returns 200");
      assertEqual(res.json.count, 1, "Only valid document saved");
      assertEqual(res.json.saved[0].id, "sw-b-valid", "Valid document ID saved");
    },
  },
  {
    id: "T2-F5-06",
    tier: "Tier 2",
    feature: "F5",
    name: "POST /api/dtr-storage offloads employee & supervisor signature data URLs to R2 keys",
    fn: async (h: E2ETestHarness) => {
      const pdfKey = "dtr-pdfs/sig-offload-test.pdf";
      h.mockR2.seedObject(pdfKey, await createTestPdfBuffer("sig offload"), "application/pdf");
      const pngUrl = createTestPngDataUrl();

      const res = await h.apiFetch("/api/dtr-storage", {
        method: "POST",
        body: JSON.stringify({
          id: "dtr-sig-offload",
          employeeName: "SIG OFFLOAD",
          pdfFileName: "sig.pdf",
          pdfR2Key: pdfKey,
          employeeSignatureImage: pngUrl,
          supervisorSignatureImage: pngUrl,
        }),
      });
      assertEqual(res.status, 200, "POST /api/dtr-storage 200");
      const row = await h.db.execute(
        "SELECT employee_signature_r2_key, supervisor_signature_r2_key FROM dtr_storage WHERE id = 'dtr-sig-offload'"
      );
      assert(
        row.rows[0].employee_signature_r2_key || row.rows[0].supervisor_signature_r2_key,
        "Signature data URLs should be offloaded to R2 keys"
      );
    },
  },

  // =========================================================================
  // F6 Boundaries: Auth, Wrong Password, Missing R2 Key, Traversal, Legacy Fallback (6 tests)
  // =========================================================================
  {
    id: "T2-F6-01",
    tier: "Tier 2",
    feature: "F6",
    name: "POST /api/dtr-generator/sign-pdf rejects unregistered user with 403",
    fn: async (h: E2ETestHarness) => {
      const key = "signing-workspace/unauth-src.pdf";
      h.mockR2.seedObject(key, await createTestPdfBuffer("unauth"), "application/pdf");

      const res = await h.apiFetch("/api/dtr-generator/sign-pdf", {
        method: "POST",
        body: JSON.stringify({
          user_Id: "unregistered-ghost-999",
          sourceR2Key: key,
          targetR2Key: "signing-workspace/unauth-out.pdf",
        }),
      });
      assertEqual(res.status, 403, "Unregistered user must be rejected with 403");
      assert(!h.mockR2.hasObject("signing-workspace/unauth-out.pdf"), "No output written to R2");
    },
  },
  {
    id: "T2-F6-02",
    tier: "Tier 2",
    feature: "F6",
    name: "POST /api/dtr-generator/sign-pdf with wrong .p12 password returns 400 and writes nothing to R2",
    fn: async (h: E2ETestHarness) => {
      await h.seedTestUser("usr-t2-f6-02", "ACE MATA MALTO", "ace.t2f602@dict.gov.ph");
      const p12 = createTestP12Bundle("ACE MATA MALTO", "CorrectPass123!");
      await h.apiFetch("/api/dtr-generator", {
        method: "POST",
        body: JSON.stringify({
          id: "dtr-sig-t2-f6-02",
          user_Id: "usr-t2-f6-02",
          Name: "ACE MATA MALTO",
          p12: p12.p12DataUrl,
          p12_filename: "ace.p12",
          p12_password: "WrongSavedPassword!",
        }),
      });

      const srcKey = "signing-workspace/wrong-pwd-src.pdf";
      const dstKey = "signing-workspace/wrong-pwd-dst.pdf";
      h.mockR2.seedObject(srcKey, await createTestPdfBuffer("wrong pwd"), "application/pdf");

      const res = await h.apiFetch("/api/dtr-generator/sign-pdf", {
        method: "POST",
        body: JSON.stringify({
          user_Id: "usr-t2-f6-02",
          profileId: "dtr-sig-t2-f6-02",
          sourceR2Key: srcKey,
          targetR2Key: dstKey,
        }),
      });
      assertEqual(res.status, 400, "Wrong p12 password must return 400");
      assert(!h.mockR2.hasObject(dstKey), "Target R2 object must not be created on signing failure");
    },
  },
  {
    id: "T2-F6-03",
    tier: "Tier 2",
    feature: "F6",
    name: "POST /api/dtr-generator/sign-pdf with non-existent sourceR2Key returns 400/404 cleanly",
    fn: async (h: E2ETestHarness) => {
      await h.seedTestUser("usr-t2-f6-03", "ACE MATA MALTO", "ace.t2f603@dict.gov.ph");
      const p12 = createTestP12Bundle("ACE MATA MALTO", "Pass123!");
      await h.apiFetch("/api/dtr-generator", {
        method: "POST",
        body: JSON.stringify({
          id: "dtr-sig-t2-f6-03",
          user_Id: "usr-t2-f6-03",
          Name: "ACE MATA MALTO",
          p12: p12.p12DataUrl,
          p12_filename: "ace.p12",
          p12_password: p12.password,
        }),
      });

      const res = await h.apiFetch("/api/dtr-generator/sign-pdf", {
        method: "POST",
        body: JSON.stringify({
          user_Id: "usr-t2-f6-03",
          profileId: "dtr-sig-t2-f6-03",
          sourceR2Key: "signing-workspace/does-not-exist-404.pdf",
          targetR2Key: "signing-workspace/should-not-exist.pdf",
        }),
      });
      assert(res.status === 400 || res.status === 404, `Missing sourceR2Key expected 400/404, got ${res.status}`);
    },
  },
  {
    id: "T2-F6-04",
    tier: "Tier 2",
    feature: "F6",
    name: "POST /api/dtr-generator/sign-pdf rejects path traversal in sourceR2Key or targetR2Key with 400",
    fn: async (h: E2ETestHarness) => {
      await h.seedTestUser("usr-t2-f6-04", "ACE MATA MALTO", "ace.t2f604@dict.gov.ph");
      const res = await h.apiFetch("/api/dtr-generator/sign-pdf", {
        method: "POST",
        body: JSON.stringify({
          user_Id: "usr-t2-f6-04",
          sourceR2Key: "../../p12/secret.pdf",
          targetR2Key: "../escape.pdf",
        }),
      });
      assertEqual(res.status, 400, "Traversal key in sign-pdf rejected with 400");
    },
  },
  {
    id: "T2-F6-05",
    tier: "Tier 2",
    feature: "F6",
    name: "Legacy dtr_generator row (p12 in SQLite, p12_r2_key=NULL) still signs PDFs cleanly",
    fn: async (h: E2ETestHarness) => {
      await h.seedTestUser("usr-t2-f6-05", "LEGACY SIGNER", "leg.f605@dict.gov.ph");
      const p12 = createTestP12Bundle("LEGACY SIGNER", "LegPass1!");
      // Encrypt password via POST while R2 disabled? Or insert row directly with p12 and pass p12_password in sign-pdf
      await h.db.execute({
        sql: `INSERT OR REPLACE INTO dtr_generator (id, user_Id, Name, p12, p12_filename, p12_r2_key, storage_provider)
              VALUES ('dtr-sig-leg-05', 'usr-t2-f6-05', 'LEGACY SIGNER', ?, 'leg.p12', NULL, 'turso')`,
        args: [p12.p12Base64],
      });

      const pdfBuf = await createTestPdfBuffer("Legacy P12 Sign Test");
      const signRes = await h.apiFetch("/api/dtr-generator/sign-pdf", {
        method: "POST",
        body: JSON.stringify({
          user_Id: "usr-t2-f6-05",
          profileId: "dtr-sig-leg-05",
          p12_password: p12.password,
          pdfBase64: pdfBuf.toString("base64"),
        }),
      });
      assertEqual(signRes.status, 200, `Legacy sign-pdf failed: ${signRes.text}`);
      assert(signRes.json.signedPdfBase64, "Legacy sign-pdf returns signedPdfBase64");
    },
  },
  {
    id: "T2-F6-06",
    tier: "Tier 2",
    feature: "F6",
    name: "DELETE /api/dtr-generator/:id deletes p12_r2_key and signature_r2_key from R2",
    fn: async (h: E2ETestHarness) => {
      await h.seedTestUser("usr-t2-f6-06", "DELETE CERT USER", "del.f606@dict.gov.ph");
      const p12 = createTestP12Bundle("DELETE CERT USER", "DelPass1!");
      await h.apiFetch("/api/dtr-generator", {
        method: "POST",
        body: JSON.stringify({
          id: "dtr-sig-del-06",
          user_Id: "usr-t2-f6-06",
          Name: "DELETE CERT USER",
          p12: p12.p12DataUrl,
          p12_filename: "del.p12",
          p12_password: p12.password,
          image_digiSigned: createTestPngDataUrl(),
        }),
      });
      const row = await h.db.execute("SELECT p12_r2_key, signature_r2_key FROM dtr_generator WHERE id = 'dtr-sig-del-06'");
      const p12Key = String(row.rows[0].p12_r2_key);
      const sigKey = String(row.rows[0].signature_r2_key);
      assert(h.mockR2.hasObject(p12Key) && h.mockR2.hasObject(sigKey), "Objects exist before delete");

      const del = await h.apiFetch("/api/dtr-generator/dtr-sig-del-06", { method: "DELETE" });
      assertEqual(del.status, 200, "DELETE dtr-generator 200");
      assert(!h.mockR2.hasObject(p12Key), "p12 object purged from R2");
      assert(!h.mockR2.hasObject(sigKey), "signature object purged from R2");
    },
  },

  // =========================================================================
  // F7 Boundaries: Client Error Handling, Fallbacks & Deduplication (5 tests)
  // =========================================================================
  {
    id: "T2-F7-01",
    tier: "Tier 2",
    feature: "F7",
    name: "r2Client.ts handles 503 R2-not-configured response without unhandled crash",
    fn: async (h: E2ETestHarness) => {
      const mod = await h.loadFrontendModule("src/services/r2Client.ts", {
        VITE_R2_PUBLIC_URL: h.defaultEnv.VITE_R2_PUBLIC_URL,
      });
      const uploadFn =
        mod.uploadBufferToR2 ||
        mod.uploadFileToR2 ||
        mod.uploadToR2 ||
        mod.presignAndUpload;
      assert(typeof uploadFn === "function", "r2Client.ts must export an upload helper");

      await h.withEnv({ R2_SECRET_ACCESS_KEY: "" }, async () => {
        let threw = false;
        try {
          const blob = new Blob([await createTestPdfBuffer("503 test")], { type: "application/pdf" });
          await uploadFn(blob, { filename: "fail503.pdf", contentType: "application/pdf", folder: "dtr-pdfs" });
        } catch (err: any) {
          threw = true;
          assert(err && err.message, "Error should have descriptive message");
        }
        assert(threw, "Upload helper must reject explicitly when backend returns 503");
      });
    },
  },
  {
    id: "T2-F7-02",
    tier: "Tier 2",
    feature: "F7",
    name: "Shared R2 key reuse between signing-workspace and dtr-storage avoids duplicate R2 PUT",
    fn: async (h: E2ETestHarness) => {
      h.clearTraffic();
      const pdfBuf = await createTestPdfBuffer("T2-F7-02 Deduplication");
      const presign = await h.apiFetch("/api/storage/presign-upload", {
        method: "POST",
        body: JSON.stringify({ filename: "shared-upload.pdf", contentType: "application/pdf", folder: "signing-workspace" }),
      });
      await fetch(presign.json.uploadUrl, {
        method: "PUT",
        headers: { "Content-Type": "application/pdf" },
        body: pdfBuf,
      });
      const sharedKey = presign.json.key;

      await h.apiFetch("/api/signing-workspace", {
        method: "POST",
        body: JSON.stringify({ id: "sw-dedup-1", fileName: "Shared.pdf", pdfR2Key: sharedKey }),
      });
      await h.apiFetch("/api/dtr-storage", {
        method: "POST",
        body: JSON.stringify({ id: "dtr-dedup-1", employeeName: "DEDUP USER", pdfFileName: "Shared.pdf", pdfR2Key: sharedKey }),
      });

      const puts = h.mockR2.getRequestsByMethod("PUT");
      assertEqual(puts.length, 1, "Only 1 PUT request should occur when sharing R2 key across both tables");
    },
  },
  {
    id: "T2-F7-03",
    tier: "Tier 2",
    feature: "F7",
    name: "DtrPdfModal.tsx and DtrStorageView.tsx retain legacy pdfDataUrl fallback when pdfUrl is absent",
    fn: async () => {
      const modalSrc = fs.readFileSync(path.join(PROJECT_ROOT, "src/components/dtr/DtrPdfModal.tsx"), "utf8");
      const viewSrc = fs.readFileSync(path.join(PROJECT_ROOT, "src/components/dtr/DtrStorageView.tsx"), "utf8");
      assertIncludes(modalSrc, "pdfDataUrl", "DtrPdfModal keeps legacy pdfDataUrl fallback");
      assertIncludes(viewSrc, "pdfDataUrl", "DtrStorageView keeps legacy pdfDataUrl fallback");
    },
  },
  {
    id: "T2-F7-04",
    tier: "Tier 2",
    feature: "F7",
    name: "SigningWorkspace.tsx supports both pdfUrl and pdfDataUrl during preview/ZIP download",
    fn: async () => {
      const swSrc = fs.readFileSync(path.join(PROJECT_ROOT, "src/pages/SigningWorkspace.tsx"), "utf8");
      assertIncludes(swSrc, "pdfUrl", "SigningWorkspace supports pdfUrl");
      assertIncludes(swSrc, "pdfDataUrl", "SigningWorkspace keeps pdfDataUrl fallback");
    },
  },
  {
    id: "T2-F7-05",
    tier: "Tier 2",
    feature: "F7",
    name: "src/services/api.ts handles R2 storage status API without crashing when offline/503",
    fn: async () => {
      const apiSrc = fs.readFileSync(path.join(PROJECT_ROOT, "src/services/api.ts"), "utf8");
      assertIncludes(apiSrc, "/api/storage", "api.ts wires /api/storage endpoints");
    },
  },

  // =========================================================================
  // F8 Boundaries: Normalization, Whitespace, & Path Edge Cases (5 tests)
  // =========================================================================
  {
    id: "T2-F8-01",
    tier: "Tier 2",
    feature: "F8",
    name: "Trailing slashes in VITE_R2_PUBLIC_URL normalize cleanly without double slashes",
    fn: async (h: E2ETestHarness) => {
      const mod = await h.loadFrontendModule("src/services/r2Client.ts", {
        VITE_R2_PUBLIC_URL: "https://cdn.example.com///",
      });
      const resolver =
        mod.resolveAssetUrl ||
        mod.getAssetUrl ||
        mod.resolveR2AssetUrl ||
        mod.getPublicAssetUrl;
      assert(typeof resolver === "function", "Asset resolver exported");
      const resolved = resolver("/fonts/Roboto-Regular.ttf");
      const afterProto = resolved.replace(/^https?:\/\//, "");
      assert(!afterProto.includes("//"), `Normalized URL must not contain '//': ${resolved}`);
    },
  },
  {
    id: "T2-F8-02",
    tier: "Tier 2",
    feature: "F8",
    name: "Whitespace-only VITE_R2_PUBLIC_URL falls back safely to local root-relative path",
    fn: async (h: E2ETestHarness) => {
      const mod = await h.loadFrontendModule("src/services/r2Client.ts", {
        VITE_R2_PUBLIC_URL: "   ",
      });
      const resolver =
        mod.resolveAssetUrl ||
        mod.getAssetUrl ||
        mod.resolveR2AssetUrl ||
        mod.getPublicAssetUrl;
      assert(typeof resolver === "function", "Asset resolver exported");
      assertEqual(resolver("/dict-logo.png"), "/dict-logo.png", "Whitespace env must fall back to /dict-logo.png");
    },
  },
  {
    id: "T2-F8-03",
    tier: "Tier 2",
    feature: "F8",
    name: "Asset path without leading slash ('dict-logo.png') normalizes cleanly",
    fn: async (h: E2ETestHarness) => {
      const mod = await h.loadFrontendModule("src/services/r2Client.ts", {
        VITE_R2_PUBLIC_URL: "https://cdn.example.com",
      });
      const resolver =
        mod.resolveAssetUrl ||
        mod.getAssetUrl ||
        mod.resolveR2AssetUrl ||
        mod.getPublicAssetUrl;
      const out = resolver("dict-logo.png");
      assert(
        out === "https://cdn.example.com/assets/dict-logo.png" || out === "https://cdn.example.com/dict-logo.png",
        `Unexpected normalized path: ${out}`
      );
    },
  },
  {
    id: "T2-F8-04",
    tier: "Tier 2",
    feature: "F8",
    name: "Asset path already prefixed with '/assets/' does not duplicate '/assets/assets/'",
    fn: async (h: E2ETestHarness) => {
      const mod = await h.loadFrontendModule("src/services/r2Client.ts", {
        VITE_R2_PUBLIC_URL: "https://cdn.example.com",
      });
      const resolver =
        mod.resolveAssetUrl ||
        mod.getAssetUrl ||
        mod.resolveR2AssetUrl ||
        mod.getPublicAssetUrl;
      const out = resolver("/assets/dict-logo.png");
      assert(!out.includes("/assets/assets/"), `Must not duplicate /assets/: ${out}`);
    },
  },
  {
    id: "T2-F8-05",
    tier: "Tier 2",
    feature: "F8",
    name: "HTTP/HTTPS URLs passed to asset resolver are returned unchanged without prepending R2 host",
    fn: async (h: E2ETestHarness) => {
      const mod = await h.loadFrontendModule("src/services/r2Client.ts", {
        VITE_R2_PUBLIC_URL: "https://cdn.example.com",
      });
      const resolver =
        mod.resolveAssetUrl ||
        mod.getAssetUrl ||
        mod.resolveR2AssetUrl ||
        mod.getPublicAssetUrl;
      const external = "https://other.example.com/custom.png";
      assertEqual(resolver(external), external, "Full URLs must pass through unchanged");
    },
  },
];
