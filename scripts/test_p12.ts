import forge from 'node-forge';
import fs from 'fs';
import path from 'path';

const p12Path = path.join(process.cwd(), 'scratch', 'rene_jane.p12');
const p12Der = fs.readFileSync(p12Path);
const p12Asn1 = forge.asn1.fromDer(p12Der.toString('binary'));

try {
  const p12 = forge.pkcs12.pkcs12FromAsn1(p12Asn1, false, "");
  console.log("Successfully opened P12 with empty password");
} catch (e) {
  console.log("Failed to open P12 with empty password:", e);
}
