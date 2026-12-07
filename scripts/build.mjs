#!/usr/bin/env node
/**
 * PokyVault data + page builder (Node >= 20, zero dependencies).
 *
 *   node scripts/build.mjs            refresh prices, update data + history, generate pages
 *   node scripts/build.mjs --full     force a full scan of every card (otherwise weekly)
 *   node scripts/build.mjs --offline  reuse public/data/cards.json, only (re)generate pages
 *   node scripts/build.mjs --records  re-fetch only the cards linked from the auction records
 *   node scripts/build.mjs --japan    refresh only the modern Japanese list (public/data/cards-ja.json)
 *
 * Env:
 *   SITE_URL   absolute site URL for canonical/sitemap, e.g. https://pokyvault.xyz/
 *
 * Source: TCGdex (https://tcgdex.dev, free, no key) which carries daily TCGplayer (USD) and
 * Cardmarket (EUR) prices per card. The API cannot sort by price, so:
 *   - full scan (weekly, ~24k cards, ~15 min): price every card, remember the top 600
 *     "candidates" and every known card id in data/scan-state.json (not deployed)
 *   - daily scan: re-price the candidates + any card id we have never seen (new sets)
 * Ranking = highest sales-based price across printed variants (ungraded), top 100 (see bestTcgPrice).
 * If a refresh fails or looks incomplete we keep the last known good data.
 */
import { mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bestTcgPrice, cardmarketFor, cardmarketValue, cmFields, money } from '../public/assets/js/pricing.js';
import { LANGS } from '../public/assets/js/i18n.js';
import { localizePage, loadDict, PAGES } from './i18n.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = path.join(ROOT, 'public');
const DATA_DIR = path.join(PUBLIC, 'data');
const CARDS_FILE = path.join(DATA_DIR, 'cards.json');
const HISTORY_FILE = path.join(DATA_DIR, 'history.json');
const STATE_FILE = path.join(ROOT, 'data', 'scan-state.json');
// Japanese list (modern sets with images; Cardmarket prices)
const JA_CARDS_FILE = path.join(DATA_DIR, 'cards-ja.json');
const JA_HISTORY_FILE = path.join(DATA_DIR, 'history-ja.json');
const JA_STATE_FILE = path.join(ROOT, 'data', 'scan-state-ja.json');
const DEX_FILE = path.join(ROOT, 'data', 'dex-names.json');

const OFFLINE = process.argv.includes('--offline');
const FORCE_FULL = process.argv.includes('--full');
const RECORDS_ONLY = process.argv.includes('--records'); // re-fetch only the auction-record cards, keep the Top 100 as is
const JAPAN_ONLY = process.argv.includes('--japan'); // refresh only the Japanese list
const API = 'https://api.tcgdex.net/v2/en';
const API_JA = 'https://api.tcgdex.net/v2/ja';
const JA_CANDIDATES = 300;
const SITE_URL = normalizeSiteUrl(process.env.SITE_URL || '');
const TOP_N = 100;
const CANDIDATES = 600;
const FULL_SCAN_EVERY_DAYS = 7;
const CONCURRENCY = 8;
const HISTORY_DAYS = 400;

const IMG_HOSTS = new Set(['assets.tcgdex.net', 'tcgplayer-cdn.tcgplayer.com']);
const LINK_HOSTS = new Set(['www.tcgplayer.com', 'www.cardmarket.com']);
const ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
const log = (...a) => console.log('[build]', ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const today = () => new Date().toISOString().slice(0, 10);

function normalizeSiteUrl(u) {
  if (!u) return '';
  try {
    const url = new URL(u);
    if (url.protocol !== 'https:' && url.hostname !== 'localhost') return '';
    return url.href.endsWith('/') ? url.href : url.href + '/';
  } catch { return ''; }
}

// ---------- validation helpers ----------
const str = (x, max = 200) => (typeof x === 'string' ? x.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max) : '');
const strList = (x, max = 6) => (Array.isArray(x) ? x.map((s) => str(s, 40)).filter(Boolean).slice(0, max) : []);

function safeUrl(u, hosts) {
  try {
    const url = new URL(u);
    return url.protocol === 'https:' && hosts.has(url.hostname) ? url.href : '';
  } catch { return ''; }
}

function isoDate(d) {
  const m = /^(\d{4})[/-](\d{2})[/-](\d{2})/.exec(str(d, 30));
  return m ? `${m[1]}-${m[2]}-${m[3]}` : '';
}

// ---------- fetching ----------
async function getJson(url, label) {
  const headers = { Accept: 'application/json', 'User-Agent': 'pokyvault-build/1.0 (static price guide)' };
  let lastErr;
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(60_000) });
      if (res.status === 404) return null;
      if (res.status === 429 || res.status >= 500) throw new Error(`HTTP ${res.status}`);
      if (!res.ok) throw new Error(`HTTP ${res.status} (not retrying)`);
      return await res.json();
    } catch (err) {
      lastErr = err;
      if (/not retrying/.test(err.message)) break;
      const wait = 1000 * 2 ** attempt + Math.random() * 1000;
      if (attempt > 1) log(`${label} attempt ${attempt} failed (${err.message}); retrying in ${Math.round(wait / 1000)}s`);
      await sleep(wait);
    }
  }
  throw new Error(`${label}: ${lastErr?.message}`);
}

/** Run `fn` over `items` with limited concurrency; returns { results: Map, failed: [] }. */
async function pool(items, fn, label) {
  const results = new Map();
  const failed = [];
  let i = 0;
  let done = 0;
  const step = Math.max(500, Math.ceil(items.length / 10));
  async function worker() {
    while (i < items.length) {
      const item = items[i++];
      try {
        results.set(item, await fn(item));
      } catch (err) {
        failed.push(item);
        log(`giving up on ${err.message}`);
      }
      if (++done % step === 0) log(`${label}: ${done}/${items.length}`);
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  return { results, failed };
}

const fetchCard = (id) => getJson(`${API}/cards/${encodeURIComponent(id)}`, `card ${id}`);
const fetchSet = (id) => getJson(`${API}/sets/${encodeURIComponent(id)}`, `set ${id}`);

// ---------- normalization ----------
let EUR_USD = 1.08; // replaced by the ECB rate at refresh time
let EUR_USD_LOADED = false;

/** Cheap pass used for every card during scans: just id + ranking value. */
function cardValue(raw) {
  if (!raw || !ID_RE.test(str(raw.id, 64))) return null;
  return bestTcgPrice(raw.pricing?.tcgplayer, raw.pricing?.cardmarket, EUR_USD)?.best.value ?? null;
}

async function loadExchangeRate() {
  try {
    const j = await getJson('https://api.frankfurter.dev/v1/latest?base=EUR&symbols=USD', 'EUR/USD rate');
    const r = j?.rates?.USD;
    if (typeof r === 'number' && r > 0.5 && r < 2) { EUR_USD = r; EUR_USD_LOADED = true; log(`EUR→USD ${r} (ECB via frankfurter.dev)`); return; }
  } catch (err) { log(`exchange rate unavailable (${err.message})`); }
  log(`using fallback EUR→USD ${EUR_USD}`);
}

function normalizeCard(raw, set) {
  const id = str(raw?.id, 64);
  if (!ID_RE.test(id)) return null;
  const tcg = bestTcgPrice(raw.pricing?.tcgplayer, raw.pricing?.cardmarket, EUR_USD);
  if (!tcg) return null;
  const imageBase = safeUrl(raw.image, IMG_HOSTS); // may be missing for brand-new sets
  const cm = raw.pricing?.cardmarket || {};
  // TCGdex sometimes links a card to the wrong Cardmarket product: cardmarketFor() nulls the numbers on a >5x mismatch.
  const cmData = cardmarketFor(cm, tcg.best, EUR_USD);
  const name = str(raw.name, 80);
  const official = Number.isInteger(raw.set?.cardCount?.official) ? raw.set.cardCount.official : null;
  return {
    id,
    name,
    supertype: str(raw.category, 30),
    stage: str(raw.stage, 30),
    types: strList(raw.types),
    hp: Number.isInteger(raw.hp) ? String(raw.hp) : '',
    number: str(raw.localId, 16),
    rarity: str(raw.rarity, 60),
    artist: str(raw.illustrator, 80),
    flavorText: str(raw.description, 400),
    set: {
      id: str(raw.set?.id, 40),
      name: str(raw.set?.name, 80),
      series: str(set?.serie?.name, 60),
      printedTotal: official,
      releaseDate: isoDate(set?.releaseDate),
      symbol: safeUrl(raw.set?.symbol ? `${raw.set.symbol}.webp` : '', IMG_HOSTS),
      logo: safeUrl(raw.set?.logo ? `${raw.set.logo}.webp` : '', IMG_HOSTS)
    },
    images: imageBase ? { small: `${imageBase}/low.webp`, large: `${imageBase}/high.webp` } : { small: '', large: '' },
    price: { value: tcg.best.value, variant: tcg.best.variant, label: tcg.best.label, source: tcg.best.source, currency: 'USD' },
    tcgplayer: {
      productId: tcg.best.productId,
      url: tcg.best.productId ? safeUrl(`https://www.tcgplayer.com/product/${tcg.best.productId}`, LINK_HOSTS) : '',
      updatedAt: isoDate(raw.pricing?.tcgplayer?.updated),
      variants: tcg.variants
    },
    cardmarket: {
      updatedAt: isoDate(cm.updated),
      ...cmData
    }
  };
}

async function urlExists(url) {
  try {
    const res = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(20_000) });
    return res.ok;
  } catch { return true; } // network hiccup: don't drop art we can't disprove
}

/**
 * New sets often have no TCGdex art yet: fall back to TCGplayer's product image (same product we link to),
 * otherwise blank the URLs so the client shows its "art coming soon" tile instead of a broken image.
 */
async function verifyImages(cards) {
  const { results } = await pool(cards, async (c) => {
    const r = {
      small: c.images.small ? await urlExists(c.images.small) : false,
      symbol: c.set.symbol ? await urlExists(c.set.symbol) : false
    };
    if (!r.small && c.tcgplayer.productId) {
      const base = `https://tcgplayer-cdn.tcgplayer.com/product/${c.tcgplayer.productId}`;
      r.fallback = (await urlExists(`${base}_400w.jpg`)) ? { small: `${base}_400w.jpg`, large: `${base}_in_1000x1000.jpg`, credit: 'TCGplayer' } : null;
    }
    return r;
  }, 'image check');
  let fallback = 0, missing = 0;
  for (const c of cards) {
    const r = results.get(c);
    if (r && !r.small) {
      if (r.fallback) { c.images = r.fallback; fallback++; } else { c.images = { small: '', large: '' }; missing++; }
    }
    if (r && !r.symbol) c.set.symbol = '';
  }
  log(`image check: ${fallback} cards use TCGplayer art, ${missing} without art`);
}

// ---------- history & change ----------
function updateHistory(history, cards, date) {
  const series = history.series || {};
  const cutoff = new Date(Date.parse(date) - HISTORY_DAYS * 864e5).toISOString().slice(0, 10);
  for (const c of cards) {
    const s = (series[c.id] || []).filter(([d]) => d !== date && d >= cutoff);
    s.push([date, c.price.value]);
    s.sort((a, b) => (a[0] < b[0] ? -1 : 1));
    series[c.id] = s;
  }
  for (const id of Object.keys(series)) {
    series[id] = series[id].filter(([d]) => d >= cutoff);
    if (!series[id].length) delete series[id];
  }
  return { updated: date, series };
}

function computeChange(card, history, date) {
  const s = history.series?.[card.id] || [];
  const target = Date.parse(date) - 7 * 864e5;
  // Oldest point within 6–10 days ago → our own tracked weekly change (same TCGplayer basis).
  const past = s.find(([d]) => {
    const t = Date.parse(d);
    return t <= target + 864e5 && t >= target - 3 * 864e5;
  });
  if (past && past[1] > 0) return { pct: round3(card.price.value / past[1] - 1), basis: 'tracked-7d' };
  const { avg7, avg30 } = card.cardmarket;
  if (avg7 && avg30) return { pct: round3(avg7 / avg30 - 1), basis: 'cardmarket-7v30' };
  return null;
}
const round3 = (x) => Math.round(x * 1000) / 1000;

// ---------- HTML generation ----------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const usd = (v) => (v == null ? '—' : new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: v >= 100 ? 0 : 2 }).format(v));
const eur = (v) => (v == null ? '—' : new Intl.NumberFormat('en-IE', { style: 'currency', currency: 'EUR', maximumFractionDigits: v >= 100 ? 0 : 2 }).format(v));
const year = (c) => (c.set.releaseDate || '').slice(0, 4);

const CSP = "default-src 'self'; script-src 'self' https://pagead2.googlesyndication.com https://*.googlesyndication.com https://www.googletagmanager.com https://*.google.com https://*.gstatic.com https://*.doubleclick.net https://*.googleadservices.com https://*.adtrafficquality.google https://fundingchoicesmessages.google.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; font-src 'self' data:; connect-src 'self' https://*.google-analytics.com https://*.analytics.google.com https://*.googletagmanager.com https://*.google.com https://*.googlesyndication.com https://*.doubleclick.net https://*.adtrafficquality.google https://fundingchoicesmessages.google.com; frame-src https://*.google.com https://*.googlesyndication.com https://*.doubleclick.net https://*.adtrafficquality.google https://fundingchoicesmessages.google.com; object-src 'none'; base-uri 'self'; form-action 'self'; upgrade-insecure-requests";

function langMenuHtml(lang, hrefFor) {
  return `<details class="lang-menu"><summary aria-label="${esc(lang.label)}"><span class="lang-globe" aria-hidden="true">🌐</span><span>${esc(lang.short)}</span></summary><ul>${LANGS
    .map((l) => `<li><a href="${esc(hrefFor(l))}" hreflang="${l.code}" lang="${l.code}"${l === lang ? ' aria-current="true"' : ''}>${esc(l.label)}</a></li>`).join('')}</ul></details>`;
}

/** <link rel="alternate" hreflang> set for a page that exists in every language (needs SITE_URL). */
function alternates(pagePath) {
  if (!SITE_URL) return '';
  return [...LANGS.map((l) => `<link rel="alternate" hreflang="${l.code}" href="${esc(SITE_URL + l.path + pagePath)}">`),
    `<link rel="alternate" hreflang="x-default" href="${esc(SITE_URL + pagePath)}">`].join('\n');
}

function cardPage(c, prev, next, data, lang, dict) {
  const tt = (key, fallback, vars) => {
    const s = typeof dict[key] === 'string' ? dict[key] : fallback;
    return vars ? s.replace(/\{(\w+)\}/g, (m, k) => (vars[k] ?? m)) : s;
  };
  const rt = (key, fallback) => (typeof dict[key] === 'string' ? dict[key] : fallback); // shared runtime strings
  const money = (v, cur) => (v == null ? '—' : new Intl.NumberFormat(lang.locale, { style: 'currency', currency: cur, maximumFractionDigits: v >= 100 ? 0 : 2 }).format(v));
  const $usd = (v) => money(v, 'USD');
  const $eur = (v) => money(v, 'EUR');
  const up = lang.path ? '../../../' : '../../'; // to the site root
  const home = '../../'; // to this language's home
  const pagePath = `card/${c.id}/`;
  const canonical = SITE_URL ? `${SITE_URL}${lang.path}${pagePath}` : '';
  const VAR = { '1st-edition-holofoil': 'rt.var.1stHolo', '1st-edition': 'rt.var.1st', 'unlimited-holofoil': 'rt.var.unlHolo', unlimited: 'rt.var.unl', holofoil: 'rt.var.holo', 'reverse-holofoil': 'rt.var.reverse', normal: 'rt.var.normal' };
  const variantLabel = (key, label) => rt(VAR[key] || '', label);
  const JA = c.market === 'ja'; // modern Japanese list: Japanese printed name, Cardmarket-only prices
  const shown = (x) => (x.market === 'ja' && lang.code !== 'ja' && x.nameEn ? x.nameEn : x.name);
  const name = shown(c);
  const altName = JA ? (name === c.name ? c.nameEn : c.name) : '';
  const setName = JA ? `${c.set.name} (${c.set.id})` : c.set.name;
  const listHome = JA ? `${home}japan.html` : home;
  const source = rt({ 'TCGplayer market': 'rt.src.market', 'Est. from Cardmarket sales': 'rt.src.estimate', 'Cardmarket sales': 'rt.src.cmSales' }[c.price.source] || '', c.price.source || 'TCGplayer market');
  const basis = JA ? source : `${source} · ${variantLabel(c.price.variant, c.price.label)}`;
  const vars = { name, set: setName, number: c.number, year: year(c), rank: c.rank, price: $usd(c.price.value), basis };
  // The Japanese list has its own wording (keys card.jp.*); everything else is shared.
  const K = JA ? {
    title: ['card.jp.title', '{name} ({set} {number}) Japanese card price: {price} | PokyVault'],
    desc: ['card.jp.desc', '{name} from the Japanese set {set} is #{rank} of the 100 most valuable modern Japanese Pokémon cards, valued at {price} ({basis}). Updated daily.'],
    crumb: ['card.jp.crumbHome', 'Top 100 Japanese Pokémon cards'],
    lede: ['card.jp.lede', '{name} from the Japanese set {set} ({year}) ranks #{rank} among the most valuable modern Japanese Pokémon cards we track.'],
    ledeEnd: ['card.jp.ledeEnd', 'Prices are Cardmarket sales of ungraded copies, converted from euros, and refresh daily.'],
    og: ['card.jp.ogTitle', '{name}: {price} · #{rank} most valuable modern Japanese Pokémon card'],
    rank: ['card.jp.rank', '#{rank} of 100 most valuable modern Japanese cards'],
    open: ['card.jp.open', 'Open in the interactive Japanese list']
  } : {
    title: ['card.title', '{name} ({set} {number}) Price: {price} | PokyVault'],
    desc: ['card.desc', '{name} from {set} is #{rank} of the 100 most valuable Pokémon cards, valued at {price} ({basis}). Updated daily.'],
    crumb: ['card.crumbHome', 'Top 100 Pokémon cards'],
    lede: ['card.lede', '{name} from the {set} set ({year}) ranks #{rank} among the most valuable Pokémon cards we track.'],
    ledeEnd: ['card.ledeEnd', 'Prices are for ungraded copies and refresh daily.'],
    og: ['card.ogTitle', '{name}: {price} · #{rank} most valuable Pokémon card'],
    rank: ['card.rank', '#{rank} of 100 most valuable'],
    open: ['card.open', 'Open in the interactive Top 100']
  };
  const T = (k, v = vars) => tt(K[k][0], K[k][1], v);

  const title = T('title');
  const desc = T('desc');
  const pct = c.change ? `${Math.abs(c.change.pct * 100).toLocaleString(lang.locale, { maximumFractionDigits: 1 })}%` : '';
  const changeTxt = !c.change ? ''
    : c.change.basis === 'tracked-7d'
      ? (c.change.pct >= 0 ? tt('card.weekUp', 'Up {pct} over the last week.', { pct }) : tt('card.weekDown', 'Down {pct} over the last week.', { pct }))
      : (c.change.pct >= 0 ? tt('card.cmUp', 'Its Cardmarket 7-day average is {pct} above the 30-day average.', { pct }) : tt('card.cmDown', 'Its Cardmarket 7-day average is {pct} below the 30-day average.', { pct }));
  const ld = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: T('crumb'), item: SITE_URL ? SITE_URL + lang.path + (JA ? 'japan.html' : '') : undefined },
      { '@type': 'ListItem', position: 2, name, item: canonical || undefined }
    ]
  };
  const facts = [
    ...(JA ? [[rt('rt.f.printedName', 'Printed name'), altName && altName === c.name ? c.name : ''], [rt('rt.f.pokemon', 'Pokémon'), c.pokemon]] : []),
    [rt('rt.f.set', 'Set'), setName], [rt('rt.f.series', 'Series'), c.set.series],
    [rt('rt.f.number', 'Number'), c.set.printedTotal ? `${c.number}/${c.set.printedTotal}` : c.number],
    [rt('rt.f.rarity', 'Rarity'), c.rarity], [rt('rt.f.released', 'Released'), c.set.releaseDate], [rt('rt.artist', 'Artist'), c.artist],
    [rt('rt.f.type', 'Type'), c.types.join(', ')], ['HP', c.hp]
  ].filter(([, v]) => v);
  const variants = Object.entries(c.tcgplayer.variants);
  const cm = c.cardmarket;
  const lede = [T('lede'), changeTxt, T('ledeEnd')].filter(Boolean).join(' ');

  return `<!doctype html>
<html lang="${lang.code}" dir="${lang.dir}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${CSP}">
<meta name="referrer" content="strict-origin-when-cross-origin">
<meta name="site-root" content="${up}">
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
${canonical ? `<link rel="canonical" href="${esc(canonical)}">\n<meta property="og:url" content="${esc(canonical)}">\n${alternates(pagePath)}` : ''}
<meta property="og:type" content="website">
<meta property="og:site_name" content="PokyVault">
<meta property="og:title" content="${esc(T('og'))}">
<meta property="og:description" content="${esc(desc)}">
${c.images.large || SITE_URL ? `<meta property="og:image" content="${esc(c.images.large || `${SITE_URL}og-image.png`)}">` : ''}
<meta name="twitter:card" content="summary_large_image">
<meta name="theme-color" content="#0b0d1a">
<!-- <meta name="google-adsense-account" content="ca-pub-XXXXXXXXXXXXXXXX"> -->
<link rel="icon" href="${up}favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="${up}apple-touch-icon.png">
<link rel="stylesheet" href="${up}assets/css/styles.css">
<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, '\\u003c')}</script>
${lang.path ? `<script type="application/json" id="i18n">${JSON.stringify(Object.fromEntries(Object.entries(dict).filter(([k]) => k.startsWith('rt.consent.')))).replace(/</g, '\\u003c')}</script>` : ''}
<script src="${up}assets/js/config.js" defer></script>
<script src="${up}assets/js/monetize.js" defer></script>
</head>
<body class="page">
<header class="site-header">
  <a class="brand" href="${home}"><img class="brand-mark" src="${up}assets/img/logo-mark.svg" width="30" height="30" alt=""><span class="brand-name">Poky<span class="brand-accent">Vault</span></span></a>
  <nav class="site-nav" aria-label="${esc(rt('common.navLabel', 'Main'))}"><a href="${home}">${esc(rt('common.nav.top', 'Top 100'))}</a><a href="${home}records.html">${esc(rt('common.nav.records', 'Records'))}</a><a href="${home}scan.html">${esc(rt('common.nav.scan', 'Scan'))}</a></nav>
  ${langMenuHtml(lang, (l) => `${up}${l.path}${pagePath}`)}
</header>
<main class="card-page">
  <nav class="crumbs" aria-label="Breadcrumb"><a href="${home}">${esc(rt('common.nav.top', 'Top 100'))}</a> <span aria-hidden="true">/</span> ${JA ? `<a href="${listHome}">${esc(rt('common.japan', 'Japanese cards'))}</a> <span aria-hidden="true">/</span> ` : ''}<span><bdi>${esc(name)}</bdi></span></nav>
  <div class="cp-grid">
    <figure class="cp-media">
      ${c.images.large ? `<img src="${esc(c.images.large)}" alt="${esc(tt('card.alt', '{name} card from {set}', vars))}" width="600" height="825" fetchpriority="high">` : `<div class="no-art no-art--page"><span class="no-art-name">${esc(name)}</span><span class="no-art-set">${esc(setName)}</span><span class="no-art-note">${esc(rt('rt.noArt', 'Card art coming soon'))}</span></div>`}
    </figure>
    <section class="cp-body">
      <p class="eyebrow">${esc(T('rank'))}</p>
      <h1><bdi>${esc(name)}</bdi> <span class="muted">— <bdi>${esc(setName)} ${esc(c.number)}</bdi></span></h1>${altName ? `
      <p class="alt-name" lang="${altName === c.name ? 'ja' : 'en'}">${esc(altName)}</p>` : ''}
      <p class="cp-price"><strong>${$usd(c.price.value)}</strong> <span>${esc(basis)}</span></p>
      <p class="lede">${esc(lede)}</p>
      <dl class="facts">${facts.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>
      ${variants.length ? `<h2>${esc(rt('rt.h.versions', 'Price by version · TCGplayer (USD)'))}</h2>
      <div class="table-wrap"><table class="price-table">
        <thead><tr><th scope="col">${esc(rt('rt.col.version', 'Version'))}</th><th scope="col">${esc(rt('rt.col.low', 'Low'))}</th><th scope="col">${esc(rt('rt.col.market', 'Market'))}</th><th scope="col">${esc(rt('rt.col.high', 'High'))}</th></tr></thead>
        <tbody>${variants.map(([k, v]) => `<tr><th scope="row">${esc(variantLabel(k, v.label))}</th><td>${$usd(v.low)}</td><td>${$usd(v.market)}</td><td>${$usd(v.high)}</td></tr>`).join('')}</tbody>
      </table></div>` : ''}
      ${cm.trend || cm.avg30 ? `<h2>Cardmarket (EUR)</h2><dl class="facts"><div><dt>${esc(rt('rt.trend', 'Trend'))}</dt><dd>${$eur(cm.trend)}</dd></div><div><dt>${esc(rt('rt.avg7', '7-day avg'))}</dt><dd>${$eur(cm.avg7)}</dd></div><div><dt>${esc(rt('rt.avg30', '30-day avg'))}</dt><dd>${$eur(cm.avg30)}</dd></div><div><dt>${esc(rt('rt.from', 'From'))}</dt><dd>${$eur(cm.low)}</dd></div></dl>` : ''}
      <div class="actions">
        <a class="btn btn-primary" href="${listHome}#card=${esc(c.id)}">${esc(T('open'))}</a>
        ${c.tcgplayer.url ? `<a class="btn btn-ghost" href="${esc(c.tcgplayer.url)}" target="_blank" rel="sponsored noopener noreferrer">${esc(rt('rt.buyTcg', 'Buy on TCGplayer'))} ↗</a>` : ''}
      </div>
      <p class="small muted">${esc(tt('card.updated', 'Prices updated {date}. For information only, not financial advice.', { date: data.generatedAt.slice(0, 10) }))}</p>
    </section>
  </div>
  <div class="ad-wrap" data-ad-host><span class="ad-label">${esc(rt('common.ad', 'Advertisement'))}</span><div class="ad-slot" data-ad="cardPage"></div></div>
  <nav class="cp-pager" aria-label="${esc(tt('card.more', 'More cards'))}">
    ${prev ? `<a href="../${esc(prev.id)}/"><span class="dir-arrow" aria-hidden="true">←</span> #${prev.rank} <bdi>${esc(shown(prev))}</bdi></a>` : '<span></span>'}
    ${next ? `<a href="../${esc(next.id)}/">#${next.rank} <bdi>${esc(shown(next))}</bdi> <span class="dir-arrow" aria-hidden="true">→</span></a>` : '<span></span>'}
  </nav>
</main>
<footer class="site-footer">
  <nav aria-label="${esc(rt('common.legal', 'Legal'))}"><a href="${up}about.html">${esc(rt('common.about', 'About'))}</a><a href="${up}privacy.html">${esc(rt('common.privacy', 'Privacy'))}</a><a href="${up}terms.html">${esc(rt('common.terms', 'Terms'))}</a><a href="#" data-consent-open>${esc(rt('common.cookies', 'Cookie settings'))}</a></nav>
  <p class="small muted">${esc(tt('card.footer', 'PokyVault is an independent fan-made price guide, not affiliated with Nintendo, The Pokémon Company, Creatures or GAME FREAK. Card images and names © their respective owners. Data via TCGdex; prices from TCGplayer & Cardmarket.'))}</p>
</footer>
</body>
</html>
`;
}

async function writePages(data, japan = null) {
  const cards = data.cards;
  const jaCards = japan?.cards || [];
  const dicts = Object.fromEntries(await Promise.all(LANGS.map(async (l) => [l.code, l.path ? await loadDict(l.code) : {}])));

  // per-card pages, every language
  for (const lang of LANGS) {
    const dir = path.join(PUBLIC, lang.path, 'card');
    await rm(dir, { recursive: true, force: true });
    for (let i = 0; i < cards.length; i++) {
      const c = cards[i];
      if (!ID_RE.test(c.id)) continue;
      await mkdir(path.join(dir, c.id), { recursive: true });
      await writeFile(path.join(dir, c.id, 'index.html'), cardPage(c, cards[i - 1], cards[i + 1], data, lang, dicts[lang.code]));
    }
    for (let i = 0; i < jaCards.length; i++) { // ids are "jp-…", so they never collide with English ones
      const c = jaCards[i];
      if (!ID_RE.test(c.id) || !c.id.startsWith('jp-')) continue;
      await mkdir(path.join(dir, c.id), { recursive: true });
      await writeFile(path.join(dir, c.id, 'index.html'), cardPage(c, jaCards[i - 1], jaCards[i + 1], japan, lang, dicts[lang.code]));
    }
  }
  log(`wrote ${cards.length + jaCards.length} card pages (${jaCards.length} Japanese) × ${LANGS.length} languages`);

  // translated copies of the main pages (from the English sources, before SEO tags are added to them)
  const sources = Object.fromEntries(await Promise.all(PAGES.map(async (p) => [p, await readFile(path.join(PUBLIC, p), 'utf8')])));
  for (const lang of LANGS.slice(1)) {
    const missing = new Set();
    await mkdir(path.join(PUBLIC, lang.path), { recursive: true });
    for (const page of PAGES) {
      let html = localizePage(sources[page], lang, dicts[lang.code], missing);
      if (SITE_URL) html = withSeo(html, `${SITE_URL}${lang.path}${page === 'index.html' ? '' : page}`, page);
      await writeFile(path.join(PUBLIC, lang.path, page), html);
    }
    if (missing.size) log(`${lang.code}: ${missing.size} untranslated keys (English shown): ${[...missing].slice(0, 8).join(', ')}${missing.size > 8 ? '…' : ''}`);
  }
  log(`wrote ${PAGES.length} pages × ${LANGS.length - 1} translations`);

  const lastmod = data.generatedAt.slice(0, 10);
  if (SITE_URL) {
    // every language version listed, each with its alternates (Google's hreflang-in-sitemap format)
    const multi = [...PAGES.map((p) => (p === 'index.html' ? '' : p)), ...[...cards, ...jaCards].map((c) => `card/${c.id}/`)];
    const entry = (loc, alts) => `  <url><loc>${esc(loc)}</loc><lastmod>${lastmod}</lastmod>${alts}</url>`;
    const altLinks = (p) => LANGS.map((l) => `<xhtml:link rel="alternate" hreflang="${l.code}" href="${esc(SITE_URL + l.path + p)}"/>`).join('')
      + `<xhtml:link rel="alternate" hreflang="x-default" href="${esc(SITE_URL + p)}"/>`;
    const lines = [];
    for (const p of multi) for (const l of LANGS) lines.push(entry(SITE_URL + l.path + p, altLinks(p)));
    for (const p of ['about.html', 'privacy.html', 'terms.html']) lines.push(entry(SITE_URL + p, ''));
    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${lines.join('\n')}\n</urlset>\n`;
    await writeFile(path.join(PUBLIC, 'sitemap.xml'), xml);
    await writeFile(path.join(PUBLIC, 'robots.txt'), `User-agent: *\nAllow: /\n\nSitemap: ${SITE_URL}sitemap.xml\n`);
    log(`wrote sitemap.xml (${lines.length} urls) for ${SITE_URL}`);

    // Absolute social/canonical/hreflang tags for the English pages (in CI this edits the deploy copy only).
    for (const page of PAGES) {
      const pageFile = path.join(PUBLIC, page);
      const html = await readFile(pageFile, 'utf8');
      if (!html.includes('rel="canonical"')) await writeFile(pageFile, withSeo(html, `${SITE_URL}${page === 'index.html' ? '' : page}`, page));
    }
  } else {
    await writeFile(path.join(PUBLIC, 'robots.txt'), 'User-agent: *\nAllow: /\n');
    log('SITE_URL not set: skipped sitemap.xml');
  }
}

/** Canonical, og:url, absolute og:image and hreflang alternates for a main page. */
function withSeo(html, canonical, page) {
  const p = page === 'index.html' ? '' : page;
  return html.replace(/<meta property="og:image" content="(?:\.\.\/)?(og-image(?:-[a-z]+)?\.png)">/,
    (_, img) => `<meta property="og:image" content="${esc(SITE_URL)}${img}">\n<meta property="og:url" content="${esc(canonical)}">\n<link rel="canonical" href="${esc(canonical)}">\n${alternates(p)}`);
}

/* ---------- auction records: catalogue facts + today's ungraded price (data/records-live.json) ---------- */
async function refreshRecordsLive(data) {
  const auctions = await readJson(path.join(DATA_DIR, 'auctions.json'), { records: [] });
  const ids = [...new Set((auctions.records || []).map((r) => str(r.tcgdexId, 64)).filter((id) => ID_RE.test(id)))];
  if (!ids.length) return;
  const ranks = new Map((data?.cards || []).map((c) => [c.id, c.rank]));
  const { results, failed } = await pool(ids, fetchCard, 'record cards');
  if (failed.length) { log(`records-live: ${failed.length} cards failed, keeping the previous file`); return; }
  const cards = {};
  for (const [id, raw] of results) {
    if (!raw) continue;
    const tcg = bestTcgPrice(raw.pricing?.tcgplayer, raw.pricing?.cardmarket, EUR_USD);
    const variants = Object.fromEntries(Object.entries(tcg?.variants || {}).map(([k, v]) => [k, { label: v.label, market: v.market, low: v.low }]));
    cards[id] = {
      name: str(raw.name, 80), set: str(raw.set?.name, 80), number: str(raw.localId, 12),
      setTotal: Number.isInteger(raw.set?.cardCount?.official) ? raw.set.cardCount.official : null,
      rarity: str(raw.rarity, 40), artist: str(raw.illustrator, 60), released: isoDate(raw.set?.releaseDate || ''),
      variants, url: tcg?.best.productId ? `https://www.tcgplayer.com/product/${tcg.best.productId}` : '',
      rank: ranks.get(id) ?? null, priced: today()
    };
  }
  await writeFile(path.join(DATA_DIR, 'records-live.json'), JSON.stringify({ generatedAt: new Date().toISOString(), cards }));
  log(`records-live: ${Object.keys(cards).length} catalogue cards for the auction records`);
}

/* ---------- modern Japanese list (public/data/cards-ja.json) ----------
 * TCGdex has images for Japanese cards only from about 2022–2024, and Cardmarket (EUR) prices only.
 * So this is "the most valuable modern Japanese cards", ranked by cardmarketValue() and shown in USD.
 * Same scan strategy as the English list: every image card weekly, the top 300 + new cards daily.
 */
const JA_PREFIX = { かがやく: 'Radiant ', アローラ: 'Alolan ', ガラル: 'Galarian ', ヒスイ: 'Hisuian ', パルデア: 'Paldean ', オリジン: 'Origin Forme ' };
const JA_SUFFIX = [['VSTAR', ' VSTAR'], ['VMAX', ' VMAX'], ['V-UNION', ' V-UNION'], ['V', ' V'], ['ex', ' ex'], ['EX', '-EX'], ['GX', '-GX'], ['BREAK', ' BREAK']];
// "<trainer>の<Pokémon>" cards (Iono's Bellibolt ex). Only owners whose English card name is certain.
const JA_OWNER = { ナンジャモ: "Iono's ", リーリエ: "Lillie's ", N: "N's ", エリカ: "Erika's ", シロナ: "Cynthia's ", マリィ: "Marnie's ", ホップ: "Hop's ", ダイゴ: "Steven's ", ロケット団: "Team Rocket's ", ボタン: "Penny's ", ペパー: "Arven's ", ネモ: "Nemona's " };
// Supporter cards named exactly after a character: English name used only as a search alias (aka), never displayed.
const JA_TRAINER = { ナンジャモ: 'Iono', リーリエ: 'Lillie', N: 'N', シロナ: 'Cynthia', マリィ: 'Marnie', ホップ: 'Hop', ダイゴ: 'Steven',
  ボタン: 'Penny', ペパー: 'Arven', ネモ: 'Nemona', ゼイユ: 'Carmine', サザレ: 'Briar', ミモザ: 'Miriam', セレナ: 'Serena',
  グルーシャ: 'Grusha', タロ: 'Lacey', メロコ: 'Mela', エリカ: 'Erika', カトレア: 'Caitlin', アセロラ: 'Acerola', ロケット団: 'Team Rocket' };

let jaSpecies = null; // Japanese species name -> dex id, built once from dex-names.json
/**
 * English name and species for a Japanese Pokémon card whose name is exactly [owner の][form] + species (& species…) + [suffix].
 * Species come from the card's dex ids, or (TCGdex often leaves them out) from the Japanese species name itself.
 * Anything else (trainers, extra words) returns nameEn '' and keeps the printed name.
 */
function englishName(jaName, dexIds, dex) {
  if (!jaSpecies) jaSpecies = new Map(Object.entries(dex).map(([id, [, ja]]) => [ja, Number(id)]));
  let rest = jaName.replace(/[\s　]+/g, '');
  let owner = '';
  const no = rest.indexOf('の');
  if (no > 0 && Object.hasOwn(JA_OWNER, rest.slice(0, no))) { owner = JA_OWNER[rest.slice(0, no)]; rest = rest.slice(no + 1); }
  let prefix = '';
  for (const [k, v] of Object.entries(JA_PREFIX)) if (rest.startsWith(k)) { prefix = v; rest = rest.slice(k.length); break; }
  let suffix = '';
  for (const [k, v] of JA_SUFFIX) if (rest.endsWith(k)) { suffix = v; rest = rest.slice(0, -k.length); break; }
  const parts = rest.split(/[&＆]/);
  const known = (Array.isArray(dexIds) ? dexIds : []).filter((n) => Number.isInteger(n) && dex[n]);
  const ids = known.length === parts.length && parts.every((p, i) => p === dex[known[i]][1]) ? known : parts.map((p) => jaSpecies.get(p));
  if (!ids.length || ids.some((n) => !n)) return { nameEn: '', pokemon: known.map((n) => dex[n][0]).join(' & ') };
  const species = ids.map((n) => dex[n][0]).join(' & ');
  return { nameEn: `${owner}${prefix}${species}${suffix}`, pokemon: species };
}

function normalizeJapanCard(raw, set, dex) {
  const tcgdexId = str(raw?.id, 60);
  if (!ID_RE.test(tcgdexId)) return null;
  const cm = raw.pricing?.cardmarket || {};
  const eurValue = cardmarketValue(cm);
  const imageBase = safeUrl(raw.image, IMG_HOSTS);
  if (!eurValue || !imageBase) return null;
  const name = str(raw.name, 80);
  const dexIds = (Array.isArray(raw.dexId) ? raw.dexId : []).filter((n) => Number.isInteger(n) && n > 0 && n < 2000).slice(0, 3);
  const official = Number.isInteger(raw.set?.cardCount?.official) ? raw.set.cardCount.official : null;
  return {
    id: `jp-${tcgdexId}`,
    tcgdexId,
    market: 'ja',
    name,
    ...(str(raw.category, 30) === 'Pokemon' ? englishName(name, dexIds, dex) : { nameEn: '', pokemon: '' }),
    aka: Object.hasOwn(JA_TRAINER, name.split('の')[0]) ? JA_TRAINER[name.split('の')[0]] : '', // 'Iono' for ナンジャモ and ナンジャモのハラバリーex
    supertype: str(raw.category, 30),
    stage: str(raw.stage, 30),
    types: strList(raw.types),
    hp: Number.isInteger(raw.hp) ? String(raw.hp) : '',
    number: str(raw.localId, 16),
    rarity: str(raw.rarity, 60),
    artist: str(raw.illustrator, 80),
    flavorText: '',
    set: {
      id: str(raw.set?.id, 40),
      name: str(raw.set?.name, 80),
      series: str(set?.serie?.name, 60),
      printedTotal: official,
      releaseDate: isoDate(set?.releaseDate),
      symbol: safeUrl(raw.set?.symbol ? `${raw.set.symbol}.webp` : '', IMG_HOSTS),
      logo: ''
    },
    images: { small: `${imageBase}/low.webp`, large: `${imageBase}/high.webp` },
    price: { value: Math.round(eurValue * EUR_USD * 100) / 100, eur: eurValue, variant: '', label: '', source: 'Cardmarket sales', currency: 'USD' },
    tcgplayer: { productId: null, url: '', updatedAt: '', variants: {} },
    cardmarket: { updatedAt: isoDate(cm.updated), printing: '', mismatch: false, ...cmFields(cm, false) }
  };
}

async function refreshJapan() {
  const dex = await readJson(DEX_FILE, {});
  if (Object.keys(dex).length < 1000) log('dex-names.json missing: run node scripts/dex-names.mjs (Japanese cards get no English names)');
  const setList = await getJson(`${API_JA}/sets`, 'ja set list');
  const setIds = (Array.isArray(setList) ? setList : []).map((s) => str(s?.id, 40)).filter((id) => ID_RE.test(id));
  if (setIds.length < 50) throw new Error('Japanese set list missing or too small');
  const { results: sets, failed: setsFailed } = await pool(setIds, (id) => getJson(`${API_JA}/sets/${encodeURIComponent(id)}`, `ja set ${id}`), 'ja sets');
  if (setsFailed.length > setIds.length * 0.03) throw new Error(`${setsFailed.length} Japanese sets failed`);
  const withArt = [];
  for (const s of sets.values()) for (const c of s?.cards || []) if (c?.image && ID_RE.test(str(c.id, 60))) withArt.push(str(c.id, 60));
  if (withArt.length < 1000) throw new Error(`only ${withArt.length} Japanese cards with images`);

  const state = await readJson(JA_STATE_FILE, null);
  const ageDays = state?.fullScanAt ? (Date.now() - Date.parse(state.fullScanAt)) / 864e5 : Infinity;
  const full = FORCE_FULL || !state?.candidates || ageDays >= FULL_SCAN_EVERY_DAYS;
  const known = new Set(state?.knownIds || []);
  const ids = full ? withArt : [...new Set([...Object.keys(state.candidates), ...withArt.filter((id) => !known.has(id))])];
  log(`Japanese ${full ? 'FULL' : 'daily'} scan: pricing ${ids.length} of ${withArt.length} cards with images`);

  const { results, failed } = await pool(ids, (id) => getJson(`${API_JA}/cards/${encodeURIComponent(id)}`, `ja card ${id}`), 'ja cards');
  if (ids.length - failed.length < ids.length * 0.97) throw new Error(`Japanese refresh incomplete (${failed.length}/${ids.length} failed)`);

  const candidates = full ? {} : { ...state.candidates };
  for (const [id, raw] of results) {
    const v = raw ? cardmarketValue(raw.pricing?.cardmarket) : null;
    if (v) candidates[id] = v; else delete candidates[id];
  }
  const ranked = Object.entries(candidates).sort((a, b) => b[1] - a[1]);
  const top = ranked.slice(0, TOP_N + 20).map(([id]) => results.get(id)).filter(Boolean)
    .map((raw) => normalizeJapanCard(raw, sets.get(str(raw.set?.id, 40)), dex)).filter(Boolean);
  if (top.length < TOP_N) throw new Error(`only ${top.length} usable Japanese cards`);
  top.sort((a, b) => b.price.value - a.price.value || a.id.localeCompare(b.id));
  const cards = top.slice(0, TOP_N).map((c, i) => ({ rank: i + 1, ...c }));
  await verifyImages(cards);

  await writeFile(JA_STATE_FILE, JSON.stringify({
    fullScanAt: full ? new Date().toISOString() : state.fullScanAt,
    lastScanAt: new Date().toISOString(),
    knownIds: withArt.filter((id) => full || known.has(id) || results.has(id)),
    candidates: Object.fromEntries(ranked.slice(0, JA_CANDIDATES))
  }));
  const date = today();
  const history = updateHistory(await readJson(JA_HISTORY_FILE, {}), cards, date);
  for (const c of cards) c.change = computeChange(c, history, date);
  const data = {
    generatedAt: new Date().toISOString(),
    source: 'TCGdex (tcgdex.dev) — Cardmarket prices for Japanese cards',
    method: `Median of Cardmarket trend, 7-day and 30-day average (EUR, converted at ${EUR_USD}), ungraded, across ${withArt.length} Japanese cards with published images.`,
    currency: 'USD',
    eurUsd: EUR_USD,
    cards
  };
  await writeFile(JA_CARDS_FILE, JSON.stringify(data));
  await writeFile(JA_HISTORY_FILE, JSON.stringify(history));
  const named = cards.filter((c) => c.nameEn).length;
  log(`Japanese: saved top ${cards.length}; #1 ${cards[0].nameEn || cards[0].name} (${cards[0].set.id}) ${usd(cards[0].price.value)}; ${named} with English names`);
  return data;
}

// ---------- main ----------
async function readJson(file, fallback) {
  try { return JSON.parse(await readFile(file, 'utf8')); } catch { return fallback; }
}

async function refresh(previous) {
  const list = await getJson(`${API}/cards`, 'card list');
  if (!Array.isArray(list) || list.length < 1000) throw new Error('Card list missing or too small');
  const allIds = [...new Set(list.map((c) => str(c?.id, 64)).filter((id) => ID_RE.test(id)))];
  await loadExchangeRate();

  const state = await readJson(STATE_FILE, null);
  const ageDays = state?.fullScanAt ? (Date.now() - Date.parse(state.fullScanAt)) / 864e5 : Infinity;
  const full = FORCE_FULL || !state?.candidates || ageDays >= FULL_SCAN_EVERY_DAYS;
  const known = new Set(state?.knownIds || []);
  const ids = full ? allIds : [...new Set([...Object.keys(state.candidates), ...allIds.filter((id) => !known.has(id))])];
  log(`${full ? 'FULL' : 'daily'} scan: pricing ${ids.length} of ${allIds.length} cards`);

  const { results, failed } = await pool(ids, fetchCard, 'cards');
  const fetchedOk = ids.length - failed.length;
  if (fetchedOk < ids.length * 0.97) {
    throw new Error(`Refresh incomplete (${failed.length}/${ids.length} failed); keeping last known good data`);
  }

  // Update candidate pool (id -> value) and pick the top cards.
  const candidates = full ? {} : { ...state.candidates };
  for (const [id, raw] of results) {
    const v = cardValue(raw);
    if (v) candidates[id] = v; else delete candidates[id];
  }
  const ranked = Object.entries(candidates).sort((a, b) => b[1] - a[1]);
  const keep = Object.fromEntries(ranked.slice(0, CANDIDATES));

  const topRaw = ranked.slice(0, TOP_N + 20).map(([id]) => results.get(id)).filter(Boolean);
  const setIds = [...new Set(topRaw.map((r) => str(r.set?.id, 40)).filter(Boolean))];
  const { results: sets } = await pool(setIds, fetchSet, 'sets');
  const priced = topRaw.map((r) => normalizeCard(r, sets.get(str(r.set?.id, 40)))).filter(Boolean);
  if (priced.length < TOP_N) throw new Error(`Only ${priced.length} usable cards; keeping last known good data`);

  priced.sort((a, b) => b.price.value - a.price.value || a.name.localeCompare(b.name));
  const top = priced.slice(0, TOP_N).map((c, i) => ({ rank: i + 1, ...c }));
  await verifyImages(top);

  await mkdir(path.dirname(STATE_FILE), { recursive: true });
  await writeFile(STATE_FILE, JSON.stringify({
    fullScanAt: full ? new Date().toISOString() : state.fullScanAt,
    lastScanAt: new Date().toISOString(),
    knownIds: allIds.filter((id) => full || known.has(id) || results.has(id)),
    candidates: keep
  }));

  const date = today();
  const history = updateHistory(await readJson(HISTORY_FILE, {}), top, date);
  for (const c of top) c.change = computeChange(c, history, date);

  const data = {
    generatedAt: new Date().toISOString(),
    source: 'TCGdex (tcgdex.dev) — TCGplayer & Cardmarket prices',
    method: `Highest sales-based price (TCGplayer market, else Cardmarket trend capped by the lowest TCGplayer listing) across printed variants, ungraded, ranked across ${allIds.length} English cards.`,
    currency: 'USD',
    cards: top
  };
  await mkdir(DATA_DIR, { recursive: true });
  await writeFile(CARDS_FILE, JSON.stringify(data));
  await writeFile(HISTORY_FILE, JSON.stringify(history));
  await writeFile(path.join(DATA_DIR, 'meta.json'), JSON.stringify({ generatedAt: data.generatedAt, eurUsd: EUR_USD }));
  log(`saved top ${top.length}; #1 ${top[0].name} (${top[0].set.name}) ${usd(top[0].price.value)}`);
  return data;
}

async function main() {
  const previous = await readJson(CARDS_FILE, null);
  let data = previous;
  if (!OFFLINE && !RECORDS_ONLY && !JAPAN_ONLY) {
    try {
      data = await refresh(previous);
    } catch (err) {
      console.error('[build] refresh failed:', err.message);
      if (!previous?.cards?.length) {
        console.error('[build] no previous data to fall back to');
        process.exit(1);
      }
      log(`falling back to data from ${previous.generatedAt}`);
    }
  }
  if (!data?.cards?.length) {
    console.error('[build] no data: run without --offline first');
    process.exit(1);
  }
  if (!OFFLINE) {
    if (!EUR_USD_LOADED) await loadExchangeRate();
    if (!JAPAN_ONLY) await refreshRecordsLive(data).catch((err) => log(`records-live failed: ${err.message}`));
  }
  // The Japanese list is independent: a failure keeps the last good file and never blocks the deploy.
  let japan = await readJson(JA_CARDS_FILE, null);
  if (!OFFLINE && !RECORDS_ONLY) {
    try { japan = await refreshJapan(); } catch (err) { log(`Japanese refresh failed (${err.message}); keeping ${japan?.generatedAt || 'no data'}`); }
  }
  await writePages(data, japan?.cards?.length ? japan : null);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
