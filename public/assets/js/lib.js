/*
 * Shared browser helpers for every PokyVault page (ES module, no dependencies).
 * Security: el() only ever sets textContent/attributes, never HTML. Use it for all data.
 */
import { LANGS, LANG, t } from './i18n.js';

export { LANG, t };
export const IMG_HOSTS = new Set(['assets.tcgdex.net', 'tcgplayer-cdn.tcgplayer.com']);
export const LINK_HOSTS = new Set(['www.tcgplayer.com', 'www.cardmarket.com']);
export const ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
export const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
export const finePointer = matchMedia('(pointer: fine)').matches;
export const RTL = LANG.dir === 'rtl';

/** Relative path from this page to the site root ("./" or "../" on translated pages). */
export const ROOT = document.querySelector('meta[name="site-root"]')?.content || './';
export const url = (p) => `${ROOT}${p}`;
/** Path from this page to the home of the current language (where records.html etc. live). */
export const LANG_HOME = `${ROOT}${LANG.path}`;

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const track = (name, params) => window.Site?.track?.(name, { lang: LANG.code, ...params });

/** Returns the URL if it is https and on an allowed host (pass null to allow any https host). */
export function safeUrl(u, hosts) {
  try {
    const parsed = new URL(u);
    return parsed.protocol === 'https:' && (!hosts || hosts.has(parsed.hostname)) ? parsed.href : '';
  } catch { return ''; }
}

/** Tiny DOM builder: el('div', { class: 'x', text: 'hi', 'aria-label': '…' }, child, 'text') */
export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else node.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children) if (c != null && c !== false) node.append(c);
  return node;
}

/** replaceChildren that skips null/false, like el(): the native one would render them as "null" text. */
export function fill(node, ...children) {
  node.replaceChildren(...children.filter((c) => c != null && c !== false));
  return node;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
export function svgEl(tag, attrs = {}) {
  const n = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  return n;
}

// Prices stay in USD/EUR (that's what the markets quote); only the number format follows the language.
const usdFmt = new Map();
export function fmtUSD(v, { compact = false } = {}) {
  if (v == null) return '—';
  const key = compact ? 'c' : v >= 100 ? '0' : '2';
  if (!usdFmt.has(key)) {
    usdFmt.set(key, new Intl.NumberFormat(LANG.locale, compact
      ? { style: 'currency', currency: 'USD', notation: 'compact', maximumFractionDigits: 2 }
      : { style: 'currency', currency: 'USD', maximumFractionDigits: key === '0' ? 0 : 2, minimumFractionDigits: key === '0' ? 0 : 2 }));
  }
  return usdFmt.get(key).format(v);
}
const eurFmt0 = new Intl.NumberFormat(LANG.locale, { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });
const eurFmt2 = new Intl.NumberFormat(LANG.locale, { style: 'currency', currency: 'EUR' });
export const fmtEUR = (v) => (v == null ? '—' : (v >= 100 ? eurFmt0 : eurFmt2).format(v));
export const fmtPct = (p) => `${p >= 0 ? '▲' : '▼'} ${Math.abs(p * 100).toLocaleString(LANG.locale, { maximumFractionDigits: Math.abs(p) < 0.1 ? 1 : 0 })}%`;
export const fmtNum = (n) => Number(n).toLocaleString(LANG.locale);
/** Accepts YYYY, YYYY-MM, YYYY-MM-DD or a full ISO timestamp. */
export function fmtDate(iso, opts = { month: 'short', day: 'numeric', year: 'numeric' }) {
  if (!iso) return '';
  if (/^\d{4}$/.test(iso)) return iso;
  if (/^\d{4}-\d{2}$/.test(iso)) {
    const d = new Date(`${iso}-01T00:00:00`);
    return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(LANG.locale, { month: 'short', year: 'numeric' });
  }
  const d = new Date(iso.length === 10 ? `${iso}T00:00:00` : iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(LANG.locale, opts);
}

/** Inline (animatable) mascot when the page has the template, otherwise the static SVG file. */
export function mascotSvg() {
  const tpl = document.getElementById('tpl-mascot');
  if (tpl) return tpl.content.firstElementChild.cloneNode(true);
  return el('img', { src: url('assets/img/sparky.svg'), alt: '', width: 120, height: 120, class: 'sparky' });
}

let toastTimer;
export function toast(msg) {
  let tEl = document.getElementById('toast');
  if (!tEl) { tEl = el('div', { id: 'toast', class: 'toast', role: 'status', 'aria-live': 'polite' }); document.body.append(tEl); }
  tEl.textContent = msg;
  tEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { tEl.hidden = true; }, 2400);
}

/** Holo tilt + glare that follows the mouse (no-op on touch / reduced motion). */
export function bindTilt(root, selector) {
  if (!finePointer || reduceMotion || !root) return;
  root.addEventListener('pointermove', (e) => {
    const target = e.target.closest(selector);
    if (!target || e.pointerType !== 'mouse') return;
    const r = target.getBoundingClientRect();
    const px = (e.clientX - r.left) / r.width;
    const py = (e.clientY - r.top) / r.height;
    target.style.setProperty('--rx', `${((0.5 - py) * 14).toFixed(2)}deg`);
    target.style.setProperty('--ry', `${((px - 0.5) * 16).toFixed(2)}deg`);
    target.style.setProperty('--mx', `${(px * 100).toFixed(1)}%`);
    target.style.setProperty('--my', `${(py * 100).toFixed(1)}%`);
  });
  root.addEventListener('pointerout', (e) => {
    const target = e.target.closest(selector);
    if (target && !target.contains(e.relatedTarget)) ['--rx', '--ry', '--mx', '--my'].forEach((p) => target.style.removeProperty(p));
  });
}

/** Data values from the build ("TCGplayer market", "Holofoil", …) shown in the page language. */
const SOURCE_KEYS = { 'TCGplayer market': 'rt.src.market', 'Est. from Cardmarket sales': 'rt.src.estimate', 'Cardmarket sales': 'rt.src.cmSales' };
export const sourceName = (s) => t(SOURCE_KEYS[s] || '', s || 'TCGplayer market');
const VARIANT_KEYS = {
  '1st-edition-holofoil': ['rt.var.1stHolo', '1st Edition Holofoil'], '1st-edition': ['rt.var.1st', '1st Edition'],
  'unlimited-holofoil': ['rt.var.unlHolo', 'Unlimited Holofoil'], unlimited: ['rt.var.unl', 'Unlimited'],
  holofoil: ['rt.var.holo', 'Holofoil'], 'reverse-holofoil': ['rt.var.reverse', 'Reverse Holofoil'], normal: ['rt.var.normal', 'Normal']
};
export const variantName = (key, label) => (VARIANT_KEYS[key] ? t(...VARIANT_KEYS[key]) : label || key);

/* ---------- languages ---------- */
const LANG_KEY = 'hv-lang';
const store = {
  get: () => { try { return localStorage.getItem(LANG_KEY); } catch { return null; } },
  set: (v) => { try { localStorage.setItem(LANG_KEY, v); } catch { /* private mode */ } }
};
/** This page's file name ('' for the home page), so we can link to the same page in other languages. */
function pageFile() {
  const last = location.pathname.split('/').pop();
  return /^(records|scan)\.html$/.test(last) ? last : '';
}
const hrefFor = (l) => `${ROOT}${l.path}${pageFile()}${pageFile() ? '' : location.hash}`;

/** Globe menu in the header, linking to this same page in every language. */
export function mountLangMenu() {
  const header = $('.site-header');
  if (!header || $('.lang-menu', header)) return;
  const menu = el('details', { class: 'lang-menu' },
    el('summary', { 'aria-label': `${t('rt.language', 'Language')}: ${LANG.label}` },
      el('span', { class: 'lang-globe', 'aria-hidden': 'true', text: '🌐' }), el('span', { text: LANG.short })),
    el('ul', {}, ...LANGS.map((l) => el('li', {}, el('a', {
      href: hrefFor(l), hreflang: l.code, lang: l.code, 'data-lang': l.code,
      'aria-current': l === LANG ? 'true' : null, text: l.label
    })))));
  header.append(menu);
  menu.addEventListener('click', (e) => {
    const a = e.target.closest('a[data-lang]');
    if (a) { store.set(a.dataset.lang); track('language_change', { to: a.dataset.lang }); }
  });
  document.addEventListener('click', (e) => { if (menu.open && !menu.contains(e.target)) menu.open = false; });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && menu.open) { menu.open = false; $('summary', menu).focus(); } });
}

/** On the English site, offer (never force) the visitor's own language once. */
export function offerLanguage() {
  if (LANG.code !== 'en' || store.get()) return;
  const wanted = (navigator.languages || [navigator.language]).map((s) => String(s).toLowerCase());
  let match = null;
  for (const w of wanted) {
    if (w.startsWith('en')) return; // they read English: nothing to offer
    if (/^zh-(tw|hk|mo|hant)/.test(w)) match = LANGS.find((l) => l.code === 'zh-Hant');
    else match = LANGS.find((l) => l.code !== 'en' && l.code !== 'zh-Hant' && (w.split('-')[0] === l.code.toLowerCase().split('-')[0] || (l.code === 'he' && w.startsWith('iw'))));
    if (match) break;
  }
  if (!match) return;
  const bar = el('div', { class: 'lang-offer', lang: match.code, dir: match.dir, role: 'region', 'aria-label': match.label },
    el('span', { text: match.offer }),
    el('a', { class: 'btn btn-primary btn-sm', href: hrefFor(match), 'data-lang': match.code, text: match.go }),
    el('button', { type: 'button', class: 'icon-btn sm', 'aria-label': 'Close', text: '✕' }));
  bar.addEventListener('click', (e) => {
    if (e.target.closest('a[data-lang]')) { store.set(match.code); track('language_offer', { accepted: true, to: match.code }); }
    else if (e.target.closest('button')) { store.set('en'); bar.remove(); track('language_offer', { accepted: false, to: match.code }); }
  });
  $('.site-header')?.after(bar);
}

/**
 * Close a <dialog> with a short exit animation (CSS `.is-closing`), then really close it.
 * Escape goes through here too (initPage). Safe to call twice; reopening cancels the exit.
 */
export function closeDialog(dlg) {
  if (!dlg?.open || dlg.classList.contains('is-closing')) return;
  if (reduceMotion) { dlg.close(); return; }
  dlg.classList.add('is-closing');
  let finished = false;
  const done = () => {
    if (finished) return;
    finished = true;
    if (!dlg.classList.contains('is-closing')) return; // reopened meanwhile
    dlg.classList.remove('is-closing');
    dlg.close();
  };
  dlg.addEventListener('animationend', function onEnd(e) {
    if (e.target !== dlg) return;
    dlg.removeEventListener('animationend', onEnd);
    done();
  });
  setTimeout(done, 300); // in case animationend never fires (background tab)
}

/** Every page module calls this once. */
export function initPage() {
  mountLangMenu();
  offerLanguage();
  for (const dlg of $$('dialog')) dlg.addEventListener('cancel', (e) => { e.preventDefault(); closeDialog(dlg); });
}
