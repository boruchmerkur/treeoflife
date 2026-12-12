// netlify/functions/fact-api.mjs — the FACT. backend.
//
//   GET    /api/fact/debates?space=S        list of debates in a space
//   POST   /api/fact/debates?space=S        open a debate  {motion, context, cat, author, picture}
//   GET    /api/fact/debates/:id?space=S    one debate, as seen by the caller
//   POST   /api/fact/debates/:id?space=S    apply one action {type, ...} (see public/core.mjs)
//   DELETE /api/fact/debates/:id?space=S    delete a debate (its author or a moderator)
//   GET    /api/fact/source?q=…             find a Torah source by name/reference
//   GET    /api/fact/source?ref=…           the passage itself, verbatim (preview)
//   GET    /api/fact/me                     {admin: bool} — checks a moderator key
//
// SPACES. Every site that embeds FACT. gets its own space ("shuk", "torahtoday",
// …), so its visitors debate their own topics. The standalone site is "main".
// A space with starter debates (spaceSamples in public/core.mjs) gets them on
// its first visit; any other space comes into being with its first debate.
//
// STORAGE. Each debate is one JSON blob "s/<space>/d/<id>" in the Netlify Blobs
// store "fact". Every change is read → apply → write-if-unchanged (ETag), with
// retries, so two people voting at once can't overwrite each other.
//
// IDENTITY. No accounts. The browser makes a random voter id and sends it as
// X-Fact-Voter: one vote per browser, authors can delete their own posts, and
// the id is never returned to anyone.
//
// MODERATION. Set FACT_ADMIN_KEY in Netlify's environment variables; a browser
// that enters it at /#/mod can delete anything, in every space.
//
// TORAH SOURCES. For a point of kind "torah" the client sends only the ref. The
// text is fetched here (netlify/lib/sefaria.mjs, torah.today's method) and
// stored as fetched, so nobody can post a retyped or altered quote.
//
// PICTURES. The client names a Wikimedia Commons file; the server looks it up
// (netlify/lib/pictures.mjs) and builds the credit itself.

import { getStore } from '@netlify/blobs';
import { newDebate, apply, toView, toSummary, spaceSamples, canDeleteDebate, RuleError, LIMITS } from '../../public/core.mjs';
import { findRefs, getSource, normRef, SourceError } from '../lib/sefaria.mjs';
import { getPicture, PictureError } from '../lib/pictures.mjs';

const VOTER_RE = /^[A-Za-z0-9_-]{16,64}$/;
const ID_RE = /^[A-Za-z0-9_-]{4,40}$/;
export const SPACE_RE = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/;
const MAX_BODY = 8000;

function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra },
  });
}
const fail = (message, status = 400) => json({ error: message }, status);

function sameString(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || a.length !== b.length) return false;
  let x = 0;
  for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return x === 0;
}

async function readBody(req) {
  const text = await req.text();
  if (text.length > MAX_BODY) throw new RuleError('Too long.', 413);
  try { return JSON.parse(text || '{}'); } catch { throw new RuleError('Bad request.'); }
}

const prefix = (space) => 's/' + space + '/d/';

async function allDocs(store, space) {
  const { blobs } = await store.list({ prefix: prefix(space) });
  const docs = await Promise.all(blobs.map((b) => store.get(b.key, { type: 'json', consistency: 'strong' }).catch(() => null)));
  return docs.filter(Boolean);
}

// A space's first visit: put its starter debates in, once (the marker makes
// sure of that even if two visitors arrive together, or every debate is later
// deleted). Torah texts and photos are looked up here, one at a time — Sefaria
// and Commons both ask callers to go easy. A Torah point whose text can't be
// fetched is dropped, never filled in; a photo that can't be fetched is left
// for a moderator to add.
async function seedOnce(store, space, { pictures, sources }) {
  const docs = spaceSamples(space);
  if (!docs.length) return false;
  const mark = await store.setJSON('meta/seeded-' + space, { at: Date.now() }, { onlyIfNew: true });
  if (!mark.modified) return false;
  for (const d of docs) {
    if (d.pictureFile) { try { d.picture = await pictures.get(d.pictureFile); } catch { d.picture = null; } }
    delete d.pictureFile;
    const kept = [];
    for (const p of d.points) {
      if (p.kind === 'torah') {
        try { p.source = await sources.getSource(p.ref); p.src = p.source.link; } catch { continue; }
        delete p.ref;
      }
      kept.push(p);
    }
    d.points = kept;
    d.space = space;
  }
  await Promise.all(docs.map((d) => store.setJSON(prefix(space) + d.id, d, { onlyIfNew: true })));
  return true;
}

async function update(store, key, change) {
  for (let attempt = 0; attempt < 6; attempt++) {
    const cur = await store.getWithMetadata(key, { type: 'json', consistency: 'strong' });
    if (!cur) throw new RuleError('No such debate.', 404);
    const doc = cur.data;
    const result = change(doc);
    const w = cur.etag ? await store.setJSON(key, doc, { onlyIfMatch: cur.etag }) : await store.setJSON(key, doc);
    if (w.modified) return { doc, result };
    await new Promise((r) => setTimeout(r, 20 + Math.random() * 60 * (attempt + 1)));
  }
  throw new RuleError('Busy debate — try that again.', 409);
}

// Sefaria and Commons ask callers to go easy, so each passage and each chosen
// file is looked up once and then served from the cache.
async function cached(store, key, make) {
  try { const hit = await store.get(key, { type: 'json' }); if (hit) return hit.v; } catch {}
  const v = await make();
  try { await store.setJSON(key, { at: Date.now(), v }); } catch {}
  return v;
}
const keyOf = (s) => String(s).toLowerCase().replace(/[^\w.:-]+/g, '_').slice(0, 180);

// `sources` and `pictures` can be swapped out in tests; in production they are
// netlify/lib/sefaria.mjs and netlify/lib/pictures.mjs.
export async function handle(req, {
  store, adminKey,
  sources = { findRefs, getSource: (ref) => cached(store, 'src/' + keyOf(normRef(ref)), () => getSource(ref)) },
  pictures = { get: (file) => cached(store, 'pic/f/' + keyOf(file), () => getPicture(file)) },
}) {
  const url = new URL(req.url);
  const parts = url.pathname.replace(/^\/api\/fact\/?/, '').split('/').filter(Boolean);
  const vid = req.headers.get('x-fact-voter') || '';
  const admin = !!adminKey && sameString(req.headers.get('x-fact-admin') || '', adminKey);
  const needVoter = () => { if (!VOTER_RE.test(vid)) throw new RuleError('Missing voter id.', 401); };
  const space = (url.searchParams.get('space') || 'main').toLowerCase();

  try {
    if (parts[0] === 'me' && parts.length === 1 && req.method === 'GET') return json({ admin });

    if (parts[0] === 'source' && parts.length === 1 && req.method === 'GET') {
      const q = url.searchParams.get('q'), ref = url.searchParams.get('ref');
      if (ref) return json({ source: await sources.getSource(ref) }, 200, { 'Cache-Control': 'public, max-age=3600' });
      return json({ items: await sources.findRefs(q) }, 200, { 'Cache-Control': 'public, max-age=300' });
    }

    if (parts[0] !== 'debates') return fail('Not found.', 404);
    if (!SPACE_RE.test(space)) return fail('That space name isn’t valid. Use lowercase letters, numbers and dashes.', 400);
    const P = prefix(space);

    if (parts.length === 1) {
      if (req.method === 'GET') {
        let docs = await allDocs(store, space);
        if (!docs.length && await seedOnce(store, space, { pictures, sources })) docs = await allDocs(store, space);
        return json({ space, debates: docs.map(toSummary) });
      }
      if (req.method === 'POST') {
        needVoter();
        const body = await readBody(req);
        const { blobs } = await store.list({ prefix: P });
        if (blobs.length >= LIMITS.debates) throw new RuleError('This space is full right now. Try again later.', 429);
        // only the server supplies a picture record; the browser names a file
        body.picture = body.picture ? await pictures.get(String(body.picture)) : null;
        const doc = newDebate(body, vid);
        doc.space = space;
        await store.setJSON(P + doc.id, doc, { onlyIfNew: true });
        return json({ debate: toView(doc, vid, { admin }) }, 201);
      }
      return fail('Method not allowed.', 405);
    }

    const id = parts[1];
    if (parts.length !== 2 || !ID_RE.test(id)) return fail('Not found.', 404);
    const key = P + id;

    if (req.method === 'GET') {
      let doc = await store.get(key, { type: 'json', consistency: 'strong' });
      // a page can open a starter debate directly, before its space was ever listed
      if (!doc && spaceSamples(space).some((d) => d.id === id) && await seedOnce(store, space, { pictures, sources })) {
        doc = await store.get(key, { type: 'json', consistency: 'strong' });
      }
      if (!doc) return fail('No such debate.', 404);
      return json({ debate: toView(doc, vid, { admin }) });
    }
    if (req.method === 'POST') {
      needVoter();
      const body = await readBody(req);
      delete body.source;                       // only the server supplies a source…
      if (body.type === 'picture') body.picture = await pictures.get(String(body.file || ''));
      else delete body.picture;                 // …or a picture
      if (body.type === 'point' && body.kind === 'torah') {
        if (!String(body.ref || '').trim()) throw new RuleError('Choose a Torah source from the search.');
        body.source = await sources.getSource(String(body.ref));
      }
      const { doc, result } = await update(store, key, (d) => apply(d, vid, body, { admin }));
      return json({ debate: toView(doc, vid, { admin }), result: result || null });
    }
    if (req.method === 'DELETE') {
      needVoter();
      const doc = await store.get(key, { type: 'json', consistency: 'strong' });
      if (!doc) return fail('No such debate.', 404);
      if (!canDeleteDebate(doc, vid, admin)) return fail('You can only delete debates you opened.', 403);
      await store.delete(key);
      return json({ ok: true });
    }
    return fail('Method not allowed.', 405);
  } catch (e) {
    if (e instanceof RuleError || e instanceof SourceError || e instanceof PictureError) return fail(e.message, e.status);
    console.error('fact-api error:', e);
    return fail('Something went wrong. Try again.', 500);
  }
}

export default async (req) => {
  const store = getStore({ name: 'fact', consistency: 'strong' });
  const adminKey = (globalThis.Netlify && Netlify.env.get('FACT_ADMIN_KEY')) || process.env.FACT_ADMIN_KEY || '';
  return handle(req, { store, adminKey });
};

export const config = { path: ['/api/fact', '/api/fact/*'] };
