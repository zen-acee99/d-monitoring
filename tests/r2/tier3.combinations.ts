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
} from "./testHarness.js";
import {
  createTestP12Bundle,
  createTestPdfBuffer,
  createTestPdfDataUrl,
  createTestPngDataUrl,
  verifySignedPdfBytes,
} from "./fixtures.js";

const execFileAsync = promisify(execFile);

export const tier3Tests: RegisteredTest[] = [
  {
    id: "T3-01",
    tier: "Tier 3",
    feature: "F2+F5",
    name: "Presigned PUT -> Signing Workspace POST -> Signing Workspace GET presigned download",
    fn: async (h: E2ETestHarness) => {
      const pdfBuf = await createTestPdfBuffer("T3-01 Presigned SW Roundtrip");
      const presign = await h.apiFetch("/api/storage/presign-upload", {
        method: "POST",
        body: JSON.stringify({
          filename: "ar-t3-01.pdf",
          contentType: "application/pdf",
          folder: "signing-workspace",
          sizeBytes: pdfBuf.length,
        }),
      });
      assertEqual(presign.status, 200, "presign-upload 200");

      const putRes = await fetch(presign.json.uploadUrl, {
        method: "PUT",
        headers: presign.json.headers || { "Content-Type": "application/pdf" },
        body: pdfBuf,
      });
      assertEqual(putRes.status, 200, "PUT to R2 200");

      const swPost = await h.apiFetch("/api/signing-workspace", {
        method: "POST",
        body: JSON.stringify({
          id: "t3-sw-01",
          fileName: "ar-t3-01.pdf",
          pdfR2Key: presign.json.key,
          targetPersonnel: "ACE MATA MALTO",
        }),
      });
      assertEqual(swPost.status, 200, "SW POST 200");

      const swGet = await h.apiFetch("/api/signing-workspace/t3-sw-01");
      assertEqual(swGet.status, 200, "SW GET 200");
      assertEqual(swGet.json.document.pdfR2Key, presign.json.key, "R2 key matches");

      const fetched = await fetch(swGet.json.document.pdfUrl);
      assertEqual(fetched.status, 200, "Presigned pdfUrl GET 200");
      assert(Buffer.from(await fetched.arrayBuffer()).equals(pdfBuf), "Fetched bytes match uploaded PDF");
    },
  },
  {
    id: "T3-02",
    tier: "Tier 3",
    feature: "F2+F6",
    name: "Presigned PUT PDF + R2-backed .p12 profile -> sign-pdf (sourceR2Key -> targetR2Key) -> verify PKCS#7",
    fn: async (h: E2ETestHarness) => {
      await h.seedTestUser("usr-t3-02", "ACE MATA MALTO", "ace.t302@dict.gov.ph");
      const p12 = createTestP12Bundle("ACE MATA MALTO", "PnpkiT302!");
      await h.apiFetch("/api/dtr-generator", {
        method: "POST",
        body: JSON.stringify({
          id: "dtr-sig-t3-02",
          user_Id: "usr-t3-02",
          Name: "ACE MATA MALTO",
          p12: p12.p12DataUrl,
          p12_filename: "ace.p12",
          p12_password: p12.password,
          image_digiSigned: createTestPngDataUrl(),
        }),
      });

      const pdfBuf = await createTestPdfBuffer("T3-02 Source PDF");
      const pre = await h.apiFetch("/api/storage/presign-upload", {
        method: "POST",
        body: JSON.stringify({ filename: "t3-02-src.pdf", contentType: "application/pdf", folder: "signing-workspace" }),
      });
      await fetch(pre.json.uploadUrl, { method: "PUT", headers: { "Content-Type": "application/pdf" }, body: pdfBuf });

      const targetKey = "signing-workspace/t3-02-signed.pdf";
      const signRes = await h.apiFetch("/api/dtr-generator/sign-pdf", {
        method: "POST",
        body: JSON.stringify({
          user_Id: "usr-t3-02",
          profileId: "dtr-sig-t3-02",
          sourceR2Key: pre.json.key,
          targetR2Key: targetKey,
          uploadToR2: true,
        }),
      });
      assertEqual(signRes.status, 200, "sign-pdf 200");
      assertEqual(signRes.json.signedR2Key, targetKey, "signedR2Key matches");

      const dl = await fetch(signRes.json.signedPdfUrl);
      const signedBytes = Buffer.from(await dl.arrayBuffer());
      const sigCheck = verifySignedPdfBytes(signedBytes);
      assert(sigCheck.isPdf && sigCheck.hasByteRange && sigCheck.hasPkcs7Contents, "Valid PKCS#7 signed PDF");
    },
  },
  {
    id: "T3-03",
    tier: "Tier 3",
    feature: "F2+F5+F6",
    name: "Full pipeline: Presign PUT -> SW POST -> sign-pdf R2->R2 -> DTR Storage POST -> DTR Storage GET",
    fn: async (h: E2ETestHarness) => {
      await h.seedTestUser("usr-t3-03", "ACE MATA MALTO", "ace.t303@dict.gov.ph");
      const p12 = createTestP12Bundle("ACE MATA MALTO", "PnpkiT303!");
      await h.apiFetch("/api/dtr-generator", {
        method: "POST",
        body: JSON.stringify({
          id: "dtr-sig-t3-03",
          user_Id: "usr-t3-03",
          Name: "ACE MATA MALTO",
          p12: p12.p12DataUrl,
          p12_filename: "ace.p12",
          p12_password: p12.password,
        }),
      });

      const pdfBuf = await createTestPdfBuffer("T3-03 Full Pipeline");
      const pre = await h.apiFetch("/api/storage/presign-upload", {
        method: "POST",
        body: JSON.stringify({ filename: "pipeline.pdf", contentType: "application/pdf", folder: "signing-workspace" }),
      });
      await fetch(pre.json.uploadUrl, { method: "PUT", headers: { "Content-Type": "application/pdf" }, body: pdfBuf });

      await h.apiFetch("/api/signing-workspace", {
        method: "POST",
        body: JSON.stringify({ id: "t3-03-sw", fileName: "pipeline.pdf", pdfR2Key: pre.json.key }),
      });

      const signedKey = "dtr-pdfs/t3-03-final-signed.pdf";
      const signRes = await h.apiFetch("/api/dtr-generator/sign-pdf", {
        method: "POST",
        body: JSON.stringify({
          user_Id: "usr-t3-03",
          profileId: "dtr-sig-t3-03",
          sourceR2Key: pre.json.key,
          targetR2Key: signedKey,
          uploadToR2: true,
        }),
      });
      assertEqual(signRes.status, 200, "sign-pdf 200");

      const archive = await h.apiFetch("/api/dtr-storage", {
        method: "POST",
        body: JSON.stringify({
          id: "t3-03-dtr",
          employeeName: "ACE MATA MALTO",
          pdfFileName: "DTR_Signed_Pipeline.pdf",
          pdfR2Key: signedKey,
          hasP12: true,
        }),
      });
      assertEqual(archive.status, 200, "archive POST 200");

      const getDtr = await h.apiFetch("/api/dtr-storage/t3-03-dtr");
      assertEqual(getDtr.status, 200, "archive GET 200");
      const finalPdf = Buffer.from(await (await fetch(getDtr.json.record.pdfUrl)).arrayBuffer());
      assert(verifySignedPdfBytes(finalPdf).hasPkcs7Contents, "Archived PDF retrieved from DTR storage is signed");
    },
  },
  {
    id: "T3-04",
    tier: "Tier 3",
    feature: "F3+F5",
    name: "Legacy pdfDataUrl POST to dtr-storage offloads to R2, updates schema columns, and retrieves via pdfUrl",
    fn: async (h: E2ETestHarness) => {
      const dataUrl = await createTestPdfDataUrl("T3-04 Legacy Offload");
      const post = await h.apiFetch("/api/dtr-storage", {
        method: "POST",
        body: JSON.stringify({
          id: "t3-04-offload",
          employeeName: "OFFLOAD PAIR",
          pdfFileName: "offload-pair.pdf",
          pdfDataUrl: dataUrl,
        }),
      });
      assertEqual(post.status, 200, "POST offload 200");

      const dbRow = await h.db.execute("SELECT pdf_r2_key, pdf_data, storage_provider FROM dtr_storage WHERE id = 't3-04-offload'");
      assert(dbRow.rows[0].pdf_r2_key, "pdf_r2_key populated");
      assert(!dbRow.rows[0].pdf_data, "pdf_data cleared/omitted");
      assertEqual(dbRow.rows[0].storage_provider, "cloudflare-r2", "storage_provider set to cloudflare-r2");

      const getRes = await h.apiFetch("/api/dtr-storage/t3-04-offload");
      assertEqual(getRes.status, 200, "GET 200");
      assert(getRes.json.record.pdfUrl, "Presigned pdfUrl generated");
    },
  },
  {
    id: "T3-05",
    tier: "Tier 3",
    feature: "F5+F5",
    name: "Dual-persist deduplication & reference-safe deletion across signing-workspace and dtr-storage",
    fn: async (h: E2ETestHarness) => {
      const key = "signing-workspace/t3-05-dual.pdf";
      const buf = await createTestPdfBuffer("Dual Persist Dedupe");
      h.mockR2.seedObject(key, buf, "application/pdf");

      await h.apiFetch("/api/signing-workspace", {
        method: "POST",
        body: JSON.stringify({ id: "t3-05-sw", fileName: "dual.pdf", pdfR2Key: key }),
      });
      await h.apiFetch("/api/dtr-storage", {
        method: "POST",
        body: JSON.stringify({ id: "t3-05-dtr", employeeName: "DUAL USER", pdfFileName: "dual.pdf", pdfR2Key: key }),
      });

      await h.apiFetch("/api/dtr-storage/t3-05-dtr", { method: "DELETE" });
      assert(h.mockR2.hasObject(key), "R2 key stays alive while signing-workspace still references it");

      await h.apiFetch("/api/signing-workspace/t3-05-sw", { method: "DELETE" });
      assert(!h.mockR2.hasObject(key), "R2 key deleted after both references removed");
    },
  },
  {
    id: "T3-06",
    tier: "Tier 3",
    feature: "F1+F2+F5",
    name: "Runtime R2 outage (missing env) returns 503 on presign without crashing DB health or legacy reads",
    fn: async (h: E2ETestHarness) => {
      const legacyUrl = await createTestPdfDataUrl("Legacy survives 503");
      await h.db.execute({
        sql: `INSERT OR REPLACE INTO dtr_storage (id, employee_name, pdf_filename, pdf_data, storage_provider)
              VALUES ('t3-06-leg', 'SURVIVOR', 'surv.pdf', ?, 'turso')`,
        args: [legacyUrl],
      });

      await h.withEnv({ R2_SECRET_ACCESS_KEY: "" }, async () => {
        const pre = await h.apiFetch("/api/storage/presign-upload", {
          method: "POST",
          body: JSON.stringify({ filename: "x.pdf", contentType: "application/pdf" }),
        });
        assertEqual(pre.status, 503, "Presign returns 503 when secret missing");

        const health = await h.apiFetch("/api/health");
        assertEqual(health.status, 200, "Health remains 200");

        const leg = await h.apiFetch("/api/dtr-storage/t3-06-leg");
        assertEqual(leg.status, 200, "Legacy Turso record remains readable during R2 outage");
        assertEqual(leg.json.record.pdfDataUrl, legacyUrl, "Legacy pdfDataUrl intact");
      });
    },
  },
  {
    id: "T3-07",
    tier: "Tier 3",
    feature: "F4+F8",
    name: "Static asset sync script + VITE_R2_PUBLIC_URL resolver serve identical public/ bytes over HTTP",
    fn: async (h: E2ETestHarness) => {
      await h.runTsxScript("scripts/upload-assets-to-r2.ts");

      const mod = await h.loadFrontendModule("src/services/r2Client.ts", {
        VITE_R2_PUBLIC_URL: h.defaultEnv.VITE_R2_PUBLIC_URL,
      });
      const resolver =
        mod.resolveAssetUrl ||
        mod.getAssetUrl ||
        mod.resolveR2AssetUrl ||
        mod.getPublicAssetUrl;
      assert(typeof resolver === "function", "Asset resolver exported");

      const resolvedUrl = resolver("/dict-logo.png");
      const fetchRes = await fetch(resolvedUrl);
      assertEqual(fetchRes.status, 200, `Resolved static asset URL should fetch 200: ${resolvedUrl}`);
      const fetchedBytes = Buffer.from(await fetchRes.arrayBuffer());
      const diskBytes = fs.readFileSync(path.join(PROJECT_ROOT, "public/dict-logo.png"));
      assert(fetchedBytes.equals(diskBytes), "Fetched asset bytes from R2 match public/dict-logo.png");
    },
  },
  {
    id: "T3-08",
    tier: "Tier 3",
    feature: "F2+F6",
    name: "Keystore access boundary: p12/ key blocked via presign-download (403) yet usable server-side by sign-pdf",
    fn: async (h: E2ETestHarness) => {
      await h.seedTestUser("usr-t3-08", "ACE MATA MALTO", "ace.t308@dict.gov.ph");
      const p12 = createTestP12Bundle("ACE MATA MALTO", "SecretP12Pass!");
      await h.apiFetch("/api/dtr-generator", {
        method: "POST",
        body: JSON.stringify({
          id: "dtr-sig-t3-08",
          user_Id: "usr-t3-08",
          Name: "ACE MATA MALTO",
          p12: p12.p12DataUrl,
          p12_filename: "ace.p12",
          p12_password: p12.password,
        }),
      });
      const row = await h.db.execute("SELECT p12_r2_key FROM dtr_generator WHERE id = 'dtr-sig-t3-08'");
      const p12Key = String(row.rows[0].p12_r2_key);

      const dlBlocked = await h.apiFetch("/api/storage/presign-download", {
        method: "POST",
        body: JSON.stringify({ key: p12Key }),
      });
      assertEqual(dlBlocked.status, 403, "Client cannot presign-download private p12/ key");

      const srcKey = "signing-workspace/t3-08-doc.pdf";
      h.mockR2.seedObject(srcKey, await createTestPdfBuffer("T3-08 Sign"), "application/pdf");
      const signRes = await h.apiFetch("/api/dtr-generator/sign-pdf", {
        method: "POST",
        body: JSON.stringify({
          user_Id: "usr-t3-08",
          profileId: "dtr-sig-t3-08",
          sourceR2Key: srcKey,
          targetR2Key: "signing-workspace/t3-08-signed.pdf",
          uploadToR2: true,
        }),
      });
      assertEqual(signRes.status, 200, "Server-side sign-pdf still reads private p12/ key and signs");
    },
  },
  {
    id: "T3-09",
    tier: "Tier 3",
    feature: "F5+F7",
    name: "Batch R2 registration via POST /api/dtr-storage/batch + lean list + presigned retrieval",
    fn: async (h: E2ETestHarness) => {
      const records = [];
      for (let i = 0; i < 5; i++) {
        const key = `dtr-pdfs/batch-t3-09-${i}.pdf`;
        h.mockR2.seedObject(key, await createTestPdfBuffer(`Batch Item ${i}`), "application/pdf");
        records.push({
          id: `t3-09-b-${i}`,
          employeeName: `EMPLOYEE ${i}`,
          pdfFileName: `DTR_${i}.pdf`,
          pdfR2Key: key,
          storageProvider: "cloudflare-r2",
        });
      }

      const batchRes = await h.apiFetch("/api/dtr-storage/batch", {
        method: "POST",
        body: JSON.stringify({ records }),
      });
      assertEqual(batchRes.status, 200, "batch POST 200");
      assertEqual(batchRes.json.savedCount, 5, "5 batch records saved");

      const single = await h.apiFetch("/api/dtr-storage/t3-09-b-3");
      assertEqual(single.status, 200, "GET batch record 200");
      assert(single.json.record.pdfUrl, "Presigned pdfUrl generated for batch record");
    },
  },
  {
    id: "T3-10",
    tier: "Tier 3",
    feature: "F3+F6",
    name: "Hybrid signing: legacy SQLite p12 profile signs R2 sourceR2Key PDF and writes signed output to targetR2Key",
    fn: async (h: E2ETestHarness) => {
      await h.seedTestUser("usr-t3-10", "HYBRID SIGNER", "hyb.t310@dict.gov.ph");
      const p12 = createTestP12Bundle("HYBRID SIGNER", "HybridPass1!");
      await h.db.execute({
        sql: `INSERT OR REPLACE INTO dtr_generator (id, user_Id, Name, p12, p12_filename, p12_r2_key, storage_provider)
              VALUES ('dtr-sig-hyb-10', 'usr-t3-10', 'HYBRID SIGNER', ?, 'hyb.p12', NULL, 'turso')`,
        args: [p12.p12Base64],
      });

      const srcKey = "signing-workspace/t3-10-src.pdf";
      const dstKey = "signing-workspace/t3-10-dst.pdf";
      h.mockR2.seedObject(srcKey, await createTestPdfBuffer("Hybrid Sign"), "application/pdf");

      const signRes = await h.apiFetch("/api/dtr-generator/sign-pdf", {
        method: "POST",
        body: JSON.stringify({
          user_Id: "usr-t3-10",
          profileId: "dtr-sig-hyb-10",
          p12_password: p12.password,
          sourceR2Key: srcKey,
          targetR2Key: dstKey,
          uploadToR2: true,
        }),
      });
      assertEqual(signRes.status, 200, `Hybrid sign-pdf failed: ${signRes.text}`);
      assert(h.mockR2.hasObject(dstKey), "Signed output stored in targetR2Key");
    },
  },
];
