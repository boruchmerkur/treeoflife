// netlify/functions/achim-api.mjs — shared storage for ACHIM pairings.
//
//   GET  /api/achim/stats          public totals only (no names, ever)
//   POST /api/achim/join           sign up {role, name, prayerName, ...} → {key, me, pair|waiting}
//   GET  /api/achim/me             my sign-up and my pair        (X-Achim-Key)
//   POST /api/achim/post           write to my pair {kind, text} (X-Achim-Key)
//   POST /api/achim/report         ask a moderator to look       (X-Achim-Key)
//   POST /api/achim/leave          remove my sign-up             (X-Achim-Key)
//   GET  /api/achim/admin          reported pairs                (X-Achim-Admin)
//   POST /api/achim/admin          {action:'clear', pairId} | {action:'remove', personId}
//
// Everything lives in the Netlify Blobs store "achim"; the rules are in
// achim/core.mjs. Moderation: set ACHIM_ADMIN_KEY in Netlify's environment
// variables, then open /achim/#/admin and enter it.
//
// No CORS headers on purpose: only pages on this site can call the API.

import { getStore } from '@netlify/blobs';
import { Achim, RuleError } from '../../achim/core.mjs';

const MAX_BODY = 6000;

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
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

// Netlify Blobs, shaped as the store achim/core.mjs expects.
export function blobStore(store) {
  return {
    async get(key) {
      const r = await store.getWithMetadata(key, { type: 'json', consistency: 'strong' });
      return r ? { data: r.data, etag: r.etag } : null;
    },
    async put(key, data, { ifMatch, ifNew } = {}) {
      const opts = ifNew ? { onlyIfNew: true } : ifMatch ? { onlyIfMatch: ifMatch } : {};
      const w = await store.setJSON(key, data, opts);
      return w.modified !== false;
    },
    async del(key) { await store.delete(key); },
    async list(prefix) { const { blobs } = await store.list({ prefix }); return blobs.map((b) => b.key); },
  };
}

// Exported so it can run against any store (local tests use an in-memory one).
export async function handle(req, { store, adminKey }) {
  const url = new URL(req.url);
  const route = url.pathname.replace(/^\/api\/achim\/?/, '').replace(/\/+$/, '');
  const app = new Achim(store);
  const key = req.headers.get('x-achim-key') || '';
  const admin = !!adminKey && sameString(req.headers.get('x-achim-admin') || '', adminKey);
  const M = req.method;

  try {
    if (route === 'stats' && M === 'GET') return json(await app.stats());
    if (route === 'join' && M === 'POST') return json(await app.join(await readBody(req)), 201);
    if (route === 'me' && M === 'GET') return json(await app.view(key));
    if (route === 'post' && M === 'POST') return json(await app.post(key, await readBody(req)));
    if (route === 'report' && M === 'POST') { const b = await readBody(req); return json(await app.report(key, b.reason)); }
    if (route === 'leave' && M === 'POST') return json(await app.leave(key));

    if (route === 'admin') {
      if (!admin) return fail('Moderator key needed.', 403);
      if (M === 'GET') return json({ flagged: await app.flagged((p) => store.list(p)) });
      if (M === 'POST') {
        const b = await readBody(req);
        if (b.action === 'clear' && typeof b.pairId === 'string') return json(await app.clearFlag(b.pairId));
        if (b.action === 'remove' && typeof b.personId === 'string') { await app.removePerson(b.personId); return json({ ok: true }); }
        return fail('Unknown action.');
      }
    }
    return fail('Not found.', 404);
  } catch (e) {
    if (e instanceof RuleError) return fail(e.message, e.status);
    console.error('achim-api error:', e);
    return fail('Something went wrong. Try again.', 500);
  }
}

export default async (req) => {
  const store = blobStore(getStore({ name: 'achim', consistency: 'strong' }));
  const adminKey = (globalThis.Netlify && Netlify.env.get('ACHIM_ADMIN_KEY')) || process.env.ACHIM_ADMIN_KEY || '';
  return handle(req, { store, adminKey });
};

export const config = { path: ['/api/achim', '/api/achim/*'] };
