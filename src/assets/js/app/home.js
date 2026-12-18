// Home, Bookmarks and Settings, laid out like the app's screens.
import {
  h, icon, iconButton, button, segmented, snack, menu, emptyState, confirmDialog,
  saveFile, formatSize, pdfName, plural,
} from './ui.js';
import * as store from './store.js';
import { settings, setSetting } from './store.js';
import { openBytes, pickAndOpen } from './reader.js';
import { editBookmark } from './bookmarks.js';
import { applyTheme } from './theme.js';

async function reopen(entry, page) {
  const file = await store.get('files', entry.id);
  if (!file) {
    snack('This PDF is not stored in the browser. Choose the file again.', { action: 'Open', onAction: pickAndOpen });
    return;
  }
  await openBytes(new Uint8Array(await file.blob.arrayBuffer()), entry.name, { page });
}

export async function homeView(root, go) {
  const docs = (await store.all('docs')).sort((a, b) => b.lastOpened - a.lastOpened);
  const redraw = () => homeView(root, go);

  const tile = (entry) => h('li', { class: 'doc-tile' },
    h('button', { type: 'button', class: 'doc-open', onclick: () => reopen(entry) },
      h('span', { class: 'doc-thumb' }, entry.thumb ? h('img', { src: entry.thumb, alt: '' }) : icon('open')),
      h('span', { class: 'doc-text' },
        h('strong', {}, pdfName(entry.name)),
        h('small', {}, entry.favorite && icon('starFill'),
          [plural(entry.pages, 'page'), formatSize(entry.size), entry.lastPage > 1 && `page ${entry.lastPage}`].filter(Boolean).join(' · ')))),
    iconButton('more', `More actions for ${entry.name}`, (e) => menu(e.currentTarget, [
      { label: 'Open', iconName: 'open', onclick: () => reopen(entry) },
      {
        label: entry.favorite ? 'Remove from favorites' : 'Add to favorites', iconName: entry.favorite ? 'starFill' : 'star',
        onclick: async () => { await store.updateDocument(entry.id, { favorite: !entry.favorite }); redraw(); },
      },
      {
        label: 'Save a copy', iconName: 'save', onclick: async () => {
          const file = await store.get('files', entry.id);
          if (file) saveFile(entry.name, file.blob);
          else snack('This PDF is not stored in the browser.', { error: true });
        },
      },
      { label: 'Remove from list', iconName: 'trash', onclick: async () => { await store.forgetDocument(entry.id); redraw(); } },
    ])));

  const favorites = docs.filter((d) => d.favorite);
  const recents = docs.filter((d) => !d.favorite);
  const tool = (label, iconName, hash) => button(label, { kind: 'tonal', iconName, onclick: () => go(hash) });

  root.replaceChildren(h('div', { class: 'screen', 'data-drop': true },
    h('header', { class: 'brand' },
      h('img', { src: '../assets/img/logo.png', alt: '', width: '48', height: '48' }),
      h('div', {}, h('h1', {}, 'ViewMate'), h('p', {}, 'All Your PDFs, One Easy View')),
      h('div', { class: 'brand-links' },
        h('a', { class: 'btn btn-text', href: document.getElementById('nav').dataset.site }, icon('globe'), h('span', {}, 'Website')),
        h('a', { class: 'btn btn-tonal', href: document.getElementById('nav').dataset.getApp }, icon('download'), h('span', {}, 'Get the app')))),
    h('div', { class: 'main-actions' },
      button('Open PDF', { iconName: 'open', onclick: pickAndOpen }),
      button('Fill & sign', { kind: 'outlined', iconName: 'sign', onclick: pickAndOpen })),
    h('p', { class: 'drop-hint' }, icon('shield'), 'Drop a PDF anywhere here. It is processed on this device and never uploaded.'),
    h('h2', { class: 'section' }, 'PDF tools'),
    h('div', { class: 'chips' },
      tool('Organize pages', 'grid', '#/organize'),
      tool('Split PDF', 'split', '#/split'),
      tool('Merge PDFs', 'merge', '#/merge')),
    favorites.length > 0 && [h('h2', { class: 'section' }, 'Favorites'), h('ul', { class: 'docs' }, favorites.map(tile))],
    recents.length > 0
      ? [
        h('div', { class: 'section-row' }, h('h2', { class: 'section' }, 'Recent'),
          button('Clear history', {
            kind: 'text', onclick: async () => {
              if (!(await confirmDialog('Clear recent history?',
                `This removes ${plural(recents.length, 'PDF')} from Recent and forgets where you stopped reading. Your files are not deleted, and favorites and bookmarks are kept.`,
                'Clear history', { destructive: true }))) return;
              await store.clearRecents();
              redraw();
            },
          })),
        h('ul', { class: 'docs' }, recents.map(tile)),
      ]
      : !favorites.length && emptyState('history', 'No recent PDFs', 'PDFs you open appear here, so you can pick up right where you left off.')));
}

export async function bookmarksView(root, go) {
  const marks = (await store.all('bookmarks')).sort((a, b) => b.created - a.created);
  const list = h('ul', { class: 'docs' });
  const filter = h('input', { class: 'field', type: 'search', placeholder: 'Filter bookmarks', 'aria-label': 'Filter bookmarks', oninput: () => paint() });
  function paint() {
    const q = filter.value.trim().toLowerCase();
    list.replaceChildren(...marks
      .filter((b) => !q || `${b.title} ${b.note} ${b.docName}`.toLowerCase().includes(q))
      .map((b) => h('li', { class: 'doc-tile' },
        h('button', {
          type: 'button', class: 'doc-open', onclick: async () => {
            const entry = await store.get('docs', b.docId);
            if (entry) reopen(entry, b.page);
            else snack(`Open "${b.docName}" again to jump to this bookmark.`, { action: 'Open', onAction: pickAndOpen });
          },
        },
        h('span', { class: 'doc-thumb' }, icon('bookmarkFill')),
        h('span', { class: 'doc-text' },
          h('strong', {}, b.title || `Page ${b.page}`),
          h('small', {}, `${pdfName(b.docName)} · page ${b.page}`),
          b.note && h('small', { class: 'note' }, b.note))),
        iconButton('edit', 'Edit bookmark', async () => { if (await editBookmark(b)) bookmarksView(root, go); }))));
  }
  root.replaceChildren(h('div', { class: 'screen' },
    h('h1', { class: 'screen-title' }, 'Bookmarks'),
    marks.length ? [filter, list] : emptyState('bookmark', 'No bookmarks yet', 'Open a PDF and use the bookmark button to mark a page.')));
  paint();
}

export function settingsView(root, go) {
  const row = (title, description, control) => h('div', { class: 'setting' },
    h('div', {}, h('strong', {}, title), description && h('p', { class: 'muted' }, description)), control);

  root.replaceChildren(h('div', { class: 'screen' },
    h('h1', { class: 'screen-title' }, 'Settings'),
    h('section', { class: 'card' },
      row('Theme', null, segmented('Theme', [['system', 'System'], ['light', 'Light'], ['dark', 'Dark']], settings.theme, (v) => { setSetting('theme', v); applyTheme(); })),
      row('Page colors', 'How pages look while reading. Files are not changed.',
        segmented('Page colors', [['light', 'Original'], ['night', 'Night'], ['inverted', 'Inverted']], settings.appearance, (v) => setSetting('appearance', v)))),
    h('section', { class: 'card' },
      row('Remember recent PDFs', 'Keeps a copy of recently opened PDFs in this browser so you can reopen them. Turn off on a shared computer.',
        segmented('Remember recent PDFs', [[true, 'On'], [false, 'Off']], settings.remember, async (v) => {
          setSetting('remember', v);
          if (!v) await store.clearRecents();
        })),
      row('Erase everything', 'Removes recents, favorites, bookmarks, annotations, signatures and settings from this browser.',
        button('Erase', {
          kind: 'danger', iconName: 'trash', onclick: async () => {
            if (!(await confirmDialog('Erase everything?', 'This cannot be undone. Files on your device are not affected.', 'Erase', { destructive: true }))) return;
            await store.clearEverything();
            applyTheme();
            settingsView(root, go);
            snack('Everything ViewMate stored in this browser was erased.');
          },
        }))),
    h('section', { class: 'card' },
      h('strong', {}, 'ViewMate for the web'),
      h('p', { class: 'muted' }, 'By OligoLabs. Your PDFs are processed in this browser and are never uploaded.'),
      h('p', { class: 'links' },
        h('a', { href: '../' }, 'About ViewMate'),
        h('a', { href: document.getElementById('nav').dataset.getApp }, 'Get the Android app'),
        h('a', { href: '../privacy.html' }, 'Privacy'),
        h('a', { href: '../licenses.html' }, 'Open-source licenses')))));
}
