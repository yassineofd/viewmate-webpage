// Sample PDFs generated on the fly, so the repo carries no binary fixtures.
import { PDFDocument, StandardFonts, PDFName, PDFString, degrees, rgb } from 'pdf-lib';

export async function textPdf(pages = 6, { label = 'Page', outline = true, form = false, rotate } = {}) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let n = 1; n <= pages; n++) {
    const page = doc.addPage([420, 560]);
    page.drawText(`${label} ${n}`, { x: 40, y: 500, size: 24, font });
    page.drawText('The quick brown fox jumps over the lazy dog.', { x: 40, y: 460, size: 14, font });
    page.drawText(`Résumé of chapter ${n}: ViewMate keeps files on the device.`, { x: 40, y: 436, size: 11, font });
    page.drawRectangle({ x: 40, y: 80, width: 340, height: 1, color: rgb(0.6, 0.6, 0.6) });
    if (rotate?.[n]) page.setRotation(degrees(rotate[n]));
  }
  if (form) {
    const fields = doc.getForm();
    const page = doc.getPage(0);
    fields.createTextField('name').addToPage(page, { x: 40, y: 360, width: 220, height: 24 });
    fields.createCheckBox('agree').addToPage(page, { x: 40, y: 320, width: 18, height: 18 });
  }
  if (outline) {
    const context = doc.context;
    const root = context.nextRef();
    const items = doc.getPages().slice(0, 3).map(() => context.nextRef());
    items.forEach((ref, i) => {
      context.assign(ref, context.obj({
        Title: PDFString.of(`Chapter ${i + 1}`), Parent: root, Dest: [doc.getPage(i).ref, 'Fit'],
        ...(i > 0 ? { Prev: items[i - 1] } : {}), ...(i < items.length - 1 ? { Next: items[i + 1] } : {}),
      }));
    });
    context.assign(root, context.obj({ Type: 'Outlines', First: items[0], Last: items.at(-1), Count: items.length }));
    doc.catalog.set(PDFName.of('Outlines'), root);
  }
  return doc.save();
}
