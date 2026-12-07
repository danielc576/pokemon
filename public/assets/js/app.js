/*
 * PokyVault — Top 100 most valuable Pokémon cards.
 * Security: every piece of data is rendered with textContent / setAttribute, never innerHTML.
 * External URLs from data must pass the host allowlists below.
 */
import {
  IMG_HOSTS, LINK_HOSTS, ID_RE, reduceMotion, $, $$, sleep, track,
  safeUrl, el, svgEl, fmtUSD, fmtEUR, fmtPct, fmtDate, mascotSvg, toast, bindTilt,
  t, url, initPage, RTL, LANG, sourceName, variantName, fill, closeDialog
} from './lib.js';

// One app, two lists: the English Top 100 (index.html) and the modern Japanese list (japan.html).
const JA_LIST = document.querySelector('meta[name="hv-dataset"]')?.content === 'ja';
const DATA_FILE = JA_LIST ? 'data/cards-ja.json' : 'data/cards.json';
const HISTORY_FILE = JA_LIST ? 'data/history-ja.json' : 'data/history.json';

const AD_POSITIONS = [12, 40, 72]; // in-grid ad tiles after these many cards
const state = {
  data: null,
  cards: [],
  byId: new Map(),
  tiles: new Map(),
  adTiles: [],
  view: [],
  era: 'all',
  q: '',
  sort: 'value-desc',
  history: null,
  current: -1,
  introDone: false
};

// ---------- helpers ----------
const year = (c) => (c.set.releaseDate || '').slice(0, 4);
const cardNumber = (c) => (c.set.printedTotal ? `${c.number}/${c.set.printedTotal}` : c.number);

/** "Source · printing" under a price (Japanese cards have one Cardmarket price, no printing). */
const basisText = (c) => [sourceName(c.price.source), c.price.variant ? variantName(c.price.variant, c.price.label) : ''].filter(Boolean).join(' · ');

function eraOf(c) {
  if (JA_LIST) return /^SV/i.test(c.set.id || '') ? 'sv' : /^S(?!M)/i.test(c.set.id || '') ? 'swsh' : 'other';
  const y = Number(year(c));
  if (!y || y >= 2017) return 'modern';
  return y <= 2003 ? 'vintage' : 'classic';
}

function trendChip(c, extraClass = '') {
  if (!c.change || !Number.isFinite(c.change.pct) || Math.abs(c.change.pct) < 0.005) return null;
  const up = c.change.pct >= 0;
  const basis = c.change.basis === 'tracked-7d' ? t('rt.trend.7d', '7-day change') : t('rt.trend.cm', 'Cardmarket 7-day vs 30-day average');
  const pct = `${Math.abs(c.change.pct * 100).toFixed(1)}%`;
  return el('span', { class: `trend ${up ? 'up' : 'down'} ${extraClass}`, text: fmtPct(c.change.pct), title: basis,
    'aria-label': `${up ? t('rt.trend.up', 'Up {pct}', { pct }) : t('rt.trend.down', 'Down {pct}', { pct })}, ${basis}` });
}

// ---------- data ----------
function sanitizeCard(c) {
  if (!c || !ID_RE.test(String(c.id)) || typeof c.price?.value !== 'number') return null;
  c.images = { small: safeUrl(c.images?.small, IMG_HOSTS), large: safeUrl(c.images?.large, IMG_HOSTS) };
  c.set = c.set || {};
  c.set.symbol = safeUrl(c.set.symbol, IMG_HOSTS);
  c.tcgplayer = c.tcgplayer || { variants: {} };
  c.cardmarket = c.cardmarket || {};
  c.tcgplayer.url = safeUrl(c.tcgplayer.url, LINK_HOSTS);
  c.cardmarket.url = safeUrl(c.cardmarket.url, LINK_HOSTS);
  if (JA_LIST) {
    // Printed (Japanese) name always kept; English shown first except on the Japanese site.
    const ja = String(c.name || '');
    const en = String(c.nameEn || '');
    c.printedName = ja;
    c.name = LANG.code === 'ja' || !en ? ja : en;
    c.altName = c.name === ja ? en : ja;
    c.set.name = c.set.id ? `${c.set.name} (${c.set.id})` : c.set.name;
  }
  c.era = eraOf(c);
  c.haystack = [c.name, c.altName, c.pokemon, c.set.name, c.set.series, c.artist, c.rarity, c.price.label, c.number, c.aka, ...(c.types || [])].join(' ').toLowerCase();
  return c;
}

async function loadData() {
  const res = await fetch(url(DATA_FILE), { cache: 'no-cache' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  const cards = (Array.isArray(data.cards) ? data.cards : []).map(sanitizeCard).filter(Boolean);
  if (!cards.length) throw new Error('No cards');
  return { ...data, cards };
}

async function loadHistory() {
  if (state.history) return state.history;
  try {
    const res = await fetch(url(HISTORY_FILE), { cache: 'no-cache' });
    state.history = res.ok ? await res.json() : { series: {} };
  } catch { state.history = { series: {} }; }
  return state.history;
}

// ---------- stats ----------
function renderStats() {
  const { cards, generatedAt } = state.data;
  const total = cards.reduce((s, c) => s + c.price.value, 0);
  const top = cards[0];
  const movers = cards.filter((c) => c.change && Number.isFinite(c.change.pct)).sort((a, b) => b.change.pct - a.change.pct);
  const hot = movers[0];
  const dds = $$('#stats dd');
  const fill = (dd, main, sub) => {
    dd.classList.remove('skeleton-text');
    dd.replaceChildren(main, el('small', { text: sub }));
  };
  fill(dds[0], fmtUSD(total, { compact: true }), t('rt.stat.wholeTop', 'for the whole Top 100'));
  fill(dds[1], fmtUSD(top.price.value), `${top.name} · ${top.set.name}`);
  if (hot && hot.change.pct > 0) fill(dds[2], `${hot.name} ${fmtPct(hot.change.pct)}`, `${hot.set.name} · ${fmtUSD(hot.price.value)}`);
  else fill(dds[2], '—', t('rt.stat.noData', 'not enough data yet'));

  const when = fmtDate(generatedAt);
  $('#updated').textContent = when ? t('rt.updated', 'Prices updated {date}', { date: when }) : t('rt.refreshDaily', 'Prices refresh daily');
}

// ---------- tiles ----------
/** Placeholder art for cards whose image isn't published yet (brand-new sets). */
function noArt(c) {
  const box = el('div', { class: 'no-art', role: 'img', 'aria-label': t('rt.noArtLabel', '{name}: card art not available yet', { name: c.name }) },
    el('span', { class: 'no-art-mascot mascot-body', 'aria-hidden': 'true' }, mascotSvg()),
    el('span', { class: 'no-art-name', text: c.name }),
    el('span', { class: 'no-art-set', text: c.set.name }),
    el('span', { class: 'no-art-note', text: t('rt.noArt', 'Card art coming soon') }));
  return box;
}

function cardArt(c, i) {
  if (!c.images.small) return noArt(c);
  const img = el('img', {
    src: c.images.small,
    alt: `${c.name} — ${c.set.name} ${cardNumber(c)}`,
    width: 600, height: 825,
    loading: i < 12 ? 'eager' : 'lazy',
    decoding: 'async'
  });
  img.addEventListener('load', () => img.classList.add('loaded'), { once: true });
  img.addEventListener('error', () => { img.nextElementSibling?.remove(); img.replaceWith(noArt(c)); }, { once: true });
  return img;
}

function buildTile(c, i) {
  const img = cardArt(c, i);

  const front = el('div', {
    class: 'face front', role: 'button', tabindex: 0,
    'aria-label': t('rt.tileLabel', '#{rank} {name}, {set}, {price}. Flip for details.', { rank: c.rank, name: c.name, set: c.set.name, price: fmtUSD(c.price.value) })
  },
  img,
  img.tagName === 'IMG' ? el('span', { class: 'img-skeleton', 'aria-hidden': 'true' }) : null,
  el('span', { class: `rank ${c.rank <= 3 ? `r${c.rank}` : ''}`, text: `#${c.rank}`, 'aria-hidden': 'true' }),
  trendChip(c),
  el('div', { class: 'front-meta', 'aria-hidden': 'true' },
    el('span', { class: 'name', text: c.name }),
    el('span', { class: 'price', text: fmtUSD(c.price.value) })),
  el('span', { class: 'glare', 'aria-hidden': 'true' }));

  const v = c.tcgplayer.variants?.[c.price.variant] || {};
  const cm = c.cardmarket;
  // Rows are dropped by container queries (styles.css) when the tile is too short to fit them all.
  const facts = el('dl', {});
  const addFact = (k, val, cls) => { if (val && val !== '—') facts.append(el('div', { class: `row ${cls}` }, el('dt', { text: k }), el('dd', { text: val }))); };
  if (v.low || v.high) addFact(t('rt.listings', 'Listings'), `${fmtUSD(v.low)} – ${fmtUSD(v.high)}`, 'p1');
  addFact('Cardmarket', cm.trend ? fmtEUR(cm.trend) : '', 'p2');
  if (c.change) addFact(t('rt.trend', 'Trend'), fmtPct(c.change.pct), 'p2');
  addFact(t('rt.artist', 'Artist'), c.artist, 'p3');
  const sourceText = basisText(c);

  const back = el('div', { class: 'face back', inert: true },
    el('div', { class: 'back-top' },
      el('span', { class: 'back-rank', text: `#${c.rank}` }),
      el('span', { class: 'back-set' },
        c.set.symbol ? el('img', { src: c.set.symbol, alt: '', width: 16, height: 16, loading: 'lazy', 'data-optional': true }) : null,
        el('span', { text: c.set.name }))),
    el('h3', { text: c.name }),
    el('p', { class: 'sub', text: [c.rarity, cardNumber(c), year(c)].filter(Boolean).join(' · ') }),
    el('div', { class: 'big-price', text: fmtUSD(c.price.value) }),
    el('div', { class: 'variant', text: sourceText, title: sourceText }),
    facts,
    el('div', { class: 'back-actions' },
      el('button', { type: 'button', class: 'btn btn-primary', 'data-action': 'details', text: t('rt.viewDetails', 'View details') }),
      c.tcgplayer.url ? el('a', {
        class: 'btn btn-ghost', href: c.tcgplayer.url, target: '_blank', rel: 'sponsored noopener noreferrer',
        'data-outbound': 'tcgplayer', text: t('rt.buyShort', 'Buy ↗'), title: t('rt.buyTcg', 'Buy on TCGplayer'), 'aria-label': t('rt.buyCard', 'Buy {name} on TCGplayer', { name: c.name })
      }) : null),
    el('p', { class: 'hint', text: t('rt.flipBack', 'Tap to flip back') }));

  const li = el('li', { class: 'tile', 'data-id': c.id }, el('div', { class: 'tile-inner' }, front, back));
  li.style.viewTransitionName = `vt-${i}`;
  return li;
}

function buildAdTiles() {
  const ad = t('rt.ad', 'Advertisement');
  return AD_POSITIONS.map(() => el('li', { class: 'tile-ad', 'data-ad-host': true, 'aria-label': ad },
    el('div', { class: 'ad-wrap' },
      el('span', { class: 'ad-label', text: ad }),
      el('div', { class: 'ad-slot', 'data-ad': 'inGrid' }))));
}

function flip(li, on) {
  if (!li) return;
  const flipped = on ?? !li.classList.contains('is-flipped');
  li.classList.toggle('is-flipped', flipped);
  $('.front', li).inert = flipped;
  $('.back', li).inert = !flipped;
  if (flipped) {
    $('.back [data-action="details"]', li)?.focus({ preventScroll: true });
    const c = state.byId.get(li.dataset.id);
    track('card_flip', { card_id: c.id, rank: c.rank });
  } else {
    $('.front', li).focus({ preventScroll: true });
  }
}

function reveal(li, zap) {
  if (li.classList.contains('is-revealed')) return;
  li.classList.add('is-revealed');
  if (zap && !reduceMotion) {
    li.classList.add('is-zapped');
    setTimeout(() => li.classList.remove('is-zapped'), 550);
  }
}

let revealIO;
function startRevealObserver() {
  if (!('IntersectionObserver' in window)) { state.tiles.forEach((li) => reveal(li)); return; }
  let queue = 0;
  revealIO = new IntersectionObserver((entries) => {
    entries.filter((e) => e.isIntersecting).forEach((e) => {
      revealIO.unobserve(e.target);
      const delay = (queue++ % 6) * 60;
      setTimeout(() => reveal(e.target, true), delay);
      setTimeout(() => { queue = Math.max(0, queue - 1); }, 400);
    });
  }, { rootMargin: '0px 0px -40px 0px' });
  state.tiles.forEach((li) => { if (!li.classList.contains('is-revealed')) revealIO.observe(li); });
}

// ---------- filter / sort ----------
const SORTS = {
  'value-desc': (a, b) => b.price.value - a.price.value,
  'value-asc': (a, b) => a.price.value - b.price.value,
  'trend-desc': (a, b) => (b.change?.pct ?? -Infinity) - (a.change?.pct ?? -Infinity),
  'trend-asc': (a, b) => (a.change?.pct ?? Infinity) - (b.change?.pct ?? Infinity),
  newest: (a, b) => (b.set.releaseDate || '').localeCompare(a.set.releaseDate || '') || a.rank - b.rank,
  oldest: (a, b) => (a.set.releaseDate || '9').localeCompare(b.set.releaseDate || '9') || a.rank - b.rank,
  name: (a, b) => a.name.localeCompare(b.name)
};

function computeView() {
  const terms = state.q.toLowerCase().split(/\s+/).filter(Boolean);
  return state.cards
    .filter((c) => (state.era === 'all' || c.era === state.era) && terms.every((t) => c.haystack.includes(t)))
    .sort(SORTS[state.sort] || SORTS['value-desc']);
}

function applyView({ animate = true } = {}) {
  const grid = $('#grid');
  const update = () => {
    state.view = computeView();
    const visible = new Set(state.view.map((c) => c.id));
    const frag = document.createDocumentFragment();
    state.view.forEach((c, i) => {
      frag.append(state.tiles.get(c.id));
      const adIndex = AD_POSITIONS.indexOf(i + 1);
      if (adIndex !== -1 && i + 1 < state.view.length) frag.append(state.adTiles[adIndex]);
    });
    state.cards.forEach((c) => {
      const li = state.tiles.get(c.id);
      li.hidden = !visible.has(c.id);
      if (li.hidden) frag.append(li);
    });
    grid.replaceChildren(frag);
    $('#empty').hidden = state.view.length > 0;
    window.Site?.renderAds?.(grid);
    introWaiting?.();
  };
  if (animate && state.introDone && !reduceMotion && document.startViewTransition) document.startViewTransition(update);
  else update();
}

// ---------- intro: the mascot runs across each row and "zaps" the cards into existence ----------
// The full show plays once per browser session; switching lists or languages afterwards uses the quick reveal.
const INTRO_KEY = 'hv-intro-seen';
const introSeen = () => { try { return sessionStorage.getItem(INTRO_KEY) === '1'; } catch { return false; } };
let introWaiting = null; // resolves the "wait for the grid" step when the visitor searches/filters first

async function playIntro() {
  const mascot = $('#mascot');
  const current = () => state.view.map((c) => state.tiles.get(c.id));
  if (reduceMotion || !state.view.length || typeof mascot.animate !== 'function') {
    current().forEach((li) => reveal(li));
    return;
  }
  if (introSeen()) return; // startRevealObserver() materializes tiles as they scroll in
  // On small screens the grid starts below the fold: run the show when it scrolls into view.
  // Watch the grid itself (a search can hide any single tile) and give up if the visitor filters first.
  let interacted = false;
  if ($('#grid').getBoundingClientRect().top > innerHeight * 0.8 && 'IntersectionObserver' in window) {
    await new Promise((resolve) => {
      const io = new IntersectionObserver((entries) => {
        if (entries.some((e) => e.isIntersecting)) { io.disconnect(); introWaiting = null; resolve(); }
      }, { threshold: 0.05 });
      io.observe($('#grid'));
      introWaiting = () => { io.disconnect(); introWaiting = null; interacted = true; resolve(); };
    });
  }
  if (interacted) return;
  try { sessionStorage.setItem(INTRO_KEY, '1'); } catch { /* private mode */ }
  const tiles = current();
  // Give the first row of images a moment to arrive so the reveal looks crisp.
  const firstImgs = tiles.slice(0, 8).map((li) => $('.front img', li)).filter((img) => img && !img.complete);
  await Promise.race([Promise.all(firstImgs.map((img) => new Promise((r) => { img.addEventListener('load', r, { once: true }); img.addEventListener('error', r, { once: true }); }))), sleep(1500)]);

  const rows = [];
  const viewH = innerHeight;
  for (const li of tiles) {
    if (li.getBoundingClientRect().top > viewH) break;
    let row = rows.find((r) => Math.abs(r.top - li.offsetTop) < 4);
    if (!row) { row = { top: li.offsetTop, tiles: [] }; rows.push(row); }
    row.tiles.push(li);
  }

  let skipped = false;
  let anim = null;
  const timers = [];
  const skip = () => {
    skipped = true;
    anim?.cancel();
    timers.forEach(clearTimeout);
  };
  const hint = $('#skip-intro');
  hint.hidden = false;
  addEventListener('pointerdown', skip, { once: true, capture: true });
  addEventListener('keydown', skip, { once: true, capture: true });

  mascot.hidden = false;
  mascot.classList.add('is-running');
  const stageW = $('#stage').clientWidth;
  const size = mascot.offsetWidth;

  for (let i = 0; i < Math.min(rows.length, 4) && !skipped; i++) {
    const row = rows[i];
    const ltr = i % 2 === 0;
    const x0 = ltr ? -size : stageW;
    const x1 = ltr ? stageW : -size;
    // Run along the bottom of the row, but never below the visible part of the screen.
    const visibleH = Math.min(row.tiles[0].offsetHeight, innerHeight - row.tiles[0].getBoundingClientRect().top - 24);
    const y = row.top + Math.max(size * 0.5, visibleH) - size * 0.95;
    const duration = Math.max(650, Math.min(1150, (stageW + size) / 1.25));
    mascot.classList.toggle('is-left', !ltr);
    anim = mascot.animate(
      [{ transform: `translate(${x0}px, ${y}px)` }, { transform: `translate(${x1}px, ${y}px)` }],
      { duration, easing: 'linear', fill: 'forwards' }
    );
    for (const li of row.tiles) {
      const cx = li.offsetLeft + li.offsetWidth / 2;
      const at = ((cx - x0) / (x1 - x0)) * duration - 40;
      timers.push(setTimeout(() => reveal(li, true), Math.max(0, at)));
    }
    try { await anim.finished; } catch { /* cancelled by skip */ }
  }

  removeEventListener('pointerdown', skip, { capture: true });
  removeEventListener('keydown', skip, { capture: true });
  rows.forEach((r) => r.tiles.forEach((li) => reveal(li, !skipped)));
  anim?.cancel();
  mascot.classList.remove('is-running');
  mascot.hidden = true;
  hint.hidden = true;
  track('intro_complete', { skipped });
}

// ---------- details dialog ----------
function priceTable(c) {
  const rows = Object.entries(c.tcgplayer.variants || {})
    .sort((a, b) => (b[1].market ?? b[1].mid ?? 0) - (a[1].market ?? a[1].mid ?? 0))
    .map(([key, v]) => el('tr', { class: key === c.price.variant ? 'best' : '' },
      el('th', { scope: 'row', text: variantName(key, v.label) }),
      el('td', { text: fmtUSD(v.low) }),
      el('td', { text: fmtUSD(v.market) }),
      el('td', { text: fmtUSD(v.high) })));
  return el('div', { class: 'table-wrap' },
    el('table', { class: 'price-table' },
      el('thead', {}, el('tr', {},
        el('th', { scope: 'col', text: t('rt.col.version', 'Version') }), el('th', { scope: 'col', text: t('rt.col.low', 'Low') }),
        el('th', { scope: 'col', text: t('rt.col.market', 'Market') }), el('th', { scope: 'col', text: t('rt.col.high', 'High') }))),
      el('tbody', {}, ...rows)));
}

function factList(pairs) {
  return el('dl', { class: 'facts' }, ...pairs.filter(([, v]) => v && v !== '—').map(([k, v]) => el('div', {}, el('dt', { text: k }), el('dd', { text: v }))));
}

/** Single-series price line with crosshair tooltip. Data: [[YYYY-MM-DD, usd], ...] */
function historyChart(series) {
  const wrap = el('div', { class: 'chart' });
  const W = 560, H = 150, L = 52, R = 8, T = 10, B = 22;
  const pts = series.map(([d, v]) => ({ d, t: Date.parse(d), v }));
  const t0 = pts[0].t, t1 = pts[pts.length - 1].t || t0 + 1;
  let lo = Math.min(...pts.map((p) => p.v)), hi = Math.max(...pts.map((p) => p.v));
  const pad = (hi - lo) * 0.12 || hi * 0.05 || 1;
  lo = Math.max(0, lo - pad); hi += pad;
  const x = (t) => L + ((t - t0) / Math.max(1, t1 - t0)) * (W - L - R);
  const y = (v) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);

  const first = pts[0], last = pts[pts.length - 1];
  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', role: 'img',
    'aria-label': t('rt.chartLabel', 'Price history: {a} on {d1} to {b} on {d2}', { a: fmtUSD(first.v), d1: fmtDate(first.d), b: fmtUSD(last.v), d2: fmtDate(last.d) }) });
  const defs = svgEl('defs');
  const grad = svgEl('linearGradient', { id: 'hv-area', x1: 0, y1: 0, x2: 0, y2: 1 });
  grad.append(svgEl('stop', { offset: 0, 'stop-color': '#ffd43b', 'stop-opacity': 0.22 }), svgEl('stop', { offset: 1, 'stop-color': '#ffd43b', 'stop-opacity': 0 }));
  defs.append(grad);
  svg.append(defs);

  for (let i = 0; i <= 2; i++) {
    const v = lo + ((hi - lo) * i) / 2;
    svg.append(svgEl('line', { class: 'grid-line', x1: L, x2: W - R, y1: y(v), y2: y(v) }));
    const label = svgEl('text', { class: 'axis-label', x: L - 6, y: y(v) + 4, 'text-anchor': 'end' });
    label.textContent = fmtUSD(v, { compact: v >= 10000 });
    svg.append(label);
  }
  [[first, 'start'], [last, 'end']].forEach(([p, anchor]) => {
    const t = svgEl('text', { class: 'axis-label', x: x(p.t), y: H - 4, 'text-anchor': anchor });
    t.textContent = fmtDate(p.d, { month: 'short', day: 'numeric' });
    svg.append(t);
  });

  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join('');
  svg.append(svgEl('path', { class: 'area', d: `${d}L${x(last.t).toFixed(1)},${H - B}L${x(first.t).toFixed(1)},${H - B}Z` }));
  svg.append(svgEl('path', { class: 'line', d, 'vector-effect': 'non-scaling-stroke' }));

  const cross = svgEl('line', { class: 'crosshair', y1: T, y2: H - B, visibility: 'hidden', 'vector-effect': 'non-scaling-stroke' });
  const dot = svgEl('circle', { class: 'dot', r: 4, visibility: 'hidden', 'vector-effect': 'non-scaling-stroke' });
  const hit = svgEl('rect', { x: L, y: 0, width: W - L - R, height: H, fill: 'transparent' });
  svg.append(cross, dot, hit);
  const tip = el('div', { class: 'chart-tip', hidden: true });

  hit.addEventListener('pointermove', (e) => {
    const r = svg.getBoundingClientRect();
    const sx = ((e.clientX - r.left) / r.width) * W;
    let best = pts[0];
    for (const p of pts) if (Math.abs(x(p.t) - sx) < Math.abs(x(best.t) - sx)) best = p;
    const bx = x(best.t), by = y(best.v);
    cross.setAttribute('x1', bx); cross.setAttribute('x2', bx); cross.setAttribute('visibility', 'visible');
    dot.setAttribute('cx', bx); dot.setAttribute('cy', by); dot.setAttribute('visibility', 'visible');
    tip.replaceChildren(el('b', { text: fmtUSD(best.v) }), ` · ${fmtDate(best.d)}`);
    tip.style.left = `${(bx / W) * 100}%`;
    tip.hidden = false;
  });
  hit.addEventListener('pointerleave', () => {
    cross.setAttribute('visibility', 'hidden'); dot.setAttribute('visibility', 'hidden'); tip.hidden = true;
  });
  wrap.append(svg, tip);
  return wrap;
}

async function renderHistory(c, slot) {
  const history = await loadHistory();
  const series = (history.series?.[c.id] || []).filter((p) => Array.isArray(p) && typeof p[1] === 'number');
  if ($('#d-img').dataset.id !== c.id) return; // user moved on to another card
  if (series.length >= 2) slot.replaceChildren(historyChart(series));
  else {
    const since = series[0]?.[0];
    slot.replaceChildren(el('p', { class: 'chart-empty', text: since
      ? t('rt.histSince', 'We started tracking this card on {date}. A daily price line appears here as history builds up.', { date: fmtDate(since) })
      : t('rt.histNone', 'Daily price tracking for this card starts with the next refresh.') }));
  }
}

function shareUrl(c) {
  const path = `card/${encodeURIComponent(c.id)}/`;
  const site = window.SITE_CONFIG?.siteUrl;
  if (site) return new URL(`${LANG.path}${path}`, site.endsWith('/') ? site : `${site}/`).href;
  return new URL(path, location.href.split('#')[0]).href;
}

async function share(c) {
  const url = shareUrl(c);
  const vars = { name: c.name, set: c.set.name, price: fmtUSD(c.price.value), rank: c.rank };
  const text = JA_LIST
    ? t('rt.jp.shareText', '{name} ({set}) is worth {price} today: #{rank} most valuable modern Japanese Pokémon card', vars)
    : t('rt.shareText', '{name} ({set}) is worth {price} today: #{rank} most valuable Pokémon card', vars);
  try {
    if (navigator.share) {
      await navigator.share({ title: `${c.name} — PokyVault`, text, url });
      track('share', { method: 'native', card_id: c.id });
      return;
    }
    await navigator.clipboard.writeText(`${text} ${url}`);
    toast(t('rt.linkCopied', 'Link copied'));
    track('share', { method: 'clipboard', card_id: c.id });
  } catch (err) {
    if (err?.name !== 'AbortError') toast(t('rt.shareFail', 'Could not share: copy the address bar instead'));
  }
}

function renderDetails(c) {
  const img = $('#d-img');
  const holo = $('#d-holo');
  holo.querySelector('.no-art')?.remove();
  img.hidden = !c.images.small;
  if (!c.images.small) holo.prepend(noArt(c));
  img.alt = `${c.name} — ${c.set.name} ${cardNumber(c)}`;
  if (c.images.small) img.src = c.images.small;
  if (c.images.large) {
    const hi = new Image();
    hi.onload = () => { if (img.dataset.id === c.id) img.src = c.images.large; };
    hi.src = c.images.large;
  }
  img.dataset.id = c.id;

  const cm = c.cardmarket;
  const historySlot = el('div', {}, el('p', { class: 'chart-empty', text: t('rt.histLoading', 'Loading price history…') }));
  const body = $('#d-body');
  fill(body,
    el('p', { class: 'd-rank', text: t('rt.rankOf', '#{rank} of {total} most valuable', { rank: c.rank, total: state.cards.length }) }),
    el('h2', { id: 'd-title', text: c.name }),
    c.altName ? el('p', { class: 'alt-name', lang: c.altName === c.printedName ? 'ja' : 'en', text: c.altName }) : null,
    el('p', { class: 'd-sub', text: [c.set.name, cardNumber(c), c.rarity].filter(Boolean).join(' · ') }),
    el('div', { class: 'd-price' },
      el('strong', { text: fmtUSD(c.price.value) }),
      el('span', { class: 'muted', text: basisText(c) }),
      trendChip(c)),
    el('h3', { text: t('rt.h.history', 'Price history (USD)') }),
    historySlot,
    Object.keys(c.tcgplayer.variants || {}).length ? el('h3', { text: t('rt.h.versions', 'Price by version · TCGplayer (USD)') }) : null,
    Object.keys(c.tcgplayer.variants || {}).length ? priceTable(c) : null,
    (cm.trend || cm.avg30) ? el('h3', { text: `Cardmarket (EUR)${cm.printing ? ` · ${cm.printing === 'Reverse holo' ? t('rt.cm.reverse', 'Reverse holo') : t('rt.cm.regular', 'Regular')}` : ''}` }) : null,
    (cm.trend || cm.avg30) ? factList([[t('rt.trend', 'Trend'), fmtEUR(cm.trend)], [t('rt.avg1', '1-day avg'), fmtEUR(cm.avg1)], [t('rt.avg7', '7-day avg'), fmtEUR(cm.avg7)], [t('rt.avg30', '30-day avg'), fmtEUR(cm.avg30)], [t('rt.from', 'From'), fmtEUR(cm.low)]]) : null,
    el('h3', { text: t('rt.h.facts', 'Card facts') }),
    factList([...(JA_LIST ? [[t('rt.f.pokemon', 'Pokémon'), c.pokemon]] : []), [t('rt.f.set', 'Set'), c.set.name], [t('rt.f.series', 'Series'), c.set.series], [t('rt.f.released', 'Released'), c.set.releaseDate ? fmtDate(c.set.releaseDate) : ''], [t('rt.f.rarity', 'Rarity'), c.rarity],
      [t('rt.artist', 'Artist'), c.artist], [t('rt.f.type', 'Type'), (c.types || []).join(', ')], ['HP', c.hp], [t('rt.f.stage', 'Stage'), c.stage]]),
    c.flavorText ? el('p', { class: 'flavor', text: `“${c.flavorText}”` }) : null,
    el('div', { class: 'd-actions' },
      c.tcgplayer.url ? el('a', { class: 'btn btn-primary', href: c.tcgplayer.url, target: '_blank', rel: 'sponsored noopener noreferrer', 'data-outbound': 'tcgplayer', text: `${t('rt.buyTcg', 'Buy on TCGplayer')} ↗` }) : null,
      el('button', { type: 'button', class: 'btn btn-ghost', 'data-action': 'share', text: t('rt.share', 'Share') }),
      el('a', { class: 'btn btn-ghost', href: `card/${encodeURIComponent(c.id)}/`, text: t('rt.cardPage', 'Card page') })),
    el('p', { class: 'small muted', text: JA_LIST
      ? t('rt.jp.pricesAsOf', 'Cardmarket prices as of {date}, converted from euros at the European Central Bank rate. Ungraded, near-mint. Not financial advice.', { date: fmtDate(c.cardmarket.updatedAt || state.data.generatedAt) })
      : t('rt.pricesAsOf', 'TCGplayer prices as of {date}. Ungraded, near-mint. Not financial advice.', { date: fmtDate(c.tcgplayer.updatedAt || state.data.generatedAt) }) })
  );
  $('[data-action="share"]', body).addEventListener('click', () => share(c));

  const list = state.view.length ? state.view : state.cards;
  const pos = list.findIndex((x) => x.id === c.id);
  $('#d-pos').textContent = pos >= 0 ? `${pos + 1} / ${list.length}` : '';
  $('#d-prev').disabled = pos <= 0;
  $('#d-next').disabled = pos < 0 || pos >= list.length - 1;
  renderHistory(c, historySlot);
}

function openDetails(id) {
  const c = state.byId.get(id);
  if (!c) return;
  const list = state.view.length ? state.view : state.cards;
  state.current = list.findIndex((x) => x.id === id);
  renderDetails(c);
  const dlg = $('#details');
  dlg.classList.remove('is-closing');
  if (!dlg.open) dlg.showModal();
  $('.d-shell', dlg).scrollTop = 0;
  dlg.scrollTop = 0;
  history.replaceState(null, '', `#card=${encodeURIComponent(id)}`);
  track('card_details', { card_id: c.id, rank: c.rank });
}

function stepDetails(delta) {
  const list = state.view.length ? state.view : state.cards;
  const next = list[state.current + delta];
  if (next) openDetails(next.id);
}

// ---------- wiring ----------
function bindUI() {
  const grid = $('#grid');

  grid.addEventListener('click', (e) => {
    const li = e.target.closest('.tile');
    if (!li || !li.dataset.id) return;
    const action = e.target.closest('[data-action]');
    if (action?.dataset.action === 'details') { openDetails(li.dataset.id); return; }
    if (e.target.closest('a')) return; // outbound links
    flip(li, !li.classList.contains('is-flipped'));
  });

  grid.addEventListener('keydown', (e) => {
    const li = e.target.closest('.tile');
    if (!li) return;
    if ((e.key === 'Enter' || e.key === ' ') && e.target.classList.contains('front')) { e.preventDefault(); flip(li, true); }
    if (e.key === 'Escape' && li.classList.contains('is-flipped')) { e.preventDefault(); flip(li, false); }
  });

  bindTilt(grid, '.front');
  bindTilt($('#details'), '.holo');

  document.addEventListener('click', (e) => {
    const a = e.target.closest('a[data-outbound]');
    if (!a) return;
    const id = a.closest('.tile')?.dataset.id || $('#d-img').dataset.id || '';
    track('outbound_click', { destination: a.dataset.outbound, card_id: id });
  });

  let searchTimer, trackTimer;
  $('#search').addEventListener('input', (e) => {
    clearTimeout(searchTimer);
    clearTimeout(trackTimer);
    searchTimer = setTimeout(() => { state.q = e.target.value.trim().slice(0, 60); applyView({ animate: false }); }, 120);
    trackTimer = setTimeout(() => { if (state.q) track('search', { search_term: state.q, results: state.view.length }); }, 1200);
  });
  addEventListener('keydown', (e) => {
    if (e.key === '/' && !e.target.closest('input, textarea, select') && !$('#details').open) { e.preventDefault(); $('#search').focus(); }
  });

  $('#eras').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-era]');
    if (!chip) return;
    $$('#eras [data-era]').forEach((c) => c.setAttribute('aria-checked', String(c === chip)));
    state.era = chip.dataset.era;
    applyView();
    track('filter_change', { era: state.era });
  });

  $('#sort').addEventListener('change', (e) => {
    state.sort = e.target.value;
    applyView();
    track('sort_change', { sort: state.sort });
  });

  $('#reset').addEventListener('click', () => {
    state.q = ''; state.era = 'all';
    $('#search').value = '';
    $$('#eras [data-era]').forEach((c) => c.setAttribute('aria-checked', String(c.dataset.era === 'all')));
    applyView();
  });

  $('#retry').addEventListener('click', start);

  $('#surprise').addEventListener('click', () => {
    const list = state.view.length ? state.view : state.cards;
    const c = list[Math.floor(Math.random() * list.length)];
    if (c) { openDetails(c.id); track('surprise_me', { card_id: c.id }); }
  });

  const dlg = $('#details');
  dlg.addEventListener('click', (e) => {
    if (e.target === dlg || e.target.closest('[data-close]')) closeDialog(dlg);
  });
  dlg.addEventListener('close', () => {
    history.replaceState(null, '', location.pathname + location.search);
    const li = state.tiles.get($('#d-img').dataset.id);
    (li && !li.hidden ? (li.classList.contains('is-flipped') ? $('.back [data-action="details"]', li) : $('.front', li)) : null)?.focus({ preventScroll: false });
  });
  dlg.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft') stepDetails(RTL ? 1 : -1);
    if (e.key === 'ArrowRight') stepDetails(RTL ? -1 : 1);
  });
  $('#d-prev').addEventListener('click', () => stepDetails(-1));
  $('#d-next').addEventListener('click', () => stepDetails(1));

  addEventListener('hashchange', openFromHash);
}

function openFromHash() {
  const m = /^#card=([A-Za-z0-9._%-]{1,120})$/.exec(location.hash);
  if (!m) return false;
  const id = decodeURIComponent(m[1]);
  if (!state.byId.has(id)) return false;
  openDetails(id);
  return true;
}

// ---------- boot ----------
async function start() {
  $('#error').hidden = true;
  $('#loader').hidden = false;
  try {
    state.data = await loadData();
  } catch (err) {
    $('#loader').hidden = true;
    $('#error').hidden = false;
    track('error', { where: 'load_data', message: String(err.message).slice(0, 80) });
    return;
  }
  state.cards = state.data.cards;
  state.byId = new Map(state.cards.map((c) => [c.id, c]));
  state.tiles = new Map(state.cards.map((c, i) => [c.id, buildTile(c, i)]));
  state.adTiles = buildAdTiles();
  renderStats();
  applyView({ animate: false });
  $('#loader').hidden = true;

  const deepLinked = /^#card=/.test(location.hash);
  if (deepLinked) state.tiles.forEach((li) => reveal(li));
  else await playIntro();
  state.introDone = true;
  startRevealObserver();
  $('#surprise').hidden = false;
  requestAnimationFrame(() => $('#surprise').classList.add('is-visible'));
  if (deepLinked) openFromHash();
}

// Tile names (vt-0…) animate filtering; when leaving the page they would morph into unrelated tiles on the next one.
addEventListener('pageswap', () => state.tiles?.forEach((li) => { li.dataset.vt ||= li.style.viewTransitionName; li.style.viewTransitionName = 'none'; }));
addEventListener('pageshow', (e) => { if (e.persisted) state.tiles?.forEach((li) => { if (li.dataset.vt) li.style.viewTransitionName = li.dataset.vt; }); });
$$('.mascot-body').forEach((n) => n.append(mascotSvg()));
document.addEventListener('error', (e) => { if (e.target?.dataset?.optional != null) e.target.remove(); }, true);
initPage();
bindUI();
start();
