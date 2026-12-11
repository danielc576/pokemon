# PokyVault — the 100 most valuable Pokémon cards, right now

**One-liner:** PokyVault is the most fun way to see what the most valuable Pokémon cards are
worth *today*: an electric mascot runs across the screen and zaps the Top 100 into existence,
and you can flip any card for its prices, trend and where to buy it.

| | |
|---|---|
| **Audience** | Pokémon TCG collectors, investors, returning '90s/2000s fans, card-opening viewers (r/PokemonTCG, r/pkmntcgcollections, PokéTube/TikTok "card value" content) |
| **Hook (3s)** | Mascot run + cards zapping in + big gold prices |
| **Core loop** | land → watch the reveal → flip a card → open details → share or buy → come back for daily movers |
| **Twist** | Physical flip cards with holo tilt, mascot-driven reveal, "Surprise me", daily price history we record ourselves |
| **Share artifact** | Per-card page with the card art as OG image (`/card/<id>/`), Share button, `#card=<id>` deep links |
| **Return reason** | Prices refresh daily; trend arrows; "Hottest movers" sort; history charts grow every day |
| **Extra pages** | **Records** (`records.html`): graded auction sales from $200k to $16.5M as flippable slabs. **Scan** (`scan.html`): photograph one card or a whole binder page, see what it's worth, keep a local collection. **Japanese cards** (`japan.html`): the 100 most valuable modern Japanese printings, priced from Cardmarket |
| **Languages** | English (default) at `/`, plus Japanese `/ja/`, Spanish `/es/`, Traditional Chinese `/zh/`, Hebrew `/he/` (RTL), Brazilian Portuguese `/pt/`, German `/de/`, French `/fr/` |
| **Money** | AdSense (in-grid tile, footer, per-card pages) + TCGplayer affiliate links on every card (high buying intent); Cardmarket shown as price reference only |

## How it works

```
GitHub Action (daily cron) ──► scripts/build.mjs ──► TCGdex API (TCGplayer + Cardmarket prices)
        │                         ├─ weekly full scan of ~24k cards, daily re-price of top 600 + new cards
        │                         ├─ validate + allowlist URLs, keep last-known-good on failure
        │                         ├─ public/data/cards.json + history.json (committed → price history)
        │                         ├─ public/data/cards-ja.json + history-ja.json (Japanese list, /v2/ja, Cardmarket)
        │                         ├─ public/data/records-live.json (catalogue facts + ungraded price for linked auction records)
        │                         ├─ data/sets.json (every card of the trending sets in data/trend-sets.json)
        │                         ├─ public/<lang>/… translated pages + card pages (generated)
        │                         └─ public/card/<id>/, public/sets/<slug>/ + sitemap.xml (hreflang) + robots.txt (generated)
        ├──► deploy public/ to GitHub Pages
        └──► scripts/indexnow.mjs: ping Bing & co. with every sitemap URL (IndexNow)
Browser ──► same-origin data/cards.json ──► app.js renders (no API keys, no CORS, fast)
```

- `public/` — the deployed site. `assets/js/config.js` holds every ad/analytics ID.
- `data/scan-state.json`, `data/scan-state-ja.json` — candidate lists and known card IDs for incremental scans (not deployed).
- `data/dex-names.json` — English + Japanese species names by National Dex number (from PokeAPI, `scripts/dex-names.mjs`).
- `public/data/auctions.json` — hand-curated auction records (see below). `public/data/meta.json` — EUR→USD rate for the scanner.
- `public/vendor/tesseract/` — vendored Tesseract.js 7 (Apache-2.0) + English model, loaded only on the scan page.
- No runtime dependencies; no npm install needed.

## Auction records (`public/data/auctions.json`)

Edited by hand: these are public sales, not an API. To add one, append an object to `records` and bump `updated`:

```json
{ "id": "unique-slug", "card": "Pikachu Illustrator", "set": "CoroCoro promo", "year": 1998, "language": "Japanese",
  "grade": "PSA 10", "priceUsd": 16492000, "date": "2026-02-16", "venue": "Goldin", "seller": "…", "buyer": "…",
  "category": "illustrator|charizard|trophy|other", "note": "One-sentence context.",
  "group": "same-slug-for-every-sale-of-this-card", "tcgdexId": "base1-4", "rawVariant": "1st-edition-holofoil",
  "standIn": false, "image": "https://assets.tcgdex.net/… or assets/img/records/<slug>.webp or null",
  "sources": [{ "label": "BBC News", "url": "https://…" }] }
```

- `group`: every sale of the same card design shares one group; the details dialog compares them on one bar scale.
- `tcgdexId`: links the sale to a catalogue card. The build writes its set, number, rarity, artist and today's
  ungraded prices to `records-live.json`, which powers the "graded vs ungraded" multiple.
- `rawVariant`: the printing to compare against (`holofoil`, `1st-edition-holofoil`, …). If our data source has no
  price for that exact printing, the page says so rather than comparing against a different one.
- `standIn: true`: the catalogue image is a *different printing with identical artwork* (e.g. the English Base Set
  Charizard for the 1996 Japanese one). The page labels it. Never use a stand-in whose artwork differs.
- `image: null`: contest/trophy cards with no openly licensed scan get a designed placeholder and a link to the
  source's photos. If you obtain a licensed image, put it in `public/assets/img/records/` and reference it by path.

After editing, `node scripts/build.mjs --records` refreshes `records-live.json` (a handful of API calls). Pushes to
`main` do this automatically.

Rules: price includes buyer's premium; `date` is `YYYY`, `YYYY-MM` or `YYYY-MM-DD`; at least one reputable
https source (news outlet, auction house, Guinness). Rumoured or unverified sales stay out.

## Card scanner (`scan.html`, `assets/js/scan.js`)

1. Photo from the camera (`getUserMedia`) or an upload → user adjusts the crop frame (binder mode overlays the pocket grid).
2. Each card is cut out and normalised; Tesseract (in a Web Worker, `workerBlobURL:false` for the CSP) reads the name band
   and the collector-number band ("4/102"), retrying inverted / zoomed when needed.
3. Candidates from TCGdex: sets whose size matches the number's denominator + name search. Ranked by fuzzy name match,
   number match and a colour-signature comparison of the photo against each candidate's image (canvas, CORS-enabled CDN).
4. Priced with `assets/js/pricing.js`, the same rule as the Top 100. Wrong match → "Wrong card?" picker with search.
5. Collection in `localStorage` (`hv-collection-v1`): quantities, total, refresh prices, CSV export (formula-injection safe).

Photos never leave the device; only the recognised name/number go to TCGdex.

## Japanese list (`japan.html`)

A second Top 100 for Japanese printings, a separate market with its own prices. Same page code (`app.js` switches on
`<meta name="hv-dataset" content="ja">`), its own data files, card pages at `/card/jp-<tcgdexId>/`.

- **Coverage**: Japanese sets that have card images in TCGdex (`/v2/ja`), in practice the Sword & Shield and
  Scarlet & Violet eras (~4,000 cards). Vintage Japanese cards have no catalogue images or reliable prices, so they
  are not ranked; famous vintage sales live on the Records page.
- **Price**: `cardmarketValue()` in `pricing.js`: the middle of Cardmarket's trend, 7-day and 30-day averages (EUR),
  so one odd sale can't move a card; converted to USD at the day's ECB rate. Same scan strategy as English:
  every image card weekly, top 300 + new cards daily.
- **Names**: cards are printed in Japanese. `englishName()` in `build.mjs` adds the English name only when the
  Japanese one is exactly [trainer's の][form] + species (& species) + [suffix] (`リザードンex` → Charizard ex,
  `ナンジャモのハラバリーex` → Iono's Bellibolt ex), using the card's dex ids or the Japanese species name. Trainer cards
  keep their Japanese name; `JA_TRAINER` gives them an English search alias (`aka`) that is never displayed.
  The Japanese site shows printed names first, every other language shows English first.
- **No Buy button**: TCGdex has no product link for Japanese cards that we can verify lands on that exact card, and
  we only link exact listings. Ads only.
- Refresh `data/dex-names.json` when new Pokémon are released: `node scripts/dex-names.mjs`.

## Set price guides (`/sets/<slug>/`)

One page per trending set: every card ranked by price (same `bestTcgPrice` rule as the Top 100), the top 24 with
art, the full card list by number, "one of each card" total, and a short FAQ (with `FAQPage` JSON-LD). Cards in the
Top 100 link to their card page, the rest to their exact TCGplayer product; Top 100 card pages link back to their set's
guide. A hub at `/sets/` lists them all. Refreshed by every daily run (~150 API calls per set); a guide whose fetch
fails keeps yesterday's data, and a set with fewer than 10 priced cards isn't published.

**Choosing sets** (monthly, 15 min): Google Trends, US, past 90 days, "pokemon cards" and "pokemon card value" →
Related queries → **Rising**. A set name that keeps showing up ("delta reign chase cards", "rgb mew") gets a guide if
TCGdex has it (`https://api.tcgdex.net/v2/en/sets`). Also compare set names head to head (up to 5 terms in one Explore
query): a set we lack can out-search one we have (11 Dec 2026, 30 days: Delta Reign 59, Ascended Heroes 18, Chaos Rising
12, Pitch Black 5, Perfect Order 4). Then:

1. Add `{ "slug": "set-name", "sets": ["<tcgdex id>"] }` to `data/trend-sets.json` (several ids = one guide, e.g. a
   main set and its Classic Collection). Drop sets nobody searches anymore.
2. Add the link to the "Set price guides" section of `public/index.html` (the build warns if one is missing).
3. `node scripts/build.mjs --sets`, check `/sets/<slug>/` locally, commit `data/trend-sets.json`, `data/sets.json` and
   `index.html`.

Not every trend can have a guide: in Dec 2026 "McDonald's 2026 cards" was rising fast, but TCGdex has no data for that
promo set yet, so there's no page (we only publish real prices). The older McDonald's collections are in TCGdex but
don't make a guide either: 2021–2024 have no prices at all, and 2011–2019 have only thin TCGplayer holo prices that
disagree with Cardmarket by up to 30× (a $199.99 Scraggy that sells for €7), so the page would answer "are McDonald's
cards worth anything?" wrongly. Unreleased sets (Flowing Fists, Feb 2027) and display-only items (China's gold Pikachu
cards) have no prices yet either.

## Languages (i18n)

English pages are the source. The build writes a translated copy of every page to `public/<folder>/` (gitignored),
so each language has real, indexable URLs with `hreflang` alternates and its own sitemap entries.

- **Static text**: `data-i18n="key"` replaces an element's content; `data-i18n-attr="placeholder:key;aria-label:key"`
  replaces attributes. Values may use a small safe HTML subset (`em strong b small code bdi br`, links to our own pages).
- **Runtime text** (JS): `t('rt.key', 'English fallback', { vars })` from `assets/js/lib.js`. The build inlines a
  language's strings as non-executable JSON (`<script type="application/json" id="i18n">`), so the CSP is unchanged.
- **Dictionaries**: `public/assets/i18n/<code>.json`, one flat object per language. Languages are listed in `LANGS`
  in `assets/js/i18n.js` (code, folder, locale for number/date formats, `dir` for RTL).
- **Add a language**: add it to `LANGS`, copy `ja.json` to `<code>.json` and translate it, add `public/<folder>/` to
  `.gitignore`, run `node scripts/i18n.mjs --check` until nothing is missing, then build.
- **Add a string**: add the key in the HTML or JS, then to every dictionary. `--check` lists missing and unused keys.
- Prices stay in USD (EUR for Cardmarket), formatted for the locale. Card names stay in English: they are the
  English printings that TCGplayer prices (the Japanese list is the exception, see above).
- English-site visitors whose browser prefers a supported language get a one-time offer bar; the choice is kept in
  `localStorage` (`hv-lang`).
- RTL (Hebrew): the CSS uses logical properties (`margin-inline-start`, `inset-inline-end`…); arrows meaning
  "forward" use `.dir-arrow` and flip. Wrap numeric ranges in Unicode isolates (U+2066 … U+2069) so they don't reverse.

## Local development

```bash
node scripts/build.mjs           # refresh data (first run = full scan, ~15 min) + pages
node scripts/build.mjs --offline # regenerate pages from existing data
node scripts/build.mjs --records # re-fetch only the auction-record cards, then pages
node scripts/build.mjs --japan   # refresh only the Japanese list (first run = full scan, ~5 min), then pages
node scripts/build.mjs --sets    # refresh only the set price guides (data/trend-sets.json), then pages
node scripts/indexnow.mjs https://pokyvault.xyz/ --dry-run   # what IndexNow would submit (CI does it after deploy)
node scripts/dex-names.mjs       # refresh data/dex-names.json (species names, PokeAPI)
node scripts/i18n.mjs --check    # is every translation key present in every language?
node scripts/serve.mjs 8080      # http://localhost:8080   (add ?ads=debug to see ad slots)
```

## Publish on GitHub Pages (pokyvault.xyz)

One-time setup, about 30 minutes plus DNS propagation. Nothing here needs a server or a paid plan.

1. **Create the repo and push.** On GitHub: New repository (public: Pages on a free account needs a public repo),
   then from this folder:
   ```bash
   git add . && git commit -m "PokyVault"      # this folder is already a git repo on main
   git remote add origin https://github.com/<you>/pokyvault.git
   git push -u origin main
   ```
2. **Turn on Pages.** Repo → Settings → Pages → Build and deployment → Source: **GitHub Actions**.
   (The workflow asks for its own write permission to commit price data; no repo-wide token change needed.)
3. **First deploy.** If the push ran before Pages was on, re-run it: Actions → "Refresh prices & deploy" → Run workflow.
   A push deploys the committed data (~2 min); the daily 04:23 UTC run refreshes prices (~3 min, a full re-scan once a week ~20 min).
4. **Verify the domain** (protects it from takeover): your GitHub profile → Settings → Pages → Add a domain →
   `pokyvault.xyz`. Add the TXT record it shows (`_github-pages-challenge-<you>`) at your registrar, wait, click Verify. Keep the record.
5. **DNS at your registrar** for `pokyvault.xyz` (delete any default parking/ALIAS records first):

   | Type | Host | Value |
   |---|---|---|
   | A | @ | 185.199.108.153 |
   | A | @ | 185.199.109.153 |
   | A | @ | 185.199.110.153 |
   | A | @ | 185.199.111.153 |
   | AAAA | @ | 2606:50c0:8000::153 |
   | AAAA | @ | 2606:50c0:8001::153 |
   | AAAA | @ | 2606:50c0:8002::153 |
   | AAAA | @ | 2606:50c0:8003::153 |
   | CNAME | www | `<you>.github.io` |

   No wildcard (`*`) records.
6. **Custom domain in the repo.** Settings → Pages → Custom domain: `pokyvault.xyz` → Save. Wait for the DNS check to
   pass, then tick **Enforce HTTPS** (the certificate can take up to an hour). A `CNAME` file isn't needed: with an
   Actions deployment GitHub ignores it and uses this setting.
7. **Site URL.** Settings → Secrets and variables → Actions → Variables → `SITE_URL` = `https://pokyvault.xyz/`.
   The build uses it for canonical links, `og:image`, `sitemap.xml` and `robots.txt` (`siteUrl` in `config.js` is already set for share links).
   Re-run the workflow.
8. **Email.** The privacy and terms pages list `hello@pokyvault.xyz`. Turn on your registrar's free email forwarding
   (or Cloudflare Email Routing) so it reaches your inbox.
9. **Check it:** `https://pokyvault.xyz/`, `/ja/`, `/japan.html`, `/card/base1-4/`, `/sitemap.xml` and a missing URL (custom 404).

Then, in order:

- **Google Search Console**: add the domain property (DNS TXT), submit `https://pokyvault.xyz/sitemap.xml`.
  URL Inspection → Request indexing for new pages (about 10 a day): the homepage, `/scan.html`, `/sets/` and each set guide first.
- **IndexNow** (Bing, DuckDuckGo, Yahoo, ChatGPT search, Yandex, Seznam, Naver): nothing to set up. The `indexnow` job
  submits every sitemap URL after each deploy, using the public key file `public/64aabe778fed8a68c26dde864c7b1465.txt`
  (don't delete or rename it). It never fails the run; check its log under Actions. Optional: add the site to
  Bing Webmaster Tools (it can import from Search Console) to see what Bing indexed.
- **Analytics (Google Tag Manager, already on: `GTM-N2TJBKLL` in `config.js`)**. The container's GA4 tag
  (`G-DP3FDBK7Z1`) records page views. To also get the site's own events, in tagmanager.google.com:
  1. **Variables** → New → Data Layer Variable for each parameter you want in reports. All of them: `lang` (every event),
     `card_id`, `rank`, `record_id`, `destination`, `host`, `partner`, `search_term`, `results`, `era`, `category`,
     `page`, `sort`, `method`, `mode`, `found`, `pockets`, `items`, `to`, `accepted`, `choice`, `skipped`.
  2. **Triggers** → New → Custom Event, Event name `.*`, tick "Use regex matching", fire on
     *Some custom events* where `Event` *does not match RegEx* `^gtm\.`.
  3. **Tags** → New → *Google Analytics: GA4 Event*, Measurement ID `G-DP3FDBK7Z1`, Event name `{{Event}}`,
     add each variable from step 1 as an event parameter, trigger from step 2.
  4. Restrict the GA4 tags to the live site: add a trigger condition `Page Hostname` *equals* `pokyvault.xyz`
     (otherwise local previews on `localhost` are counted). **Submit** → Publish.
  5. In GA4 → Admin → Events, mark `card_details`, `outbound_click` and `share` as key events.

  Events we send: `card_flip`, `card_details`, `outbound_click`, `share`, `search`, `filter_change`, `sort_change`,
  `surprise_me`, `intro_complete`, `language_change`, `language_offer`, `consent_choice`, `error`, `record_flip`,
  `record_details`, `scan_camera`, `scan_upload`, `scan_start`, `scan_done`, `scan_fix`, `collection_add`, `collection_export`. The consent
  defaults are pushed before the container loads, so GA4 respects Consent Mode. The CSP only allows script files from
  Google hosts: **Custom HTML tags and custom JavaScript variables won't run** (by design). To skip GTM, set
  `gtmId: ''` and `ga4Id: 'G-…'` instead.
- **AdSense** (after a few weeks live with some traffic):
  - put `ca-pub-…` in `config.js`, uncomment the `google-adsense-account` meta on every page
    (`index.html`, `records.html`, `scan.html`, `japan.html`, `about.html`, `privacy.html`, `terms.html` and the template in `scripts/build.mjs`) and fill `public/ads.txt`;
  - after approval create 3 display units → slot IDs into `config.js` (`inGrid`, `footer`, `cardPage`);
  - Privacy & messaging → publish the **European regulations** and **US state regulations** messages,
    then set `consent.mode: 'google-cmp'` in `config.js`.
- **Affiliates**: TCGplayer (via Impact) and eBay Partner Network; once approved, wrap `tcgplayer.url` in `scripts/build.mjs`.
- Retake `public/og-image.png` / `og-image-ja.png` (1200×630, hero + top 5) now and then so previews show current cards.

**Brand assets**: `public/assets/img/logo-mark.svg` (master), `public/favicon.svg` (simplified for 16–32 px),
`public/apple-touch-icon.png` (180), `public/assets/img/icon-192.png`, `icon-512.png`, `icon-maskable-512.png`.
Wordmark = "Poky" in ink + "Vault" in the holo gradient (`.brand-accent`), set in the system font.

## Capacity: how much traffic can this handle?

There is no server: every request is a static file from GitHub's CDN (Fastly), so concurrent users and
traffic spikes (a Reddit front page, a viral TikTok) are not a problem. The limits are GitHub's **soft** quotas:
**100 GB bandwidth per month**, **1 GB published site** (we're at ~31 MB) and 10 builds per hour (we do ~1/day).
Over the soft limit GitHub emails you first and suggests a CDN; it doesn't switch the site off overnight.

What one visit costs on our bandwidth (gzip, measured). Card images come from TCGdex's CDN, not ours:

| Visit | First time | Returning (cached) |
|---|---|---|
| Top 100 or Japanese list | ~57 KB (HTML, CSS, JS, `cards.json`) | ~10–20 KB (new prices + 304s) |
| Card page from Google | ~18 KB | ~3 KB |
| Records page | ~30 KB | ~5 KB |
| **First scan** (OCR engine + English model) | **~4.6 MB** | ~0 (model cached in IndexedDB) |

Rough monthly capacity on the free 100 GB (a session = landing page + ~2 more pages ≈ 80 KB):

| Visitor mix | Sessions / month | ≈ Daily active users |
|---|---|---|
| Browsing only | ~1.2 million | ~40,000 |
| 5% try the scanner | ~330,000 | ~11,000 |
| 10% try the scanner | ~190,000 | ~6,000 |

The scanner is the bottleneck: one first scan costs as much as ~60 browsing sessions.

**When you outgrow it** (Settings → Pages shows no bandwidth meter, so watch Analytics):
1. **Cloudflare in front (free, recommended first)**: move `pokyvault.xyz` DNS to Cloudflare, proxy the records
   (orange cloud), SSL mode "Full". Cloudflare's cache serves most requests (add a Cache Rule for `/vendor/*`,
   `/assets/*`, `*.png` with a 30-day edge TTL), so GitHub sees a fraction of the traffic. Bandwidth is unmetered on the free plan.
2. **Move the OCR files off GitHub**: host `public/vendor/tesseract/` on Cloudflare R2 (free egress) and update
   `corePath`/`langPath` in `scan.js` plus the scan page's CSP.
3. **Cloudflare Pages** as the host: same `public/` folder, unlimited bandwidth, and it allows commercial sites.

**Two policy notes.**
- GitHub's terms say Pages isn't meant to be free hosting for an online business or a site built mainly around
  commercial transactions. An ad-supported content site with a few affiliate links is common on Pages, but if the
  site becomes a real business or GitHub asks, move it to Cloudflare Pages (an hour of work: same files, same domain).
- **TCGdex** (prices and card images) is a free community API. Above ~10k DAU, cache card images through your own
  Cloudflare zone (or mirror the top 200 images into the build) so the site isn't putting heavy load on a volunteer project.

## Launch plan (week 1, $0)

- Record a 15s vertical screen capture of the intro (mascot run → zap → flip the #1 card).
- Day 1: r/PokemonTCG "I built a free site that ranks the 100 most valuable cards daily — feedback?"
  (check each subreddit's self-promo rules first). Day 2: r/pkmntcgcollections. Day 3: r/PokeInvesting.
- TikTok/Reels/Shorts: "The most valuable Pokémon card right now is…", "Guess the price", "Biggest mover this week".
- Weekly: post "Biggest movers this week" using the *Hottest movers* sort.
- Scanner hook: "I scanned my childhood binder, here's what it's worth" (screen-record a binder page scan).
- Records hook: "The $16.5M Pokémon card: every million-dollar sale, ranked" (link the Records page; news-driven, evergreen).

## Data & legal notes

- Prices: ungraded near-mint TCGplayer market prices (USD), plus Cardmarket (EUR) reference values, via TCGdex.
  Japanese list: Cardmarket (EUR → USD at the ECB rate). Species names: PokeAPI (BSD-3), credited in the page footer.
- The mascot ("Sparky") is an original character. We deliberately don't use Pikachu or other official
  artwork in our own branding. Official card images are shown only to identify the cards being priced
  (normal for price guides). See `public/terms.html`.
