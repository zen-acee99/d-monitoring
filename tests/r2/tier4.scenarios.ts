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

export const tier4Tests: RegisteredTest[] = [
  {
    id: "T4-01",
    tier: "Tier 4",
    feature: "E2E-Workflow",
    name: "Scenario 1: Full AR/DTR upload, PNPKI signing, archive, retrieval, and PKCS#7 verification",
    fn: async (h: E2ETestHarness) => {
      h.clearTraffic();
      await h.seedTestUser("usr-s1", "ACE MATA MALTO", "ace.s1@dict.gov.ph");
      const p12 = createTestP12Bundle("ACE MATA MALTO", "Scenario1Pass!");

      // 1. Register user PNPKI keystore & signature in R2
      const genRes = await h.apiFetch("/api/dtr-generator", {
        method: "POST",
        body: JSON.stringify({
          id: "dtr-sig-usr-s1",
          user_Id: "usr-s1",
          Name: "ACE MATA MALTO",
          p12: p12.p12DataUrl,
          p12_filename: "ace_malto.p12",
          p12_filesize: p12.p12Buffer.length,
          p12_password: p12.password,
          image_digiSigned: createTestPngDataUrl(),
        }),
      });
      assert(genRes.status === 200 || genRes.status === 201, `Step 1: Register PNPKI keystore expected 200/201, got ${genRes.status}`);

      // 2. Upload 1.5 MB DTR PDF directly to R2 via presigned PUT
      const rawPdf = await createTestPdfBuffer("Scenario 1 Employee DTR (1.5MB)", 1500 * 1024);
      const presign = await h.apiFetch("/api/storage/presign-upload", {
        method: "POST",
        body: JSON.stringify({
          filename: "DTR_Ace_Malto_Oct_2026.pdf",
          contentType: "application/pdf",
          folder: "signing-workspace",
          sizeBytes: rawPdf.length,
        }),
      });
      assertEqual(presign.status, 200, "Step 2a: Presign upload");
      const putRes = await fetch(presign.json.uploadUrl, {
        method: "PUT",
        headers: presign.json.headers || { "Content-Type": "application/pdf" },
        body: rawPdf,
      });
      assertEqual(putRes.status, 200, "Step 2b: Direct PUT to R2");

      // 3. Register document in Signing Workspace
      const swRes = await h.apiFetch("/api/signing-workspace", {
        method: "POST",
        body: JSON.stringify({
          id: "sw-s1-doc",
          fileName: "DTR_Ace_Malto_Oct_2026.pdf",
          fileSize: `${Math.round(rawPdf.length / 1024)} KB`,
          pdfR2Key: presign.json.key,
          targetPersonnel: "ACE MATA MALTO",
          status: "pending",
        }),
      });
      assertEqual(swRes.status, 200, "Step 3: Register in Signing Workspace");

      // 4. Sign server-side R2 -> R2 without returning multi-MB base64
      const signedKey = "dtr-pdfs/DTR_Ace_Malto_Oct_2026_signed.pdf";
      const signRes = await h.apiFetch("/api/dtr-generator/sign-pdf", {
        method: "POST",
        body: JSON.stringify({
          user_Id: "usr-s1",
          profileId: "dtr-sig-usr-s1",
          sourceR2Key: presign.json.key,
          targetR2Key: signedKey,
          uploadToR2: true,
        }),
      });
      assertEqual(signRes.status, 200, "Step 4: Server-side R2->R2 sign-pdf");
      assert(!signRes.json.signedPdfBase64, "Must not return multi-MB signedPdfBase64 over Express");

      // 5. Archive signed record in dtr-storage & retrieve via presigned pdfUrl
      const archRes = await h.apiFetch("/api/dtr-storage", {
        method: "POST",
        body: JSON.stringify({
          id: "dtr-s1-final",
          userId: "usr-s1",
          employeeName: "ACE MATA MALTO",
          pdfFileName: "DTR_Ace_Malto_Oct_2026_signed.pdf",
          pdfR2Key: signedKey,
          hasP12: true,
          status: "Signed",
        }),
      });
      assertEqual(archRes.status, 200, "Step 5: Archive to DTR Storage");

      const getRes = await h.apiFetch("/api/dtr-storage/dtr-s1-final");
      assertEqual(getRes.status, 200, "Step 6a: Fetch DTR metadata");
      const dlRes = await fetch(getRes.json.record.pdfUrl);
      assertEqual(dlRes.status, 200, "Step 6b: Download signed PDF from R2");
      const signedPdf = Buffer.from(await dlRes.arrayBuffer());
      const sigCheck = verifySignedPdfBytes(signedPdf);
      assert(sigCheck.isPdf && sigCheck.hasByteRange && sigCheck.hasPkcs7Contents, "Signed PDF is cryptographically signed");

      // Verify zero multi-MB PDF bytes transited Express responses
      const maxExpressRes = Math.max(...h.traffic.map((t) => t.resBytes), 0);
      assert(maxExpressRes < 64 * 1024, `Express origin response exceeded 64KB (${maxExpressRes}B)`);
    },
  },
  {
    id: "T4-02",
    tier: "Tier 4",
    feature: "Origin-Bypass-Large-Batch",
    name: "Scenario 2: >4.5 MB PDF batch upload, registration, and ZIP-style retrieval without hitting Vercel 4.5 MB cap",
    fn: async (h: E2ETestHarness) => {
      h.clearTraffic();
      const VERCEL_CEILING = 4.5 * 1024 * 1024;
      const largePdf = await createTestPdfBuffer("5MB Large AR Document", 5 * 1024 * 1024);
      assert(largePdf.length > VERCEL_CEILING, "Fixture PDF must exceed 4.5 MB Vercel ceiling");

      const uploadedKeys: string[] = [];
      const batchDocs: any[] = [];
      for (let i = 0; i < 3; i++) {
        const pre = await h.apiFetch("/api/storage/presign-upload", {
          method: "POST",
          body: JSON.stringify({
            filename: `Large_AR_Batch_${i}.pdf`,
            contentType: "application/pdf",
            folder: "signing-workspace",
            sizeBytes: largePdf.length,
          }),
        });
        assertEqual(pre.status, 200, `Presign #${i}`);
        const put = await fetch(pre.json.uploadUrl, {
          method: "PUT",
          headers: { "Content-Type": "application/pdf" },
          body: largePdf,
        });
        assertEqual(put.status, 200, `Direct PUT #${i}`);
        uploadedKeys.push(pre.json.key);
        batchDocs.push({
          id: `large-sw-${i}`,
          fileName: `Large_AR_Batch_${i}.pdf`,
          fileSize: "5.0 MB",
          pdfR2Key: pre.json.key,
          targetPersonnel: "BATCH USER",
        });
      }

      const swBatch = await h.apiFetch("/api/signing-workspace/batch", {
        method: "POST",
        body: JSON.stringify({ documents: batchDocs }),
      });
      assertEqual(swBatch.status, 200, "Signing Workspace batch save");
      assertEqual(swBatch.json.count, 3, "3 large docs registered");

      // Simulate client bulk ZIP download fetching each directly from R2 presigned URL
      let totalDownloadedFromR2 = 0;
      for (let i = 0; i < 3; i++) {
        const meta = await h.apiFetch(`/api/signing-workspace/large-sw-${i}`);
        assertEqual(meta.status, 200, `GET large-sw-${i}`);
        assert(!meta.json.document.pdfDataUrl, "Must not inline 5MB base64 in JSON response");
        const pdfRes = await fetch(meta.json.document.pdfUrl);
        const buf = Buffer.from(await pdfRes.arrayBuffer());
        assert(buf.equals(largePdf), `Downloaded 5MB PDF #${i} matches byte-for-byte`);
        totalDownloadedFromR2 += buf.length;
      }

      assert(totalDownloadedFromR2 > 15 * 1024 * 1024, "Over 15 MB retrieved directly from R2");
      const maxReq = Math.max(...h.traffic.map((t) => t.reqBytes), 0);
      const maxRes = Math.max(...h.traffic.map((t) => t.resBytes), 0);
      assert(maxReq < 100 * 1024, `Express ingress stayed tiny (${maxReq}B << 4.5MB)`);
      assert(maxRes < 100 * 1024, `Express egress stayed tiny (${maxRes}B << 4.5MB)`);
    },
  },
  {
    id: "T4-03",
    tier: "Tier 4",
    feature: "Keystore-Security",
    name: "Scenario 3: PNPKI .p12 private keystore security lifecycle (never publicly exposed)",
    fn: async (h: E2ETestHarness) => {
      await h.seedTestUser("usr-s3", "SECURITY OFFICER", "sec.s3@dict.gov.ph");
      const p12 = createTestP12Bundle("SECURITY OFFICER", "UltraSecretKeyPass!");

      // 1. Presign upload for p12 returns publicUrl: null
      const p12Pre = await h.apiFetch("/api/storage/presign-upload", {
        method: "POST",
        body: JSON.stringify({ filename: "officer.p12", contentType: "application/x-pkcs12", folder: "p12" }),
      });
      assertEqual(p12Pre.status, 200, "presign p12 200");
      assertEqual(p12Pre.json.publicUrl, null, "p12 folder must never get publicUrl");

      // 2. Upload via dtr-generator
      await h.apiFetch("/api/dtr-generator", {
        method: "POST",
        body: JSON.stringify({
          id: "dtr-sig-s3",
          user_Id: "usr-s3",
          Name: "SECURITY OFFICER",
          p12: p12.p12DataUrl,
          p12_filename: "officer.p12",
          p12_password: p12.password,
          image_digiSigned: createTestPngDataUrl(),
        }),
      });

      const dbRow = await h.db.execute("SELECT p12_r2_key, signature_r2_key FROM dtr_generator WHERE id = 'dtr-sig-s3'");
      const p12Key = String(dbRow.rows[0].p12_r2_key);
      assert(p12Key.startsWith("p12/"), "p12 stored under private p12/ prefix");

      // 3. Listing & single GET never expose p12 bytes, password, or download URL
      const list = await h.apiFetch("/api/dtr-generator");
      assert(!list.text.includes(p12.p12Base64), "Raw p12 base64 never leaked in GET /");
      assert(!list.text.includes("UltraSecretKeyPass!"), "Raw p12 password never leaked");

      // 4. presign-download explicitly forbids p12/ keys with 403
      const dlAttempt = await h.apiFetch("/api/storage/presign-download", {
        method: "POST",
        body: JSON.stringify({ key: p12Key }),
      });
      assertEqual(dlAttempt.status, 403, "presign-download on p12/ blocked with 403");

      // 5. Delete profile purges R2 keystore & signature
      await h.apiFetch("/api/dtr-generator/dtr-sig-s3", { method: "DELETE" });
      assert(!h.mockR2.hasObject(p12Key), "p12 purged from R2 on profile delete");
    },
  },
  {
    id: "T4-04",
    tier: "Tier 4",
    feature: "Static-Asset-Offload",
    name: "Scenario 4: Static public/ assets offloaded to R2, resolved cleanly without ?v=Date.now() cache-busting",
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

      const assetsToVerify = [
        "/dict-logo.png",
        "/bagong-pilipinas-logo.png",
        "/fonts/Roboto-Regular.ttf",
        "/fonts/NotoSerif-Regular.ttf",
        "/signatures/rene-jane-r-buena-signature.png",
        "/AR_Ace_M._Malto_September_2026.pdf",
      ];

      for (const asset of assetsToVerify) {
        const url = resolver(asset);
        assert(!url.includes("?v="), `Cache-busting query string must be absent: ${url}`);
        const res = await fetch(url);
        assertEqual(res.status, 200, `Fetching offloaded asset ${url}`);
        const fetched = Buffer.from(await res.arrayBuffer());
        const disk = fs.readFileSync(path.join(PROJECT_ROOT, "public", asset.replace(/^\/+/, "")));
        assert(fetched.equals(disk), `Asset ${asset} bytes from R2 match disk`);
      }
    },
  },
  {
    id: "T4-05",
    tier: "Tier 4",
    feature: "Capacity-Offload",
    name: "Scenario 5: Database capacity stays near zero pdf_data bytes after offloading multiple PDFs to R2",
    fn: async (h: E2ETestHarness) => {
      await h.resetDomainTables();
      const dataUrl = await createTestPdfDataUrl("Capacity Test PDF", 200 * 1024);

      for (let i = 0; i < 4; i++) {
        const post = await h.apiFetch("/api/dtr-storage", {
          method: "POST",
          body: JSON.stringify({
            id: `cap-doc-${i}`,
            employeeName: `CAPACITY USER ${i}`,
            pdfFileName: `cap_${i}.pdf`,
            pdfDataUrl: dataUrl,
          }),
        });
        assertEqual(post.status, 200, `Save offload doc #${i}`);
      }

      const cap = await h.apiFetch("/api/dtr-storage/database-capacity");
      assertEqual(cap.status, 200, "database-capacity 200");
      assertEqual(cap.json.dtrStorageRecordCount, 4, "4 records counted");
      assertEqual(cap.json.dtrStoragePdfBytes, 0, "0 pdf_data bytes in SQLite when offloaded to R2");
      assert(h.mockR2.listKeys("").length >= 4, "4 PDF objects stored in R2");
    },
  },
  {
    id: "T4-06",
    tier: "Tier 4",
    feature: "Mixed-Legacy-R2",
    name: "Scenario 6: Mixed legacy Turso rows & R2 rows coexist, list, update status, and delete safely",
    fn: async (h: E2ETestHarness) => {
      await h.resetDomainTables();
      const legacyDataUrl = await createTestPdfDataUrl("Legacy Coexist");
      await h.db.execute({
        sql: `INSERT INTO dtr_storage (id, employee_name, pdf_filename, pdf_data, storage_provider, status)
              VALUES ('mix-legacy', 'LEGACY PERSON', 'legacy.pdf', ?, 'turso', 'Submitted')`,
        args: [legacyDataUrl],
      });

      const r2Key = "dtr-pdfs/mix-r2.pdf";
      const r2Buf = await createTestPdfBuffer("New R2 Coexist");
      h.mockR2.seedObject(r2Key, r2Buf, "application/pdf");
      await h.apiFetch("/api/dtr-storage", {
        method: "POST",
        body: JSON.stringify({
          id: "mix-r2",
          employeeName: "R2 PERSON",
          pdfFileName: "r2.pdf",
          pdfR2Key: r2Key,
          status: "Submitted",
        }),
      });

      // List returns both cleanly
      const list = await h.apiFetch("/api/dtr-storage");
      assertEqual(list.status, 200, "GET list 200");
      assertEqual(list.json.records.length, 2, "Both legacy and R2 records listed");

      // Patch status preserves R2 key
      const patch = await h.apiFetch("/api/dtr-storage/mix-r2", {
        method: "PATCH",
        body: JSON.stringify({ status: "Approved" }),
      });
      assertEqual(patch.status, 200, "PATCH status 200");
      assertEqual(patch.json.record.pdfR2Key, r2Key, "pdfR2Key preserved after PATCH");

      // Both retrievable via their respective paths
      const legGet = await h.apiFetch("/api/dtr-storage/mix-legacy");
      assertEqual(legGet.json.record.pdfDataUrl, legacyDataUrl, "Legacy returns pdfDataUrl");
      const r2Get = await h.apiFetch("/api/dtr-storage/mix-r2");
      const dl = Buffer.from(await (await fetch(r2Get.json.record.pdfUrl)).arrayBuffer());
      assert(dl.equals(r2Buf), "R2 record fetches exact bytes from pdfUrl");

      // Delete R2 record purges R2 object without touching legacy row
      await h.apiFetch("/api/dtr-storage/mix-r2", { method: "DELETE" });
      assert(!h.mockR2.hasObject(r2Key), "R2 object deleted");
      const legStillThere = await h.apiFetch("/api/dtr-storage/mix-legacy");
      assertEqual(legStillThere.status, 200, "Legacy row unaffected");
    },
  },
];
