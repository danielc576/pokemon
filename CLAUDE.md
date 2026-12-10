# PokyVault (pokemon repo)

Static GitHub Pages site: Top 100 most valuable Pokémon cards. Follow the global
`static-site-venture` skill for product, monetization, security and marketing rules.

- Deployed root: `public/`. Never put secrets or API keys in it.
- Data pipeline: `scripts/build.mjs` (TCGdex API). `--offline` regenerates pages only; `--full` forces a full scan.
  Generated (gitignored): `public/card/`, `public/sitemap.xml`, `public/robots.txt`.
  Committed by the daily workflow: `public/data/*.json`, `data/scan-state.json`.
- All ad/analytics IDs live in `public/assets/js/config.js`. `monetize.js` is the shared template from the skill: improve it there too.
- Render data only with `textContent`/`setAttribute` (see `el()` in `app.js`); external URLs must pass the host allowlists in both `build.mjs` and `app.js`.
- Every HTML page (including the card page template in `build.mjs`) carries the same CSP meta.
- Mascot is an original SVG in `<template id="tpl-mascot">` in `index.html`; do not replace it with official Pokémon art.
- Brand: PokyVault, domain pokyvault.xyz. Logo master `public/assets/img/logo-mark.svg` (holo card + bolt in a rounded
  tile, never a ball shape); header = mark + "Poky" + `.brand-accent` "Vault". PNG icons/OG images are rendered from it
  with Playwright (see README "Brand assets"). Internal storage keys keep the old `hv-` prefix on purpose.
- Dialogs close through `closeDialog()` (lib.js) for the exit animation; never call `dlg.close()` directly.
- Pages: `index.html` (Top 100), `records.html` (hand-curated `data/auctions.json`, every record needs a source),
  `scan.html` (scanner; `assets/js/scan.js` + vendored `vendor/tesseract/`, the only page whose CSP allows `api.tcgdex.net`).
  Shared browser code: `assets/js/lib.js` (DOM/format helpers) and `assets/js/pricing.js` (also imported by `build.mjs`).
- `japan.html`: modern Japanese Top 100 (same `app.js`, switched by `<meta name="hv-dataset" content="ja">`), data in
  `public/data/cards-ja.json` / `history-ja.json`, ids `jp-<tcgdexId>`. Cardmarket only, so no Buy link (exact listings only).
  English names only when the printed name maps exactly (`englishName()` in `build.mjs`); `--japan` refreshes just this list.
- i18n: English HTML is the source; the build writes `public/{ja,es,zh,he,pt,de,fr}/` (gitignored) from
  `public/assets/i18n/<code>.json`. Every new UI string needs a `data-i18n` key (HTML) or `t('rt.…', 'English')` (JS)
  plus an entry in all seven dictionaries; `node scripts/i18n.mjs --check` must pass. Hebrew is RTL: logical CSS only.
- Records: `tcgdexId`/`rawVariant`/`standIn`/`group` link a sale to the catalogue (`--records` refreshes
  `records-live.json`). A stand-in image must have identical artwork and is always labelled.
- Set price guides: `data/trend-sets.json` (which sets) → `--sets` refreshes `data/sets.json` → `public/sets/<slug>/`
  + hub `public/sets/` (gitignored), all generated through `pageShell()` in `build.mjs`. Strings are `set.*` keys.
  Keep `index.html`'s "Set price guides" links in step with the config. Only sets TCGdex prices get a guide.
- IndexNow: key file `public/<32 hex>.txt` (public by design), `scripts/indexnow.mjs`, `indexnow` job after deploy.
- Use `fill(node, ...)` from `lib.js`, not `replaceChildren`, when a child may be null (it renders as "null").
- Preview: `node scripts/serve.mjs 8080`.
