// The reader screen: tabs, top and bottom bars, contents panel, search, Edit
// Mode, read aloud and saving copies.
import {
  h, icon, iconButton, button, dialog, menu, segmented, snack, busy, emptyState,
  saveFile, formatSize, pdfName, pickFiles, confirmDialog, plural,
} from './ui.js';
import * as store from './store.js';
import { settings, setSetting } from './store.js';
import { openPdf, fingerprint, renderThumbnail, pdfjs, OpenCancelled } from './loader.js';
import { Viewer } from './viewer.js';
import { Annotator, TOOLS, rasterizeText } from './annotate.js';
import { exportAnnotations } from './export.js';
import { fillForm } from './pdfops.js';
import { findMatches, snippet } from './textindex.js';
import { ReadAloud, synth, whenVoicesReady, offlineVoices } from './speech.js';
import { toggleBookmark, bookmarksFor, editBookmark } from './bookmarks.js';
import { applyTheme } from './theme.js';

const tabs = [];
let active = null;
let viewer = null;
let ui = null;
let navigate = () => {};
let searchState = null;
let reader = null;

export const readerHasTabs = () => tabs.length > 0;
export const hasUnsavedForms = () => tabs.some((t) => t.formsDirty);

// ---- opening -------------------------------------------------------------

export async function openFiles(files) {
  for (const file of files) {
    if (file.type !== 'application/pdf' && !/\.pdf$/i.test(file.name)) {
      snack(`${file.name} is not a PDF.`, { error: true });
      continue;
    }
    await openBytes(new Uint8Array(await file.arrayBuffer()), file.name);
  }
}

export async function openBytes(bytes, name, { page } = {}) {
  const wait = busy(`Opening ${name}…`);
  try {
    const id = await fingerprint(bytes);
    let tab = tabs.find((t) => t.id === id);
    if (!tab) {
      const { pdf, password } = await openPdf(bytes, name);
      const known = await store.get('docs', id);
      const saved = await store.get('annotations', id);
      const info = (await pdf.getMetadata().catch(() => null))?.info ?? {};
      const items = saved?.items ?? [];
      // Respect a PDF whose owner forbids filling it in.
      const flags = await pdf.getPermissions().catch(() => null);
      const allowed = flags && new Set(flags);
      const canFill = !allowed || allowed.has(pdfjs.PermissionFlag.FILL_INTERACTIVE_FORMS)
        || allowed.has(pdfjs.PermissionFlag.MODIFY_ANNOTATIONS);
      tab = {
        canFill,
        id, name, bytes, pdf, password, info,
        encrypted: Boolean(info.EncryptFilterName),
        page: page ?? known?.lastPage ?? 1,
        favorite: known?.favorite ?? false,
        items, undo: [], redo: [], savedItems: items.length ? null : items,
        formsDirty: false, fit: settings.fit, zoom: 1,
      };
      tab.page = Math.min(Math.max(1, tab.page), pdf.numPages);
      pdf.annotationStorage.onSetModified = () => { tab.formsDirty = true; };
      tabs.push(tab);
      const thumb = await renderThumbnail(pdf, 1, 120).then((c) => c.toDataURL('image/jpeg', 0.8)).catch(() => null);
      await store.rememberDocument({ id, name, size: bytes.length, pages: pdf.numPages, thumb, lastPage: tab.page }, bytes);
    } else {
      if (page) tab.page = page;
      await store.updateDocument(id, { lastOpened: Date.now() });
    }
    wait.done();
    active = tab;
    if (location.hash === '#/reader') show();
    else navigate('#/reader');
  } catch (error) {
    wait.done();
    if (error instanceof OpenCancelled) return;
    console.warn(error);
    snack(`Couldn't open ${name}. The file may be damaged or not a PDF.`, { error: true });
  }
}

export async function pickAndOpen() {
  await openFiles(await pickFiles({ multiple: true }));
}

async function closeTab(tab) {
  if (tab.formsDirty && !(await confirmDialog('Close without saving?', 'The form you filled in has not been saved to a copy.', 'Close', { destructive: true }))) return;
  const index = tabs.indexOf(tab);
  if (active === tab) leaveReader();
  tabs.splice(index, 1);
  tab.pdf.loadingTask.destroy();
  if (active === tab) {
    active = tabs[Math.min(index, tabs.length - 1)] ?? null;
    if (!active) return navigate('#/');
    show();
  } else {
    paintTabs();
  }
}

// ---- screen --------------------------------------------------------------

export function setNavigator(go) {
  navigate = go;
}

export function mountReader(root) {
  reader = root;
}

export function leaveReader() {
  stopSpeech();
  closeSearch();
  if (ui?.annotator?.editing) setEditing(false);
  viewer?.destroy();
  viewer = null;
}

export function show() {
  if (!active) {
    reader.replaceChildren(emptyState('open', 'No PDF open', 'Choose a PDF from this device. It stays on this device.',
      button('Open PDF', { iconName: 'open', onclick: pickAndOpen })));
    return;
  }
  leaveReader();
  const tab = active;

  const title = h('h1', {}, tab.name);
  const subtitle = h('p', { class: 'subtitle' });
  const topbar = h('header', { class: 'topbar' });
  const tabStrip = h('div', { class: 'tabs', role: 'tablist', 'aria-label': 'Open PDFs' });
  const searchBar = h('div', { class: 'searchbar', hidden: true });
  const scroller = h('div', { class: 'viewer', tabindex: '0', 'data-appearance': settings.appearance, 'aria-label': 'Document' });
  const side = h('aside', { class: 'sidepanel', hidden: true, 'aria-label': 'Contents, pages and bookmarks' });
  const bottom = h('footer', { class: 'bottombar' });
  const speechBar = h('div', { class: 'speechbar', hidden: true });
  reader.replaceChildren(topbar, tabStrip, searchBar, h('div', { class: 'reader-body' }, side, scroller), speechBar, bottom);

  ui = { topbar, title, subtitle, tabStrip, searchBar, scroller, side, bottom, speechBar };
  ui.annotator = new Annotator(tab, () => viewer, () => { if (ui.annotator.editing) { paintTop(); paintBottom(); } });

  viewer = new Viewer(scroller, {
    pdf: tab.pdf,
    forms: tab.canFill,
    page: tab.page,
    layout: settings.layout,
    spread: settings.spread && innerWidth >= 700,
    fit: tab.fit,
    zoom: tab.zoom,
    onPage: (n) => {
      tab.page = n;
      paintPage();
      clearTimeout(tab.saveTimer);
      tab.saveTimer = setTimeout(() => store.updateDocument(tab.id, { lastPage: n }), 400);
    },
    onScale: (zoom) => { tab.zoom = zoom; if (ui.zoomLabel) ui.zoomLabel.textContent = `${Math.round(zoom * 100)}%`; },
    onRender: (page) => {
      ui.annotator.paint(page);
      paintMatches(page);
      paintSpoken(page);
    },
  });

  scroller.addEventListener('pointerdown', (e) => ui.annotator.pointerDown(e));
  scroller.addEventListener('pointerup', () => setTimeout(() => ui.annotator.markSelection(), 0));
  scroller.addEventListener('wheel', (e) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    viewer.zoomBy(Math.exp(-e.deltaY / 300));
  }, { passive: false });
  pinchToZoom(scroller);

  paintTop();
  paintTabs();
  paintBottom();
  viewer.init().then(() => {
    loadOutline(tab);
    paintPage();
  });
}

function pinchToZoom(scroller) {
  let start = 0;
  let ratio = 1;
  const spread = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  scroller.addEventListener('touchstart', (e) => { if (e.touches.length === 2) start = spread(e.touches); }, { passive: true });
  scroller.addEventListener('touchmove', (e) => {
    if (!start || e.touches.length !== 2) return;
    e.preventDefault();
    ratio = spread(e.touches) / start;
    viewer.sheet.style.transform = `scale(${ratio})`;
  }, { passive: false });
  scroller.addEventListener('touchend', (e) => {
    if (!start || e.touches.length >= 2) return;
    start = 0;
    viewer.sheet.style.transform = '';
    viewer.zoomBy(ratio);
    ratio = 1;
  });
}

function paintTop() {
  const tab = active;
  const a = ui.annotator;
  ui.topbar.classList.toggle('editing', a.editing);
  if (a.editing) {
    ui.topbar.replaceChildren(
      button('Done', { kind: 'text', iconName: 'check', onclick: () => setEditing(false) }),
      h('div', { class: 'topbar-title' }, h('h1', {}, 'Editing'), h('p', { class: 'subtitle' }, tab.items === tab.savedItems ? tab.name : `${tab.name} · not saved to a copy`)),
      iconButton('undo', 'Undo', () => a.undo(), { disabled: !tab.undo.length }),
      iconButton('redo', 'Redo', () => a.redo(), { disabled: !tab.redo.length }),
      iconButton('list', `All annotations (${tab.items.length})`, () => a.list(), tab.items.length ? { 'data-badge': String(tab.items.length) } : {}),
      button('Save a copy', { kind: 'filled', iconName: 'save', onclick: saveCopy, class: 'btn btn-filled compact' }),
    );
    return;
  }
  const marked = bookmarksFor(tab.id).then((list) => list.some((b) => b.page === tab.page));
  const bookmark = iconButton('bookmark', `Bookmark page ${tab.page}`, async () => {
    await toggleBookmark(tab, tab.page);
    paintTop();
    if (!ui.side.hidden) paintSide();
  });
  marked.then((yes) => {
    if (!yes) return;
    bookmark.classList.add('on');
    bookmark.replaceChildren(icon('bookmarkFill'));
    bookmark.title = `Remove bookmark from page ${tab.page}`;
    bookmark.setAttribute('aria-label', bookmark.title);
  });
  ui.topbar.replaceChildren(
    iconButton('back', 'Back', () => navigate('#/')),
    iconButton('list', 'Contents, pages and bookmarks', () => toggleSide()),
    h('div', { class: 'topbar-title' }, ui.title, ui.subtitle),
    iconButton('search', 'Search in PDF', openSearch),
    iconButton('edit', 'Edit: highlight, draw, add notes and sign', () => setEditing(true)),
    bookmark,
    iconButton('more', 'More actions', (e) => openMenu(e.currentTarget)),
  );
}

function paintTabs() {
  ui.tabStrip.hidden = tabs.length < 2;
  ui.tabStrip.replaceChildren(...tabs.map((tab) => h('div', { class: `tab${tab === active ? ' on' : ''}` },
    h('button', { type: 'button', role: 'tab', 'aria-selected': String(tab === active), onclick: () => { if (tab !== active) { active = tab; show(); } } }, pdfName(tab.name)),
    iconButton('close', `Close ${tab.name}`, () => closeTab(tab)))));
}

function paintBottom() {
  const a = ui.annotator;
  ui.bottom.classList.toggle('editing', a.editing);
  if (a.editing) {
    ui.bottom.replaceChildren(
      a.styleStrip(),
      h('div', { class: 'toolbar', role: 'toolbar', 'aria-label': 'Annotation tools' }, TOOLS.map(([tool, label, iconName]) => h('button', {
        type: 'button', class: 'tool', 'aria-pressed': String(a.tool === tool), title: label,
        onclick: async () => {
          if (await a.setTool(tool)) {
            ui.scroller.dataset.tool = tool;
            paintBottom();
          }
        },
      }, icon(iconName), h('span', {}, label)))),
    );
    return;
  }
  const total = active.pdf.numPages;
  ui.slider = h('input', {
    type: 'range', class: 'scrubber', min: '1', max: String(total), value: String(active.page), 'aria-label': 'Page',
    disabled: total < 2,
    oninput: (e) => viewer.goTo(Number(e.target.value)),
  });
  ui.pageLabel = h('button', { type: 'button', class: 'page-label', title: 'Go to page', onclick: goToPage }, `${active.page} / ${total}`);
  ui.zoomLabel = h('button', { type: 'button', class: 'zoom-label', title: 'Fit width', onclick: () => { active.fit = 'width'; viewer.keepPlace(() => viewer.setView({ fit: 'width' })); } }, `${Math.round(active.zoom * 100)}%`);
  ui.bottom.replaceChildren(h('div', { class: 'pager' },
    iconButton('prev', 'Previous page', () => viewer.step(-1)),
    ui.slider,
    iconButton('next', 'Next page', () => viewer.step(1)),
    ui.pageLabel,
    h('div', { class: 'zoom' },
      iconButton('minus', 'Zoom out', () => { viewer.zoomBy(1 / 1.2); active.fit = 'custom'; }),
      ui.zoomLabel,
      iconButton('plus', 'Zoom in', () => { viewer.zoomBy(1.2); active.fit = 'custom'; })),
    iconButton('display', 'Display options', displaySheet),
  ));
}

function paintPage() {
  if (ui.annotator.editing) return;
  if (ui.slider) ui.slider.value = String(active.page);
  if (ui.pageLabel) ui.pageLabel.textContent = `${active.page} / ${active.pdf.numPages}`;
  ui.subtitle.textContent = sectionAt(active.page) ?? '';
  paintTop();
  if (!ui.side.hidden && ui.sideTab === 'pages') {
    ui.side.querySelectorAll('[data-thumb]').forEach((el) => el.classList.toggle('on', Number(el.dataset.thumb) === active.page));
  }
}

function setEditing(editing) {
  stopSpeech();
  closeSearch();
  getSelection().removeAllRanges();
  if (editing) {
    ui.side.hidden = true;
    ui.scroller.dataset.tool = ui.annotator.tool;
  } else {
    delete ui.scroller.dataset.tool;
  }
  ui.annotator.setEditing(editing);
  paintTop();
  paintBottom();
}

async function goToPage() {
  const total = active.pdf.numPages;
  const value = await dialog('Go to page', (close) => {
    const input = h('input', { class: 'field', type: 'number', min: '1', max: String(total), value: String(active.page), 'aria-label': 'Page number' });
    setTimeout(() => input.select(), 0);
    return h('form', { onsubmit: (e) => { e.preventDefault(); close(Number(input.value)); } },
      h('label', { class: 'field-label' }, `Page (1–${total})`, input),
      h('div', { class: 'dialog-actions' }, button('Go', { type: 'submit' })));
  });
  if (value) viewer.goTo(value);
}

function displaySheet() {
  const row = (label, control) => h('div', { class: 'option' }, h('span', {}, label), control);
  dialog('Display', () => [
    row('Scrolling', segmented('Scrolling', [['continuous', 'Continuous'], ['single', 'Page by page']], settings.layout, (v) => {
      setSetting('layout', v);
      viewer.setView({ layout: v });
    })),
    row('Fit', segmented('Fit', [['width', 'Width'], ['page', 'Whole page']], active.fit, (v) => {
      setSetting('fit', v);
      active.fit = v;
      viewer.setView({ fit: v });
    })),
    innerWidth >= 700 && row('Two pages', segmented('Two pages', [[false, 'Off'], [true, 'Side by side']], settings.spread, (v) => {
      setSetting('spread', v);
      viewer.setView({ spread: v });
    })),
    row('Page colors', segmented('Page colors', [['light', 'Original'], ['night', 'Night'], ['inverted', 'Inverted']], settings.appearance, (v) => {
      setSetting('appearance', v);
      ui.scroller.dataset.appearance = v;
    })),
    row('App theme', segmented('App theme', [['system', 'System'], ['light', 'Light'], ['dark', 'Dark']], settings.theme, (v) => {
      setSetting('theme', v);
      applyTheme();
    })),
    h('p', { class: 'muted' }, 'Page colors only change how pages look here. The file is not modified.'),
  ], { sheet: true });
}

// ---- contents panel ------------------------------------------------------

async function loadOutline(tab) {
  if (tab.outline) return;
  const flat = [];
  const walk = async (nodes, depth) => {
    for (const node of nodes ?? []) {
      const page = node.dest ? await viewer?.pageOfDestination(node.dest).catch(() => null) : null;
      flat.push({ title: node.title, page, depth });
      if (depth < 4) await walk(node.items, depth + 1);
    }
  };
  await walk(await tab.pdf.getOutline().catch(() => []), 0);
  tab.outline = flat;
  if (tab === active && viewer) {
    ui.subtitle.textContent = sectionAt(tab.page) ?? '';
    if (!ui.side.hidden) paintSide();
  }
}

const sectionAt = (page) => active.outline?.filter((o) => o.page && o.page <= page).at(-1)?.title;

function toggleSide() {
  ui.side.hidden = !ui.side.hidden;
  if (!ui.side.hidden) paintSide();
}

async function paintSide() {
  const tab = active;
  ui.sideTab ??= tab.outline?.length ? 'contents' : 'pages';
  const body = h('div', { class: 'side-body' });
  ui.side.replaceChildren(
    h('div', { class: 'side-head' },
      segmented('Panel', [['contents', 'Contents'], ['pages', 'Pages'], ['bookmarks', 'Marks']], ui.sideTab, (v) => { ui.sideTab = v; paintSide(); }),
      iconButton('close', 'Close panel', () => { ui.side.hidden = true; })),
    body,
  );
  const jump = (page) => {
    viewer.goTo(page);
    if (innerWidth < 800) ui.side.hidden = true;
  };
  if (ui.sideTab === 'contents') {
    if (!tab.outline?.length) body.append(emptyState('list', 'No table of contents', 'This PDF does not include one.'));
    else {
      body.append(h('ul', { class: 'list' }, tab.outline.map((o) => h('li', {}, h('button', {
        type: 'button', class: 'list-row', disabled: !o.page || null, style: { 'padding-left': `${12 + o.depth * 16}px` }, onclick: () => jump(o.page),
      }, h('span', {}, o.title), h('small', {}, o.page ?? ''))))));
    }
  } else if (ui.sideTab === 'bookmarks') {
    const list = await bookmarksFor(tab.id);
    if (!list.length) body.append(emptyState('bookmark', 'No bookmarks', 'Use the bookmark button to mark a page.'));
    else {
      body.append(h('ul', { class: 'list' }, list.map((b) => h('li', {},
        h('button', { type: 'button', class: 'list-row', onclick: () => jump(b.page) },
          h('span', {}, h('strong', {}, b.title || `Page ${b.page}`), h('small', {}, b.title ? `Page ${b.page}${b.note ? ` · ${b.note}` : ''}` : b.note))),
        iconButton('edit', `Edit bookmark on page ${b.page}`, async () => { if (await editBookmark(b)) { paintSide(); paintTop(); } })))));
    }
  } else {
    const grid = h('div', { class: 'thumbs' });
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        observer.unobserve(entry.target);
        renderThumbnail(tab.pdf, Number(entry.target.dataset.thumb), 120)
          .then((canvas) => entry.target.querySelector('.thumb-box').replaceChildren(canvas))
          .catch(() => {});
      }
    }, { root: body, rootMargin: '300px' });
    for (let n = 1; n <= tab.pdf.numPages; n++) {
      const item = h('button', { type: 'button', class: `thumb${n === tab.page ? ' on' : ''}`, 'data-thumb': n, onclick: () => jump(n) },
        h('span', { class: 'thumb-box' }), h('span', {}, String(n)));
      grid.append(item);
      observer.observe(item);
    }
    body.append(grid);
    grid.querySelector('.on')?.scrollIntoView({ block: 'center' });
  }
}

// ---- search --------------------------------------------------------------

function openSearch() {
  stopSpeech();
  ui.searchBar.hidden = false;
  if (searchState) return ui.searchBar.querySelector('input').select();
  searchState = { query: '', matches: [], at: -1, token: 0 };
  const input = h('input', { type: 'search', class: 'field', placeholder: 'Search in this PDF', 'aria-label': 'Search in this PDF' });
  const count = h('span', { class: 'count', role: 'status' });
  input.addEventListener('input', () => {
    clearTimeout(searchState.timer);
    searchState.timer = setTimeout(() => runSearch(input.value), 250);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); stepMatch(e.shiftKey ? -1 : 1); }
    if (e.key === 'Escape') closeSearch();
  });
  searchState.count = count;
  ui.searchBar.replaceChildren(input, count,
    iconButton('up', 'Previous match', () => stepMatch(-1)),
    iconButton('down', 'Next match', () => stepMatch(1)),
    iconButton('list', 'All matches', listMatches),
    iconButton('close', 'Close search', closeSearch));
  input.focus();
}

function closeSearch() {
  if (!searchState) return;
  clearTimeout(searchState.timer);
  searchState.token++;
  searchState = null;
  CSS.highlights?.delete('vm-match');
  CSS.highlights?.delete('vm-current');
  if (ui) ui.searchBar.hidden = true;
}

async function runSearch(query) {
  const state = searchState;
  if (!state) return;
  const token = ++state.token;
  Object.assign(state, { query, matches: [], at: -1 });
  repaintMatches();
  if (!query.trim()) return (state.count.textContent = '');
  const view = viewer;
  let hasText = false;
  for (let page = 1; page <= active.pdf.numPages; page++) {
    const { text } = await view.textContent(page);
    if (token !== state.token || view !== viewer) return;
    hasText ||= text.trim().length > 0;
    for (const m of findMatches(text, query)) state.matches.push({ page, ...m });
    // Jump to the first match at or after the page being read.
    if (state.at < 0 && page >= active.page && state.matches.length) {
      state.at = state.matches.findIndex((m) => m.page >= active.page);
      if (state.at >= 0) revealMatch();
    }
    state.count.textContent = `${state.at + 1} / ${state.matches.length}…`;
  }
  if (state.at < 0 && state.matches.length) {
    state.at = 0;
    revealMatch();
  }
  state.count.textContent = state.matches.length ? `${state.at + 1} / ${state.matches.length}`
    : hasText ? 'No matches' : 'No text (scanned PDF)';
  repaintMatches();
}

function stepMatch(direction) {
  const state = searchState;
  if (!state?.matches.length) return;
  state.at = (state.at + direction + state.matches.length) % state.matches.length;
  state.count.textContent = `${state.at + 1} / ${state.matches.length}`;
  revealMatch();
}

async function revealMatch() {
  const match = searchState.matches[searchState.at];
  const page = viewer.pages[match.page - 1];
  if (!page.textDivs) viewer.goTo(match.page);
  const view = viewer;
  // The page may still be rendering; give it a moment before scrolling to it.
  for (let i = 0; i < 40 && view === viewer && !page.textDivs; i++) await new Promise((r) => setTimeout(r, 50));
  const range = view === viewer && (await view.rangeFor(match.page, match.start, match.end));
  if (range) scrollToRange(range);
  repaintMatches();
}

function scrollToRange(range) {
  const rect = range.getBoundingClientRect();
  const box = ui.scroller.getBoundingClientRect();
  if (rect.top < box.top + 40 || rect.bottom > box.bottom - 40) ui.scroller.scrollTop += rect.top - box.top - box.height / 3;
  if (rect.left < box.left || rect.right > box.right) ui.scroller.scrollLeft += rect.left - box.left - 40;
}

function paintMatches() {
  clearTimeout(paintMatches.timer);
  paintMatches.timer = setTimeout(repaintMatches, 30);
}

async function repaintMatches() {
  if (!globalThis.CSS?.highlights || !viewer) return;
  const state = searchState;
  const all = new Highlight();
  const current = new Highlight();
  for (const [i, m] of (state?.matches ?? []).entries()) {
    if (!viewer.pages[m.page - 1].textDivs) continue;
    const range = await viewer.rangeFor(m.page, m.start, m.end);
    if (range) (i === state.at ? current : all).add(range);
  }
  if (state !== searchState) return;
  CSS.highlights.set('vm-match', all);
  CSS.highlights.set('vm-current', current);
}

async function listMatches() {
  const state = searchState;
  if (!state?.matches.length) return;
  const rows = [];
  for (const [i, m] of state.matches.slice(0, 300).entries()) {
    const { text } = await viewer.textContent(m.page);
    const part = snippet(text, m.start, m.end);
    rows.push({ i, page: m.page, part });
  }
  dialog(state.matches.length === 1 ? '1 match' : `${state.matches.length} matches`, (close) => h('ul', { class: 'list' }, rows.map((r) => h('li', {}, h('button', {
    type: 'button', class: 'list-row',
    onclick: () => { close(); state.at = r.i; state.count.textContent = `${r.i + 1} / ${state.matches.length}`; revealMatch(); },
  }, h('span', {}, h('strong', {}, `Page ${r.page}`), h('small', {}, r.part.before, h('mark', {}, r.part.match), r.part.after)))))), { sheet: true });
}

// ---- read aloud ----------------------------------------------------------

let speech = null;
let spoken = null;

async function readAloud() {
  const voices = await whenVoicesReady();
  if (!voices.length) {
    return snack(synth
      ? 'No voice installed on this device. ViewMate only uses offline voices, so your text is never sent anywhere.'
      : 'This browser cannot read aloud.', { error: true });
  }
  closeSearch();
  const view = viewer;
  speech = new ReadAloud({
    pageCount: active.pdf.numPages,
    getText: async (page) => (await view.textContent(page)).text,
    voice: () => offlineVoices().find((v) => v.voiceURI === settings.voice)
      ?? offlineVoices().find((v) => v.lang.startsWith(navigator.language.slice(0, 2))) ?? offlineVoices()[0],
    rate: () => settings.speed,
    onSentence: (page, sentence) => {
      spoken = sentence && { page, ...sentence };
      if (spoken && view === viewer) {
        if (!view.pages[page - 1].textDivs) view.goTo(page);
        paintSpoken(null, true);
      } else {
        globalThis.CSS?.highlights?.delete('vm-speech');
      }
    },
    onState: paintSpeechBar,
  });
  if (!(await speech.start(active.page))) snack('There is no text to read here. This may be a scanned PDF.', { error: true });
}

async function paintSpoken(page, scroll = false) {
  if (!spoken || !globalThis.CSS?.highlights || !viewer) return;
  if (page && page.n !== spoken.page) return;
  const range = await viewer.rangeFor(spoken.page, spoken.start, spoken.end);
  if (!range) return;
  CSS.highlights.set('vm-speech', new Highlight(range));
  if (scroll) scrollToRange(range);
}

function paintSpeechBar() {
  if (!ui) return;
  const playing = speech && speech.state !== 'stopped';
  ui.speechBar.hidden = !playing;
  if (!playing) return;
  const speeds = [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3];
  ui.speechBar.replaceChildren(
    iconButton('prev', 'Previous sentence', () => speech.previous()),
    iconButton(speech.state === 'playing' ? 'pause' : 'play', speech.state === 'playing' ? 'Pause' : 'Resume', () => speech.toggle()),
    iconButton('next', 'Next sentence', () => speech.next()),
    iconButton('stop', 'Stop reading', stopSpeech),
    h('select', {
      class: 'field compact', 'aria-label': 'Reading speed',
      onchange: (e) => { setSetting('speed', Number(e.target.value)); speech.restartSentence(); },
    }, speeds.map((v) => h('option', { value: v, selected: v === settings.speed }, `${v}×`))),
    h('select', {
      class: 'field compact voice', 'aria-label': 'Voice',
      onchange: (e) => { setSetting('voice', e.target.value); speech.restartSentence(); },
    }, offlineVoices().map((v) => h('option', { value: v.voiceURI, selected: v.voiceURI === settings.voice }, `${v.name} (${v.lang})`))),
  );
}

function stopSpeech() {
  spoken = null;
  if (speech && speech.state !== 'stopped') speech.stop();
  speech = null;
  globalThis.CSS?.highlights?.delete('vm-speech');
  if (ui) ui.speechBar.hidden = true;
}

// ---- menu, saving, printing ----------------------------------------------

function openMenu(anchor) {
  const tab = active;
  menu(anchor, [
    { label: 'Go to page', iconName: 'next', onclick: goToPage },
    { label: 'Read aloud', iconName: 'speak', onclick: readAloud },
    { label: tab.favorite ? 'Remove from favorites' : 'Add to favorites', iconName: tab.favorite ? 'starFill' : 'star', onclick: toggleFavorite },
    { label: ui.annotator.visible ? 'Hide annotations' : 'Show annotations', iconName: 'highlight', onclick: () => { ui.annotator.visible = !ui.annotator.visible; ui.annotator.repaint(); } },
    null,
    { label: 'Fill & sign', iconName: 'sign', onclick: fillAndSign },
    { label: 'Save a copy', iconName: 'save', onclick: saveCopy },
    { label: 'Print', iconName: 'print', onclick: printPdf },
    null,
    { label: 'Organize pages', iconName: 'grid', onclick: () => toTool('organize') },
    { label: 'Split PDF', iconName: 'split', onclick: () => toTool('split') },
    { label: 'Merge with…', iconName: 'merge', onclick: () => toTool('merge') },
    null,
    { label: 'Open another PDF', iconName: 'open', onclick: pickAndOpen },
    { label: 'Document info', iconName: 'info', onclick: documentInfo },
    { label: 'Close PDF', iconName: 'close', onclick: () => closeTab(tab) },
  ]);
}

async function toTool(tool) {
  const tab = active;
  const bytes = tab.formsDirty ? await filledBytes(tab) : tab.bytes;
  if (tab.items.length) snack('Page tools work on the file itself. Annotations not saved into a copy are not included.');
  navigate(`#/${tool}`, { bytes, name: tab.name });
}

async function toggleFavorite() {
  const tab = active;
  tab.favorite = !tab.favorite;
  const known = await store.get('docs', tab.id);
  if (known) await store.updateDocument(tab.id, { favorite: tab.favorite });
  else {
    await store.put('docs', { id: tab.id, name: tab.name, size: tab.bytes.length, pages: tab.pdf.numPages, lastPage: tab.page, lastOpened: Date.now(), favorite: tab.favorite });
    await store.put('files', { id: tab.id, blob: new Blob([tab.bytes], { type: 'application/pdf' }) });
  }
  snack(tab.favorite ? 'Added to favorites.' : 'Removed from favorites.');
}

async function fillAndSign() {
  const fields = await active.pdf.getFieldObjects().catch(() => null);
  setEditing(true);
  if (await ui.annotator.setTool('select')) paintBottom();
  ui.scroller.dataset.tool = 'select';
  snack(!active.canFill ? 'The owner of this PDF does not allow filling in its form.' : fields && Object.keys(fields).length
    ? 'Type into the form fields, then use Sign or Text below. Save a copy when done.'
    : 'This PDF has no form fields. Use Text and Sign to fill it in.');
}

/** The PDF with the typed form values written in. */
async function filledBytes(tab) {
  try {
    return await tab.pdf.saveDocument();
  } catch (error) {
    // PDF.js cannot rewrite some forms (certain XFA hybrids); write the same
    // values with pdf-lib instead.
    console.warn(error);
    const fields = await tab.pdf.getFieldObjects();
    const storage = tab.pdf.annotationStorage;
    const values = [];
    for (const [name, widgets] of Object.entries(Object.fromEntries(fields instanceof Map ? fields : Object.entries(fields ?? {})))) {
      for (const widget of widgets) {
        const value = storage.getRawValue(widget.id)?.value;
        if (value !== undefined) values.push({ name, value, option: widget.exportValues });
      }
    }
    return fillForm(tab.bytes, values);
  }
}

/** The current PDF including filled fields and annotations. */
async function currentBytes(tab) {
  let bytes = tab.formsDirty ? await filledBytes(tab) : tab.bytes;
  if (tab.items.length) bytes = await exportAnnotations(bytes, tab.items, { rasterizeText });
  return bytes;
}

async function saveCopy() {
  const tab = active;
  if (!tab.items.length && !tab.formsDirty) {
    return saveFile(`${pdfName(tab.name)} (copy).pdf`, tab.bytes);
  }
  if (tab.encrypted && tab.items.length) {
    return dialog('Encrypted PDF', () => h('p', {},
      'This PDF is encrypted. ViewMate on the web can save filled form fields into a copy, but cannot write annotations or signatures into encrypted files. Your annotations are still kept in this browser.'));
  }
  const wait = busy('Preparing your copy…');
  try {
    const items = tab.items;
    const bytes = await currentBytes(tab);
    wait.done();
    const suffix = items.length ? 'annotated' : 'filled';
    if (await saveFile(`${pdfName(tab.name)} (${suffix}).pdf`, bytes)) {
      tab.savedItems = items;
      tab.formsDirty = false;
      if (ui?.annotator.editing) paintTop();
    }
  } catch (error) {
    wait.done();
    console.error(error);
    snack('Could not write the copy. Your original file is unchanged.', { error: true });
  }
}

async function printPdf() {
  const tab = active;
  const wait = busy('Preparing to print…');
  try {
    const bytes = tab.encrypted ? tab.bytes : await currentBytes(tab);
    // Phone browsers have no built-in PDF viewer to print from.
    if (navigator.pdfViewerEnabled === false) {
      wait.done();
      await saveFile(`${pdfName(tab.name)} (print).pdf`, bytes);
      snack('Open the downloaded file to print it.');
      return;
    }
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
    document.getElementById('print-frame')?.remove();
    const frame = h('iframe', { id: 'print-frame', class: 'print-frame', src: url, title: 'Print' });
    frame.addEventListener('load', () => {
      wait.done();
      try {
        frame.contentWindow.focus();
        frame.contentWindow.print();
      } catch {
        window.open(url, '_blank', 'noopener');
      }
      setTimeout(() => URL.revokeObjectURL(url), 120000);
    });
    document.body.append(frame);
    setTimeout(() => wait.done(), 8000);
  } catch (error) {
    wait.done();
    console.error(error);
    snack('Could not prepare the PDF for printing.', { error: true });
  }
}

async function documentInfo() {
  const tab = active;
  const { info } = tab;
  const date = (value) => pdfjs.PDFDateString.toDateObject(value)?.toLocaleDateString();
  const rows = [
    ['Name', tab.name], ['Pages', tab.pdf.numPages], ['Size', formatSize(tab.bytes.length)],
    ['Title', info.Title], ['Author', info.Author], ['Subject', info.Subject],
    ['Created', date(info.CreationDate)], ['Modified', date(info.ModDate)],
    ['PDF version', info.PDFFormatVersion], ['Encrypted', tab.encrypted ? 'Yes' : 'No'],
  ].filter(([, v]) => v !== undefined && v !== null && v !== '');
  dialog('Document info', () => h('dl', { class: 'info' }, rows.map(([k, v]) => [h('dt', {}, k), h('dd', {}, String(v))])), { sheet: true });
}

// ---- keyboard ------------------------------------------------------------

export function readerKey(event) {
  if (!viewer || document.querySelector('dialog[open]')) return;
  const typing = event.target.closest('input, textarea, select');
  const mod = event.ctrlKey || event.metaKey;
  const key = event.key.toLowerCase();
  if (mod && key === 'f') { event.preventDefault(); openSearch(); }
  else if (mod && key === 's') { event.preventDefault(); saveCopy(); }
  else if (mod && key === 'p') { event.preventDefault(); printPdf(); }
  else if (typing) return;
  else if (mod && key === 'z' && ui.annotator.editing) { event.preventDefault(); if (event.shiftKey) ui.annotator.redo(); else ui.annotator.undo(); }
  else if (mod && key === 'y' && ui.annotator.editing) { event.preventDefault(); ui.annotator.redo(); }
  else if (mod) return;
  else if (key === 'delete' && ui.annotator.selected) ui.annotator.remove(ui.annotator.selected);
  else if (key === '+' || key === '=') viewer.zoomBy(1.2);
  else if (key === '-') viewer.zoomBy(1 / 1.2);
  else if (key === 'arrowleft' || (settings.layout === 'single' && key === 'pageup')) { event.preventDefault(); viewer.step(-1); }
  else if (key === 'arrowright' || (settings.layout === 'single' && key === 'pagedown')) { event.preventDefault(); viewer.step(1); }
  else if (key === 'escape') {
    if (searchState) closeSearch();
    else if (ui.annotator.editing) setEditing(false);
  }
}
