# FACT. — argue with evidence

A debating platform. Pick a side before you read. Every point is labeled **Fact**
(needs a link), **Torah source** (quoted word for word, via torah.today's method)
or **Opinion**. Readers check or dispute sources. The winner is the side that
**changes the most minds**, not the bigger crowd.

It is one site that also works as a widget on other sites.

## Layout

```
public/                 ← the only thing served
  index.html            the app (home, debates, start a debate, embed page, moderators)
  core.mjs              the debate rules — used by the page AND the server
  embed.js              the widget loader other sites include
netlify/
  functions/fact-api.mjs   /api/fact — debates in Netlify Blobs, Torah sources, pictures
  lib/sefaria.mjs          Torah sources, the torah.today way (see below)
  lib/pictures.mjs         a chosen Wikimedia Commons photo, looked up and credited
netlify.toml  package.json
```

## Deploy

**Name the Netlify site `fact-debates`.** shuk.world and torah.today embed FACT.
from `https://fact-debates.netlify.app`; another name means changing that address
in both of those repos.

Either, once, in Netlify: **Add new site → Import from GitHub → boruchmerkur/fact**,
build command empty, site name `fact-debates`. Every push to `main` then deploys.

Or from this folder (the CLI reads `netlify.toml` from the working folder):

```bash
npm install                                   # once — the function needs @netlify/blobs
netlify sites:create --name fact-debates      # once
netlify deploy --prod
```

After the first deploy, check `/api/fact/me` returns `{"admin":false}`. If it
returns the 404 page, the function didn't ship.

### Moderator key

Netlify → the site → **Site configuration → Environment variables** → add
`FACT_ADMIN_KEY` with a long password → redeploy. Then open `/#/mod`, enter it,
and that browser can delete any debate, point or rebuttal in every space, and
add or change any debate's picture.

## Embed on another site

```html
<div data-fact-space="leaders"></div>
<script src="https://fact-debates.netlify.app/embed.js" async></script>
```

- **Space** — each site gets its own debates. `main` is the standalone site's own.
  Lowercase letters, numbers, dashes.
- `data-fact-debate="<id>"` opens one debate instead of the list (the
  "Embed this debate" button on any debate gives you the code).
- The widget sizes itself to its content (no inner scroll bar) and stays
  invisible until it has loaded: if FACT. is unreachable, nothing appears.
- It runs in an iframe, so it can't read or change the host page.
- A single-page app that adds the div later can call `window.FACT.mount()`.
- The `/#/embed` page on the site generates the code.

### Where it's embedded

- **shuk.world** — under three stories (`data-fact-space="shuk"` + debate id);
  `_headers` allows this site in `script-src` and `frame-src`.
- **torah.today** — `/debate/`, an iframe like `/codes/`; `frame-src` only.

## Starter debates

Each space with starter debates gets them on its first visit (`spaceSamples` in
`public/core.mjs`), with fixed ids so a page can open one directly:

- `main` — four general sample debates
- `shuk` — `israel-election-2026`, `naza-youtube`, `rudninkai-forest` (one per
  shuk.world story; fact points quote that story and link to it)
- `torahtoday` — `study-or-action`, `chavruta-or-alone`, `choose-your-rabbi`

Torah points name only a ref; the server fetches the text when it seeds and drops
any point whose text it can't fetch. Photos are named by Commons file and looked
up the same way. Everything starts with no votes.

## Pictures

Every debate has a real photograph, running edge to edge, from **Wikimedia
Commons** — free to reuse, with the photographer and licence credited wherever
it appears and a link back to the file's page. Nothing is copied to our server.

- The photo **search** runs in the visitor's browser, straight to the Commons API
  (it allows this), so searches are spread across visitors instead of piling up
  on our server and getting throttled.
- The browser sends only the chosen file name. The server looks the file up
  itself and builds the credit, so a credit can't be forged and an image can't be
  swapped for one from elsewhere. Each file is looked up once and cached.
- Landscape photos only, with a free licence (CC0, public domain, CC BY, CC BY-SA).
- The person who opened a debate, or a moderator, can add or change its picture.

## Design

- **One palette:** paper, ink and one accent (yellow). FOR is ink, AGAINST is
  white, undecided is a hatched paper tone. Yellow marks only key moments: the
  highlight, the main call to action, a checked source, "this changed my mind",
  the winning side.
- **Modest headlines.** Exhibita's evidence: giant headlines as the main event
  fell from 25% to 16% of award winners in a year, while pictures running edge to
  edge rose. The debates — with their photos — come first; how it works comes after.

## Torah sources

`netlify/lib/sefaria.mjs` carries torah.today's own method (`netlify/functions/text.mjs`
and `search.mjs` in boruchmerkur/torah-today): the same Sefaria calls, the same
`normRef`, and the same whole-work guard. **The text is never typed or edited by
anyone:** the poster picks a reference, the server fetches the passage, and it is
stored exactly as fetched — markup removed, letters, nikud and punctuation
untouched. Checked byte for byte against torah.today's `/api/text` on Genesis 1:1,
Psalms 23:1-2, Berakhot 2a:1, Rambam Teshuvah 3:4, Avot 1:1 and Rashi on Genesis 1:1.

- A whole book, an unreadable address, or a passage over 12 lines is **refused**,
  never cut — a truncated quote is an edited one.
- Every source links to torah.today's reader: `https://torah.today/mikraos/?ref=…`
- Keep `normRef` in step with torah.today's copy.

## Rules of the data

- One vote per browser (random id, no accounts). Not fraud-proof.
- Counts are derived from per-voter records, never stored, so they can't drift.
- Writes are conditional on the blob's ETag and retried: simultaneous votes are
  never lost.
- Limits: 300 debates per space, 300 points per debate, 50 rebuttals per point.

## Local preview

Without functions the page runs as an offline demo saved in the browser
(no Torah sources, no photo search). With functions: `netlify dev`.
