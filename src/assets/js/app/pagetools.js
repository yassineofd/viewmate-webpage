// Organize pages, merge and split. Results are always new files.
import {
  h, icon, iconButton, button, segmented, snack, busy, emptyState, confirmDialog,
  pickFiles, saveFile, pdfName, formatSize, plural,
} from './ui.js';
import { openPdf, renderThumbnail, OpenCancelled } from './loader.js';
import { buildPdf, splitPdf, parseRanges, everyPage, equalParts, keepsWholeBase, EncryptedPdfError } from './pdfops.js';
import { zipParts } from './zip.js';

async function readFile(file) {
  return { bytes: new Uint8Array(await file.arrayBuffer()), name: file.name };
}

async function loadSource({ bytes, name }) {
  try {
    const { pdf } = await openPdf(bytes, name);
    const info = (await pdf.getMetadata().catch(() => null))?.info ?? {};
    if (info.EncryptFilterName) {
      pdf.loadingTask.destroy();
      snack(`${name} is encrypted. Page tools on the web can't rewrite encrypted PDFs; the Android app can.`, { error: true });
      return null;
    }
    return { bytes, name, pdf, thumbs: new Map() };
  } catch (error) {
    if (!(error instanceof OpenCancelled)) snack(`Couldn't open ${name}.`, { error: true });
    return null;
  }
}

function reportFailure(error) {
  console.error(error);
  snack(error instanceof EncryptedPdfError ? error.message : 'Something went wrong. Your original files are unchanged.', { error: true });
}

function toolHeader(go, title, ...actions) {
  return h('header', { class: 'topbar' },
    iconButton('back', 'Back', () => go('#/')),
    h('div', { class: 'topbar-title' }, h('h1', {}, title)),
    actions);
}

function chooser(iconName, title, message, label, onFiles, multiple = false) {
  return h('div', { class: 'tool-body' }, h('div', { class: 'dropzone', 'data-drop': true },
    emptyState(iconName, title, message, button(label, {
      iconName: 'open', onclick: async () => {
        const files = await pickFiles({ multiple });
        if (files.length) onFiles(await Promise.all(files.map(readFile)));
      },
    }), h('p', { class: 'muted' }, 'Or drop files here. Nothing is uploaded.'))));
}

function thumb(source, page, rotate = 0) {
  const box = h('span', { class: 'thumb-box' });
  const key = `${page}:${rotate}`;
  const observer = new IntersectionObserver((entries) => {
    if (!entries.some((e) => e.isIntersecting)) return;
    observer.disconnect();
    if (!source.thumbs.has(key)) source.thumbs.set(key, renderThumbnail(source.pdf, page + 1, 150, rotate));
    source.thumbs.get(key).then((canvas) => {
      const copy = h('canvas', { width: canvas.width, height: canvas.height });
      copy.getContext('2d').drawImage(canvas, 0, 0);
      box.replaceChildren(copy);
    }).catch(() => {});
  }, { rootMargin: '400px' });
  observer.observe(box);
  return box;
}

// ---- organize --------------------------------------------------------------

export function organizeView(root, go, initial) {
  let sources = [];
  let plan = [];
  let undo = [];
  const selected = new Set();
  let dragging = null;
  let nextKey = 0;
  let edited = false;

  async function start(files) {
    const source = await loadSource(files[0]);
    if (!source) return;
    sources = [source];
    plan = Array.from({ length: source.pdf.numPages }, (_, page) => ({ key: nextKey++, src: 0, page, rotate: 0 }));
    undo = [];
    selected.clear();
    edited = false;
    render();
  }

  function change(next) {
    undo.push(plan);
    plan = next;
    edited = true;
    render();
  }

  const targets = () => plan.filter((p) => selected.has(p.key));

  function rotate(items) {
    const keys = new Set(items.map((p) => p.key));
    change(plan.map((p) => (keys.has(p.key) ? { ...p, rotate: (p.rotate + 90) % 360 } : p)));
  }

  function remove(items) {
    const keys = new Set(items.map((p) => p.key));
    if (keys.size >= plan.length) return snack('A PDF needs at least one page.', { error: true });
    for (const key of keys) selected.delete(key);
    change(plan.filter((p) => !keys.has(p.key)));
  }

  function move(key, to) {
    const next = [...plan];
    const from = next.findIndex((p) => p.key === key);
    if (from < 0 || to < 0 || to >= next.length || from === to) return;
    next.splice(to, 0, ...next.splice(from, 1));
    change(next);
  }

  async function insert() {
    const files = await pickFiles();
    if (!files.length) return;
    const source = await loadSource(await readFile(files[0]));
    if (!source) return;
    const src = sources.push(source) - 1;
    const pages = Array.from({ length: source.pdf.numPages }, (_, page) => ({ key: nextKey++, src, page, rotate: 0 }));
    const picked = plan.map((p, i) => (selected.has(p.key) ? i : -1)).filter((i) => i >= 0);
    const at = picked.length ? picked.at(-1) + 1 : plan.length;
    change([...plan.slice(0, at), ...pages, ...plan.slice(at)]);
    snack(`Inserted ${plural(pages.length, 'page')} from ${source.name}.`);
  }

  async function save(items, suffix) {
    const whole = keepsWholeBase(items, sources[0].pdf.numPages);
    if (!whole && !(await confirmDialog('Save a new PDF?',
      'Because some pages are left out, this builds a new PDF: bookmarks (table of contents) and fillable form fields are not carried over, and a digital signature would become invalid. Your original file is not changed.',
      'Continue'))) return;
    const wait = busy('Building your PDF…');
    try {
      const used = [...new Set(items.map((p) => p.src))];
      const bytes = await buildPdf(sources.map((s, i) => (i === 0 || used.includes(i) ? s.bytes : null)), items);
      wait.done();
      if (await saveFile(`${pdfName(sources[0].name)} (${suffix}).pdf`, bytes)) edited = false;
    } catch (error) {
      wait.done();
      reportFailure(error);
    }
  }

  function card(item, index) {
    const source = sources[item.src];
    const isSelected = selected.has(item.key);
    const toggle = () => {
      if (selected.has(item.key)) selected.delete(item.key);
      else selected.add(item.key);
      render();
    };
    return h('li', {
      class: `page-card${isSelected ? ' on' : ''}`, draggable: 'true', 'data-key': item.key,
      ondragstart: (e) => { dragging = item.key; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(item.key)); },
      ondragend: () => { dragging = null; },
      ondragover: (e) => { if (dragging !== null) e.preventDefault(); },
      ondrop: (e) => { if (dragging === null) return; e.preventDefault(); e.stopPropagation(); move(dragging, index); },
    },
    h('button', { type: 'button', class: 'page-pick', 'aria-pressed': String(isSelected), 'aria-label': `Page ${index + 1}`, onclick: toggle },
      thumb(source, item.page, item.rotate),
      h('span', { class: 'page-num' }, String(index + 1)),
      item.src > 0 && h('small', {}, `from ${pdfName(source.name)}`),
      isSelected && h('span', { class: 'tick' }, icon('check'))),
    h('span', { class: 'page-actions' },
      iconButton('prev', 'Move earlier', () => move(item.key, index - 1), { disabled: index === 0 }),
      iconButton('rotate', 'Rotate', () => rotate([item])),
      iconButton('trash', 'Remove page', () => remove([item])),
      iconButton('next', 'Move later', () => move(item.key, index + 1), { disabled: index === plan.length - 1 })));
  }

  function render() {
    if (!sources.length) {
      root.replaceChildren(toolHeader(go, 'Organize pages'),
        chooser('grid', 'Organize pages', 'Reorder, rotate, delete, extract or insert pages.', 'Choose PDF', start));
      return;
    }
    const scroll = root.querySelector('.tool-body')?.scrollTop ?? 0;
    const picked = targets();
    const body = h('div', { class: 'tool-body' },
      h('div', { class: 'tool-bar' },
        h('span', { class: 'muted', role: 'status' }, picked.length ? `${picked.length} selected` : `${plural(plan.length, 'page')} · tap to select, drag to reorder`),
        button(picked.length === plan.length ? 'Select none' : 'Select all', {
          kind: 'text', onclick: () => {
            if (selected.size === plan.length) selected.clear();
            else for (const p of plan) selected.add(p.key);
            render();
          },
        }),
        button('Rotate', { kind: 'tonal', iconName: 'rotate', disabled: !picked.length, onclick: () => rotate(picked) }),
        button('Remove', { kind: 'tonal', iconName: 'trash', disabled: !picked.length, onclick: () => remove(picked) }),
        button('Extract', { kind: 'tonal', iconName: 'extract', disabled: !picked.length, onclick: () => save(picked, 'extract') }),
        button('Insert PDF', { kind: 'tonal', iconName: 'plus', onclick: insert }),
        button('Undo', { kind: 'text', iconName: 'undo', disabled: !undo.length, onclick: () => { plan = undo.pop(); edited = undo.length > 0; render(); } })),
      h('ul', { class: 'page-grid' }, plan.map(card)));
    root.replaceChildren(
      toolHeader(go, pdfName(sources[0].name), button('Save as new PDF', { iconName: 'save', disabled: !edited, onclick: () => save(plan, 'organized') })),
      body);
    body.scrollTop = scroll;
  }

  render();
  if (initial) start([initial]);
  return { drop: (files) => (sources.length ? snack('Use "Insert PDF" to add pages from another file.') : start(files)) };
}

// ---- merge -----------------------------------------------------------------

export function mergeView(root, go, initial) {
  const items = [];
  let dragging = null;

  async function add(files) {
    for (const file of files) {
      const source = await loadSource(file);
      if (source) items.push(source);
    }
    render();
  }

  function move(from, to) {
    if (to < 0 || to >= items.length || from === to) return;
    items.splice(to, 0, ...items.splice(from, 1));
    render();
  }

  async function merge() {
    const wait = busy('Merging…');
    try {
      const plan = items.flatMap((source, src) => Array.from({ length: source.pdf.numPages }, (_, page) => ({ src, page })));
      const bytes = await buildPdf(items.map((s) => s.bytes), plan);
      wait.done();
      await saveFile(`${pdfName(items[0].name)} (merged).pdf`, bytes);
    } catch (error) {
      wait.done();
      reportFailure(error);
    }
  }

  function render() {
    if (!items.length) {
      root.replaceChildren(toolHeader(go, 'Merge PDFs'),
        chooser('merge', 'Merge PDFs', 'Join several PDFs into one, in the order you choose.', 'Choose PDFs', add, true));
      return;
    }
    const pages = items.reduce((n, s) => n + s.pdf.numPages, 0);
    root.replaceChildren(
      toolHeader(go, 'Merge PDFs', button('Merge', { iconName: 'merge', disabled: items.length < 2, onclick: merge })),
      h('div', { class: 'tool-body narrow' },
        h('p', { class: 'muted' }, `${plural(items.length, 'file')} · ${plural(pages, 'page')}. Drag to change the order.`),
        h('ol', { class: 'file-list' }, items.map((source, i) => h('li', {
          class: 'file-row', draggable: 'true',
          ondragstart: (e) => { dragging = i; e.dataTransfer.setData('text/plain', String(i)); },
          ondragend: () => { dragging = null; },
          ondragover: (e) => { if (dragging !== null) e.preventDefault(); },
          ondrop: (e) => { if (dragging === null) return; e.preventDefault(); e.stopPropagation(); move(dragging, i); },
        },
        icon('drag'),
        thumb(source, 0),
        h('span', { class: 'file-name' }, h('strong', {}, source.name), h('small', {}, `${plural(source.pdf.numPages, 'page')} · ${formatSize(source.bytes.length)}`)),
        iconButton('up', `Move ${source.name} up`, () => move(i, i - 1), { disabled: i === 0 }),
        iconButton('down', `Move ${source.name} down`, () => move(i, i + 1), { disabled: i === items.length - 1 }),
        iconButton('close', `Remove ${source.name}`, () => { items.splice(i, 1); render(); })))),
        button('Add PDFs', {
          kind: 'outlined', iconName: 'plus', onclick: async () => add(await Promise.all((await pickFiles({ multiple: true })).map(readFile))),
        }),
        h('p', { class: 'muted' }, 'The first PDF keeps its table of contents and form fields. Those of the other files are not carried over. Original files are not changed.')));
  }

  render();
  if (initial) add([initial]);
  return { drop: add };
}

// ---- split -----------------------------------------------------------------

export function splitView(root, go, initial) {
  let source = null;
  let mode = 'ranges';
  let ranges = '';
  let parts = 2;

  async function start(files) {
    source = await loadSource(files[0]);
    if (!source) return;
    const count = source.pdf.numPages;
    ranges = count > 1 ? `1-${Math.ceil(count / 2)}, ${Math.ceil(count / 2) + 1}-${count}` : '1';
    render();
  }

  function groups() {
    const count = source.pdf.numPages;
    if (mode === 'every') return { groups: everyPage(count), error: null };
    if (mode === 'equal') return { groups: equalParts(count, parts), error: null };
    return parseRanges(ranges, count);
  }

  const label = (group) => (group.length === 1 ? `page ${group[0] + 1}` : `pages ${group[0] + 1}-${group.at(-1) + 1}`);

  async function split(list) {
    const wait = busy('Splitting…');
    try {
      const results = await splitPdf(source.bytes, list, (done, total) => wait.update(`Splitting… ${done} of ${total}`));
      wait.done();
      const base = pdfName(source.name);
      if (results.length === 1) return saveFile(`${base} (${label(list[0])}).pdf`, results[0]);
      const files = results.map((data, i) => ({ name: `${base} - ${String(i + 1).padStart(String(results.length).length, '0')} (${label(list[i])}).pdf`, data }));
      await saveFile(`${base} (split).zip`, zipParts(files), 'application/zip');
    } catch (error) {
      wait.done();
      reportFailure(error);
    }
  }

  function render() {
    if (!source) {
      root.replaceChildren(toolHeader(go, 'Split PDF'),
        chooser('split', 'Split PDF', 'Split by page ranges, every page or equal parts.', 'Choose PDF', start));
      return;
    }
    const count = source.pdf.numPages;
    const preview = h('div', {});
    const action = button('Split', { iconName: 'split', onclick: () => split(groups().groups) });
    const refresh = () => {
      const { groups: list, error } = groups();
      action.disabled = Boolean(error) || !list.length;
      preview.replaceChildren(error
        ? h('p', { class: 'error', role: 'alert' }, error)
        : h('div', {},
          h('p', { class: 'muted', role: 'status' }, `${plural(list.length, 'file')}${list.length > 1 ? ', downloaded together as a .zip' : ''}`),
          h('ul', { class: 'file-list' }, list.slice(0, 60).map((g, i) => h('li', { class: 'file-row' },
            thumb(source, g[0]),
            h('span', { class: 'file-name' }, h('strong', {}, `Part ${i + 1}`), h('small', {}, `${label(g)} · ${plural(g.length, 'page')}`)))),
          list.length > 60 && h('li', { class: 'muted' }, `…and ${list.length - 60} more`))));
    };
    const option = mode === 'ranges'
      ? h('label', { class: 'field-label' }, `Page ranges (1–${count}), one file per range`,
        h('input', { class: 'field', value: ranges, oninput: (e) => { ranges = e.target.value; refresh(); } }))
      : mode === 'equal'
        ? h('label', { class: 'field-label' }, 'Number of parts',
          h('input', { class: 'field', type: 'number', min: '2', max: String(count), value: String(parts), oninput: (e) => { parts = Number(e.target.value); refresh(); } }))
        : h('p', { class: 'muted' }, 'Each page becomes its own PDF.');
    root.replaceChildren(
      toolHeader(go, pdfName(source.name), action),
      h('div', { class: 'tool-body narrow' },
        segmented('Split mode', [['ranges', 'By ranges'], ['every', 'Every page'], ['equal', 'Equal parts']], mode, (v) => { mode = v; render(); }),
        option, preview,
        h('p', { class: 'muted' }, 'Bookmarks and fillable form fields are not carried into the parts. The original file is not changed.'),
        button('Choose another PDF', { kind: 'text', onclick: () => { source = null; render(); } })));
    refresh();
  }

  render();
  if (initial) start([initial]);
  return { drop: start };
}
