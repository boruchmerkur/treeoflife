// netlify/lib/sefaria.mjs — Torah sources for FACT., the torah.today way.
//
// The method is torah.today's own (netlify/functions/text.mjs and search.mjs in
// boruchmerkur/torah-today), carried over so a source in a debate resolves
// exactly as it does in the reader:
//   - one door to Sefaria (api/texts, context=0&commentary=0&pad=0);
//   - the same normRef for the shapes people actually type;
//   - the same whole-work guard: Sefaria answers an address it cannot read with
//     the WHOLE WORK and a 200, and that is refused, never passed off as the
//     passage;
//   - markup removed for display, and nothing else. The letters, nikud and
//     punctuation are Sefaria's, byte for byte. Nothing here rewrites,
//     "corrects" or normalises Torah text, and no one posting a point can type
//     or edit it: the server fetches it from the ref.
//
// Every source links to torah.today's reader: /mikraos/?ref=<ref>.

const UA = 'FACT/1.0 (debating platform; sources via torah.today method)';
export const READER = 'https://torah.today/mikraos/?ref=';

// A debate quotes a passage, not a book. Larger than this and the poster is
// asked for a narrower ref. Refused, never cut: a truncated quote is an edited one.
export const MAX_SEGMENTS = 12;
export const MAX_CHARS = 2500;

export class SourceError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

// Markup out, text untouched (torah.today text.mjs `clean`, then any tag left).
export function clean(s) {
  if (typeof s !== 'string') return '';
  return s
    .replace(/<sup[^>]*class="footnote-marker"[^>]*>.*?<\/sup>/gs, '')
    .replace(/<i[^>]*class="footnote"[^>]*>.*?<\/i>/gs, '')
    .replace(/<i\s[^>]*data-[^>]*>\s*<\/i>/gs, '')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

// torah.today text.mjs `normRef` (keep in step with it).
const ROMAN = { i: 1, ii: 2, iii: 3, iv: 4, v: 5, vi: 6, vii: 7, viii: 8, ix: 9, x: 10, xi: 11, xii: 12, xiii: 13, xiv: 14, xv: 15 };
export function normRef(ref) {
  let r = String(ref || '').trim();
  r = r.replace(/[,;]?\s*s\.?\s*v\.?[\s ].*$/i, '').trim();
  r = r.replace(/[–—]/g, '-');
  r = r.replace(/\s([ivxIVX]+):(?=\d)/g, (m, g) => { const n = ROMAN[g.toLowerCase()]; return n ? ' ' + n + ':' : m; });
  r = r.replace(/[(][^)\d]*[)]/g, ' ').trim();
  r = r.replace(/^(.*?on\s+([A-Za-z'’ ]+?))\s+\2\b/i, '$1');
  r = r.replace(/(\d+[ab]?:\d+(?:-\d+)?)\s*,\s*\d.*$/, '$1');
  r = r.replace(/[\s([{,;:.\-]+$/, '');
  return r.replace(/\s{2,}/g, ' ').trim();
}

async function sefaria(path) {
  const r = await fetch('https://www.sefaria.org/api/' + path, { headers: { 'User-Agent': UA } });
  if (!r.ok) throw new SourceError('The library didn’t answer. Try again.', 502);
  return r.json();
}

// "Where is it": a reference or a sefer typed in any form (torah.today search.mjs byName).
export async function findRefs(q) {
  q = String(q || '').trim().slice(0, 120);
  if (!q) return [];
  const j = await sefaria('name/' + encodeURIComponent(q) + '?limit=10');
  const items = [];
  if (j.is_ref && j.ref) items.push({ kind: 'ref', ref: j.ref, title: j.ref });
  const book = j.is_ref ? String(j.book || j.index || '') : '';
  for (const o of j.completion_objects || []) {
    if (!o || !o.title || (o.type !== 'ref' && o.type !== 'Index')) continue;
    const key = o.key || o.title;
    if (book && key !== book && key.indexOf(book + ',') !== 0 && key.indexOf(book + ' ') !== 0) continue;
    if (items.some((x) => x.ref === key)) continue;
    items.push({ kind: 'book', ref: key, title: o.title });
    if (items.length >= 8) break;
  }
  return items;
}

const flat = (x) => (Array.isArray(x) ? x.flat(9) : typeof x === 'string' ? [x] : []);

// The passage itself, verbatim, or a clear refusal.
export async function getSource(rawRef) {
  const ref = normRef(String(rawRef || '').slice(0, 200)).slice(0, 160);
  if (!ref) throw new SourceError('Choose a source first.');
  const j = await sefaria('texts/' + encodeURIComponent(ref) + '?context=0&commentary=0&pad=0');
  if (j.error) throw new SourceError('That source wasn’t found. Check the reference.', 404);

  // The whole-work guard (torah.today text.mjs): asked for a place inside a
  // work, got back only the work's name -> the address did not parse.
  const askedInside = /[\s,:](\d+[ab]?)(:\d+)?(-[\d:ab]+)?[\s)\].,;:]*$/.test(ref);
  if (!/\d/.test(String(j.ref || ''))) {
    throw new SourceError(askedInside
      ? 'The library couldn’t read that address. Check the reference.'
      : 'That’s a whole book. Pick a chapter, verse or daf — for example “Berakhot 2a:1”.');
  }

  const he = flat(j.he).map(clean);
  const en = flat(j.text).map(clean);
  const n = Math.max(he.length, en.length);
  const rows = [];
  for (let i = 0; i < n; i++) {
    const h = he[i] || '', e = en[i] || '';
    if (h || e) rows.push({ he: h, en: e });
  }
  if (!rows.length) throw new SourceError('No text was found for that source.', 404);
  const chars = rows.reduce((s, r) => s + r.he.length + r.en.length, 0);
  if (rows.length > MAX_SEGMENTS || chars > MAX_CHARS * 2) {
    throw new SourceError('That passage is long. Pick a few lines — for example “' + String(j.ref) + ':1-3” — so the quote stays whole.');
  }
  const enRef = String(j.ref);
  return {
    ref: enRef,
    heRef: String(j.heRef || enRef),
    he: rows.map((r) => r.he),
    en: rows.some((r) => r.en) ? rows.map((r) => r.en) : null,
    link: READER + encodeURIComponent(enRef),
  };
}
