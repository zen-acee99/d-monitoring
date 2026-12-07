import { PDFDocument } from 'pdf-lib';
import fs from 'fs';
import path from 'path';
import { signPdfBuffer } from '../server/services/pnpkiSigningService';
import { detectSignatureCoordinatesForReneJane } from '../src/utils/reneJaneAutoSign';

async function signObSlip() {
  const pdfPath = path.join(process.cwd(), 'scratch', 'signed_ob_slip.pdf');
  const p12Path = path.join(process.cwd(), 'scratch', 'rene_jane.p12');
  
  if (!fs.existsSync(pdfPath) || !fs.existsSync(p12Path)) {
    console.error("Missing PDF or P12 file");
    return;
  }
  
  const pdfBytes = fs.readFileSync(pdfPath);
  const pdfDoc = await PDFDocument.load(pdfBytes);
  
  // Detect coordinates
  const detection = detectSignatureCoordinatesForReneJane(pdfDoc, "OB_Slip.pdf");
  const arrivalBox = detection.sigRects[2]; // Box 3 is Arrival Officer
  
  console.log("Arrival box coordinates:", arrivalBox);
  
  // Load P12 file
  const p12Base64 = fs.readFileSync(p12Path).toString('base64');
  
  // Sign
  // Note: Password is required. Please provide it in the PNPKI_PASSWORD environment variable.
  const password = "1234567890Aa!";
  
  try {
    const result = await signPdfBuffer(
      Buffer.from(pdfBytes),
      p12Base64,
      password,
      {
        sigRects: [arrivalBox],
        reason: "Official Business (OB) Slip - Arrival Officer Certification",
        signerName: "Buena Rene Jane Rosendo",
      }
    );
    
    fs.writeFileSync(path.join(process.cwd(), 'scratch', 'signed_ob_slip_final.pdf'), result.signedBuffer);
    console.log("Successfully signed OB Slip");
  } catch (e) {
    console.error("Signing failed:", e);
  }
}

signObSlip().catch(console.error);
