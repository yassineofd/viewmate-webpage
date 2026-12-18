// Everything ViewMate remembers, kept in this browser only (IndexedDB and
// localStorage). Nothing is ever sent to a server.

const DEFAULTS = { theme: 'system', remember: true, appearance: 'light', layout: 'continuous', spread: false, fit: 'width', speed: 1, voice: '' };

export const settings = { ...DEFAULTS, ...readSettings() };

function readSettings() {
  try {
    return JSON.parse(localStorage.getItem('viewmate.settings')) ?? {};
  } catch {
    return {};
  }
}

export function setSetting(key, value) {
  settings[key] = value;
  try {
    localStorage.setItem('viewmate.settings', JSON.stringify(settings));
  } catch { /* private mode: the setting just lasts for this visit */ }
}

const STORES = { docs: 'id', files: 'id', bookmarks: 'key', annotations: 'id', signatures: 'id' };
const memory = Object.fromEntries(Object.keys(STORES).map((n) => [n, new Map()]));
let opening;

// Resolves null when storage is unavailable; the app then works from memory.
function database() {
  opening ??= new Promise((resolve) => {
    try {
      const request = indexedDB.open('viewmate', 1);
      request.onupgradeneeded = () => {
        for (const [name, keyPath] of Object.entries(STORES)) request.result.createObjectStore(name, { keyPath });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return opening;
}

async function run(name, mode, work) {
  const db = await database();
  if (!db) return undefined;
  return new Promise((resolve, reject) => {
    const tx = db.transaction(name, mode);
    const request = work(tx.objectStore(name));
    tx.oncomplete = () => resolve(request?.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export async function get(name, key) {
  return (await database()) ? run(name, 'readonly', (s) => s.get(key)) : memory[name].get(key);
}

export async function all(name) {
  return (await database()) ? run(name, 'readonly', (s) => s.getAll()) : [...memory[name].values()];
}

export async function put(name, value) {
  if (!(await database())) return void memory[name].set(value[STORES[name]], value);
  await run(name, 'readwrite', (s) => s.put(value));
}

export async function remove(name, key) {
  if (!(await database())) return void memory[name].delete(key);
  await run(name, 'readwrite', (s) => s.delete(key));
}

export async function clear(name) {
  if (!(await database())) return void memory[name].clear();
  await run(name, 'readwrite', (s) => s.clear());
}

const MAX_RECENTS = 12;
const MAX_STORED_BYTES = 60 * 1024 * 1024;

/** Records that a PDF was opened; keeps its bytes so it can be reopened. */
export async function rememberDocument(doc, bytes) {
  const previous = await get('docs', doc.id);
  if (!settings.remember && !previous?.favorite) return previous;
  const entry = { favorite: false, lastPage: 1, ...previous, ...doc, lastOpened: Date.now() };
  await put('docs', entry);
  if (bytes.length <= MAX_STORED_BYTES) {
    try {
      await put('files', { id: doc.id, blob: new Blob([bytes], { type: 'application/pdf' }) });
    } catch { /* out of space: the entry stays, reopening asks for the file */ }
  }
  const docs = (await all('docs')).filter((d) => !d.favorite).sort((a, b) => b.lastOpened - a.lastOpened);
  for (const old of docs.slice(MAX_RECENTS)) await forgetDocument(old.id);
  return entry;
}

export async function updateDocument(id, changes) {
  const entry = await get('docs', id);
  if (entry) await put('docs', { ...entry, ...changes });
}

export async function forgetDocument(id) {
  await remove('docs', id);
  await remove('files', id);
}

export async function clearRecents() {
  for (const d of await all('docs')) if (!d.favorite) await forgetDocument(d.id);
}

export async function clearEverything() {
  for (const name of Object.keys(STORES)) await clear(name);
  try {
    localStorage.removeItem('viewmate.settings');
  } catch { /* nothing stored */ }
  Object.assign(settings, DEFAULTS);
}
