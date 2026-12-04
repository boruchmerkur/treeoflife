// achim/core.mjs — the rules of ACHIM, in one place.
//
// ACHIM pairs a soldier with someone at home — a scholar who learns Torah in
// the soldier's merit, or a davener who prays for them — one to one, so each
// strengthens the other.
//
// The browser and the server both run this file:
//   - netlify/functions/achim-api.mjs runs every request through `Achim`
//     against Netlify Blobs, so sign-ups and pairings are shared and live;
//   - achim/index.html runs it against localStorage when the API can't be
//     reached (opened from disk, local preview) as a this-browser-only demo.
//
// Privacy, by design:
//   - No accounts, emails or phone numbers. Signing up returns a secret key;
//     the key (kept in the browser, or as a private link) is the only way in.
//     Only a hash of it is stored.
//   - There is no public list of anyone. The public sees totals only. A person
//     sees exactly one other person: their partner.
//   - Messages may not carry phone numbers, emails or links, and the page
//     warns never to share unit, base, location or timing.
//
// Storage is any object with
//   get(key)                     -> { data, etag } | null
//   put(key, data, {ifMatch, ifNew}) -> true if written, false if the condition failed
//   del(key)
// Keys: p/<id> person · k/<keyhash> → person id · x/<id> pair · queue · stats

export const LIMITS = {
  nameMax: 40, prayerNameMax: 60, noteMax: 300, commitMax: 140,
  msgMin: 2, msgMax: 500, msgsPerPair: 300,
  people: 20000,
};

export const ROLES = ['soldier', 'partner'];
export const WAYS = { learn: 'Learns Torah', daven: 'Davens / says Tehillim', both: 'Learns & davens' };
export const LANGS = { en: 'English', he: 'עברית', any: 'Either' };

// What each side can post. Each kind also bumps a shared counter.
export const KINDS = {
  partner: {
    note:    { label: 'A note',               count: null },
    learned: { label: 'I learned for you',    count: 'learned' },
    davened: { label: 'I davened for you',    count: 'davened' },
  },
  soldier: {
    note:    { label: 'A note',               count: null },
    request: { label: 'Please daven for me',  count: 'requests' },
    mitzvah: { label: 'A mitzvah in your merit', count: 'mitzvot' },
    safe:    { label: 'I’m OK',               count: null },
  },
};

export class RuleError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

/* ---------- small helpers ---------- */

function rand(n) {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const out = [];
  try {
    const b = crypto.getRandomValues(new Uint8Array(n));
    for (const x of b) out.push(abc[x % abc.length]);
  } catch {
    for (let i = 0; i < n; i++) out.push(abc[Math.floor(Math.random() * abc.length)]);
  }
  return out.join('');
}
export const uid = () => rand(12);
export const newKey = () => rand(32);
export const KEY_RE = /^[A-Za-z0-9]{32}$/;

// SHA-256 when the platform has it; a plain fallback only for the offline demo.
export async function hashKey(key) {
  try {
    const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('achim:' + key));
    return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
  } catch {
    let h = 2166136261;
    for (const c of 'achim:' + key) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619) >>> 0; }
    return 'f' + h.toString(16);
  }
}

const clean = (s, max) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, max);
const cleanBlock = (s, max) => String(s == null ? '' : s).replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, max);

// Contact details stay off the platform: no phones, emails or links.
export function contactProblem(text) {
  const t = String(text || '');
  if (/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(t)) return 'Please don’t share email addresses here.';
  if (/(https?:\/\/|www\.|\b[a-z0-9-]+\.(com|net|org|il|io|me|co)\b)/i.test(t)) return 'Please don’t share links here.';
  if (/(\+?\d[\d\s().-]{7,}\d)/.test(t) && (t.match(/\d/g) || []).length >= 8) return 'Please don’t share phone numbers here.';
  return '';
}

const langsMatch = (a, b) => a === 'any' || b === 'any' || a === b;

/* ---------- the public shapes ---------- */

function publicPerson(p) {
  if (!p) return null;
  const out = { role: p.role, name: p.name, prayerName: p.prayerName, note: p.note, lang: p.lang, since: p.createdAt };
  if (p.role === 'partner') { out.way = p.way; out.commitment = p.commitment; }
  else out.signedBy = p.signedBy;
  return out;
}

function pairView(pair, me, other) {
  const mine = pair.soldierId === me.id ? 'soldier' : 'partner';
  return {
    id: pair.id,
    since: pair.createdAt,
    flagged: !!pair.flagged,
    partner: publicPerson(other),
    tally: { ...pair.tally },
    messages: pair.messages.map((m) => ({ mine: m.from === mine, kind: m.kind, text: m.text, at: m.at })),
  };
}

/* ---------- the service ---------- */

export class Achim {
  constructor(store, { now = () => Date.now() } = {}) { this.s = store; this.now = now; }

  // read → change → conditional write; retry if someone wrote in between.
  async update(key, change, { create } = {}) {
    for (let attempt = 0; attempt < 8; attempt++) {
      const cur = await this.s.get(key);
      if (!cur && !create) throw new RuleError('Not found.', 404);
      const doc = cur ? cur.data : create();
      const result = await change(doc);
      const ok = cur ? await this.s.put(key, doc, { ifMatch: cur.etag }) : await this.s.put(key, doc, { ifNew: true });
      if (ok) return { doc, result };
      await new Promise((r) => setTimeout(r, 15 + Math.random() * 40 * (attempt + 1)));
    }
    throw new RuleError('Busy right now — please try again.', 409);
  }

  bump(changes) {
    return this.update('stats', (st) => {
      for (const [k, v] of Object.entries(changes)) st[k] = Math.max(0, (st[k] || 0) + v);
    }, { create: () => ({}) });
  }

  async personByKey(key) {
    if (!KEY_RE.test(String(key || ''))) throw new RuleError('That key isn’t valid.', 401);
    const ref = await this.s.get('k/' + await hashKey(key));
    if (!ref) throw new RuleError('We couldn’t find that sign-up. It may have been removed.', 401);
    const p = await this.s.get('p/' + ref.data.id);
    if (!p) throw new RuleError('We couldn’t find that sign-up. It may have been removed.', 401);
    return p.data;
  }

  /* --- sign up --- */
  async join(input = {}) {
    const role = ROLES.includes(input.role) ? input.role : null;
    if (!role) throw new RuleError('Choose: soldier, or learning & davening partner.');
    const name = clean(input.name, LIMITS.nameMax);
    if (name.length < 2) throw new RuleError('Write a first name or a nickname.');
    const prayerName = clean(input.prayerName, LIMITS.prayerNameMax);
    const note = cleanBlock(input.note, LIMITS.noteMax);
    const commitment = clean(input.commitment, LIMITS.commitMax);
    for (const t of [name, prayerName, note, commitment]) { const p = contactProblem(t); if (p) throw new RuleError(p); }
    if (input.agree !== true) throw new RuleError('Please agree to keep it safe and private.');

    const st = await this.s.get('stats');
    if (st && ((st.data.soldiers || 0) + (st.data.partners || 0)) >= LIMITS.people) throw new RuleError('ACHIM is full right now. Please try again later.', 429);

    const person = {
      id: uid(), role, name, prayerName, note,
      lang: LANGS[input.lang] ? input.lang : 'any',
      createdAt: this.now(), pairId: null, pairedAt: null,
    };
    if (role === 'partner') {
      person.way = WAYS[input.way] ? input.way : 'both';
      if (commitment.length < 3) throw new RuleError('Say what you’ll take on — e.g. “a chapter of Tehillim every day”.');
      person.commitment = commitment;
    } else {
      person.signedBy = input.signedBy === 'family' ? 'family' : 'self';
    }

    const key = newKey();
    await this.s.put('p/' + person.id, person, { ifNew: true });
    await this.s.put('k/' + await hashKey(key), { id: person.id }, { ifNew: true });
    await this.bump({ [role === 'soldier' ? 'soldiers' : 'partners']: 1 });
    await this.match(person.id);
    return { key, ...(await this.view(key)) };
  }

  /* --- pairing: take the longest-waiting compatible person on the other side --- */
  async match(id) {
    const p = await this.s.get('p/' + id);
    if (!p || p.data.pairId) return null;
    const me = p.data;
    const other = me.role === 'soldier' ? 'partner' : 'soldier';
    const { result: found } = await this.update('queue', (q) => {
      q.soldier ||= []; q.partner ||= [];
      q[me.role] = q[me.role].filter((e) => e.id !== me.id);
      const i = q[other].findIndex((e) => langsMatch(e.lang, me.lang));
      if (i < 0) { q[me.role].push({ id: me.id, lang: me.lang, at: me.createdAt }); return null; }
      return q[other].splice(i, 1)[0];
    }, { create: () => ({ soldier: [], partner: [] }) });
    if (!found) return null;

    const otherDoc = await this.s.get('p/' + found.id);
    if (!otherDoc || otherDoc.data.pairId) return this.match(id);   // stale entry: try again

    const now = this.now();
    const pair = {
      id: uid(), createdAt: now,
      soldierId: me.role === 'soldier' ? me.id : found.id,
      partnerId: me.role === 'partner' ? me.id : found.id,
      messages: [], tally: { learned: 0, davened: 0, mitzvot: 0, requests: 0 }, flagged: false,
    };
    await this.s.put('x/' + pair.id, pair, { ifNew: true });
    for (const pid of [me.id, found.id]) {
      await this.update('p/' + pid, (d) => { d.pairId = pair.id; d.pairedAt = now; }).catch(() => {});
    }
    await this.bump({ pairs: 1 });
    return pair.id;
  }

  async queuePlace(me) {
    const q = await this.s.get('queue');
    const list = (q && q.data[me.role]) || [];
    const i = list.findIndex((e) => e.id === me.id);
    const otherWaiting = ((q && q.data[me.role === 'soldier' ? 'partner' : 'soldier']) || []).length;
    return { place: i < 0 ? null : i + 1, otherWaiting };
  }

  /* --- what a signed-up person sees --- */
  async view(key) {
    const me = await this.personByKey(key);
    const out = { me: { ...publicPerson(me), id: me.id }, pair: null, waiting: null };
    if (me.pairId) {
      const pr = await this.s.get('x/' + me.pairId);
      if (pr) {
        const otherId = pr.data.soldierId === me.id ? pr.data.partnerId : pr.data.soldierId;
        const other = await this.s.get('p/' + otherId);
        out.pair = pairView(pr.data, me, other && other.data);
        return out;
      }
    }
    out.waiting = await this.queuePlace(me);
    return out;
  }

  /* --- post to my pair --- */
  async post(key, input = {}) {
    const me = await this.personByKey(key);
    if (!me.pairId) throw new RuleError('You’ll be able to write once you’re paired.');
    const kinds = KINDS[me.role];
    const kind = kinds[input.kind] ? input.kind : 'note';
    let text = cleanBlock(input.text, LIMITS.msgMax + 1);
    if (text.length > LIMITS.msgMax) throw new RuleError('Keep it under 500 characters.');
    if (kind === 'note' && text.length < LIMITS.msgMin) throw new RuleError('Write a few words first.');
    const prob = contactProblem(text); if (prob) throw new RuleError(prob);
    const from = me.role;
    await this.update('x/' + me.pairId, (pair) => {
      pair.messages.push({ from, kind, text, at: this.now() });
      if (pair.messages.length > LIMITS.msgsPerPair) pair.messages.splice(0, pair.messages.length - LIMITS.msgsPerPair);
      const c = kinds[kind].count; if (c) pair.tally[c] = (pair.tally[c] || 0) + 1;
    });
    const c = kinds[kind].count; if (c) await this.bump({ [c]: 1 });
    return this.view(key);
  }

  /* --- a pair can ask for a moderator to look --- */
  async report(key, reason) {
    const me = await this.personByKey(key);
    if (!me.pairId) throw new RuleError('Nothing to report yet.');
    await this.update('x/' + me.pairId, (pair) => {
      pair.flagged = true;
      pair.reports = (pair.reports || []).concat({ by: me.role, reason: clean(reason, 300), at: this.now() }).slice(-20);
    });
    return this.view(key);
  }

  /* --- leave: remove my sign-up; my partner goes back to the front of the line --- */
  async leave(key) { const me = await this.personByKey(key); await this.removePerson(me.id, key); return { ok: true }; }

  async removePerson(id, key) {
    const p = await this.s.get('p/' + id);
    if (!p) throw new RuleError('No such person.', 404);
    const me = p.data;
    await this.update('queue', (q) => {
      q.soldier = (q.soldier || []).filter((e) => e.id !== id);
      q.partner = (q.partner || []).filter((e) => e.id !== id);
    }, { create: () => ({ soldier: [], partner: [] }) });
    let orphan = null;
    if (me.pairId) {
      const pr = await this.s.get('x/' + me.pairId);
      if (pr) {
        orphan = pr.data.soldierId === id ? pr.data.partnerId : pr.data.soldierId;
        await this.s.del('x/' + me.pairId);
        await this.bump({ pairs: -1 });
      }
    }
    await this.s.del('p/' + id);
    if (key) await this.s.del('k/' + await hashKey(key));   // admin removals leave a dead key: it no longer finds a person
    await this.bump({ [me.role === 'soldier' ? 'soldiers' : 'partners']: -1 });
    if (orphan) {
      const o = await this.s.get('p/' + orphan);
      if (o) {
        await this.update('p/' + orphan, (d) => { d.pairId = null; d.pairedAt = null; d.rematched = (d.rematched || 0) + 1; });
        // back to the front of the line, then try to pair right away
        await this.update('queue', (q) => {
          q[o.data.role] = [{ id: orphan, lang: o.data.lang, at: 0 }, ...(q[o.data.role] || []).filter((e) => e.id !== orphan)];
        }, { create: () => ({ soldier: [], partner: [] }) });
        await this.rematchFront(o.data.role);
      }
    }
  }

  async rematchFront(role) {
    const q = await this.s.get('queue');
    const first = q && (q.data[role] || [])[0];
    if (!first) return;
    await this.update('queue', (qq) => { qq[role] = (qq[role] || []).filter((e) => e.id !== first.id); });
    const m = await this.match(first.id);
    if (!m) {   // nobody on the other side yet: match() re-queued at the back; restore the front spot
      await this.update('queue', (qq) => {
        const rest = (qq[role] || []).filter((e) => e.id !== first.id);
        qq[role] = [first, ...rest];
      });
    }
  }

  /* --- public totals --- */
  async stats() {
    const st = await this.s.get('stats');
    const q = await this.s.get('queue');
    const d = (st && st.data) || {};
    return {
      soldiers: d.soldiers || 0, partners: d.partners || 0, pairs: d.pairs || 0,
      learned: d.learned || 0, davened: d.davened || 0, mitzvot: d.mitzvot || 0, requests: d.requests || 0,
      waiting: { soldier: ((q && q.data.soldier) || []).length, partner: ((q && q.data.partner) || []).length },
    };
  }

  /* --- moderators --- */
  async flagged(listKeys) {
    const keys = await listKeys('x/');
    const out = [];
    for (const k of keys) {
      const pr = await this.s.get(k);
      if (!pr || !pr.data.flagged) continue;
      const s = await this.s.get('p/' + pr.data.soldierId);
      const p = await this.s.get('p/' + pr.data.partnerId);
      out.push({
        id: pr.data.id, since: pr.data.createdAt, reports: pr.data.reports || [], messages: pr.data.messages,
        soldier: s && { id: s.data.id, ...publicPerson(s.data) }, partner: p && { id: p.data.id, ...publicPerson(p.data) },
      });
    }
    return out;
  }

  async clearFlag(pairId) {
    await this.update('x/' + pairId, (pair) => { pair.flagged = false; pair.reports = []; });
    return { ok: true };
  }
}

/* ---------- a store kept in memory or any key/value text storage ---------- */
export function textStore(backend = new Map()) {
  // backend: anything with get(k) -> string|null|undefined, set(k, string), delete(k), keys()
  return {
    async get(key) {
      const raw = backend.get(key);
      if (raw == null) return null;
      const { v, d } = JSON.parse(raw);
      return { data: d, etag: String(v) };
    },
    async put(key, data, { ifMatch, ifNew } = {}) {
      const raw = backend.get(key);
      const cur = raw == null ? null : JSON.parse(raw);
      if (ifNew && cur) return false;
      if (ifMatch && (!cur || String(cur.v) !== ifMatch)) return false;
      backend.set(key, JSON.stringify({ v: (cur ? cur.v : 0) + 1, d: data }));
      return true;
    },
    async del(key) { backend.delete(key); },
    async list(prefix) { return [...backend.keys()].filter((k) => k.startsWith(prefix)); },
  };
}
