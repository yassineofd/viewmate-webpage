// Page operations (organize, merge, split). Pure functions over bytes, no DOM,
// so they run the same in the browser and in the unit tests.
//
// The rule is the mobile app's: when every page of the first PDF is kept
// (reorder, rotate, insert, merge) that PDF is edited as a whole, so its
// bookmarks, form fields and properties stay. Anything that drops or repeats
// pages builds a new PDF instead. The original file is never touched.
import {
  PDFBool, PDFCheckBox, PDFDocument, PDFDropdown, PDFName, PDFNumber, PDFOptionList, PDFRadioGroup, PDFTextField, degrees,
} from '../../vendor/pdf-lib.esm.min.js';

export class EncryptedPdfError extends Error {
  constructor() {
    super('This PDF is encrypted, so ViewMate on the web cannot write a new copy of it.');
    this.name = 'EncryptedPdfError';
  }
}

export async function loadForEditing(bytes) {
  try {
    return await PDFDocument.load(bytes, { updateMetadata: false });
  } catch (error) {
    if (/encrypted/i.test(String(error?.message))) throw new EncryptedPdfError();
    throw error;
  }
}

const INHERITED = ['Resources', 'MediaBox', 'CropBox', 'Rotate'];

// Copies attributes a page inherits from its parent nodes onto the page itself,
// so it can be moved in the page tree without losing them.
function materialize(page) {
  for (const key of INHERITED) {
    const name = PDFName.of(key);
    if (page.node.get(name)) continue;
    let node = page.node.Parent();
    while (node) {
      const value = node.get(name);
      if (value) {
        page.node.set(name, value);
        break;
      }
      node = node.Parent();
    }
  }
}

function turn(page, extra) {
  if (!extra) return;
  const angle = (((page.getRotation().angle + extra) % 360) + 360) % 360;
  page.setRotation(degrees(angle));
}

// True when the plan uses every page of source 0 exactly once.
export function keepsWholeBase(plan, basePageCount) {
  const seen = new Set();
  for (const item of plan) {
    if (item.src !== 0) continue;
    if (seen.has(item.page)) return false;
    seen.add(item.page);
  }
  return seen.size === basePageCount;
}

/**
 * @param {Uint8Array[]} sources  PDF files
 * @param {{src:number,page:number,rotate?:number}[]} plan  one entry per output page
 */
export async function buildPdf(sources, plan) {
  if (plan.length === 0) throw new Error('A PDF needs at least one page.');
  const docs = [];
  for (const bytes of sources) docs.push(bytes ? await loadForEditing(bytes) : null);

  const whole = docs[0] && keepsWholeBase(plan, docs[0].getPageCount());
  const out = whole ? docs[0] : await PDFDocument.create();

  // Copy foreign pages in one batch per source so shared resources stay shared.
  const copies = new Map();
  for (let s = whole ? 1 : 0; s < docs.length; s++) {
    const indices = plan.filter((p) => p.src === s).map((p) => p.page);
    if (indices.length) copies.set(s, await out.copyPages(docs[s], indices));
  }
  const nextCopy = new Map();
  const basePages = whole ? out.getPages() : [];
  const ordered = plan.map((item) => {
    let page;
    if (whole && item.src === 0) {
      page = basePages[item.page];
      materialize(page);
    } else {
      const at = nextCopy.get(item.src) ?? 0;
      nextCopy.set(item.src, at + 1);
      page = copies.get(item.src)[at];
    }
    turn(page, item.rotate);
    return page;
  });

  if (whole) {
    const rootRef = out.catalog.get(PDFName.of('Pages'));
    const root = out.catalog.Pages();
    root.set(PDFName.of('Kids'), out.context.obj(ordered.map((p) => p.ref)));
    root.set(PDFName.of('Count'), PDFNumber.of(ordered.length));
    for (const page of ordered) page.node.set(PDFName.of('Parent'), rootRef);
  } else {
    for (const page of ordered) out.addPage(page);
    const title = docs[0]?.getTitle();
    if (title) out.setTitle(title);
  }
  return out.save({ updateFieldAppearances: false });
}

export async function mergePdfs(sources) {
  const plan = [];
  for (let src = 0; src < sources.length; src++) {
    const count = (await loadForEditing(sources[src])).getPageCount();
    for (let page = 0; page < count; page++) plan.push({ src, page });
  }
  return buildPdf(sources, plan);
}

/** Splits into one PDF per group of 0-based page indices. */
export async function splitPdf(bytes, groups, onProgress) {
  const source = await loadForEditing(bytes);
  const results = [];
  for (const [i, group] of groups.entries()) {
    const out = await PDFDocument.create();
    for (const page of await out.copyPages(source, group)) out.addPage(page);
    results.push(await out.save());
    onProgress?.(i + 1, groups.length);
  }
  return results;
}

/**
 * "1-3, 5, 8-" -> [[0,1,2],[4],[7..count-1]]. Each comma-separated part is one
 * output file.
 */
export function parseRanges(text, count) {
  const parts = String(text).split(/[,;]/).map((s) => s.trim()).filter(Boolean);
  if (!parts.length) return { groups: [], error: 'Enter page ranges, for example 1-3, 4-6.' };
  const groups = [];
  for (const part of parts) {
    const match = part.match(/^(\d*)\s*(?:(-|–)\s*(\d*))?$/);
    if (!match || (!match[1] && !match[3])) return { groups: [], error: `"${part}" is not a page or a range.` };
    const from = match[1] ? Number(match[1]) : 1;
    const to = match[2] ? (match[3] ? Number(match[3]) : count) : from;
    if (from < 1 || to > count) return { groups: [], error: `"${part}" is outside pages 1–${count}.` };
    if (from > to) return { groups: [], error: `"${part}" runs backwards.` };
    groups.push(Array.from({ length: to - from + 1 }, (_, i) => from - 1 + i));
  }
  return { groups, error: null };
}

export function everyPage(count) {
  return Array.from({ length: count }, (_, i) => [i]);
}

/** Splits `count` pages into `parts` groups whose sizes differ by at most one. */
export function equalParts(count, parts) {
  const n = Math.max(1, Math.min(Math.floor(parts) || 1, count));
  const size = Math.floor(count / n);
  let extra = count % n;
  const groups = [];
  let start = 0;
  for (let i = 0; i < n; i++) {
    const length = size + (extra-- > 0 ? 1 : 0);
    groups.push(Array.from({ length }, (_, j) => start + j));
    start += length;
  }
  return groups;
}

/**
 * Writes form values with pdf-lib (the fallback when PDF.js cannot).
 * @param {{name:string, value:any, option?:string}[]} values
 */
export async function fillForm(bytes, values) {
  const doc = await loadForEditing(bytes);
  const form = doc.getForm(); // also drops the XFA copy of a hybrid form
  let needsViewer = false;
  for (const { name, value, option } of values) {
    const field = form.getFieldMaybe(name);
    if (field instanceof PDFTextField) field.setText(String(value));
    else if (field instanceof PDFCheckBox) value && value !== 'Off' ? field.check() : field.uncheck();
    else if (field instanceof PDFRadioGroup) {
      const options = field.getOptions();
      if (value === true && options.includes(option)) field.select(option);
    } else if (field instanceof PDFDropdown || field instanceof PDFOptionList) field.select([value].flat().map(String));
    else continue;
    try {
      field.defaultUpdateAppearances(await doc.embedFont('Helvetica'));
    } catch {
      needsViewer = true; // characters Helvetica lacks: let the viewer draw them
    }
  }
  if (needsViewer) form.acroForm.dict.set(PDFName.of('NeedAppearances'), PDFBool.True);
  return doc.save({ updateFieldAppearances: false });
}
