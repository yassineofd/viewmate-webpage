// End-to-end checks in the installed Chrome (or set BROWSER_CHANNEL=msedge).
//   npm run test:browser
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { PDFDocument, PDFName } from 'pdf-lib';
import { serve } from '../tools/serve.mjs';
import { textPdf } from './fixtures.mjs';

const OUT = fileURLToPath(new URL('./out/', import.meta.url));
await mkdir(OUT, { recursive: true });
const server = await serve(0);
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'chrome' });

const problems = [];
const external = [];
let failed = 0;

async function newPage(viewport = { width: 1280, height: 800 }, options = {}) {
  const context = await browser.newContext({ viewport, acceptDownloads: true, ...options });
  // The system save dialog can't be driven, so exercise the download path.
  await context.addInitScript(() => {
    delete window.showSaveFilePicker;
    // Stand in for the print dialog, which automation cannot drive.
    const real = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'contentWindow').get;
    Object.defineProperty(HTMLIFrameElement.prototype, 'contentWindow', {
      get() {
        if (this.id !== 'print-frame') return real.call(this);
        return { focus() {}, print: () => { window.printed = this.src; } };
      },
    });
  });
  const page = await context.newPage();
  page.on('console', (m) => { if (m.type() === 'error' || /Content Security Policy/i.test(m.text())) problems.push(`${page.url()}: ${m.text()}`); });
  page.on('pageerror', (e) => problems.push(`${page.url()}: ${e.stack ?? e.message}`));
  page.on('request', (r) => { if (!r.url().startsWith(base) && !/^(data|blob|chrome|chrome-extension):/.test(r.url())) external.push(r.url()); });
  page.setDefaultTimeout(10000);
  return page;
}

async function step(name, work) {
  try {
    await work();
    console.log(`  ok  ${name}`);
  } catch (error) {
    failed++;
    console.log(`FAIL  ${name}\n      ${String(error.message).split('\n').slice(0, 6).join('\n      ')}`);
  }
}

const pdfFile = (name, bytes) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(bytes) });

async function choose(page, trigger, files) {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), trigger()]);
  await chooser.setFiles(files);
}

async function download(page, trigger) {
  const [file] = await Promise.all([page.waitForEvent('download'), trigger()]);
  return { name: file.suggestedFilename(), bytes: await readFile(await file.path()) };
}

const widths = async (bytes) => (await PDFDocument.load(bytes)).getPages().map((p) => Math.round(p.getWidth()));

async function numbered(pages, width, options) {
  const doc = await PDFDocument.load(await textPdf(pages, options));
  doc.getPages().forEach((p, i) => p.setWidth(width + i));
  return doc.save();
}

async function shot(page, name) {
  await page.waitForTimeout(350);
  await page.screenshot({ path: `${OUT}${name}.png` });
}

// Selects the first line containing `text` with the mouse, as a user would.
async function selectLine(page, text) {
  await page.waitForTimeout(500); // Edit Mode resizes the view, which re-renders once
  const line = page.locator('.page[data-page="1"] .textLayer span', { hasText: text }).first();
  await line.scrollIntoViewIfNeeded();
  const box = await line.boundingBox();
  await page.mouse.move(box.x + 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 2, box.y + box.height / 2, { steps: 8 });
  await page.mouse.up();
}

const tool = (page, name) => page.locator('.toolbar .tool', { hasText: name }).click();

// ---- landing ---------------------------------------------------------------

const site = await newPage();
await step('landing page renders and links resolve', async () => {
  await site.goto(`${base}/`);
  await site.getByRole('heading', { level: 1 }).waitFor();
  await shot(site, 'landing-desktop');
  await site.screenshot({ path: `${OUT}landing-full.png`, fullPage: true });
  const links = await site.$$eval('a[href]', (as) => [...new Set(as.map((a) => a.href.split('#')[0]))]);
  for (const link of links.filter((l) => l.startsWith(base))) {
    assert.equal((await site.request.get(link)).status(), 200, link);
  }
  assert.ok(await site.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'horizontal scroll');
});
await step('privacy, licenses and 404 pages', async () => {
  for (const path of ['privacy.html', 'licenses.html']) assert.equal((await site.goto(`${base}/${path}`)).status(), 200);
  for (const href of await site.$$eval('article a', (as) => as.map((a) => a.href))) assert.equal((await site.request.get(href)).status(), 200, href);
});
await step('landing page fits a narrow phone', async () => {
  const phone = await newPage({ width: 360, height: 740 });
  await phone.goto(`${base}/`);
  const overflow = await phone.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(overflow <= 0, `overflows by ${overflow}px`);
  await phone.screenshot({ path: `${OUT}landing-phone.png`, fullPage: true });
  await phone.context().close();
});

// ---- reader ----------------------------------------------------------------

const page = await newPage();
await step('home screen and opening a PDF', async () => {
  await page.goto(`${base}/app/`);
  await page.getByText('No recent PDFs').waitFor();
  await shot(page, 'app-home-empty');
  await choose(page, () => page.getByRole('button', { name: 'Open PDF' }).click(), pdfFile('Lease agreement.pdf', await textPdf(8)));
  await page.locator('.page[data-page="1"] .textLayer span', { hasText: 'quick brown' }).waitFor();
  assert.equal(await page.locator('.page').count(), 8);
  assert.match(await page.locator('.page-label').textContent(), /1 \/ 8/);
  await shot(page, 'reader');
});
await step('page navigation and contents', async () => {
  await page.getByRole('button', { name: 'Next page' }).click();
  await page.waitForFunction(() => document.querySelector('.page-label').textContent.startsWith('2'));
  await page.getByRole('button', { name: 'Contents, pages and bookmarks' }).click();
  await page.locator('.sidepanel .list-row', { hasText: 'Chapter 3' }).click();
  await page.waitForFunction(() => document.querySelector('.page-label').textContent.startsWith('3'));
  assert.equal(await page.locator('.subtitle').textContent(), 'Chapter 3');
  await page.getByRole('radio', { name: 'Pages' }).click();
  await page.locator('.thumb[data-thumb="1"] canvas').waitFor();
  await shot(page, 'reader-pages');
  await page.locator('.thumb[data-thumb="1"]').click();
  await page.getByRole('button', { name: 'Close panel' }).click();
});
await step('search finds accented text and highlights it', async () => {
  await page.getByRole('button', { name: 'Search in PDF' }).click();
  await page.getByRole('searchbox').fill('resume');
  await page.waitForFunction(() => document.querySelector('.searchbar .count').textContent === '1 / 8');
  await page.waitForFunction(() => CSS.highlights.get('vm-current')?.size === 1);
  await page.getByRole('button', { name: 'Next match' }).click();
  await page.waitForFunction(() => document.querySelector('.searchbar .count').textContent === '2 / 8');
  await shot(page, 'reader-search');
  await page.getByRole('button', { name: 'Close search' }).click();
});
await step('bookmark is listed on the bookmarks screen', async () => {
  await page.getByRole('button', { name: /^Bookmark page/ }).click();
  await page.getByRole('button', { name: /^Remove bookmark/ }).waitFor();
});
await step('highlight, draw, note, text (Arabic too), pin, sign, undo/redo', async () => {
  await page.getByRole('button', { name: 'Display options' }).click();
  await page.getByRole('radio', { name: 'Whole page' }).click();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: /^Edit: highlight/ }).click();
  await page.getByRole('heading', { name: 'Editing' }).waitFor();
  await page.evaluate(() => { document.querySelector('.viewer').scrollTop = 0; });
  await selectLine(page, 'quick brown');
  await page.locator('.page[data-page="1"] .marks-multiply rect').first().waitFor();

  const box = await page.locator('.page[data-page="1"]').boundingBox();
  const at = (x, y) => [box.x + box.width * x, box.y + box.height * y];
  await tool(page, 'Draw');
  await page.mouse.move(...at(0.15, 0.4));
  await page.mouse.down();
  await page.mouse.move(...at(0.35, 0.45), { steps: 5 });
  await page.mouse.move(...at(0.5, 0.4), { steps: 5 });
  await page.mouse.up();

  await tool(page, 'Note');
  await page.mouse.click(...at(0.75, 0.3));
  await page.getByRole('textbox', { name: 'Note' }).fill('Check this clause');
  await page.getByRole('dialog').getByRole('button', { name: 'Add note' }).click();

  for (const [i, text] of ['Signed in Rabat', 'مرحبا بالعالم'].entries()) {
    await tool(page, 'Text');
    await page.mouse.click(...at(0.12, 0.55 + i * 0.07));
    await page.getByRole('textbox', { name: 'Text' }).fill(text);
    await page.getByRole('button', { name: 'Add', exact: true }).click();
  }

  await tool(page, 'Pin');
  await page.mouse.click(...at(0.8, 0.5));

  await page.locator('.toolbar .tool', { hasText: 'Sign' }).click();
  const pad = await page.locator('.signature-pad').boundingBox();
  await page.mouse.move(pad.x + 40, pad.y + pad.height * 0.6);
  await page.mouse.down();
  for (let i = 1; i <= 12; i++) await page.mouse.move(pad.x + 40 + i * 24, pad.y + pad.height * (i % 2 ? 0.3 : 0.7), { steps: 3 });
  await page.mouse.up();
  await page.getByRole('button', { name: 'Use signature' }).click();
  await page.locator('.signature-pad').waitFor({ state: 'detached' });
  await page.mouse.click(...at(0.6, 0.8));
  await page.locator('.page[data-page="1"] .marks image').waitFor();

  const count = () => page.getByRole('button', { name: /All annotations/ }).getAttribute('data-badge');
  assert.equal(await count(), '7');
  await page.getByRole('button', { name: 'Undo' }).click();
  assert.equal(await count(), '6');
  await page.getByRole('button', { name: 'Redo' }).click();
  assert.equal(await count(), '7');

  // Move the signature.
  const before = await page.locator('.marks image').getAttribute('x');
  await page.mouse.move(...at(0.6, 0.8));
  await page.mouse.down();
  await page.mouse.move(...at(0.5, 0.82), { steps: 6 });
  await page.mouse.up();
  assert.notEqual(await page.locator('.marks image').getAttribute('x'), before);
  await shot(page, 'reader-edit');
});
await step('saved copy contains the annotations', async () => {
  const saved = await download(page, () => page.getByRole('button', { name: 'Save a copy' }).click());
  assert.equal(saved.name, 'Lease agreement (annotated).pdf');
  const doc = await PDFDocument.load(saved.bytes);
  const annots = doc.getPage(0).node.Annots();
  const types = Array.from({ length: annots.size() }, (_, i) => annots.lookup(i).get(PDFName.of('Subtype')).decodeText());
  assert.deepEqual(types.sort(), ['FreeText', 'FreeText', 'Highlight', 'Ink', 'Text', 'Text']);
  await choose(page, async () => {
    await page.getByRole('button', { name: 'Done' }).click();
    await page.getByRole('button', { name: 'More actions' }).click();
    await page.getByRole('menuitem', { name: 'Open another PDF' }).click();
  }, pdfFile('Saved.pdf', saved.bytes));
  await page.locator('.tab.on', { hasText: 'Saved' }).waitFor();
  await page.locator('.page[data-page="1"] canvas').waitFor();
  await page.waitForTimeout(600);
  await shot(page, 'saved-copy-reopened');
});
await step('tabs switch and close', async () => {
  await page.getByRole('tab', { name: 'Lease agreement' }).click();
  await page.locator('.page[data-page="1"] .marks image').waitFor();
  await page.getByRole('button', { name: 'Close Saved.pdf' }).click();
  assert.ok(await page.locator('.tabs').isHidden());
});
await step('night colors, page by page and two pages', async () => {
  await page.getByRole('button', { name: 'Display options' }).click();
  await page.getByRole('radio', { name: 'Night' }).click();
  await page.getByRole('radio', { name: 'Page by page' }).click();
  await page.getByRole('radio', { name: 'Side by side' }).click();
  await page.getByRole('radio', { name: 'Whole page' }).click();
  await page.keyboard.press('Escape');
  await page.keyboard.press('ArrowRight');
  await page.locator('.page[data-page="3"] canvas').waitFor();
  assert.equal(await page.locator('.row:visible').count(), 1);
  await shot(page, 'reader-spread-night');
  await page.getByRole('button', { name: 'Display options' }).click();
  await page.getByRole('radio', { name: 'Original' }).click();
  await page.getByRole('radio', { name: 'Continuous' }).click();
  await page.getByRole('radio', { name: 'Off' }).click();
  await page.getByRole('radio', { name: 'Width', exact: true }).click();
  await page.keyboard.press('Escape');
});
await step('home lists the recent PDF and reopens it after a reload', async () => {
  await page.goto(`${base}/app/`);
  await page.reload();
  await page.locator('.doc-tile', { hasText: 'Lease agreement' }).first().waitFor();
  await shot(page, 'app-home');
  await page.goto(`${base}/app/#/bookmarks`);
  await page.locator('.doc-tile').first().waitFor();
  await page.locator('.doc-open').first().click();
  await page.locator('.page[data-page="1"] canvas').waitFor();
  // Annotations came back from this browser's storage.
  await page.locator('.page[data-page="1"] .marks image').waitFor();
});
await step('filled form is written into the copy', async () => {
  await page.goto(`${base}/app/`);
  await choose(page, () => page.getByRole('button', { name: 'Fill & sign' }).click(), pdfFile('Form.pdf', await textPdf(2, { form: true })));
  await page.locator('.annotationLayer input[type="text"]').fill('Amina Zahra');
  await page.locator('.annotationLayer input[type="checkbox"]').check();
  await page.getByRole('button', { name: 'More actions' }).click();
  const saved = await download(page, () => page.getByRole('menuitem', { name: 'Save a copy' }).click());
  const form = (await PDFDocument.load(saved.bytes)).getForm();
  assert.equal(form.getTextField('name').getText(), 'Amina Zahra');
  assert.ok(form.getCheckBox('agree').isChecked());
});
await step('rotated pages: highlight lands on the text', async () => {
  await page.goto(`${base}/app/`);
  await choose(page, () => page.getByRole('button', { name: 'Open PDF' }).click(), pdfFile('Rotated.pdf', await textPdf(1, { rotate: { 1: 180 }, outline: false })));
  await page.locator('.page[data-page="1"] .textLayer span', { hasText: 'quick brown' }).waitFor();
  await page.getByRole('button', { name: /^Edit: highlight/ }).click();
  await selectLine(page, 'quick brown');
  await page.locator('.marks-multiply rect').first().waitFor();
  const saved = await download(page, () => page.getByRole('button', { name: 'Save a copy' }).click());
  const annot = (await PDFDocument.load(saved.bytes)).getPage(0).node.Annots().lookup(0);
  const [x1, y1, x2, y2] = annot.lookup(PDFName.of('Rect')).asArray().map((n) => n.asNumber());
  // The sentence was drawn at x=40, baseline y=460, 14pt, on a 420x560 page.
  assert.ok(Math.abs(x1 - 40) < 6 && y1 < 462 && y2 > 468 && x2 > 300, `rect ${[x1, y1, x2, y2]}`);
  await page.getByRole('button', { name: 'Done' }).click();
});

await step('an oversized page does not push the others out of view', async () => {
  const doc = await PDFDocument.load(await textPdf(3, { outline: false }));
  doc.getPage(1).setSize(3400, 2400);
  await page.goto(`${base}/app/`);
  await choose(page, () => page.getByRole('button', { name: 'Open PDF' }).click(), pdfFile('Mixed.pdf', await doc.save()));
  await page.locator('.page[data-page="1"] canvas').waitFor();
  assert.ok(await page.evaluate(() => [...document.querySelectorAll('.page')].every((e) => {
    const box = e.getBoundingClientRect();
    return box.left >= 0 && box.right <= innerWidth;
  })), 'a page is off to the side');
});
await step('password-protected PDF: wrong then right password', async () => {
  const fixture = fileURLToPath(new URL('../../viewmate/test/fixtures/forms/acroform_aes256.pdf', import.meta.url));
  const bytes = await readFile(fixture).catch(() => null);
  if (!bytes) return console.log('      (skipped: the app repository is not next to this folder)');
  await page.goto(`${base}/app/`);
  await choose(page, () => page.getByRole('button', { name: 'Open PDF' }).click(), pdfFile('Locked.pdf', bytes));
  await page.locator('input[type="password"]').fill('nope');
  await page.getByRole('button', { name: 'Open', exact: true }).click();
  await page.getByText('Wrong password').waitFor();
  await page.locator('input[type="password"]').fill('secret');
  await page.getByRole('button', { name: 'Open', exact: true }).click();
  await page.locator('.page[data-page="1"] canvas').waitFor();
});
await step('read aloud and print', async () => {
  await page.goto(`${base}/app/`);
  await choose(page, () => page.getByRole('button', { name: 'Open PDF' }).click(), pdfFile('Speak.pdf', await textPdf(2)));
  await page.locator('.page[data-page="1"] canvas').waitFor();
  await page.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: 'Read aloud' }).click();
  const bar = page.locator('.speechbar:visible').waitFor().then(() => 'reading');
  const none = page.getByText(/No voice installed|cannot read aloud/).waitFor().then(() => 'no voice');
  const result = await Promise.any([bar, none]);
  console.log(`      read aloud: ${result}`);
  if (result === 'reading') await page.getByRole('button', { name: 'Stop reading' }).click();
  await page.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: 'Print' }).click();
  await page.waitForFunction(() => window.printed?.startsWith('blob:'));
});

// ---- page tools ------------------------------------------------------------

await step('organize: rotate, move, remove, insert and save', async () => {
  await page.goto(`${base}/app/#/organize`);
  await choose(page, () => page.getByRole('button', { name: 'Choose PDF' }).click(), pdfFile('Pages.pdf', await numbered(4, 400)));
  await page.locator('.page-card canvas').first().waitFor();
  const card = (n) => page.locator('.page-card').nth(n - 1);
  await card(1).getByRole('button', { name: 'Rotate' }).click();
  await card(2).getByRole('button', { name: 'Move later' }).click();
  await card(4).getByRole('button', { name: 'Remove page' }).click();
  await choose(page, () => page.getByRole('button', { name: 'Insert PDF' }).click(), pdfFile('Extra.pdf', await numbered(1, 700)));
  await page.locator('.page-card').nth(3).waitFor();
  await card(2).locator('.page-pick').click();
  await shot(page, 'organize');
  await page.getByRole('button', { name: 'Save as new PDF' }).click();
  const saved = await download(page, () => page.getByRole('button', { name: 'Continue' }).click());
  assert.deepEqual(await widths(saved.bytes), [400, 402, 401, 700]);
});
await step('organize: extract selected pages', async () => {
  await page.getByRole('button', { name: 'Extract' }).click();
  const saved = await download(page, () => page.getByRole('button', { name: 'Continue' }).click());
  assert.deepEqual(await widths(saved.bytes), [402]);
});
await step('merge in the chosen order', async () => {
  await page.goto(`${base}/app/#/merge`);
  await choose(page, () => page.getByRole('button', { name: 'Choose PDFs' }).click(), [
    pdfFile('A.pdf', await numbered(2, 400)), pdfFile('B.pdf', await numbered(1, 500)),
  ]);
  await page.getByRole('button', { name: 'Move B.pdf up' }).click();
  await shot(page, 'merge');
  const saved = await download(page, () => page.getByRole('button', { name: 'Merge', exact: true }).click());
  assert.deepEqual(await widths(saved.bytes), [500, 400, 401]);
});
await step('split by ranges into a zip', async () => {
  await page.goto(`${base}/app/#/split`);
  await choose(page, () => page.getByRole('button', { name: 'Choose PDF' }).click(), pdfFile('Report.pdf', await numbered(5, 400)));
  await page.getByRole('textbox').fill('1-2, 9');
  await page.getByRole('alert').waitFor();
  await page.getByRole('textbox').fill('1-2, 3-5');
  await shot(page, 'split');
  const saved = await download(page, () => page.getByRole('button', { name: 'Split', exact: true }).click());
  assert.equal(saved.name, 'Report (split).zip');
  assert.equal(saved.bytes.readUInt32LE(0), 0x04034b50);
});
await step('a file that is not a PDF is refused politely', async () => {
  await page.goto(`${base}/app/`);
  await choose(page, () => page.getByRole('button', { name: 'Open PDF' }).click(), pdfFile('broken.pdf', Buffer.from('not a pdf')));
  await page.getByText("Couldn't open broken.pdf").waitFor();
});

// ---- phone and dark theme ----------------------------------------------------

await step('phone layout: home, reader, edit toolbar', async () => {
  const phone = await newPage({ width: 390, height: 780 }, { colorScheme: 'dark', hasTouch: true, deviceScaleFactor: 2 });
  await phone.goto(`${base}/app/`);
  await shot(phone, 'phone-home');
  await choose(phone, () => phone.getByRole('button', { name: 'Open PDF' }).click(), pdfFile('Notes.pdf', await textPdf(3)));
  await phone.locator('.page[data-page="1"] canvas').waitFor();
  const fits = async () => assert.ok(await phone.evaluate(() => [...document.querySelectorAll('.topbar > *')].every((e) => e.getBoundingClientRect().right <= innerWidth + 1)), 'top bar overflows');
  await fits();
  await shot(phone, 'phone-reader');
  await phone.getByRole('button', { name: /^Edit: highlight/ }).click();
  await fits();
  await shot(phone, 'phone-edit');
  await phone.context().close();
});

await step('no console errors, CSP violations or third-party requests', async () => {
  assert.deepEqual(problems, []);
  assert.deepEqual(external, []);
});

await browser.close();
server.close();
console.log(failed ? `\n${failed} step(s) failed` : '\nAll browser checks passed');
process.exit(failed ? 1 : 0);
