// Small DOM helpers and the Material-style pieces the app is built from.
import { ICONS } from './icons.js';

/** h('button', {class:'x', onclick}, 'label', childNode) */
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key === 'class') el.className = value;
    else if (key === 'style' && typeof value === 'object') {
      for (const [p, v] of Object.entries(value)) el.style.setProperty(p, v);
    } else if (key in el && typeof value !== 'string') el[key] = value;
    else el.setAttribute(key, value === true ? '' : value);
  }
  el.append(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

const SVG = 'http://www.w3.org/2000/svg';

export function s(tag, attrs = {}, ...children) {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== null) el.setAttribute(k, v);
  el.append(...children.flat().filter(Boolean));
  return el;
}

export function icon(name) {
  const svg = s('svg', { viewBox: '0 0 24 24', class: 'icon', 'aria-hidden': 'true' });
  svg.innerHTML = ICONS[name] ?? '';
  return svg;
}

export function iconButton(name, label, onclick, extra = {}) {
  return h('button', { type: 'button', class: 'icon-btn', title: label, 'aria-label': label, onclick, ...extra }, icon(name));
}

export function button(label, { iconName, kind = 'filled', onclick, ...rest } = {}) {
  return h('button', { type: 'button', class: `btn btn-${kind}`, onclick, ...rest }, iconName && icon(iconName), h('span', {}, label));
}

let snackTimer;
export const clearSnack = () => document.getElementById('snackbar').replaceChildren();
export function snack(message, { error = false, action, onAction } = {}) {
  const host = document.getElementById('snackbar');
  clearTimeout(snackTimer);
  host.replaceChildren(
    h('div', { class: `snack${error ? ' snack-error' : ''}` },
      h('span', {}, message),
      action && h('button', { type: 'button', class: 'btn btn-text', onclick: () => { host.replaceChildren(); onAction(); } }, action)),
  );
  snackTimer = setTimeout(() => host.replaceChildren(), action ? 8000 : 4500);
}

/**
 * Modal dialog on top of <dialog>. `build(close)` returns the content; the
 * promise resolves with whatever close() was given (undefined on Escape).
 */
export function dialog(title, build, { sheet = false, wide = false } = {}) {
  return new Promise((resolve) => {
    const el = h('dialog', { class: `dialog${sheet ? ' sheet' : ''}${wide ? ' wide' : ''}` });
    let result;
    const close = (value) => { result = value; el.close(); };
    el.addEventListener('close', () => { el.remove(); resolve(result); });
    el.addEventListener('click', (e) => { if (e.target === el) close(); });
    el.append(h('div', { class: 'dialog-body' },
      h('header', { class: 'dialog-head' }, h('h2', {}, title), iconButton('close', 'Close', () => close())),
      build(close)));
    document.body.append(el);
    el.showModal();
  });
}

export function confirmDialog(title, message, confirmLabel, { destructive = false } = {}) {
  return dialog(title, (close) => [
    h('p', {}, message),
    h('div', { class: 'dialog-actions' },
      button('Cancel', { kind: 'text', onclick: () => close(false) }),
      button(confirmLabel, { kind: destructive ? 'danger' : 'filled', onclick: () => close(true) })),
  ]);
}

export function promptDialog(title, { label, value = '', multiline = false, type = 'text', confirmLabel = 'OK', note } = {}) {
  return dialog(title, (close) => {
    const input = h(multiline ? 'textarea' : 'input', { class: 'field', rows: multiline ? '4' : null, type: multiline ? null : type, 'aria-label': label });
    input.value = value;
    setTimeout(() => input.focus(), 0);
    return h('form', { onsubmit: (e) => { e.preventDefault(); close(input.value); } },
      h('label', { class: 'field-label' }, label, input),
      note && h('p', { class: 'muted' }, note),
      h('div', { class: 'dialog-actions' },
        button('Cancel', { kind: 'text', onclick: () => close() }),
        button(confirmLabel, { type: 'submit' })));
  });
}

/** Popup menu anchored to a button. items: {label, iconName, onclick, checked} | null */
export function menu(anchor, items) {
  document.querySelector('.menu')?.remove();
  const el = h('div', { class: 'menu', role: 'menu', popover: 'auto' },
    items.filter((i) => i !== false && i !== undefined).map((item) => (item === null
      ? h('hr', {})
      : h('button', {
        type: 'button', role: 'menuitem', disabled: item.disabled || null,
        onclick: () => { el.hidePopover(); item.onclick(); },
      }, icon(item.checked ? 'check' : item.iconName), h('span', {}, item.label)))));
  el.addEventListener('toggle', (e) => { if (e.newState === 'closed') el.remove(); });
  document.body.append(el);
  el.showPopover();
  const box = anchor.getBoundingClientRect();
  const { offsetWidth: w, offsetHeight: hh } = el;
  el.style.left = `${Math.max(8, Math.min(box.right - w, innerWidth - w - 8))}px`;
  el.style.top = `${box.bottom + hh + 8 > innerHeight ? Math.max(8, box.top - hh - 4) : box.bottom + 4}px`;
  el.querySelector('button')?.focus();
}

export function segmented(label, options, value, onChange) {
  const group = h('div', { class: 'segmented', role: 'radiogroup', 'aria-label': label });
  const paint = (current) => group.replaceChildren(...options.map(([key, text]) => h('button', {
    type: 'button', role: 'radio', 'aria-checked': String(key === current),
    onclick: () => { paint(key); onChange(key); },
  }, text)));
  paint(value);
  return group;
}

export function emptyState(iconName, title, message, ...actions) {
  return h('div', { class: 'empty' }, icon(iconName), h('h3', {}, title), h('p', {}, message), actions);
}

export function busy(message) {
  const label = h('span', {}, message);
  const el = h('dialog', { class: 'dialog busy' }, h('div', { class: 'spinner' }), label);
  el.addEventListener('cancel', (e) => e.preventDefault());
  document.body.append(el);
  el.showModal();
  return {
    update: (text) => { label.textContent = text; },
    done: () => { el.close(); el.remove(); },
  };
}

export function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1048576) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1048576).toFixed(1)} MB`;
}

export const pdfName = (name) => `${name.replace(/\.pdf$/i, '')}`;
export const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Saves bytes as a new file: the system "Save as" where available, else a download. */
export async function saveFile(name, parts, type = 'application/pdf') {
  const blob = new Blob(Array.isArray(parts) ? parts : [parts], { type });
  if (window.showSaveFilePicker) {
    try {
      const ext = name.slice(name.lastIndexOf('.'));
      const handle = await window.showSaveFilePicker({ suggestedName: name, types: [{ accept: { [type]: [ext] } }] });
      const writable = await handle.createWritable();
      await writable.write(blob);
      await writable.close();
      snack(`Saved ${handle.name}`);
      return true;
    } catch (error) {
      if (error.name === 'AbortError') return false;
      // Blocked (e.g. no user gesture left): fall through to a normal download.
    }
  }
  const url = URL.createObjectURL(blob);
  h('a', { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  snack(`Downloaded ${name}`);
  return true;
}

export function pickFiles({ multiple = false, accept = 'application/pdf,.pdf' } = {}) {
  return new Promise((resolve) => {
    const input = h('input', { type: 'file', accept, multiple, hidden: true, 'data-picker': true });
    input.addEventListener('change', () => { resolve([...input.files]); input.remove(); });
    input.addEventListener('cancel', () => { resolve([]); input.remove(); });
    document.body.append(input);
    input.click();
  });
}
