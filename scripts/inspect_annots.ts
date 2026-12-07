import { PDFDocument, PDFArray, PDFName, PDFDict } from "pdf-lib";
import { readFileSync } from "fs";

async function inspect() {
    const pdfPath = "C:/Users/Ace/.gemini/antigravity/brain/1b01b64c-6b31-4d10-a765-fcb7ef57f509/scratch/signed_test.pdf";
    const pdfBytes = readFileSync(pdfPath);
    const pdfDoc = await PDFDocument.load(pdfBytes);
    const pages = pdfDoc.getPages();
    const page = pages[0];
    
    const annots = page.node.lookupMaybe(PDFName.of("Annots"), PDFArray);
    if (annots) {
        console.log("Number of annotations:", annots.size());
        for (let i = 0; i < annots.size(); i++) {
            const annot = annots.get(i);
            const dict = pdfDoc.context.lookup(annot);
            if (dict && "lookupMaybe" in (dict as any)) {
                const rect = (dict as any).lookupMaybe(PDFName.of("Rect"), PDFArray);
                console.log(`Annotation ${i} Rect:`, rect?.toString());
            }
        }
    } else {
        console.log("No annotations found.");
    }
}

inspect();
