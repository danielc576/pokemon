/*
 * PokyVault card scanner: single card or a whole binder page.
 * Everything visual stays on the device: the photo is read with Tesseract.js (vendored, runs in a
 * Web Worker) and compared with candidate card images in a <canvas>. Only the recognised name/number
 * go to the public TCGdex API. The collection lives in localStorage.
 */
import {
  $, $$, el, fmtUSD, fmtNum, safeUrl, IMG_HOSTS, LINK_HOSTS, ID_RE, track, toast, mascotSvg, reduceMotion,
  t, url, initPage, sourceName, variantName, closeDialog
} from './lib.js';
import { bestTcgPrice } from './pricing.js';

const API = 'https://api.tcgdex.net/v2/en';
const STORE = 'hv-collection-v1';
const CARD_W = 600;
const CARD_H = 838; // 63 x 88 mm
const MAX_PHOTO = 2400;
let EUR_USD = 1.08;

const state = {
  mode: 'single',
  grid: [3, 3], // cols, rows
  stream: null,
  photo: null, // canvas with the full photo
  crop: { x: 0.1, y: 0.1, w: 0.8, h: 0.8 }, // normalised to the photo
  results: [],
  empty: 0,
  collection: []
};

/* ---------------------------------------------------------------- utils */
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const cache = new Map();
async function api(path) {
  if (cache.has(path)) return cache.get(path);
  const p = fetch(`${API}${path}`, { signal: AbortSignal.timeout(15000) })
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null);
  cache.set(path, p);
  const v = await p;
  if (v == null) cache.delete(path);
  return v;
}
const setIdOf = (cardId) => cardId.slice(0, cardId.lastIndexOf('-'));
const normNum = (s) => String(s || '').toUpperCase().replace(/\s/g, '').replace(/^([A-Z]*)0+(\d)/, '$1$2');
const sameNum = (a, b) => normNum(a) === normNum(b);
const imgUrl = (base, q = 'low') => { const u = safeUrl(base, IMG_HOSTS); return u ? `${u}/${q}.webp` : ''; };

let setsP;
function sets() {
  setsP ||= api('/sets').then((list) => {
    const map = new Map();
    for (const s of Array.isArray(list) ? list : []) if (ID_RE.test(s?.id || '')) map.set(s.id, s);
    return map;
  });
  return setsP;
}

function show(step) {
  for (const s of $$('.scan-step')) s.hidden = s.id !== step;
  if (step !== 'step-camera') stopCamera();
  if (step !== 'step-source') $('.scan-controls').scrollIntoView({ block: 'start', behavior: reduceMotion ? 'auto' : 'smooth' });
}

/* ---------------------------------------------------------------- fuzzy text */
function lev(a, b) {
  const m = a.length, n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[n];
}
const squash = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '');
/** How well `name` appears somewhere inside the noisy OCR text (0..1). */
function nameSim(ocr, name) {
  // Gold-star and delta-species cards print a symbol ("Mewtwo ★") where TCGdex writes "Mewtwo Star".
  const base = String(name || '').replace(/\s+(Star|★|δ)$/u, '');
  return base !== name ? Math.max(nameSim1(ocr, name), nameSim1(ocr, base)) : nameSim1(ocr, name);
}
function nameSim1(ocr, name) {
  const t = squash(ocr), n = squash(name);
  if (!n || !t) return 0;
  if (t.includes(n)) return 1;
  let best = 0;
  for (let len = Math.max(1, n.length - 2); len <= n.length + 2; len++) {
    for (let i = 0; i + len <= t.length; i++) {
      const d = lev(t.slice(i, i + len), n);
      best = Math.max(best, 1 - d / Math.max(len, n.length));
    }
  }
  return best;
}

const STOP = new Set(['basic', 'stage', 'evolves', 'from', 'trainer', 'supporter', 'item', 'energy', 'stadium', 'tool', 'pokemon', 'the', 'and', 'put', 'this', 'card', 'onto', 'level', 'lv', 'hp']);
function nameTokens(text) {
  const words = String(text).match(/[A-Za-zÀ-ÿ'’.-]{3,}/g) || [];
  const out = [];
  for (const w of words) {
    const clean = w.replace(/^[^A-Za-zÀ-ÿ]+|[^A-Za-zÀ-ÿ]+$/g, '');
    if (clean.length >= 3 && !STOP.has(clean.toLowerCase()) && !out.includes(clean)) out.push(clean);
  }
  return out.sort((a, b) => b.length - a.length).slice(0, 3);
}

function parseNumber(text) {
  const t = String(text).replace(/[|\\]/g, '/');
  const D = '[0-9OoIl]';
  const fix = (s) => s.replace(/[Oo]/g, '0').replace(/[Il]/g, '1');
  const m = t.match(new RegExp(`([A-Z]{0,4})(${D}{1,3})\\s*/\\s*([A-Z]{0,4})(${D}{1,3})`));
  if (m && /\d/.test(m[2]) && /\d/.test(m[4])) {
    return { num: `${m[1]}${fix(m[2])}`, total: Number(fix(m[4])) || null, totalPrefix: m[3] };
  }
  const promo = t.match(/\b(SWSH|SVP|SM|XY|BW|DP|HGSS|SV)\s?(\d{2,3})\b/);
  if (promo) return { num: `${promo[1]}${promo[2]}`, total: null, totalPrefix: '' };
  return null;
}

/* ---------------------------------------------------------------- images */
function newCanvas(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }
const ctx2d = (c) => c.getContext('2d', { willReadFrequently: true });

/** Crop a normalised rect of the photo into a card-shaped canvas. */
function cutCard(rect) {
  const p = state.photo;
  const c = newCanvas(CARD_W, CARD_H);
  ctx2d(c).drawImage(p, rect.x * p.width, rect.y * p.height, rect.w * p.width, rect.h * p.height, 0, 0, CARD_W, CARD_H);
  return c;
}

/** Grey, contrast-stretched, upscaled strip for OCR. */
function strip(card, x, y, w, h, outW = 1400, invert = false) {
  const sw = w * CARD_W, sh = h * CARD_H;
  const c = newCanvas(outW, Math.round(outW * (sh / sw)));
  const g = ctx2d(c);
  g.imageSmoothingQuality = 'high';
  g.drawImage(card, x * CARD_W, y * CARD_H, sw, sh, 0, 0, c.width, c.height);
  const img = g.getImageData(0, 0, c.width, c.height);
  const d = img.data;
  const hist = new Uint32Array(256);
  for (let i = 0; i < d.length; i += 4) { const v = (d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114) | 0; d[i] = v; hist[v]++; }
  const total = d.length / 4;
  let lo = 0, hi = 255, acc = 0;
  while (lo < 255 && (acc += hist[lo]) < total * 0.02) lo++;
  acc = 0;
  while (hi > 0 && (acc += hist[hi]) < total * 0.02) hi--;
  const span = Math.max(1, hi - lo);
  for (let i = 0; i < d.length; i += 4) { const v = clamp(((d[i] - lo) * 255) / span, 0, 255); d[i] = d[i + 1] = d[i + 2] = invert ? 255 - v : v; }
  g.putImageData(img, 0, 0);
  return c;
}

function isEmptyPocket(card) {
  const s = newCanvas(40, 56);
  const g = ctx2d(s);
  g.drawImage(card, 0, 0, 40, 56);
  const d = g.getImageData(0, 0, 40, 56).data;
  let sum = 0, sq = 0;
  const n = d.length / 4;
  for (let i = 0; i < d.length; i += 4) { const v = d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114; sum += v; sq += v * v; }
  const mean = sum / n;
  return Math.sqrt(sq / n - mean * mean) < 14;
}

/** Small colour signature, z-normalised per channel so lighting differences matter less. */
const SIG_W = 16, SIG_H = 22;
function signature(source) {
  const c = newCanvas(SIG_W, SIG_H);
  const g = ctx2d(c);
  g.drawImage(source, 0, 0, SIG_W, SIG_H);
  const d = g.getImageData(0, 0, SIG_W, SIG_H).data;
  const n = SIG_W * SIG_H;
  const out = new Float32Array(n * 3);
  for (let ch = 0; ch < 3; ch++) {
    let sum = 0, sq = 0;
    for (let i = 0; i < n; i++) { const v = d[i * 4 + ch]; sum += v; sq += v * v; }
    const mean = sum / n;
    const sd = Math.sqrt(Math.max(1, sq / n - mean * mean));
    for (let i = 0; i < n; i++) out[ch * n + i] = (d[i * 4 + ch] - mean) / sd;
  }
  return out;
}
function correlate(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s / a.length; // both are z-scored: this is Pearson's r
}
const sigCache = new Map();
function remoteSignature(url) {
  if (!url) return Promise.resolve(null);
  if (!sigCache.has(url)) {
    sigCache.set(url, new Promise((resolve) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.decoding = 'async';
      img.onload = () => { try { resolve(signature(img)); } catch { resolve(null); } };
      img.onerror = () => resolve(null);
      img.src = url;
    }));
  }
  return sigCache.get(url);
}

/* ---------------------------------------------------------------- OCR */
let workerP;
let progressHook = () => {};
function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = el('script', { src });
    s.onload = resolve;
    s.onerror = () => reject(new Error(`Could not load ${src}`));
    document.head.append(s);
  });
}
function getWorker() {
  workerP ||= (async () => {
    if (!window.Tesseract) await loadScript(url('vendor/tesseract/tesseract.min.js'));
    const base = new URL(url('vendor/tesseract/'), location.href).href;
    return window.Tesseract.createWorker('eng', 1, {
      workerPath: `${base}worker.min.js`,
      corePath: `${base}core`,
      langPath: `${base}lang`,
      gzip: true,
      workerBlobURL: false, // our CSP has no blob: workers
      logger: (m) => progressHook(m)
    });
  })().catch((err) => { workerP = null; throw err; });
  return workerP;
}

async function readCard(worker, card) {
  // Name: the top band (some layouts print "BASIC"/"STAGE 1" above it, so read it as a block).
  await worker.setParameters({ tessedit_pageseg_mode: '6', user_defined_dpi: '300', debug_file: '/dev/null' });
  let nameText = (await worker.recognize(strip(card, 0.03, 0.02, 0.8, 0.11))).data.text || '';
  // Full-art cards print a light name on a busy background: try again inverted.
  if (!nameTokens(nameText).length) nameText = (await worker.recognize(strip(card, 0.03, 0.02, 0.8, 0.11, 1400, true))).data.text || '';
  // Number: bottom band, sparse text. Old cards print it bottom-right, newer ones bottom-left,
  // so if the full band fails, zoom into each half (tiny print reads far better enlarged).
  await worker.setParameters({ tessedit_pageseg_mode: '11' });
  let numberText = (await worker.recognize(strip(card, 0, 0.875, 1, 0.115, 1600))).data.text || '';
  let number = parseNumber(numberText);
  for (const x of [0, 0.5]) {
    if (number) break;
    const t = (await worker.recognize(strip(card, x, 0.89, 0.5, 0.1, 1600))).data.text || '';
    numberText += `\n${t}`;
    number = parseNumber(t);
  }
  return { nameText, numberText, tokens: nameTokens(nameText), number };
}

/* ---------------------------------------------------------------- matching */
async function candidatesFor(read) {
  const found = new Map();
  const add = (c, extra = {}) => {
    if (!c || !ID_RE.test(c.id || '') || typeof c.name !== 'string') return;
    const prev = found.get(c.id);
    found.set(c.id, { id: c.id, name: c.name.slice(0, 80), localId: String(c.localId || ''), image: c.image || '', ...prev, ...extra });
  };
  const { number, tokens } = read;
  const jobs = [];

  // 1. Collector number + set size: "4/102" -> every set with 102 cards -> card #4 in each.
  if (number?.total) {
    jobs.push((async () => {
      const all = await sets();
      const matching = [...all.values()].filter((s) => s.cardCount?.official === number.total || s.cardCount?.total === number.total).slice(0, 10);
      await Promise.all(matching.map(async (s) => {
        const full = await api(`/sets/${encodeURIComponent(s.id)}`);
        const hit = full?.cards?.find((c) => sameNum(c.localId, number.num));
        if (hit) add(hit, { setMatch: true });
      }));
    })());
  }
  // 2. Name search (TCGdex matches substrings), narrowed by number when we have one.
  //    OCR often glues a stray character to either end ("ZUmbreon", "UmbreonV"), so also try trimmed forms.
  const queries = [];
  for (const t of tokens) for (const v of [t, t.slice(1), t.slice(0, -1)]) if (v.length >= 4 && !queries.includes(v.toLowerCase())) queries.push(v.toLowerCase());
  for (const t of queries.slice(0, 7)) {
    const q = number ? `&localId=${encodeURIComponent(normNum(number.num))}` : '';
    jobs.push(api(`/cards?name=${encodeURIComponent(t)}${q}`).then((list) => {
      for (const c of Array.isArray(list) ? list : []) if (!number || sameNum(c.localId, number.num)) add(c);
    }));
  }
  await Promise.all(jobs);
  return [...found.values()];
}

async function identify(card, read) {
  const cands = await candidatesFor(read);
  if (!cands.length) return { read, candidates: [], match: null };
  const all = await sets();
  for (const c of cands) {
    const ns = read.nameText ? nameSim(read.nameText, c.name) : 0;
    const num = read.number && sameNum(c.localId, read.number.num) ? 1 : 0;
    c.text = 0.55 * ns + 0.3 * num + 0.15 * (c.setMatch ? 1 : 0);
    c.setName = all.get(setIdOf(c.id))?.name || setIdOf(c.id);
    c.setTotal = all.get(setIdOf(c.id))?.cardCount?.official || null;
  }
  cands.sort((a, b) => b.text - a.text);
  // With a collector number the text is decisive: compare a few. Without one, many printings share
  // the name, so let the picture decide among every close name match.
  const numbered = cands.some((c) => read.number && sameNum(c.localId, read.number.num));
  const pool = numbered ? cands.slice(0, 8) : cands.filter((c) => c.text >= cands[0].text - 0.12).slice(0, 64);
  const mine = signature(card);
  await Promise.all(pool.map(async (c) => {
    const sig = await remoteSignature(imgUrl(c.image));
    c.visual = sig ? Math.max(0, correlate(mine, sig)) : null;
  }));
  const wText = numbered ? 0.6 : 0.4;
  for (const c of pool) c.score = c.visual == null ? c.text * 0.7 : wText * (c.text / (numbered ? 1 : 0.55)) + (1 - wText) * c.visual;
  for (const c of pool) c.score = Math.min(1, c.score);
  pool.sort((a, b) => b.score - a.score);
  return { read, candidates: pool.slice(0, 12), match: pool[0] };
}

/** Full card + price via the same rule as the Top 100. */
async function priceCard(id) {
  const raw = await api(`/cards/${encodeURIComponent(id)}`);
  if (!raw) return null;
  const tcg = bestTcgPrice(raw.pricing?.tcgplayer, raw.pricing?.cardmarket, EUR_USD);
  const productId = tcg?.best.productId;
  return {
    id,
    name: String(raw.name || '').slice(0, 80),
    set: String(raw.set?.name || '').slice(0, 80),
    number: String(raw.localId || '').slice(0, 12),
    setTotal: Number.isInteger(raw.set?.cardCount?.official) ? raw.set.cardCount.official : null,
    rarity: String(raw.rarity || '').slice(0, 40),
    image: safeUrl(raw.image || '', IMG_HOSTS),
    value: tcg?.best.value ?? null,
    variant: tcg?.best.variant || '',
    label: tcg?.best.label || '',
    source: tcg?.best.source || '',
    url: productId ? safeUrl(`https://www.tcgplayer.com/product/${productId}`, LINK_HOSTS) : ''
  };
}

/* ---------------------------------------------------------------- scan flow */
function cells() {
  const { x, y, w, h } = state.crop;
  if (state.mode === 'single') return [{ x, y, w, h }];
  const [cols, rows] = state.grid;
  const cw = w / cols, ch = h / rows;
  const out = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      // Inset each pocket a little so sleeve edges and neighbours stay out.
      out.push({ x: x + c * cw + cw * 0.035, y: y + r * ch + ch * 0.03, w: cw * 0.93, h: ch * 0.94 });
    }
  }
  return out;
}

async function runScan() {
  show('step-results');
  const progress = $('#progress');
  const text = $('#progress-text');
  const bar = $('#progress-bar');
  progress.hidden = false;
  $('#results-head').hidden = true;
  $('#results').replaceChildren();
  state.results = [];
  state.empty = 0;
  const list = cells();
  track('scan_start', { mode: state.mode, pockets: list.length });

  let base = 0;
  const setBar = (f) => { bar.style.width = `${Math.round(clamp(f, 0, 1) * 100)}%`; };
  progressHook = (m) => {
    if (m.status === 'loading language traineddata' || m.status === 'loading tesseract core') {
      text.textContent = t('rt.scan.downloading', 'Downloading the scanner (one time only, about 7 MB)…');
      setBar(m.progress * 0.3);
    }
  };
  text.textContent = t('rt.scan.warming', 'Warming up the scanner…');
  setBar(0.02);
  let worker;
  try {
    worker = await getWorker();
  } catch (err) {
    progress.hidden = true;
    $('#results').append(el('li', { class: 'result result-error' }, el('p', { text: t('rt.scan.noStart', 'The scanner could not start in this browser. Try a recent Chrome, Edge, Safari or Firefox.') })));
    console.error(err);
    return;
  }
  base = 0.3;
  progressHook = () => {};

  const pending = [];
  for (let i = 0; i < list.length; i++) {
    const card = cutCard(list[i]);
    const label = list.length > 1 ? t('rt.scan.readingPocket', 'Reading pocket {n} of {total}…', { n: i + 1, total: list.length }) : t('rt.scan.reading', 'Reading the card…');
    text.textContent = label;
    setBar(base + (0.6 * i) / list.length);
    if (state.mode === 'binder' && isEmptyPocket(card)) { pending.push(Promise.resolve({ empty: true, card, index: i })); continue; }
    const read = await readCard(worker, card);
    // Look the card up while the next pocket is being read.
    pending.push(identify(card, read).then(async (r) => ({ ...r, card, index: i, priced: r.match ? await priceCard(r.match.id) : null })));
  }
  text.textContent = t('rt.scan.matching', 'Matching cards and prices…');
  setBar(0.92);
  const results = await Promise.all(pending);
  state.results = results.filter((r) => !r.empty);
  setBar(1);
  progress.hidden = true;
  state.empty = results.filter((r) => r.empty).length;
  renderResults();
  track('scan_done', { mode: state.mode, found: state.results.filter((r) => r.priced).length, pockets: list.length });
}

/* ---------------------------------------------------------------- results UI */
function thumb(card) {
  const c = newCanvas(150, 209);
  c.getContext('2d').drawImage(card, 0, 0, 150, 209);
  c.className = 'result-photo';
  c.setAttribute('aria-hidden', 'true');
  return c;
}

function confidence(r) {
  const s = r.match?.score ?? 0;
  if (s >= 0.75) return ['high', t('rt.scan.confHigh', 'Confident match')];
  if (s >= 0.5) return ['mid', t('rt.scan.confMid', 'Likely match')];
  return ['low', t('rt.scan.confLow', 'Check this one')];
}

function resultItem(r) {
  const li = el('li', { class: 'result' });
  const p = r.priced;
  const photo = thumb(r.card);
  if (!p) {
    li.classList.add('is-unmatched');
    li.append(photo, el('div', { class: 'result-body' },
      el('p', { class: 'result-name', text: t('rt.scan.notRecognised', 'Not recognised') }),
      el('p', { class: 'muted small', text: r.read?.tokens?.length ? t('rt.scan.readNoMatch', 'We read "{text}" but found no match.', { text: r.read.tokens.join(' ') }) : t('rt.scan.unreadable', 'We could not read the name or number on this one.') }),
      el('div', { class: 'result-actions' }, el('button', { type: 'button', class: 'btn btn-ghost btn-sm', 'data-fix': '', text: t('rt.scan.findIt', 'Find it') }))));
    li._result = r;
    return li;
  }
  const [lvl, lvlText] = confidence(r);
  const art = p.image ? el('img', { class: 'result-art', src: `${p.image}/low.webp`, alt: `${p.name} (${p.set})`, loading: 'lazy', decoding: 'async', width: 150, height: 209 }) : null;
  const saved = state.collection.some((c) => c.id === p.id);
  li.append(
    el('div', { class: 'result-pics' }, photo, art),
    el('div', { class: 'result-body' },
      el('span', { class: `badge conf-${lvl}`, text: lvlText }),
      el('p', { class: 'result-name', text: p.name }),
      el('p', { class: 'muted small', text: [p.set, p.number ? `#${p.number}${p.setTotal ? `/${p.setTotal}` : ''}` : '', p.rarity].filter(Boolean).join(' · ') }),
      el('p', { class: 'result-price' }, el('strong', { text: p.value ? fmtUSD(p.value) : t('rt.scan.noSales', 'No recent sales') }),
        p.value ? el('span', { class: 'muted small', text: `${variantName(p.variant, p.label)} · ${sourceName(p.source)}` }) : null),
      el('div', { class: 'result-actions' },
        el('button', { type: 'button', class: 'btn btn-primary btn-sm', 'data-add': '', disabled: saved, text: saved ? t('rt.scan.saved', 'Saved ✓') : t('rt.scan.add', '+ Collection') }),
        el('button', { type: 'button', class: 'btn btn-ghost btn-sm', 'data-fix': '', text: t('rt.scan.wrong', 'Wrong card?') }),
        p.url ? el('a', { class: 'btn btn-ghost btn-sm', href: p.url, target: '_blank', rel: 'sponsored noopener noreferrer', 'data-outbound': 'tcgplayer', text: t('rt.buyShort', 'Buy ↗') }) : null))
  );
  li._result = r;
  return li;
}

function renderResults() {
  const emptyCount = state.empty;
  const ol = $('#results');
  ol.replaceChildren(...state.results.map(resultItem));
  const matched = state.results.filter((r) => r.priced);
  const total = matched.reduce((s, r) => s + (r.priced.value || 0), 0);
  const head = $('#results-head');
  head.hidden = false;
  const bits = [t('rt.scan.recognised', '{n} of {total} recognised', { n: fmtNum(matched.length), total: fmtNum(state.results.length) })];
  if (emptyCount) bits.push(t('rt.scan.empty', 'Empty pockets: {n}', { n: fmtNum(emptyCount) }));
  $('#results-count').textContent = bits.join(' · ');
  $('#results-total').textContent = state.mode === 'binder' ? t('rt.scan.pageValue', 'Page value {v}', { v: fmtUSD(total) }) : matched.length ? fmtUSD(total) : '';
  $('#add-all').hidden = matched.length < 2;
}

/* ---------------------------------------------------------------- picker (fix a match) */
let pickerTarget = null;
function pickerCard(c) {
  return el('li', {},
    el('button', { type: 'button', class: 'pick', 'data-pick': c.id },
      c.image ? el('img', { src: imgUrl(c.image), alt: '', loading: 'lazy', width: 120, height: 167 }) : el('span', { class: 'pick-noimg', text: '?' }),
      el('span', { class: 'pick-name', text: c.name }),
      el('span', { class: 'pick-set', text: `${c.setName || setIdOf(c.id)} · #${c.localId}` })));
}
async function openPicker(li) {
  pickerTarget = li;
  const r = li._result;
  const dlg = $('#picker');
  $('#picker-name').value = r.priced?.name || r.read?.tokens?.[0] || '';
  $('#picker-num').value = r.read?.number?.num || '';
  $('#picker-status').textContent = r.candidates?.length ? t('rt.pick.guesses', 'Best guesses from your photo, or search below.') : t('rt.pick.type', 'Type the name printed at the top of the card.');
  $('#picker-grid').replaceChildren(...(r.candidates || []).map(pickerCard));
  dlg.classList.remove('is-closing');
  if (!dlg.open) dlg.showModal();
}
async function pickerSearch(e) {
  e.preventDefault();
  const name = $('#picker-name').value.trim().slice(0, 40);
  const num = $('#picker-num').value.trim().slice(0, 6);
  if (!name) return;
  $('#picker-status').textContent = t('rt.pick.searching', 'Searching…');
  const q = num ? `&localId=${encodeURIComponent(normNum(num))}` : '';
  const list = await api(`/cards?name=${encodeURIComponent(name)}${q}&pagination:itemsPerPage=60`);
  const all = await sets();
  const found = (Array.isArray(list) ? list : [])
    .filter((c) => ID_RE.test(c?.id || '') && typeof c.name === 'string' && (!num || sameNum(c.localId, num)))
    .map((c) => ({ id: c.id, name: c.name.slice(0, 80), localId: String(c.localId || ''), image: c.image || '', setName: all.get(setIdOf(c.id))?.name }))
    .reverse() // newest first
    .slice(0, 60);
  $('#picker-status').textContent = found.length ? t('rt.pick.found', 'Cards found: {n}', { n: fmtNum(found.length) }) : t('rt.pick.none', 'No cards found. Check the spelling.');
  $('#picker-grid').replaceChildren(...found.map(pickerCard));
}
async function pick(id) {
  if (!pickerTarget || !ID_RE.test(id)) return;
  $('#picker-status').textContent = t('rt.pick.pricing', 'Getting the price…');
  const priced = await priceCard(id);
  if (!priced) { $('#picker-status').textContent = t('rt.pick.fail', 'Could not load that card. Try again.'); return; }
  const r = pickerTarget._result;
  r.priced = priced;
  r.match = { id, score: 1 };
  pickerTarget = null;
  closeDialog($('#picker'));
  renderResults();
  track('scan_fix', { card_id: id });
}

/* ---------------------------------------------------------------- collection */
function sanitizeItem(c) {
  if (!c || !ID_RE.test(c.id || '')) return null;
  const value = typeof c.value === 'number' && Number.isFinite(c.value) && c.value > 0 ? c.value : null;
  const qty = clamp(Number.parseInt(c.qty, 10) || 1, 1, 999);
  const txt = (v, n) => String(v || '').slice(0, n);
  return { id: c.id, name: txt(c.name, 80), set: txt(c.set, 80), number: txt(c.number, 12), rarity: txt(c.rarity, 40), image: safeUrl(c.image || '', IMG_HOSTS), value, variant: /^[a-z0-9-]{1,40}$/.test(c.variant || '') ? c.variant : '', label: txt(c.label, 40), source: txt(c.source, 40), url: safeUrl(c.url || '', LINK_HOSTS), qty, added: txt(c.added, 30) };
}
function loadCollection() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORE) || '[]');
    state.collection = (Array.isArray(raw) ? raw : []).map(sanitizeItem).filter(Boolean).slice(0, 5000);
  } catch { state.collection = []; }
}
function saveCollection() {
  try { localStorage.setItem(STORE, JSON.stringify(state.collection)); } catch { toast(t('rt.col.saveFail', 'Could not save: browser storage is full or blocked.')); }
}
function addToCollection(p) {
  const item = sanitizeItem({ ...p, qty: 1, added: new Date().toISOString() });
  if (!item) return;
  const existing = state.collection.find((c) => c.id === item.id);
  if (existing) existing.qty = clamp(existing.qty + 1, 1, 999);
  else state.collection.unshift(item);
  saveCollection();
  renderCollection();
  track('collection_add', { card_id: item.id });
}
function renderCollection() {
  const list = $('#col-list');
  const items = state.collection;
  list.replaceChildren(...items.map((c) => el('li', { class: 'col-item', 'data-id': c.id },
    c.image ? el('img', { src: `${c.image}/low.webp`, alt: '', loading: 'lazy', width: 56, height: 78 }) : el('span', { class: 'col-noimg', 'aria-hidden': 'true' }),
    el('div', { class: 'col-body' },
      el('p', { class: 'col-name', text: c.name }),
      el('p', { class: 'muted small', text: [c.set, c.number ? `#${c.number}` : ''].filter(Boolean).join(' · ') })),
    el('div', { class: 'col-qty' },
      el('button', { type: 'button', class: 'icon-btn sm', 'data-qty': '-1', 'aria-label': t('rt.col.fewer', 'One fewer {name}', { name: c.name }), text: '−' }),
      el('span', { text: `×${c.qty}` }),
      el('button', { type: 'button', class: 'icon-btn sm', 'data-qty': '1', 'aria-label': t('rt.col.more', 'One more {name}', { name: c.name }), text: '+' })),
    el('p', { class: 'col-value', text: c.value ? fmtUSD(c.value * c.qty) : '—' }),
    el('button', { type: 'button', class: 'icon-btn sm', 'data-remove': '', 'aria-label': t('rt.col.remove', 'Remove {name}', { name: c.name }), text: '✕' }))));
  const count = items.reduce((s, c) => s + c.qty, 0);
  const total = items.reduce((s, c) => s + (c.value || 0) * c.qty, 0);
  $('#col-total').textContent = fmtUSD(total);
  $('#col-summary').textContent = count ? t('rt.col.summary', 'Cards: {n} ({unique} unique).', { n: fmtNum(count), unique: fmtNum(items.length) }) : '';
  $('#col-empty').hidden = items.length > 0;
  for (const b of ['#col-refresh', '#col-export', '#col-clear']) $(b).disabled = !items.length;
}
async function refreshCollection() {
  const btn = $('#col-refresh');
  btn.disabled = true;
  btn.textContent = t('rt.col.refreshing', 'Refreshing…');
  const queue = [...state.collection];
  const run = async () => {
    while (queue.length) {
      const c = queue.shift();
      cache.delete(`/cards/${encodeURIComponent(c.id)}`);
      const p = await priceCard(c.id);
      if (p) Object.assign(c, sanitizeItem({ ...c, value: p.value, variant: p.variant, label: p.label, source: p.source, url: p.url }));
    }
  };
  await Promise.all([run(), run(), run(), run()]);
  saveCollection();
  renderCollection();
  btn.textContent = t('rt.col.refresh', 'Refresh prices');
  toast(t('rt.col.updated', 'Prices updated'));
}
function exportCsv() {
  const cell = (v) => {
    let s = String(v ?? '');
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // no formula injection when opened in a spreadsheet
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const rows = [[t('rt.csv.name', 'Name'), t('rt.f.set', 'Set'), t('rt.f.number', 'Number'), t('rt.f.rarity', 'Rarity'), t('rt.csv.qty', 'Quantity'), t('rt.csv.unit', 'Unit value (USD)'), t('rt.csv.total', 'Total (USD)'), t('rt.csv.basis', 'Price basis'), 'TCGdex id']];
  for (const c of state.collection) rows.push([c.name, c.set, c.number, c.rarity, c.qty, c.value ?? '', c.value ? (c.value * c.qty).toFixed(2) : '', c.value ? `${variantName(c.variant, c.label)} · ${sourceName(c.source)}` : t('rt.scan.noSales', 'No recent sales'), c.id]);
  const blob = new Blob([rows.map((r) => r.map(cell).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const a = el('a', { href: URL.createObjectURL(blob), download: `pokyvault-collection-${new Date().toISOString().slice(0, 10)}.csv` });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  track('collection_export', { items: state.collection.length });
}

/* ---------------------------------------------------------------- source: camera / file */
function aspect() {
  if (state.mode === 'single') return 63 / 88;
  const [cols, rows] = state.grid;
  return (cols * 66) / (rows * 92); // pockets are a little bigger than the card
}
function stopCamera() {
  state.stream?.getTracks().forEach((t) => t.stop());
  state.stream = null;
}
function sizeFrame() {
  const frame = $('#camera-frame');
  const box = frame.parentElement.getBoundingClientRect();
  const a = aspect();
  let h = box.height * 0.82, w = h * a;
  if (w > box.width * 0.9) { w = box.width * 0.9; h = w / a; }
  Object.assign(frame.style, { width: `${w}px`, height: `${h}px` });
}
async function startCamera() {
  if (!navigator.mediaDevices?.getUserMedia) { $('#file').click(); return; }
  try {
    state.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1440 } }, audio: false });
  } catch (err) {
    toast(err?.name === 'NotAllowedError' ? t('rt.cam.blocked', 'Camera blocked: allow it in your browser, or upload a photo.') : t('rt.cam.none', 'No camera found: upload a photo instead.'));
    return;
  }
  show('step-camera');
  const video = $('#video');
  video.srcObject = state.stream;
  $('#camera-tip').textContent = state.mode === 'single' ? t('rt.cam.tipSingle', 'Fit the card inside the frame') : t('rt.cam.tipBinder', 'Fit the whole binder page inside the frame');
  await video.play().catch(() => {});
  sizeFrame();
  track('scan_camera', { mode: state.mode });
}
function capture() {
  const video = $('#video');
  const vw = video.videoWidth, vh = video.videoHeight;
  if (!vw || !vh) return;
  const c = newCanvas(vw, vh);
  c.getContext('2d').drawImage(video, 0, 0);
  // Map the on-screen frame back to video pixels (the video is shown with object-fit: cover).
  const vb = video.getBoundingClientRect();
  const fb = $('#camera-frame').getBoundingClientRect();
  const s = Math.max(vb.width / vw, vb.height / vh);
  const ox = (vb.width - vw * s) / 2, oy = (vb.height - vh * s) / 2;
  const crop = {
    x: (fb.left - vb.left - ox) / s / vw,
    y: (fb.top - vb.top - oy) / s / vh,
    w: fb.width / s / vw,
    h: fb.height / s / vh
  };
  setPhoto(c, crop);
}
async function fromFile(file) {
  if (!file || !/^image\//.test(file.type)) { toast(t('rt.file.notImage', 'Please choose an image file.')); return; }
  try {
    const bmp = await createImageBitmap(file);
    const s = Math.min(1, MAX_PHOTO / Math.max(bmp.width, bmp.height));
    const c = newCanvas(Math.round(bmp.width * s), Math.round(bmp.height * s));
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    bmp.close?.();
    setPhoto(c, null);
    track('scan_upload', { mode: state.mode });
  } catch {
    toast(t('rt.file.fail', 'Could not open that image.'));
  }
}
function defaultCrop(c) {
  const a = aspect() * (c.height / c.width); // aspect in normalised units
  let h = 0.9, w = h * a;
  if (w > 0.94) { w = 0.94; h = w / a; }
  return { x: (1 - w) / 2, y: (1 - h) / 2, w, h };
}
function setPhoto(canvas, crop) {
  state.photo = canvas;
  const view = $('#photo');
  view.width = canvas.width;
  view.height = canvas.height;
  view.getContext('2d').drawImage(canvas, 0, 0);
  const c = crop || defaultCrop(canvas);
  state.crop = { x: clamp(c.x, 0, 0.95), y: clamp(c.y, 0, 0.95), w: 0, h: 0 };
  state.crop.w = clamp(c.w, 0.05, 1 - state.crop.x);
  state.crop.h = clamp(c.h, 0.05, 1 - state.crop.y);
  $('#adjust-tip').textContent = state.mode === 'single'
    ? t('rt.adjust.single', 'Drag the frame or its corners so it covers the card exactly.')
    : t('rt.adjust.binder', 'Drag the frame or its corners so it covers all the pockets exactly.');
  show('step-adjust');
  drawCrop();
}

/* ---------------------------------------------------------------- crop frame */
function drawCrop() {
  const crop = $('#crop');
  const { x, y, w, h } = state.crop;
  Object.assign(crop.style, { left: `${x * 100}%`, top: `${y * 100}%`, width: `${w * 100}%`, height: `${h * 100}%` });
  crop.classList.toggle('is-grid', state.mode === 'binder');
  crop.style.setProperty('--cols', state.grid[0]);
  crop.style.setProperty('--rows', state.grid[1]);
}
function bindCrop() {
  const crop = $('#crop');
  const box = $('#adjust');
  let drag = null;
  crop.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    try { crop.setPointerCapture(e.pointerId); } catch { /* synthetic pointer */ }
    drag = { h: e.target.dataset.h || 'move', sx: e.clientX, sy: e.clientY, start: { ...state.crop }, rect: $('#photo').getBoundingClientRect() };
  });
  crop.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dx = (e.clientX - drag.sx) / drag.rect.width;
    const dy = (e.clientY - drag.sy) / drag.rect.height;
    const s = drag.start;
    const min = 0.05;
    let { x, y, w, h } = s;
    if (drag.h === 'move') {
      x = clamp(s.x + dx, 0, 1 - s.w);
      y = clamp(s.y + dy, 0, 1 - s.h);
    } else {
      if (drag.h.includes('w')) { x = clamp(s.x + dx, 0, s.x + s.w - min); w = s.w + (s.x - x); }
      if (drag.h.includes('e')) w = clamp(s.w + dx, min, 1 - s.x);
      if (drag.h.includes('n')) { y = clamp(s.y + dy, 0, s.y + s.h - min); h = s.h + (s.y - y); }
      if (drag.h.includes('s')) h = clamp(s.h + dy, min, 1 - s.y);
    }
    state.crop = { x, y, w, h };
    drawCrop();
  });
  const end = () => { drag = null; };
  crop.addEventListener('pointerup', end);
  crop.addEventListener('pointercancel', end);
  crop.addEventListener('keydown', (e) => {
    const step = 0.01;
    const k = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    if (!k) return;
    e.preventDefault();
    const c = state.crop;
    if (e.shiftKey) { c.w = clamp(c.w + k[0], 0.05, 1 - c.x); c.h = clamp(c.h + k[1], 0.05, 1 - c.y); }
    else { c.x = clamp(c.x + k[0], 0, 1 - c.w); c.y = clamp(c.y + k[1], 0, 1 - c.h); }
    drawCrop();
  });
  box.addEventListener('dragstart', (e) => e.preventDefault());
}

/* ---------------------------------------------------------------- wiring */
function setMode(mode) {
  state.mode = mode;
  for (const b of $$('#mode [data-mode]')) b.setAttribute('aria-checked', String(b.dataset.mode === mode));
  $('#grid-pick').hidden = mode !== 'binder';
  $('#source-title').textContent = mode === 'single' ? t('rt.src.singleTitle', 'Scan a single card') : t('rt.src.binderTitle', 'Scan a whole binder page');
  $('#source-tip').textContent = mode === 'single'
    ? t('rt.src.singleTip', 'Lay the card flat in good light, avoid glare, and fill the frame.')
    : t('rt.src.binderTip', 'Shoot straight on, close enough that the card names are readable. Tilt slightly to avoid sleeve glare.');
  if (!$('#step-adjust').hidden) drawCrop();
  if (!$('#step-camera').hidden) sizeFrame();
}

function bindUI() {
  initPage();
  for (const n of $$('.mascot-body')) n.append(mascotSvg());
  bindCrop();
  $('#mode').addEventListener('click', (e) => { const b = e.target.closest('[data-mode]'); if (b) setMode(b.dataset.mode); });
  $('#mode').addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const next = state.mode === 'single' ? 'binder' : 'single';
    setMode(next);
    $(`#mode [data-mode="${next}"]`).focus();
  });
  $('#grid-size').addEventListener('change', (e) => {
    const [c, r] = e.target.value.split('x').map(Number);
    if (c >= 1 && c <= 4 && r >= 1 && r <= 4) state.grid = [c, r];
    if (!$('#step-adjust').hidden) drawCrop();
    if (!$('#step-camera').hidden) sizeFrame();
  });
  $('#use-camera').addEventListener('click', startCamera);
  $('#file').addEventListener('change', (e) => { fromFile(e.target.files?.[0]); e.target.value = ''; });
  const drop = $('#drop');
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('is-over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('is-over'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('is-over'); fromFile(e.dataTransfer?.files?.[0]); });
  $('#cam-cancel').addEventListener('click', () => show('step-source'));
  $('#shutter').addEventListener('click', capture);
  addEventListener('resize', () => { if (!$('#step-camera').hidden) sizeFrame(); });
  $('#retake').addEventListener('click', () => show('step-source'));
  $('#run-scan').addEventListener('click', runScan);
  $('#scan-again').addEventListener('click', () => show('step-source'));
  $('#add-all').addEventListener('click', () => {
    for (const r of state.results) if (r.priced && !state.collection.some((c) => c.id === r.priced.id)) addToCollection(r.priced);
    renderResults();
    toast(t('rt.col.added', 'Added to your collection'));
  });
  $('#results').addEventListener('click', (e) => {
    const li = e.target.closest('.result');
    if (!li?._result) return;
    if (e.target.closest('[data-add]')) {
      addToCollection(li._result.priced);
      li.replaceWith(resultItem(li._result));
      toast(t('rt.col.added', 'Added to your collection'));
    } else if (e.target.closest('[data-fix]')) openPicker(li);
    else if (e.target.closest('[data-outbound]')) track('outbound_click', { partner: 'tcgplayer', card_id: li._result.priced?.id });
  });
  $('#picker-form').addEventListener('submit', pickerSearch);
  $('#picker-grid').addEventListener('click', (e) => { const b = e.target.closest('[data-pick]'); if (b) pick(b.dataset.pick); });
  $('#picker').addEventListener('click', (e) => { if (e.target === e.currentTarget || e.target.closest('[data-close]')) closeDialog($('#picker')); });
  $('#col-list').addEventListener('click', (e) => {
    const li = e.target.closest('.col-item');
    if (!li) return;
    const idx = state.collection.findIndex((c) => c.id === li.dataset.id);
    if (idx < 0) return;
    const q = e.target.closest('[data-qty]');
    if (q) {
      const c = state.collection[idx];
      c.qty += Number(q.dataset.qty);
      if (c.qty < 1) state.collection.splice(idx, 1);
    } else if (e.target.closest('[data-remove]')) state.collection.splice(idx, 1);
    else return;
    saveCollection();
    renderCollection();
  });
  $('#col-refresh').addEventListener('click', refreshCollection);
  $('#col-export').addEventListener('click', exportCsv);
  $('#col-clear').addEventListener('click', () => {
    if (!confirm(t('rt.col.confirmClear', 'Remove every card from your collection on this device?'))) return;
    state.collection = [];
    saveCollection();
    renderCollection();
  });
  addEventListener('pagehide', stopCamera);
}

async function start() {
  loadCollection();
  bindUI();
  renderCollection();
  fetch(url('data/meta.json')).then((r) => (r.ok ? r.json() : null)).then((m) => {
    if (typeof m?.eurUsd === 'number' && m.eurUsd > 0.5 && m.eurUsd < 2) EUR_USD = m.eurUsd;
  }).catch(() => {});
  sets(); // warm the set list
}
start();
