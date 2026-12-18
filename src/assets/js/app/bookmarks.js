// Page bookmarks with an optional title and note.
import { h, button, dialog, snack } from './ui.js';
import * as store from './store.js';

export async function bookmarksFor(docId) {
  return (await store.all('bookmarks')).filter((b) => b.docId === docId).sort((a, b) => a.page - b.page);
}

export async function toggleBookmark(tab, page) {
  const key = `${tab.id}:${page}`;
  const existing = await store.get('bookmarks', key);
  if (existing) {
    await store.remove('bookmarks', key);
    snack(`Bookmark removed from page ${page}.`, { action: 'Undo', onAction: () => store.put('bookmarks', existing) });
    return;
  }
  const bookmark = { key, docId: tab.id, docName: tab.name, page, title: '', note: '', created: Date.now() };
  await store.put('bookmarks', bookmark);
  snack(`Page ${page} bookmarked.`, { action: 'Add note', onAction: () => editBookmark(bookmark) });
}

export function editBookmark(bookmark) {
  return dialog(`Bookmark · page ${bookmark.page}`, (close) => {
    const title = h('input', { class: 'field', value: bookmark.title, maxlength: '80', 'aria-label': 'Title' });
    const note = h('textarea', { class: 'field', rows: '3', maxlength: '500', 'aria-label': 'Note' });
    note.value = bookmark.note;
    return h('form', {
      onsubmit: async (e) => {
        e.preventDefault();
        await store.put('bookmarks', { ...bookmark, title: title.value.trim(), note: note.value.trim() });
        close(true);
      },
    },
    h('label', { class: 'field-label' }, 'Title (optional)', title),
    h('label', { class: 'field-label' }, 'Note (optional)', note),
    h('div', { class: 'dialog-actions' },
      button('Delete', { kind: 'text', onclick: async () => { await store.remove('bookmarks', bookmark.key); close(true); } }),
      button('Save', { type: 'submit' })));
  });
}
