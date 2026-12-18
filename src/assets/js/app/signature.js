// Draw a signature, keep it on this device for reuse.
import { h, button, dialog, iconButton, snack } from './ui.js';
import * as store from './store.js';

/** Crops the drawing to its ink. Returns {image, ratio} or null when blank. */
function trim(canvas) {
  const { width, height } = canvas;
  const data = canvas.getContext('2d').getImageData(0, 0, width, height).data;
  let left = width;
  let top = height;
  let right = -1;
  let bottom = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] > 8) {
        if (x < left) left = x;
        if (x > right) right = x;
        if (y < top) top = y;
        if (y > bottom) bottom = y;
      }
    }
  }
  if (right < 0) return null;
  const pad = 6;
  const w = right - left + 1 + pad * 2;
  const hh = bottom - top + 1 + pad * 2;
  const out = h('canvas', { width: w, height: hh });
  out.getContext('2d').drawImage(canvas, pad - left, pad - top);
  return { image: out.toDataURL('image/png'), ratio: hh / w };
}

function pad(close) {
  const canvas = h('canvas', { class: 'signature-pad', width: 900, height: 360, 'aria-label': 'Signature drawing area' });
  const ctx = canvas.getContext('2d');
  let ink = '#101820';
  let last = null;
  const at = (e) => {
    const r = canvas.getBoundingClientRect();
    return [((e.clientX - r.left) * canvas.width) / r.width, ((e.clientY - r.top) * canvas.height) / r.height];
  };
  const line = (from, to) => {
    ctx.strokeStyle = ink;
    ctx.lineWidth = 6;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(...from);
    ctx.lineTo(...to);
    ctx.stroke();
  };
  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    last = at(e);
    line(last, [last[0] + 0.1, last[1]]);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!last) return;
    const next = at(e);
    line(last, next);
    last = next;
  });
  for (const type of ['pointerup', 'pointercancel']) canvas.addEventListener(type, () => { last = null; });

  const keep = h('input', { type: 'checkbox', checked: true });
  const colors = h('div', { class: 'style-strip' }, ['#101820', '#1c4fd6'].map((color) => h('button', {
    type: 'button', class: 'swatch', style: { '--swatch': color }, 'aria-label': color === '#101820' ? 'Black ink' : 'Blue ink',
    'aria-pressed': String(color === ink),
    onclick: (e) => {
      ink = color;
      for (const b of e.target.parentNode.children) b.setAttribute('aria-pressed', String(b === e.target));
    },
  })));

  return [
    canvas,
    colors,
    h('label', { class: 'check' }, keep, 'Keep on this device for next time'),
    h('p', { class: 'muted' }, 'A drawn signature is a picture of your handwriting, not a certificate-based digital signature.'),
    h('div', { class: 'dialog-actions' },
      button('Clear', { kind: 'text', onclick: () => ctx.clearRect(0, 0, canvas.width, canvas.height) }),
      button('Use signature', {
        onclick: async () => {
          const signature = trim(canvas);
          if (!signature) return snack('Draw your signature first.', { error: true });
          if (keep.checked) await store.put('signatures', { id: Date.now(), ...signature });
          close(signature);
        },
      })),
  ];
}

/** Resolves {image, ratio} or undefined. */
export async function chooseSignature() {
  const saved = await store.all('signatures');
  if (!saved.length) return dialog('Draw your signature', pad);
  return dialog('Your signatures', (close) => {
    const list = h('ul', { class: 'signature-list' }, saved.map((signature) => {
      const li = h('li', {},
        h('button', { type: 'button', class: 'signature-card', 'aria-label': 'Use this signature', onclick: () => close(signature) },
          h('img', { src: signature.image, alt: '' })),
        iconButton('trash', 'Delete this signature', async () => {
          await store.remove('signatures', signature.id);
          li.remove();
        }));
      return li;
    }));
    return [
      list,
      h('div', { class: 'dialog-actions' },
        button('Draw a new one', { kind: 'outlined', iconName: 'sign', onclick: async () => close(await dialog('Draw your signature', pad)) })),
    ];
  });
}
