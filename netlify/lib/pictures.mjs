// netlify/lib/pictures.mjs — a picture for every debate, from Wikimedia Commons.
//
// Why Commons: every file there is free to reuse, and each one carries its own
// author and licence, so a picture on FACT. is always credited and linked back
// to its page. Nothing is copied onto our server; the page loads the image from
// Wikimedia.
//
// The browser never hands us a URL or a credit line. It names a Commons file
// ("File:…jpg"); the server looks that file up here and builds the picture
// record itself — so a credit can't be forged and an image can't be swapped
// for one from somewhere else. (Searching happens in the visitor's browser.)

const UA = 'FACT/1.0 (debating platform; https://github.com/boruchmerkur/fact)';
const API = 'https://commons.wikimedia.org/w/api.php';
// Wikimedia's standard thumbnail widths are cached; odd widths get rendered on
// demand and are rate-limited. The chosen picture is served at 1920px, wide
// enough to run edge to edge.
const WIDTH = 1920;
const OK_LICENCE = /^(cc0|public domain|pd|cc by(-sa)? \d(\.\d)?)/i;

export class PictureError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

const text = (html) => String(html || '').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/\s+/g, ' ').trim();

function toPicture(page) {
  const ii = page && page.imageinfo && page.imageinfo[0];
  if (!ii || !ii.thumburl) return null;
  const m = ii.extmetadata || {};
  const licence = text(m.LicenseShortName && m.LicenseShortName.value);
  if (!OK_LICENCE.test(licence)) return null;
  if (!/^https:\/\/(upload|thumb)\.wikimedia\.org\//.test(ii.thumburl)) return null;
  return {
    file: page.title,
    src: ii.thumburl.split('?')[0],
    page: ii.descriptionurl,
    credit: (text(m.Artist && m.Artist.value) || 'Wikimedia Commons').slice(0, 100),
    licence: licence.slice(0, 40),
  };
}

async function commons(params) {
  const qs = new URLSearchParams({ format: 'json', formatversion: '2', origin: '*', ...params });
  // A few quiet retries: Commons refuses bursts and answers a moment later.
  let last = 0;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const r = await fetch(API + '?' + qs, { headers: { 'User-Agent': UA } });
      if (r.ok) return await r.json();
      last = r.status;
    } catch { last = -1; }
    await new Promise((res) => setTimeout(res, 500 * (attempt + 1)));
  }
  throw new PictureError('The picture library didn’t answer (' + last + '). Try again.', 502);
}

export async function getPicture(file) {
  file = String(file || '').trim();
  if (!/^File:[^|#<>[\]{}]{1,240}$/.test(file)) throw new PictureError('Choose a picture from the search.');
  const j = await commons({ action: 'query', titles: file, prop: 'imageinfo', iiprop: 'url|size|extmetadata', iiurlwidth: String(WIDTH), iiextmetadatafilter: 'Artist|LicenseShortName' });
  const p = toPicture(((j.query && j.query.pages) || [])[0]);
  if (!p) throw new PictureError('That picture can’t be used. Choose another.');
  return p;
}
