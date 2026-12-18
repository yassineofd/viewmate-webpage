// Shapes and hit testing for annotations, in view space (PDF points, top-left
// origin). Shared by the on-screen overlay and the PDF export.

export const NOTE_SIZE = 20;
export const MARKER_W = 18;
export const MARKER_H = 26;
export const TEXT_PADDING = 3;
export const TEXT_LINE_HEIGHT = 1.25;

export function bounds(a) {
  if (a.rects) return union(a.rects);
  if (a.strokes) {
    const half = a.width / 2 + 1;
    const xs = a.strokes.flatMap((s) => s.map((p) => p.x));
    const ys = a.strokes.flatMap((s) => s.map((p) => p.y));
    const x = Math.min(...xs) - half;
    const y = Math.min(...ys) - half;
    return { x, y, w: Math.max(...xs) + half - x, h: Math.max(...ys) + half - y };
  }
  if (a.kind === 'note') return { x: a.x - 1, y: a.y - 1, w: NOTE_SIZE + 2, h: NOTE_SIZE + 2 };
  if (a.kind === 'marker') return { x: a.x - MARKER_W / 2 - 1, y: a.y - MARKER_H - 1, w: MARKER_W + 2, h: MARKER_H + 2 };
  return { x: a.x, y: a.y, w: a.w, h: a.h };
}

export function union(rects) {
  const x = Math.min(...rects.map((r) => r.x));
  const y = Math.min(...rects.map((r) => r.y));
  return {
    x, y,
    w: Math.max(...rects.map((r) => r.x + r.w)) - x,
    h: Math.max(...rects.map((r) => r.y + r.h)) - y,
  };
}

function segmentDistance(p, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = dx * dx + dy * dy;
  const t = length ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length)) : 0;
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}

const inside = (p, r, slop) => p.x >= r.x - slop && p.x <= r.x + r.w + slop && p.y >= r.y - slop && p.y <= r.y + r.h + slop;

export function hit(a, p, slop = 4) {
  if (a.rects) return a.rects.some((r) => inside(p, r, slop));
  if (a.strokes) {
    return a.strokes.some((s) => s.some((q, i) => segmentDistance(p, q, s[i + 1] ?? q) <= a.width / 2 + slop));
  }
  return inside(p, bounds(a), slop);
}

/** A moved copy of the annotation. */
export function shift(a, dx, dy) {
  if (a.rects) return { ...a, rects: a.rects.map((r) => ({ ...r, x: r.x + dx, y: r.y + dy })) };
  if (a.strokes) return { ...a, strokes: a.strokes.map((s) => s.map((p) => ({ x: p.x + dx, y: p.y + dy }))) };
  return { ...a, x: a.x + dx, y: a.y + dy };
}

/** Merges the many small boxes a text selection produces into one per line. */
export function mergeLineRects(rects) {
  const lines = [];
  for (const r of [...rects].filter((q) => q.w > 0.5 && q.h > 0.5).sort((a, b) => a.y - b.y || a.x - b.x)) {
    const line = lines.find((l) => {
      const overlap = Math.min(l.y + l.h, r.y + r.h) - Math.max(l.y, r.y);
      const gap = Math.max(l.x, r.x) - Math.min(l.x + l.w, r.x + r.w);
      return overlap > 0.5 * Math.min(l.h, r.h) && gap < Math.max(l.h, r.h);
    });
    if (line) Object.assign(line, union([line, r]));
    else lines.push({ x: r.x, y: r.y, w: r.w, h: r.h });
  }
  return lines;
}
