import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, PDFName } from 'pdf-lib';
import { textPdf } from './fixtures.mjs';
import { buildPdf, mergePdfs, splitPdf, parseRanges, equalParts, fillForm } from '../public/assets/js/app/pdfops.js';
import { exportAnnotations, viewToPdf, apply, wrapText } from '../public/assets/js/app/export.js';
import { mergeLineRects, hit, shift } from '../public/assets/js/app/geometry.js';
import { findMatches, sentences, pageText } from '../public/assets/js/app/textindex.js';
import { crc32, zipParts } from '../public/assets/js/app/zip.js';

// Each fixture page gets its own width, so order can be checked after saving.
async function marked(pages, base = 400, options) {
  const doc = await PDFDocument.load(await textPdf(pages, options));
  doc.getPages().forEach((p, i) => p.setWidth(base + i));
  return doc.save();
}
const widths = async (bytes) => (await PDFDocument.load(bytes)).getPages().map((p) => Math.round(p.getWidth()));
const has = async (bytes, key) => Boolean((await PDFDocument.load(bytes)).catalog.get(PDFName.of(key)));

test('reorder and rotate keep the whole document, including its outline', async () => {
  const source = await marked(3);
  const out = await buildPdf([source], [{ src: 0, page: 2 }, { src: 0, page: 0, rotate: 90 }, { src: 0, page: 1 }]);
  assert.deepEqual(await widths(out), [402, 400, 401]);
  assert.equal((await PDFDocument.load(out)).getPage(1).getRotation().angle, 90);
  assert.ok(await has(out, 'Outlines'));
});

test('dropping pages builds a new PDF without the outline', async () => {
  const out = await buildPdf([await marked(4)], [{ src: 0, page: 3 }, { src: 0, page: 1 }]);
  assert.deepEqual(await widths(out), [403, 401]);
  assert.equal(await has(out, 'Outlines'), false);
});

test('inserting pages from another PDF, and merging', async () => {
  const a = await marked(2);
  const b = await marked(2, 500);
  const inserted = await buildPdf([a, b], [{ src: 0, page: 0 }, { src: 1, page: 1 }, { src: 0, page: 1 }]);
  assert.deepEqual(await widths(inserted), [400, 501, 401]);
  assert.ok(await has(inserted, 'Outlines'));
  assert.deepEqual(await widths(await mergePdfs([a, b])), [400, 401, 500, 501]);
});

test('merging keeps form fields of the first PDF', async () => {
  const out = await mergePdfs([await textPdf(2, { form: true }), await textPdf(1)]);
  const doc = await PDFDocument.load(out);
  assert.equal(doc.getPageCount(), 3);
  assert.deepEqual(doc.getForm().getFields().map((f) => f.getName()).sort(), ['agree', 'name']);
});

test('fallback form filling, including text Helvetica cannot draw', async () => {
  const out = await fillForm(await textPdf(1, { form: true }), [{ name: 'name', value: 'أمينة' }, { name: 'agree', value: true }]);
  const form = (await PDFDocument.load(out)).getForm();
  assert.equal(form.getTextField('name').getText(), 'أمينة');
  assert.ok(form.getCheckBox('agree').isChecked());
});

test('split writes one PDF per group', async () => {
  const parts = await splitPdf(await marked(5), [[0, 1], [4]]);
  assert.deepEqual(await Promise.all(parts.map(widths)), [[400, 401], [404]]);
});

test('page ranges', () => {
  assert.deepEqual(parseRanges('1-2, 4, 5-', 6).groups, [[0, 1], [3], [4, 5]]);
  assert.deepEqual(parseRanges('-2', 3).groups, [[0, 1]]);
  for (const bad of ['', '0', '7', '3-1', 'abc', '-', '1--2']) assert.ok(parseRanges(bad, 6).error, bad);
  assert.deepEqual(equalParts(7, 3).map((g) => g.length), [3, 2, 2]);
  assert.equal(equalParts(2, 9).length, 2);
});

test('view space maps onto the page for every rotation', () => {
  const crop = { x: 10, y: 20, width: 400, height: 600 };
  // The displayed top-left corner is a different PDF corner per rotation.
  assert.deepEqual(apply(viewToPdf(crop, 0), 0, 0), [10, 620]);
  assert.deepEqual(apply(viewToPdf(crop, 90), 0, 0), [10, 20]);
  assert.deepEqual(apply(viewToPdf(crop, 180), 0, 0), [410, 20]);
  assert.deepEqual(apply(viewToPdf(crop, 270), 0, 0), [410, 620]);
});

test('exports every annotation kind as a real annotation', async () => {
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
  const base = { page: 0, color: '#ff0000', opacity: 1 };
  const items = [
    { ...base, id: 1, kind: 'highlight', rects: [{ x: 40, y: 40, w: 100, h: 14 }] },
    { ...base, id: 2, kind: 'underline', rects: [{ x: 40, y: 60, w: 100, h: 14 }] },
    { ...base, id: 3, kind: 'strikeout', rects: [{ x: 40, y: 80, w: 100, h: 14 }] },
    { ...base, id: 4, kind: 'ink', width: 2, strokes: [[{ x: 10, y: 10 }, { x: 30, y: 40 }]] },
    { ...base, id: 5, kind: 'note', x: 200, y: 200, text: 'héllo' },
    { ...base, id: 6, kind: 'marker', x: 250, y: 250, text: '' },
    { ...base, id: 7, kind: 'textBox', x: 40, y: 300, w: 150, h: 40, fontSize: 12, text: 'Typed text' },
    { ...base, id: 8, kind: 'signature', x: 40, y: 400, w: 120, h: 40, image: png },
  ];
  const out = await exportAnnotations(await textPdf(2), items);
  const doc = await PDFDocument.load(out);
  const annots = doc.getPage(0).node.Annots();
  const subtypes = Array.from({ length: annots.size() }, (_, i) => annots.lookup(i).get(PDFName.of('Subtype')).decodeText());
  // The signature is page content, not an annotation.
  assert.deepEqual(subtypes, ['Highlight', 'Underline', 'StrikeOut', 'Ink', 'Text', 'Text', 'FreeText']);
});

test('text the built-in font cannot show goes through the rasterizer', async () => {
  const item = { id: 1, page: 0, kind: 'textBox', x: 10, y: 10, w: 100, h: 20, fontSize: 12, color: '#000000', text: 'مرحبا' };
  await assert.rejects(exportAnnotations(await textPdf(1), [item]));
  let used = 0;
  const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
  await exportAnnotations(await textPdf(1), [item], { rasterizeText: async () => { used++; return new Uint8Array(pixel); } });
  assert.equal(used, 1);
});

test('wrapping, line merging and hit testing', () => {
  assert.deepEqual(wrapText('aaa bbb ccc\nd', 7, (s) => s.length), ['aaa bbb', 'ccc', 'd']);
  assert.deepEqual(wrapText('abcdefgh', 3, (s) => s.length), ['abc', 'def', 'gh']);
  const merged = mergeLineRects([{ x: 0, y: 0, w: 10, h: 10 }, { x: 11, y: 0, w: 10, h: 10 }, { x: 0, y: 20, w: 5, h: 10 }]);
  assert.deepEqual(merged, [{ x: 0, y: 0, w: 21, h: 10 }, { x: 0, y: 20, w: 5, h: 10 }]);
  const ink = { kind: 'ink', width: 2, strokes: [[{ x: 0, y: 0 }, { x: 100, y: 0 }]] };
  assert.ok(hit(ink, { x: 50, y: 3 }));
  assert.ok(!hit(ink, { x: 50, y: 20 }));
  assert.ok(hit(shift(ink, 0, 20), { x: 50, y: 20 }));
});

test('search ignores case and accents; sentences keep their offsets', () => {
  const text = 'Le Résumé. A resume follows!';
  assert.deepEqual(findMatches(text, 'resume').map((m) => text.slice(m.start, m.end)), ['Résumé', 'resume']);
  assert.deepEqual(findMatches('two\nlines', 'two lines'), [{ start: 0, end: 9 }]);
  assert.deepEqual(findMatches(text, '   '), []);
  const found = sentences(text);
  assert.equal(found.length, 2);
  for (const s of found) assert.equal(text.slice(s.start, s.end), s.text);
  assert.deepEqual(pageText([{ str: 'a', hasEOL: true }, { type: 'x' }, { str: 'b' }]), { text: 'a\nb', starts: [0, 2] });
});

test('zip archive records names, sizes and checksums', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
  const bytes = Buffer.concat(zipParts([{ name: 'é.pdf', data: new Uint8Array([1, 2, 3]) }]));
  assert.equal(bytes.readUInt32LE(0), 0x04034b50);
  assert.equal(bytes.readUInt32LE(bytes.length - 22), 0x06054b50);
  assert.equal(bytes.readUInt16LE(bytes.length - 22 + 10), 1);
});
