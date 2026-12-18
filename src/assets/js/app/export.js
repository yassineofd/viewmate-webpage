// Writes ViewMate annotations into a copy of the PDF as real PDF annotations
// (so other viewers show them), each with its own appearance stream.
// Signatures are drawn into the page content so they cannot be dragged away.
//
// Annotations are stored in "view space": the page as displayed (rotation
// applied), in PDF points, origin top-left, y downwards — as in the mobile app.
import {
  PDFHexString, PDFName, StandardFonts, drawObject, popGraphicsState, pushGraphicsState,
} from '../../vendor/pdf-lib.esm.min.js';
import { loadForEditing } from './pdfops.js';
import { bounds, TEXT_LINE_HEIGHT, TEXT_PADDING, NOTE_SIZE, MARKER_W, MARKER_H } from './geometry.js';

/** Matrix [a b c d e f] that maps view space to PDF user space. */
export function viewToPdf(crop, rotation, userUnit = 1) {
  const { x, y, width: w, height: h } = crop;
  const k = 1 / userUnit;
  switch (((rotation % 360) + 360) % 360) {
    case 90: return [0, k, k, 0, x, y];
    case 180: return [-k, 0, 0, k, x + w, y];
    case 270: return [0, -k, -k, 0, x + w, y + h];
    default: return [k, 0, 0, -k, x, y + h];
  }
}

export function apply([a, b, c, d, e, f], x, y) {
  return [a * x + c * y + e, b * x + d * y + f];
}

function pdfRect(m, box) {
  const [x1, y1] = apply(m, box.x, box.y);
  const [x2, y2] = apply(m, box.x + box.w, box.y + box.h);
  return [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)];
}

export function rgbOf(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

const f = (n) => (Math.round(n * 1000) / 1000).toString();
const fs = (...n) => n.map(f).join(' ');

function visibleBox(page) {
  const media = page.getMediaBox();
  const crop = page.getCropBox();
  const x1 = Math.max(media.x, crop.x);
  const y1 = Math.max(media.y, crop.y);
  const x2 = Math.min(media.x + media.width, crop.x + crop.width);
  const y2 = Math.min(media.y + media.height, crop.y + crop.height);
  return x2 > x1 && y2 > y1 ? { x: x1, y: y1, width: x2 - x1, height: y2 - y1 } : media;
}

/** Breaks text into lines no wider than maxWidth, keeping explicit newlines. */
export function wrapText(text, maxWidth, measure) {
  const lines = [];
  for (const paragraph of String(text).split('\n')) {
    let line = '';
    for (const word of paragraph.split(/(?<=\s)/)) {
      if (line && measure((line + word).trimEnd()) > maxWidth) {
        lines.push(line.trimEnd());
        line = '';
      }
      line += word;
      while (line.length > 1 && measure(line.trimEnd()) > maxWidth) {
        let cut = line.length - 1;
        while (cut > 1 && measure(line.slice(0, cut)) > maxWidth) cut--;
        lines.push(line.slice(0, cut));
        line = line.slice(cut);
      }
    }
    lines.push(line.trimEnd());
  }
  return lines;
}

// Path of a note icon / map pin in view space.
function noteOps(a, [r, g, b]) {
  const { x, y } = a;
  const s = NOTE_SIZE;
  return [
    `${fs(r, g, b)} rg 0.2 0.2 0.2 RG 0.8 w`,
    `${fs(x, y, s, s)} re B`,
    `0.2 0.2 0.2 RG 1.2 w`,
    ...[0.3, 0.5, 0.7].map((t) => `${fs(x + 3, y + s * t)} m ${fs(x + s - 3, y + s * t)} l S`),
  ].join('\n');
}

function markerOps(a, [r, g, b]) {
  const { x, y } = a; // x,y is the tip of the pin
  const rad = MARKER_W / 2;
  const cy = y - MARKER_H + rad;
  const k = rad * 0.5523;
  return [
    `${fs(r, g, b)} rg 1 1 1 RG 1 w`,
    `${fs(x, y)} m`,
    `${fs(x - rad * 0.45, y - rad * 0.8, x - rad, cy + k, x - rad, cy)} c`,
    `${fs(x - rad, cy - k, x - k, cy - rad, x, cy - rad)} c`,
    `${fs(x + k, cy - rad, x + rad, cy - k, x + rad, cy)} c`,
    `${fs(x + rad, cy + k, x + rad * 0.45, y - rad * 0.8, x, y)} c h B`,
    `1 1 1 rg ${fs(x - rad * 0.3, cy - rad * 0.3, rad * 0.6, rad * 0.6)} re f`,
  ].join('\n');
}

/**
 * @param {Uint8Array} bytes
 * @param {object[]} annotations
 * @param {{rasterizeText?: (a) => Promise<Uint8Array>}} helpers  used for text
 *        the built-in PDF font cannot show (Arabic, CJK, emoji...)
 */
export async function exportAnnotations(bytes, annotations, helpers = {}) {
  const doc = await loadForEditing(bytes);
  const context = doc.context;
  const pages = doc.getPages();
  let helvetica = null;
  const images = new Map();

  async function embedPng(data) {
    if (!images.has(data)) images.set(data, await doc.embedPng(data));
    return images.get(data);
  }

  async function content(a) {
    const color = rgbOf(a.color || '#000000');
    const [r, g, b] = color;
    const resources = { ExtGState: { GS: { Type: 'ExtGState', ca: a.opacity ?? 1, CA: a.opacity ?? 1 } } };
    const ops = ['/GS gs'];
    if (a.kind === 'highlight') {
      resources.ExtGState.GS.BM = 'Multiply';
      ops.push(`${fs(r, g, b)} rg`, ...a.rects.map((q) => `${fs(q.x, q.y, q.w, q.h)} re f`));
    } else if (a.kind === 'underline' || a.kind === 'strikeout') {
      const at = a.kind === 'underline' ? 0.93 : 0.55;
      ops.push(`${fs(r, g, b)} RG`);
      for (const q of a.rects) {
        ops.push(`${f(Math.max(0.8, q.h * 0.07))} w ${fs(q.x, q.y + q.h * at)} m ${fs(q.x + q.w, q.y + q.h * at)} l S`);
      }
    } else if (a.kind === 'ink') {
      ops.push(`${fs(r, g, b)} RG ${f(a.width)} w 1 J 1 j`);
      for (const stroke of a.strokes) {
        const pts = stroke.length === 1 ? [stroke[0], stroke[0]] : stroke;
        ops.push(pts.map((p, i) => `${fs(p.x, p.y)} ${i ? 'l' : 'm'}`).join(' ') + ' S');
      }
    } else if (a.kind === 'note') {
      ops.push(noteOps(a, color));
    } else if (a.kind === 'marker') {
      ops.push(markerOps(a, color));
    } else if (a.kind === 'textBox') {
      helvetica ??= await doc.embedFont(StandardFonts.Helvetica);
      let lines = null;
      try {
        helvetica.encodeText(a.text.replace(/\n/g, ' '));
        lines = wrapText(a.text, a.w - 2 * TEXT_PADDING, (s) => helvetica.widthOfTextAtSize(s, a.fontSize));
      } catch {
        if (!helpers.rasterizeText) throw new Error('This text uses characters the PDF font cannot show.');
      }
      if (lines) {
        resources.Font = { F1: helvetica.ref };
        ops.push('BT', `/F1 ${f(a.fontSize)} Tf`, `${fs(r, g, b)} rg`);
        lines.forEach((line, i) => {
          const baseline = a.y + TEXT_PADDING + i * a.fontSize * TEXT_LINE_HEIGHT + a.fontSize * 0.95;
          ops.push(`1 0 0 -1 ${fs(a.x + TEXT_PADDING, baseline)} Tm ${helvetica.encodeText(line)} Tj`);
        });
        ops.push('ET');
      } else {
        const image = await embedPng(await helpers.rasterizeText(a));
        resources.XObject = { Im: image.ref };
        ops.push(`q ${fs(a.w, 0, 0, -a.h, a.x, a.y + a.h)} cm /Im Do Q`);
      }
    } else if (a.kind === 'signature') {
      const image = await embedPng(a.image);
      resources.XObject = { Im: image.ref };
      ops.push(`q ${fs(a.w, 0, 0, -a.h, a.x, a.y + a.h)} cm /Im Do Q`);
    } else {
      throw new Error(`Unknown annotation kind: ${a.kind}`);
    }
    return { ops: ops.join('\n'), resources };
  }

  for (const a of annotations) {
    const page = pages[a.page];
    if (!page) continue;
    const unit = page.node.lookup(PDFName.of('UserUnit'))?.asNumber?.() ?? 1;
    const m = viewToPdf(visibleBox(page), page.getRotation().angle, unit);
    const rect = pdfRect(m, bounds(a));
    const { ops, resources } = await content(a);
    const form = context.register(context.flateStream(`q\n${fs(...m)} cm\n${ops}\nQ`, {
      Type: 'XObject', Subtype: 'Form', FormType: 1, BBox: rect, Resources: resources,
    }));

    if (a.kind === 'signature') {
      const name = page.node.newXObject('VmSign', form);
      page.pushOperators(pushGraphicsState(), drawObject(name), popGraphicsState());
      continue;
    }

    const subtype = {
      highlight: 'Highlight', underline: 'Underline', strikeout: 'StrikeOut',
      ink: 'Ink', note: 'Text', marker: 'Text', textBox: 'FreeText',
    }[a.kind];
    const dict = context.obj({
      Type: 'Annot', Subtype: subtype, Rect: rect, F: 4, AP: { N: form }, P: page.ref,
      C: rgbOf(a.color || '#000000'), CA: a.opacity ?? 1,
    });
    dict.set(PDFName.of('T'), PDFHexString.fromText('ViewMate'));
    dict.set(PDFName.of('NM'), PDFHexString.fromText(String(a.id)));
    if (a.text) dict.set(PDFName.of('Contents'), PDFHexString.fromText(a.text));
    if (a.rects) {
      const quads = a.rects.flatMap((q) => [
        ...apply(m, q.x, q.y), ...apply(m, q.x + q.w, q.y),
        ...apply(m, q.x, q.y + q.h), ...apply(m, q.x + q.w, q.y + q.h),
      ]);
      dict.set(PDFName.of('QuadPoints'), context.obj(quads));
    }
    if (a.kind === 'ink') {
      dict.set(PDFName.of('InkList'), context.obj(a.strokes.map((s) => s.flatMap((p) => apply(m, p.x, p.y)))));
      dict.set(PDFName.of('BS'), context.obj({ W: a.width }));
    }
    if (a.kind === 'note' || a.kind === 'marker') dict.set(PDFName.of('Name'), PDFName.of('Comment'));
    if (a.kind === 'textBox') {
      const da = `/Helv ${f(a.fontSize)} Tf ${fs(...rgbOf(a.color))} rg`;
      dict.set(PDFName.of('DA'), PDFHexString.fromText(da));
    }
    page.node.addAnnot(context.register(dict));
  }
  return doc.save({ updateFieldAppearances: false });
}
