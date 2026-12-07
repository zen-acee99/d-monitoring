import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import forge from "node-forge";

// Minimal valid 2x2 transparent PNG
const MINIMAL_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEklEQVR42mNk+M9QzwAEjDAGACcBA/+81N5QAAAAAElFTkSuQmCC";

export function createTestPngBuffer(): Buffer {
  return Buffer.from(MINIMAL_PNG_BASE64, "base64");
}

export function createTestPngDataUrl(): string {
  return `data:image/png;base64,${MINIMAL_PNG_BASE64}`;
}

/**
 * Creates a real, valid PDF buffer using pdf-lib.
 * Optionally pads with PDF comment blocks to exceed a specific byte threshold (e.g. >4.5 MB)
 * while remaining 100% parseable by pdf-lib and @signpdf.
 */
export async function createTestPdfBuffer(
  label = "DICT Region V DTR/AR Test Document",
  targetMinBytes = 0
): Promise<Buffer> {
  const pdfDoc = await PDFDocument.create();
  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const page = pdfDoc.addPage([612, 792]);
  page.drawText(label, {
    x: 50,
    y: 720,
    size: 14,
    font,
    color: rgb(0.1, 0.1, 0.2),
  });
  page.drawText("Civil Service Form No. 48 / Accomplishment Report (E2E Fixture)", {
    x: 50,
    y: 695,
    size: 10,
    font,
    color: rgb(0.2, 0.2, 0.2),
  });

  if (targetMinBytes > 0) {
    // Add extra vector text blocks or hidden annotation stream bytes via subject/keywords
    const currentBytes = await pdfDoc.save();
    const deficit = Math.max(0, targetMinBytes - currentBytes.length);
    if (deficit > 0) {
      // Embed deterministic padding inside PDF metadata subject so PDF structure stays valid
      const chunk = "DICT-R5-R2-PAYLOAD-".repeat(Math.ceil(deficit / 18)).slice(0, deficit + 256);
      pdfDoc.setSubject(chunk);
    }
  }

  const saved = await pdfDoc.save({ useObjectStreams: false });
  return Buffer.from(saved);
}

export async function createTestPdfDataUrl(
  label = "DICT Region V DTR/AR Test Document",
  targetMinBytes = 0
): Promise<string> {
  const buf = await createTestPdfBuffer(label, targetMinBytes);
  return `data:application/pdf;base64,${buf.toString("base64")}`;
}

export interface GeneratedP12Fixture {
  commonName: string;
  password: string;
  p12Buffer: Buffer;
  p12Base64: string;
  p12DataUrl: string;
}

const p12Cache = new Map<string, GeneratedP12Fixture>();

/**
 * Generates a real, cryptographically valid PKCS#12 (.p12) keystore using node-forge
 * for E2E PNPKI signing verification. Cached per (commonName, password) for speed.
 */
export function createTestP12Bundle(
  commonName = "ACE MATA MALTO",
  password = "TestPnpkiPassword123!"
): GeneratedP12Fixture {
  const cacheKey = `${commonName}::${password}`;
  const cached = p12Cache.get(cacheKey);
  if (cached) return cached;

  const keys = forge.pki.rsa.generateKeyPair(2048);
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = "01" + forge.util.bytesToHex(forge.random.getBytesSync(8));
  cert.validity.notBefore = new Date(Date.now() - 24 * 60 * 60 * 1000);
  cert.validity.notAfter = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000);

  const attrs = [
    { name: "commonName", value: commonName },
    { name: "organizationName", value: "DICT Region V (Test PNPKI)" },
    { name: "countryName", value: "PH" },
  ];
  cert.setSubject(attrs);
  cert.setIssuer(attrs);
  cert.setExtensions([
    { name: "basicConstraints", cA: false },
    { name: "keyUsage", digitalSignature: true, nonRepudiation: true },
  ]);
  cert.sign(keys.privateKey, forge.md.sha256.create());

  const p12Asn1 = forge.pkcs12.toPkcs12Asn1(keys.privateKey, [cert], password, {
    algorithm: "3des",
    friendlyName: commonName,
  });
  const p12Der = forge.asn1.toDer(p12Asn1).getBytes();
  const p12Buffer = Buffer.from(p12Der, "binary");
  const p12Base64 = p12Buffer.toString("base64");

  const fixture: GeneratedP12Fixture = {
    commonName,
    password,
    p12Buffer,
    p12Base64,
    p12DataUrl: `data:application/x-pkcs12;base64,${p12Base64}`,
  };
  p12Cache.set(cacheKey, fixture);
  return fixture;
}

export function verifySignedPdfBytes(pdfBuffer: Buffer): {
  isPdf: boolean;
  hasByteRange: boolean;
  hasPkcs7Contents: boolean;
} {
  const header = pdfBuffer.subarray(0, 8).toString("latin1");
  const text = pdfBuffer.toString("latin1");
  return {
    isPdf: header.startsWith("%PDF-"),
    hasByteRange: text.includes("/ByteRange"),
    hasPkcs7Contents: text.includes("/Contents") && (text.includes("adbe.pkcs7.detached") || text.includes("/Type /Sig")),
  };
}
