// Boot and hash routing.
import { h, icon, snack } from './ui.js';
import { applyTheme } from './theme.js';
import * as reader from './reader.js';
import { homeView, bookmarksView, settingsView } from './home.js';
import { organizeView, mergeView, splitView } from './pagetools.js';

const app = document.getElementById('app');
const main = document.getElementById('view');
const nav = document.getElementById('nav');

const NAV = [['#/', 'Home', 'home'], ['#/organize', 'Organize', 'grid'], ['#/merge', 'Merge', 'merge'], ['#/split', 'Split', 'split'], ['#/bookmarks', 'Bookmarks', 'bookmark'], ['#/settings', 'Settings', 'settings']];
const TOOLS = { '#/organize': organizeView, '#/merge': mergeView, '#/split': splitView };

let handoff = null; // a PDF passed from the reader to a page tool
let currentTool = null;
let current = '';

function go(hash, payload) {
  handoff = payload ?? null;
  if (location.hash === hash || (hash === '#/' && !location.hash)) route();
  else location.hash = hash;
}

function route() {
  const hash = location.hash || '#/';
  if (current === '#/reader') reader.leaveReader();
  current = hash;
  currentTool = null;
  document.querySelectorAll('dialog[open]').forEach((d) => d.close());
  app.dataset.route = hash.slice(2) || 'home';

  nav.replaceChildren(...NAV.map(([target, label, iconName]) => h('a', {
    href: target, 'aria-current': target === hash ? 'page' : null,
  }, h('span', { class: 'nav-icon' }, icon(iconName)), h('span', {}, label))),
  // Links out of the app; on small screens they live on the Home screen instead.
  h('span', { class: 'nav-out' },
    h('a', { href: nav.dataset.site, title: 'Back to the ViewMate website' }, h('span', { class: 'nav-icon' }, icon('globe')), h('span', {}, 'Website')),
    h('a', { href: nav.dataset.getApp, title: 'Get the Android app' }, h('span', { class: 'nav-icon' }, icon('download')), h('span', {}, 'Get app'))));

  // Each screen renders into a fresh element, so late async work of the
  // previous screen cannot paint over the new one.
  const root = h('div', { class: 'view' });
  main.replaceChildren(root);

  if (TOOLS[hash]) currentTool = TOOLS[hash](root, go, handoff);
  else if (hash === '#/reader') {
    reader.mountReader(root);
    reader.show();
  } else if (hash === '#/bookmarks') bookmarksView(root, go);
  else if (hash === '#/settings') settingsView(root, go);
  else homeView(root, go);
  handoff = null;
}

// Files can be dropped anywhere in the app.
let depth = 0;
const carriesFiles = (e) => [...(e.dataTransfer?.types ?? [])].includes('Files');
addEventListener('dragenter', (e) => { if (carriesFiles(e)) { depth++; app.classList.add('dropping'); } });
addEventListener('dragleave', (e) => { if (carriesFiles(e) && --depth <= 0) { depth = 0; app.classList.remove('dropping'); } });
addEventListener('dragover', (e) => { if (carriesFiles(e)) e.preventDefault(); });
addEventListener('drop', async (e) => {
  if (!carriesFiles(e)) return;
  e.preventDefault();
  depth = 0;
  app.classList.remove('dropping');
  const files = [...e.dataTransfer.files];
  const pdfs = files.filter((f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name));
  if (!pdfs.length) return snack('Only PDF files can be opened.', { error: true });
  if (currentTool) {
    currentTool.drop(await Promise.all(pdfs.map(async (f) => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) }))));
  } else {
    reader.openFiles(pdfs);
  }
});

addEventListener('keydown', (e) => { if (current === '#/reader') reader.readerKey(e); });
addEventListener('beforeunload', (e) => { if (reader.hasUnsavedForms()) e.preventDefault(); });
addEventListener('hashchange', route);

// "Open with" from an installed web app.
window.launchQueue?.setConsumer(async (params) => {
  const files = await Promise.all((params.files ?? []).map((f) => f.getFile()));
  if (files.length) reader.openFiles(files);
});

applyTheme();
reader.setNavigator(go);
route();
app.dataset.ready = 'true';
