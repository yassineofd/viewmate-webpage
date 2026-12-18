// Edit Mode: the annotation tools, the overlay drawn on each page, undo/redo
// and the list of annotations. Items live in view space (see geometry.js).
import { h, s, button, dialog, promptDialog, snack, clearSnack, plural, emptyState } from './ui.js';
import * as store from './store.js';
import {
  bounds, hit, shift, mergeLineRects,
  NOTE_SIZE, MARKER_W, MARKER_H, TEXT_PADDING, TEXT_LINE_HEIGHT,
} from './geometry.js';
import { wrapText } from './export.js';
import { chooseSignature } from './signature.js';

export const TOOLS = [
  ['select', 'Select', 'select'], ['highlight', 'Highlight', 'highlight'], ['underline', 'Underline', 'underline'],
  ['strikeout', 'Strike', 'strikeout'], ['ink', 'Draw', 'draw'], ['erase', 'Erase', 'erase'],
  ['marker', 'Pin', 'marker'], ['note', 'Note', 'note'], ['textBox', 'Text', 'text'], ['signature', 'Sign', 'sign'],
];

export const LABELS = {
  highlight: 'Highlight', underline: 'Underline', strikeout: 'Strikethrough', ink: 'Drawing',
  marker: 'Marker', note: 'Note', textBox: 'Text box', signature: 'Signature',
};

const COLORS = {
  highlight: ['#ffe066', '#8ce99a', '#74d0f1', '#faa2c1', '#ffc078'],
  other: ['#101820', '#d6336c', '#1c7ed6', '#2f9e44', '#e8590c'],
};

const DEFAULT_STYLE = {
  highlight: { color: '#ffe066', opacity: 1 },
  underline: { color: '#2f9e44', opacity: 1 },
  strikeout: { color: '#d6336c', opacity: 1 },
  ink: { color: '#1c7ed6', width: 2.5, opacity: 1 },
  marker: { color: '#e8590c', opacity: 1 },
  note: { color: '#ffe066', opacity: 1 },
  textBox: { color: '#101820', fontSize: 14, opacity: 1 },
};

const measureContext = document.createElement('canvas').getContext('2d');

export function textMeasure(fontSize) {
  measureContext.font = `${fontSize}px Helvetica, Arial, sans-serif`;
  return (text) => measureContext.measureText(text).width;
}

/** Picture of a text box, for characters the built-in PDF font lacks. */
export async function rasterizeText(a) {
  const k = 3;
  const canvas = h('canvas', { width: Math.ceil(a.w * k), height: Math.ceil(a.h * k) });
  const ctx = canvas.getContext('2d');
  ctx.scale(k, k);
  ctx.font = `${a.fontSize}px Helvetica, Arial, sans-serif`;
  ctx.fillStyle = a.color;
  const rtl = /[֐-ࣿ]/.test(a.text);
  ctx.direction = rtl ? 'rtl' : 'ltr';
  wrapText(a.text, a.w - 2 * TEXT_PADDING, textMeasure(a.fontSize)).forEach((line, i) => {
    ctx.fillText(line, rtl ? a.w - TEXT_PADDING : TEXT_PADDING, TEXT_PADDING + i * a.fontSize * TEXT_LINE_HEIGHT + a.fontSize * 0.95);
  });
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  return new Uint8Array(await blob.arrayBuffer());
}

function textBoxSize(text, fontSize, maxWidth) {
  const measure = textMeasure(fontSize);
  const widest = Math.max(...text.split('\n').map(measure));
  const w = Math.max(40, Math.min(maxWidth, widest + 2 * TEXT_PADDING + 2));
  const lines = wrapText(text, w - 2 * TEXT_PADDING, measure).length;
  return { w, h: lines * fontSize * TEXT_LINE_HEIGHT + 2 * TEXT_PADDING };
}

export class Annotator {
  /**
   * @param {object} tab   reader tab: {id, items, undo, redo, encrypted}
   * @param {Function} viewer  returns the current Viewer
   * @param {Function} changed called after every change
   */
  constructor(tab, viewer, changed) {
    this.tab = tab;
    this.viewer = viewer;
    this.changed = changed;
    this.editing = false;
    this.visible = true;
    this.tool = 'highlight';
    this.styles = structuredClone(DEFAULT_STYLE);
    this.selected = null;
    this.draft = null;
  }

  get items() { return this.tab.items; }

  commit(items) {
    this.tab.undo.push(this.tab.items);
    if (this.tab.undo.length > 100) this.tab.undo.shift();
    this.tab.redo.length = 0;
    this.apply(items);
  }

  apply(items) {
    this.tab.items = items;
    if (!items.some((a) => a.id === this.selected)) this.selected = null;
    store.put('annotations', { id: this.tab.id, items }).catch(() => {});
    this.repaint();
    this.changed();
  }

  undo() {
    if (!this.tab.undo.length) return;
    this.tab.redo.push(this.tab.items);
    this.apply(this.tab.undo.pop());
  }

  redo() {
    if (!this.tab.redo.length) return;
    this.tab.undo.push(this.tab.items);
    this.apply(this.tab.redo.pop());
  }

  add(annotation) {
    const item = { id: crypto.randomUUID?.() ?? String(Date.now() + Math.random()), ...annotation };
    this.commit([...this.items, item]);
    return item;
  }

  remove(id) { this.commit(this.items.filter((a) => a.id !== id)); }

  replace(item) { this.commit(this.items.map((a) => (a.id === item.id ? item : a))); }

  repaint() {
    for (const page of this.viewer()?.pages ?? []) if (page.textDivs) this.paint(page);
  }

  /** (Re)draws the overlay of one rendered page. */
  paint(page) {
    page.el.querySelectorAll('.marks').forEach((el) => el.remove());
    const index = page.n - 1;
    const list = this.visible || this.editing ? this.items.filter((a) => a.page === index) : [];
    if (this.draft?.page === index) list.push(this.draft);
    if (!list.length) return;
    const viewBox = `0 0 ${page.width} ${page.height}`;
    const multiply = s('svg', { class: 'marks marks-multiply', viewBox });
    const normal = s('svg', { class: 'marks', viewBox });
    for (const a of list) (a.kind === 'highlight' ? multiply : normal).append(this.shape(a));
    const picked = list.find((a) => a.id === this.selected);
    if (picked && this.editing) {
      const b = bounds(picked);
      normal.append(s('rect', { class: 'selection', x: b.x - 2, y: b.y - 2, width: b.w + 4, height: b.h + 4, rx: 3 }));
      if (picked.kind === 'signature' || picked.kind === 'textBox') {
        normal.append(s('circle', { class: 'handle', cx: b.x + b.w + 2, cy: b.y + b.h + 2, r: 6 }));
      }
    }
    // Below the form layer so fields and links stay clickable when reading.
    const forms = page.el.querySelector('.annotationLayer');
    page.el.insertBefore(multiply, forms);
    page.el.insertBefore(normal, forms);
  }

  shape(a) {
    const g = s('g', { 'data-id': a.id, opacity: a.opacity ?? 1 });
    if (a.kind === 'highlight') {
      g.append(...a.rects.map((r) => s('rect', { x: r.x, y: r.y, width: r.w, height: r.h, fill: a.color })));
    } else if (a.kind === 'underline' || a.kind === 'strikeout') {
      const at = a.kind === 'underline' ? 0.93 : 0.55;
      g.append(...a.rects.map((r) => s('line', {
        x1: r.x, x2: r.x + r.w, y1: r.y + r.h * at, y2: r.y + r.h * at,
        stroke: a.color, 'stroke-width': Math.max(0.8, r.h * 0.07),
      })));
    } else if (a.kind === 'ink') {
      g.append(...a.strokes.map((stroke) => s('polyline', {
        points: (stroke.length === 1 ? [stroke[0], stroke[0]] : stroke).map((p) => `${p.x},${p.y}`).join(' '),
        fill: 'none', stroke: a.color, 'stroke-width': a.width, 'stroke-linecap': 'round', 'stroke-linejoin': 'round',
      })));
    } else if (a.kind === 'note') {
      g.append(
        s('rect', { x: a.x, y: a.y, width: NOTE_SIZE, height: NOTE_SIZE, rx: 3, fill: a.color, stroke: '#333', 'stroke-width': 0.8 }),
        ...[0.3, 0.5, 0.7].map((t) => s('line', { x1: a.x + 4, x2: a.x + NOTE_SIZE - 4, y1: a.y + NOTE_SIZE * t, y2: a.y + NOTE_SIZE * t, stroke: '#333', 'stroke-width': 1.2 })),
        s('title', {}, a.text ?? ''),
      );
    } else if (a.kind === 'marker') {
      const r = MARKER_W / 2;
      const cy = a.y - MARKER_H + r;
      g.append(
        s('path', { d: `M${a.x} ${a.y}C${a.x - r * 0.5} ${a.y - r} ${a.x - r} ${cy + r} ${a.x - r} ${cy}a${r} ${r} 0 0 1 ${2 * r} 0c0 ${r} -${r * 0.5} ${a.y - cy - r} -${r} ${a.y - cy}z`, fill: a.color, stroke: '#fff', 'stroke-width': 1 }),
        s('circle', { cx: a.x, cy, r: r * 0.35, fill: '#fff' }),
      );
    } else if (a.kind === 'textBox') {
      const rtl = /[֐-ࣿ]/.test(a.text);
      const text = s('text', { 'font-size': a.fontSize, fill: a.color, class: 'textbox', direction: rtl ? 'rtl' : 'ltr' });
      wrapText(a.text, a.w - 2 * TEXT_PADDING, textMeasure(a.fontSize)).forEach((line, i) => {
        text.append(s('tspan', {
          x: rtl ? a.x + a.w - TEXT_PADDING : a.x + TEXT_PADDING,
          y: a.y + TEXT_PADDING + i * a.fontSize * TEXT_LINE_HEIGHT + a.fontSize * 0.95,
        }, document.createTextNode(line)));
      });
      g.append(s('rect', { x: a.x, y: a.y, width: a.w, height: a.h, fill: 'transparent' }), text);
    } else if (a.kind === 'signature') {
      g.append(s('image', { x: a.x, y: a.y, width: a.w, height: a.h, href: a.image, preserveAspectRatio: 'none' }));
    }
    return g;
  }

  setEditing(editing) {
    this.editing = editing;
    this.selected = null;
    this.draft = null;
    this.repaint();
  }

  async setTool(tool) {
    if (tool === 'signature') {
      const signature = await chooseSignature();
      if (!signature) return false;
      this.signature = signature;
      snack('Tap the page where the signature should go.');
    }
    this.tool = tool;
    this.selected = null;
    this.repaint();
    return true;
  }

  // ---- pointer handling -------------------------------------------------

  locate(event) {
    const el = event.target.closest?.('.page');
    if (!el) return null;
    const page = this.viewer().pages[Number(el.dataset.page) - 1];
    const box = el.getBoundingClientRect();
    const scale = box.width / page.width;
    return { page, point: { x: (event.clientX - box.left) / scale, y: (event.clientY - box.top) / scale }, box, scale };
  }

  pointAt(event, { box, scale, page }) {
    return {
      x: Math.max(0, Math.min(page.width, (event.clientX - box.left) / scale)),
      y: Math.max(0, Math.min(page.height, (event.clientY - box.top) / scale)),
    };
  }

  topAt(page, point) {
    return [...this.items].reverse().find((a) => a.page === page.n - 1 && hit(a, point));
  }

  pointerDown(event) {
    if (!this.editing || event.button > 0) return;
    if (this.tool === 'highlight' || this.tool === 'underline' || this.tool === 'strikeout') return;
    if (this.tool === 'select' && event.target.closest('input, textarea, select, a')) return;
    const at = this.locate(event);
    if (!at) return;
    const { page, point } = at;
    const index = page.n - 1;
    const style = this.styles[this.tool];

    if (this.tool === 'ink') {
      event.preventDefault();
      this.draft = { id: 'draft', page: index, kind: 'ink', ...style, strokes: [[point]] };
      this.drag(event, (e) => {
        this.draft.strokes[0].push(this.pointAt(e, at));
        this.paint(page);
      }, (cancelled) => {
        const { id, ...stroke } = this.draft;
        this.draft = null;
        if (!cancelled) this.add(stroke);
        else this.paint(page);
      });
    } else if (this.tool === 'erase') {
      event.preventDefault();
      const doomed = new Set();
      const erase = (e) => {
        const found = this.topAt(page, this.pointAt(e, at));
        if (!found) return;
        doomed.add(found.id);
        page.el.querySelectorAll(`[data-id="${found.id}"]`).forEach((el) => el.setAttribute('opacity', '0.2'));
      };
      erase(event);
      this.drag(event, erase, () => {
        if (doomed.size) this.commit(this.items.filter((a) => !doomed.has(a.id)));
      });
    } else if (this.tool === 'select') {
      this.selectDown(event, at);
    } else {
      // Placed tools act on release, so a scroll gesture doesn't drop one.
      this.drag(event, () => {}, (cancelled, up) => {
        if (cancelled || Math.hypot(up.clientX - event.clientX, up.clientY - event.clientY) > 8) return;
        this.place(page, point);
      });
    }
  }

  selectDown(event, at) {
    const { page, point } = at;
    const current = this.items.find((a) => a.id === this.selected && a.page === page.n - 1);
    let resizing = false;
    if (current && (current.kind === 'signature' || current.kind === 'textBox')) {
      const b = bounds(current);
      resizing = Math.hypot(point.x - b.x - b.w - 2, point.y - b.y - b.h - 2) < 14 / at.scale + 4;
    }
    const target = resizing ? current : this.topAt(page, point);
    this.selected = target?.id ?? null;
    this.repaint();
    this.changed();
    if (!target) return;
    event.preventDefault();
    let moved = null;
    this.drag(event, (e) => {
      const to = this.pointAt(e, at);
      const dx = to.x - point.x;
      const dy = to.y - point.y;
      if (!moved && Math.hypot(dx, dy) < 2) return;
      // Text markup belongs to its text and cannot be dragged.
      if (target.rects) return;
      if (resizing && target.kind === 'signature') {
        const w = Math.max(20, target.w + dx);
        moved = { ...target, w, h: (w / target.w) * target.h };
      } else if (resizing) {
        const w = Math.max(40, target.w + dx);
        moved = { ...target, w, h: textBoxSize(target.text, target.fontSize, w).h };
      } else {
        moved = shift(target, dx, dy);
      }
      const saved = this.tab.items;
      this.tab.items = saved.map((a) => (a.id === target.id ? moved : a));
      this.paint(page);
      this.tab.items = saved;
    }, (cancelled) => {
      if (moved && !cancelled) this.replace(moved);
      else this.repaint();
    });
  }

  drag(start, onMove, onEnd) {
    const move = (e) => { if (e.pointerId === start.pointerId) onMove(e); };
    const end = (e) => {
      if (e.pointerId !== start.pointerId) return;
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', end);
      removeEventListener('pointercancel', end);
      onEnd(e.type === 'pointercancel', e);
    };
    addEventListener('pointermove', move);
    addEventListener('pointerup', end);
    addEventListener('pointercancel', end);
  }

  async place(page, point) {
    const index = page.n - 1;
    const tool = this.tool;
    const style = this.styles[tool];
    if (tool === 'marker') {
      this.add({ page: index, kind: 'marker', ...style, x: point.x, y: point.y, text: '' });
    } else if (tool === 'note') {
      const text = await promptDialog('New note', { label: 'Note', multiline: true, confirmLabel: 'Add note' });
      if (text?.trim()) this.add({ page: index, kind: 'note', ...style, x: point.x, y: point.y, text: text.trim() });
    } else if (tool === 'textBox') {
      const text = await promptDialog('Add text', { label: 'Text', multiline: true, confirmLabel: 'Add' });
      if (!text?.trim()) return;
      const size = textBoxSize(text.trim(), style.fontSize, Math.max(60, page.width - point.x - 8));
      this.add({ page: index, kind: 'textBox', ...style, x: Math.min(point.x, page.width - size.w), y: point.y, ...size, text: text.trim() });
    } else if (tool === 'signature' && this.signature) {
      const w = Math.min(160, page.width * 0.4);
      const height = w * this.signature.ratio;
      const item = this.add({
        page: index, kind: 'signature', image: this.signature.image, opacity: 1,
        x: Math.max(0, Math.min(page.width - w, point.x - w / 2)),
        y: Math.max(0, Math.min(page.height - height, point.y - height / 2)), w, h: height,
      });
      clearSnack();
      this.tool = 'select';
      this.selected = item.id;
      this.repaint();
      this.changed();
    }
  }

  /** Turns the current text selection into highlight / underline / strikeout. */
  markSelection() {
    const kind = this.tool;
    if (!this.editing || !['highlight', 'underline', 'strikeout'].includes(kind)) return;
    const selection = getSelection();
    if (!selection.rangeCount || selection.isCollapsed) return;
    const made = [];
    const viewer = this.viewer();
    for (let r = 0; r < selection.rangeCount; r++) {
      const range = selection.getRangeAt(r);
      for (const page of viewer.pages) {
        if (!page.textDivs || !range.intersectsNode(page.el)) continue;
        const box = page.el.getBoundingClientRect();
        const scale = box.width / page.width;
        const rects = [];
        for (const div of page.textDivs) {
          const node = div.firstChild;
          if (!node || !range.intersectsNode(node)) continue;
          const part = document.createRange();
          part.setStart(node, node === range.startContainer ? range.startOffset : 0);
          part.setEnd(node, node === range.endContainer ? range.endOffset : node.length);
          if (part.collapsed) continue;
          for (const c of part.getClientRects()) {
            rects.push({ x: (c.left - box.left) / scale, y: (c.top - box.top) / scale, w: c.width / scale, h: c.height / scale });
          }
        }
        const lines = mergeLineRects(rects);
        if (lines.length) {
          made.push({
            id: crypto.randomUUID?.() ?? String(Date.now() + Math.random()),
            page: page.n - 1, kind, ...this.styles[kind], rects: lines,
            text: selection.toString().trim().slice(0, 500),
          });
        }
      }
    }
    selection.removeAllRanges();
    if (made.length) this.commit([...this.items, ...made]);
  }

  async editSelected() {
    const item = this.items.find((a) => a.id === this.selected);
    if (!item) return;
    const text = await promptDialog(item.kind === 'textBox' ? 'Edit text' : 'Note', {
      label: item.kind === 'textBox' ? 'Text' : 'Note', value: item.text ?? '', multiline: true, confirmLabel: 'Save',
    });
    if (text === undefined) return;
    if (item.kind === 'textBox') {
      if (!text.trim()) return this.remove(item.id);
      this.replace({ ...item, text: text.trim(), ...textBoxSize(text.trim(), item.fontSize, item.w) });
    } else {
      this.replace({ ...item, text: text.trim() });
    }
  }

  // ---- style strip and list --------------------------------------------

  styleStrip() {
    const item = this.items.find((a) => a.id === this.selected);
    const kind = this.tool === 'select' ? item?.kind : this.tool;
    const hint = {
      select: 'Tap an annotation to move or edit it.',
      erase: 'Tap or drag over annotations to erase them.',
      signature: 'Tap the page to place your signature.',
    };
    const strip = h('div', { class: 'style-strip' });
    const current = item ?? this.styles[this.tool];
    const restyle = (change) => {
      if (item) this.replace({ ...item, ...change });
      else {
        Object.assign(this.styles[this.tool], change);
        this.changed();
      }
    };
    if (kind && this.styles[kind]) {
      const palette = kind === 'highlight' || kind === 'note' ? COLORS.highlight : COLORS.other;
      strip.append(...palette.map((color) => h('button', {
        type: 'button', class: 'swatch', style: { '--swatch': color }, 'aria-label': `Colour ${color}`,
        'aria-pressed': String(current.color === color), onclick: () => restyle({ color }),
      })));
      if (kind === 'ink') {
        strip.append(h('label', { class: 'range' }, 'Width', h('input', {
          type: 'range', min: '1', max: '12', step: '0.5', value: String(current.width),
          onchange: (e) => restyle({ width: Number(e.target.value) }),
        })));
      }
      if (kind === 'textBox') {
        strip.append(h('label', { class: 'range' }, 'Size', h('input', {
          type: 'range', min: '8', max: '40', value: String(current.fontSize),
          onchange: (e) => {
            const fontSize = Number(e.target.value);
            restyle(item ? { fontSize, ...textBoxSize(item.text, fontSize, Math.max(item.w, 40)) } : { fontSize });
          },
        })));
      }
    }
    if (item) {
      if (['note', 'textBox', 'marker'].includes(item.kind)) {
        strip.append(button(item.kind === 'textBox' ? 'Edit text' : 'Note', { kind: 'tonal', iconName: 'edit', onclick: () => this.editSelected() }));
      }
      strip.append(button('Delete', { kind: 'tonal', iconName: 'trash', onclick: () => this.remove(item.id) }));
    } else if (!strip.childElementCount) {
      strip.append(h('span', { class: 'muted' }, hint[this.tool] ?? ''));
    }
    return strip;
  }

  list() {
    return dialog(`Annotations (${this.items.length})`, (close) => {
      if (!this.items.length) {
        return emptyState('edit', 'Nothing marked yet', 'Highlights, notes and drawings you add appear here.');
      }
      const ordered = [...this.items].sort((a, b) => a.page - b.page);
      return [
        h('ul', { class: 'list' }, ordered.map((a) => h('li', {},
          h('button', {
            type: 'button', class: 'list-row',
            onclick: () => {
              close();
              const viewer = this.viewer();
              const b = bounds(a);
              viewer.goTo(a.page + 1, b.y / viewer.pages[a.page].height);
              if (this.editing) {
                this.tool = 'select';
                this.selected = a.id;
                this.repaint();
                this.changed();
              }
            },
          },
          h('span', { class: 'dot', style: { '--swatch': a.color ?? '#55657a' } }),
          h('span', {}, h('strong', {}, `${LABELS[a.kind]} · page ${a.page + 1}`), h('small', {}, a.text || ''))),
          button('Delete', { kind: 'text', onclick: (e) => { this.remove(a.id); e.target.closest('li').remove(); } })))),
        h('div', { class: 'dialog-actions' }, button(`Delete all ${plural(this.items.length, 'annotation')}`, {
          kind: 'text', onclick: () => { this.commit([]); close(); snack('Annotations removed.', { action: 'Undo', onAction: () => this.undo() }); },
        })),
      ];
    }, { sheet: true });
  }
}
