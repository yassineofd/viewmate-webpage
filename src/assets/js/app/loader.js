// Opens PDFs with PDF.js, including password-protected ones.
import * as pdfjs from '../../vendor/pdfjs/pdf.min.mjs';
import { promptDialog, h } from './ui.js';

export { pdfjs };

const VENDOR = new URL('../../vendor/pdfjs/', import.meta.url).href;
pdfjs.GlobalWorkerOptions.workerSrc = `${VENDOR}pdf.worker.min.mjs`;

export class OpenCancelled extends Error {}

/** @returns {Promise<{pdf: any, password: string}>} */
export async function openPdf(bytes, name) {
  let password = '';
  let cancelled = false;
  const task = pdfjs.getDocument({
    data: bytes.slice(), // the worker takes ownership of what it is given
    cMapUrl: `${VENDOR}cmaps/`,
    standardFontDataUrl: `${VENDOR}standard_fonts/`,
    wasmUrl: `${VENDOR}wasm/`,
    iccUrl: `${VENDOR}iccs/`,
    enableXfa: false,
  });
  task.onPassword = async (update, reason) => {
    const value = await promptDialog('Password required', {
      label: reason === pdfjs.PasswordResponses.INCORRECT_PASSWORD ? 'Wrong password, try again' : `Password for ${name}`,
      type: 'password',
      confirmLabel: 'Open',
      note: 'The password is used on this device only and is never stored.',
    });
    if (value === undefined) {
      cancelled = true;
      task.destroy();
    } else {
      password = value;
      update(value);
    }
  };
  try {
    return { pdf: await task.promise, password };
  } catch (error) {
    if (cancelled) throw new OpenCancelled();
    throw error;
  }
}

/** Same identity rule as the app: size plus start, middle and end samples. */
export async function fingerprint(bytes) {
  const size = 65536;
  const middle = Math.max(0, Math.floor(bytes.length / 2) - size / 2);
  const parts = [bytes.subarray(0, size), bytes.subarray(middle, middle + size), bytes.subarray(Math.max(0, bytes.length - size))];
  const sample = new Uint8Array(parts.reduce((n, p) => n + p.length, 8));
  new DataView(sample.buffer).setFloat64(0, bytes.length);
  let at = 8;
  for (const part of parts) {
    sample.set(part, at);
    at += part.length;
  }
  if (globalThis.crypto?.subtle) {
    const digest = await crypto.subtle.digest('SHA-1', sample);
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  // Plain http on a local network has no SubtleCrypto.
  let hash = 0x811c9dc5;
  for (const byte of sample) hash = Math.imul(hash ^ byte, 0x01000193);
  return `f${(hash >>> 0).toString(16)}-${bytes.length}`;
}

export async function renderThumbnail(pdf, pageNumber = 1, width = 160, rotate = 0) {
  const page = await pdf.getPage(pageNumber);
  const rotation = (page.rotate + rotate) % 360;
  const base = page.getViewport({ scale: 1, rotation });
  const viewport = page.getViewport({ scale: width / base.width, rotation });
  const canvas = h('canvas', { width: Math.round(viewport.width), height: Math.round(viewport.height) });
  await page.render({ canvas, viewport }).promise;
  return canvas;
}
