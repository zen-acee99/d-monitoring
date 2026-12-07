import { PDFDocument } from "pdf-lib";
import { readFileSync, writeFileSync } from "fs";
import { autoSignPdfWithReneJane } from "../src/utils/reneJaneAutoSign";

async function run() {
    const pdfPath = "C:/Users/Ace/.gemini/antigravity/brain/1b01b64c-6b31-4d10-a765-fcb7ef57f509/.user_uploaded/media_1794987647619_f2f92144.pdf";
    const pdfBytes = readFileSync(pdfPath);
    
    // Test signing
    const result = await autoSignPdfWithReneJane(pdfBytes, "Official_Business_(OB)_Malto_(1)_(1)_(1).pdf");
    console.log("Signing Result:", result.success, result.detectedReason);

    if (result.success && result.signedPdfBytes) {
        writeFileSync("C:/Users/Ace/.gemini/antigravity/brain/1b01b64c-6b31-4d10-a765-fcb7ef57f509/scratch/signed_test.pdf", result.signedPdfBytes);
        console.log("Signed PDF saved to scratch/signed_test.pdf");
    }
}

run();
