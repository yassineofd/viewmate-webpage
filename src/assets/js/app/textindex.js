// Page text for search and read aloud. Pure functions.

/** Joins pdf.js text items into one string, remembering where each item starts. */
export function pageText(items) {
  let text = '';
  const starts = [];
  for (const item of items) {
    if (item.str === undefined) continue; // marked-content entries have no text layer element
    starts.push(text.length);
    text += item.str;
    if (item.hasEOL) text += '\n';
  }
  return { text, starts };
}

/** Lower-cases and strips accents, keeping a map back to the original offsets. */
export function normalize(text) {
  let out = '';
  const map = [];
  let at = 0;
  for (const char of text) {
    let plain = char.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
    if (/^\s$/u.test(char)) plain = ' ';
    for (let i = 0; i < plain.length; i++) {
      if (plain[i] === ' ' && out.endsWith(' ')) continue;
      out += plain[i];
      map.push(at);
    }
    at += char.length;
  }
  map.push(at);
  return { out, map };
}

/** All matches of `query` in `text`, as [start, end) offsets into `text`. */
export function findMatches(text, query) {
  const needle = normalize(query).out.trim();
  if (!needle) return [];
  const { out, map } = normalize(text);
  const matches = [];
  for (let at = out.indexOf(needle); at !== -1; at = out.indexOf(needle, at + needle.length)) {
    matches.push({ start: map[at], end: map[at + needle.length - 1] + 1 });
  }
  return matches;
}

/** Splits page text into sentences with their offsets. */
export function sentences(text) {
  const pieces = typeof Intl !== 'undefined' && Intl.Segmenter
    ? [...new Intl.Segmenter(undefined, { granularity: 'sentence' }).segment(text.replace(/\n/g, ' '))].map((s) => [s.index, s.segment])
    : [...text.matchAll(/[^.!?]+[.!?]*\s*/g)].map((m) => [m.index, m[0]]);
  const out = [];
  for (const [index, segment] of pieces) {
    // Very long "sentences" (tables, lists) are cut so speech stays responsive.
    for (let from = 0; from < segment.length;) {
      let to = Math.min(segment.length, from + 240);
      if (to < segment.length) {
        const space = segment.lastIndexOf(' ', to);
        if (space > from + 80) to = space + 1;
      }
      const part = segment.slice(from, to);
      if (/[\p{L}\p{N}]/u.test(part)) {
        const lead = part.length - part.trimStart().length;
        out.push({ start: index + from + lead, end: index + from + part.trimEnd().length, text: part.trim() });
      }
      from = to;
    }
  }
  return out;
}

export function snippet(text, start, end, around = 40) {
  const from = Math.max(0, start - around);
  const to = Math.min(text.length, end + around);
  const clean = (s) => s.replace(/\s+/g, ' ');
  return {
    before: (from > 0 ? '…' : '') + clean(text.slice(from, start)),
    match: clean(text.slice(start, end)),
    after: clean(text.slice(end, to)) + (to < text.length ? '…' : ''),
  };
}
