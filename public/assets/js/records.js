/*
 * PokyVault — auction & private-sale records for graded Pokémon cards.
 * Data: data/auctions.json (hand-curated, every sale sourced) + data/records-live.json (built daily:
 * catalogue facts and today's ungraded price for records that map to a TCGdex card).
 * Rendered as graded "slabs" that flip; "View details" opens the full sale page in a dialog.
 */
import {
  $, $$, el, fmtUSD, fmtDate, fmtNum, safeUrl, mascotSvg, bindTilt, track, toast, IMG_HOSTS, ID_RE,
  reduceMotion, t, url, initPage, RTL, LANG, variantName, fill, closeDialog
} from './lib.js';

const state = { records: [], byId: new Map(), live: {}, cat: 'all', sort: 'price', tiles: new Map(), view: [], current: -1 };
const GRADERS = ['PSA', 'CGC', 'SGC', 'BGS'];
const SLUG = /^[a-z0-9-]{3,80}$/;

// Values in the hand-written data that we show in the page language.
const LANGUAGE_KEYS = { Japanese: ['rt.lang.ja', 'Japanese'], English: ['rt.lang.en', 'English'] };
const VENUE_KEYS = { 'Private sale': ['rt.venue.private', 'Private sale'], 'Not disclosed': ['rt.venue.undisclosed', 'Not disclosed'] };
const tr = (map, v) => (map[v] ? t(...map[v]) : v);

/** Local images (assets/img/records/…) or the allowed card CDNs. */
function imageUrl(src) {
  if (typeof src === 'string' && /^assets\/img\/records\/[a-z0-9-]+\.(webp|jpe?g|png)$/.test(src)) return url(src);
  return safeUrl(src, IMG_HOSTS);
}

function sanitize(r) {
  if (!r || typeof r.id !== 'string' || !SLUG.test(r.id)) return null;
  if (typeof r.priceUsd !== 'number' || !(r.priceUsd > 0) || !/^\d{4}(-\d{2}){0,2}$/.test(r.date || '')) return null;
  const sources = (Array.isArray(r.sources) ? r.sources : [])
    .map((s) => ({ label: String(s?.label || 'Source').slice(0, 40), url: safeUrl(s?.url, null) }))
    .filter((s) => s.url);
  if (!sources.length) return null; // never show an unsourced sale
  const [grader, ...rest] = String(r.grade || '').split(' ');
  return {
    ...r,
    group: SLUG.test(r.group || '') ? r.group : r.id,
    tcgdexId: ID_RE.test(r.tcgdexId || '') ? r.tcgdexId : '',
    image: imageUrl(r.image),
    grader: GRADERS.includes(grader) ? grader : t('rt.rec.graded', 'Graded'),
    gradeNum: rest.join(' ') || '',
    sources
  };
}

const compact = (v) => fmtUSD(v, { compact: true });
const isPrize = (r) => r.category === 'illustrator' || r.category === 'trophy';

/** Designed placeholder: there's no openly licensed scan of most contest/trophy cards. */
function placeholder(r, cls = 'slab-art') {
  return el('div', { class: `${cls} no-art`, role: 'img', 'aria-label': t('rt.rec.noImageLabel', '{name} (no public image)', { name: r.card }) },
    el('span', { class: 'no-art-mascot mascot-body', 'aria-hidden': 'true' }, mascotSvg()),
    el('span', { class: 'no-art-name', text: r.card }),
    el('span', { class: 'no-art-note', text: isPrize(r) ? t('rt.rec.prize', 'Prize card: no public scan') : t('rt.rec.noImage', 'No public scan of this card') }));
}

function slab(r, rank) {
  const art = r.image
    ? el('img', { src: r.image, alt: `${r.card} — ${r.set}`, width: 600, height: 825, loading: rank <= 8 ? 'eager' : 'lazy', decoding: 'async', 'data-optional-art': true })
    : placeholder(r);

  const front = el('div', {
    class: 'face front slab-front', role: 'button', tabindex: 0,
    'aria-label': t('rt.rec.tileLabel', '#{rank} {name}, {grade}, sold for {price} on {date}. Flip for details.', { rank, name: r.card, grade: r.grade, price: fmtUSD(r.priceUsd), date: fmtDate(r.date) })
  },
  el('div', { class: `slab-label g-${r.grader.toLowerCase()}`, 'aria-hidden': 'true' },
    el('span', { class: 'slab-grader', text: r.grader }),
    el('span', { class: 'slab-title' },
      el('span', { class: 'slab-name', text: r.card }),
      el('span', { class: 'slab-meta', text: [r.year, tr(LANGUAGE_KEYS, r.language)].filter(Boolean).join(' · ') })),
    el('span', { class: 'slab-grade', text: r.gradeNum })),
  el('div', { class: 'slab-window' }, art, r.standIn ? el('span', { class: 'stand-in-tag', text: t('rt.rec.sameArtShort', 'Same artwork') }) : null, el('span', { class: 'glare', 'aria-hidden': 'true' })),
  el('div', { class: 'slab-price', 'aria-hidden': 'true' },
    el('strong', { text: compact(r.priceUsd) }),
    el('span', { text: `${fmtDate(r.date)} · ${tr(VENUE_KEYS, r.venue)}` })),
  el('span', { class: `rank ${rank <= 3 ? `r${rank}` : ''}`, text: `#${rank}`, 'aria-hidden': 'true' }));

  const facts = el('dl', {});
  const add = (k, v, cls = '') => { if (v) facts.append(el('div', { class: `row ${cls}` }, el('dt', { text: k }), el('dd', { text: v }))); };
  add(t('rt.rec.grade', 'Grade'), r.grade);
  add(t('rt.rec.sold', 'Sold'), fmtDate(r.date));
  add(t('rt.rec.venue', 'Venue'), tr(VENUE_KEYS, r.venue), 'p2');
  add(t('rt.rec.buyer', 'Buyer'), r.buyer, 'p3');

  const back = el('div', { class: 'face back slab-back', inert: true },
    el('div', { class: 'back-top' }, el('span', { class: 'back-rank', text: `#${rank}` }), el('span', { class: 'back-set', text: r.set })),
    el('h3', { text: r.card }),
    el('div', { class: 'big-price', text: fmtUSD(r.priceUsd) }),
    facts,
    el('div', { class: 'back-actions' },
      el('button', { type: 'button', class: 'btn btn-primary', 'data-action': 'details', text: t('rt.viewDetails', 'View details') }),
      el('a', { class: 'btn btn-ghost', href: r.sources[0].url, target: '_blank', rel: 'noopener noreferrer', 'data-outbound': 'source', title: r.sources[0].label, text: t('rt.rec.sourceShort', 'Source ↗') })),
    el('p', { class: 'hint', text: t('rt.flipBack', 'Tap to flip back') }));

  return el('li', { class: 'tile slab', 'data-id': r.id }, el('div', { class: 'tile-inner' }, front, back));
}

function flip(li, on) {
  const flipped = on ?? !li.classList.contains('is-flipped');
  li.classList.toggle('is-flipped', flipped);
  $('.front', li).inert = flipped;
  $('.back', li).inert = !flipped;
  (flipped ? $('.back [data-action="details"]', li) : $('.front', li))?.focus({ preventScroll: true });
  if (flipped) track('record_flip', { record_id: li.dataset.id });
}

const SORTERS = {
  price: (a, b) => b.priceUsd - a.priceUsd,
  recent: (a, b) => b.date.localeCompare(a.date) || b.priceUsd - a.priceUsd,
  oldest: (a, b) => a.date.localeCompare(b.date) || b.priceUsd - a.priceUsd
};

function render() {
  state.view = state.records.filter((r) => state.cat === 'all' || r.category === state.cat).sort(SORTERS[state.sort]);
  const grid = $('#records');
  // Rank is always by price across all records, so "#1" means the same thing whatever the filter.
  const update = () => grid.replaceChildren(...state.view.map((r) => state.tiles.get(r.id)));
  if (!reduceMotion && document.startViewTransition && grid.children.length) document.startViewTransition(update);
  else update();
}

function renderStats() {
  const recs = state.records;
  const top = recs[0];
  const millions = recs.filter((r) => r.priceUsd >= 1e6);
  const latest = [...recs].sort((a, b) => b.date.localeCompare(a.date))[0];
  const dds = $$('#rec-stats dd');
  const fill = (dd, main, sub) => { dd.classList.remove('skeleton-text'); dd.replaceChildren(main, el('small', { text: sub })); };
  fill(dds[0], compact(top.priceUsd), `${top.card} · ${top.grade} · ${fmtDate(top.date)}`);
  fill(dds[1], fmtNum(millions.length), t('rt.rec.ofVerified', 'of {n} verified sales listed', { n: fmtNum(recs.length) }));
  fill(dds[2], compact(latest.priceUsd), `${latest.card} · ${fmtDate(latest.date)}`);
}

/* ---------------------------------------------------------------- details dialog */
function sanitizeLive(c) {
  if (!c || typeof c !== 'object') return null;
  const variants = {};
  for (const [k, v] of Object.entries(c.variants || {})) {
    if (/^[a-z0-9-]{1,40}$/.test(k) && v && typeof v === 'object') variants[k] = { market: Number(v.market) || null, low: Number(v.low) || null, label: String(v.label || k).slice(0, 40) };
  }
  return {
    name: String(c.name || '').slice(0, 80), set: String(c.set || '').slice(0, 80), number: String(c.number || '').slice(0, 12),
    setTotal: Number.isInteger(c.setTotal) ? c.setTotal : null, rarity: String(c.rarity || '').slice(0, 40), artist: String(c.artist || '').slice(0, 60),
    released: /^\d{4}-\d{2}-\d{2}$/.test(c.released || '') ? c.released : '', variants,
    source: String(c.source || '').slice(0, 40), url: safeUrl(c.url, new Set(['www.tcgplayer.com'])),
    rank: Number.isInteger(c.rank) ? c.rank : null, priced: String(c.priced || '').slice(0, 30)
  };
}

function factList(pairs) {
  return el('dl', { class: 'facts' }, ...pairs.filter(([, v]) => v).map(([k, v]) => el('div', {}, el('dt', { text: k }), el('dd', { text: String(v) }))));
}

/** Every recorded sale of this card, oldest first, as bars (magnitude comparison, one scale). */
function salesOfCard(r) {
  const sales = state.records.filter((x) => x.group === r.group).sort((a, b) => a.date.localeCompare(b.date));
  if (sales.length < 2) return null;
  const max = Math.max(...sales.map((s) => s.priceUsd));
  return el('ol', { class: 'sale-bars', 'aria-label': t('rt.rec.allSales', 'All recorded sales of this card') }, ...sales.map((s) => el('li', { class: s.id === r.id ? 'is-current' : '' },
    el('button', { type: 'button', class: 'sale-bar', 'data-sale': s.id, 'aria-current': s.id === r.id ? 'true' : null,
      'aria-label': `${fmtDate(s.date)}, ${s.grade}, ${fmtUSD(s.priceUsd)}, ${tr(VENUE_KEYS, s.venue)}` },
    el('span', { class: 'sb-date', text: fmtDate(s.date, { month: 'short', year: 'numeric' }) }),
    el('span', { class: 'sb-grade', text: s.grade }),
    el('span', { class: 'sb-track', 'aria-hidden': 'true' }, el('span', { class: 'sb-fill', style: `width:${Math.max(2, (s.priceUsd / max) * 100).toFixed(1)}%` })),
    el('span', { class: 'sb-price', text: compact(s.priceUsd) })))));
}

/** Graded sale vs an ungraded copy of the same printing today, when our data source prices it. */
function rawComparison(r) {
  if (!r.tcgdexId || r.standIn) return null;
  const live = state.live[r.tcgdexId];
  if (!live) return null;
  const v = live.variants[r.rawVariant];
  const box = el('div', { class: 'raw-compare' });
  if (v?.market) {
    const times = r.priceUsd / v.market;
    box.append(
      el('p', { class: 'raw-line' },
        el('span', { class: 'muted', text: t('rt.rec.rawToday', 'Ungraded copy today ({variant})', { variant: variantName(r.rawVariant, v.label) }) }),
        el('strong', { text: fmtUSD(v.market) })),
      el('p', { class: 'raw-times', text: t('rt.rec.times', 'This graded sale was {x}× the ungraded price.', { x: fmtNum(Math.round(times)) }) }));
  } else {
    box.append(el('p', { class: 'muted small', text: t('rt.rec.rawMissing', 'Our data source has no ungraded sales price for this exact printing yet.') }));
  }
  if (live.rank && live.rank <= 100) {
    box.append(el('a', { class: 'btn btn-ghost btn-sm', href: `./#card=${encodeURIComponent(r.tcgdexId)}`, text: t('rt.rec.inTop100', 'See it in the Top 100 (#{rank})', { rank: live.rank }) }));
  } else if (live.url) {
    box.append(el('a', { class: 'btn btn-ghost btn-sm', href: live.url, target: '_blank', rel: 'sponsored noopener noreferrer', 'data-outbound': 'tcgplayer', text: `${t('rt.rec.shopRaw', 'Shop ungraded copies')} ↗` }));
  }
  return box;
}

function shareUrl(r) {
  const site = window.SITE_CONFIG?.siteUrl;
  const path = `records.html#sale=${encodeURIComponent(r.id)}`;
  return site ? new URL(`${LANG.path}${path}`, site.endsWith('/') ? site : `${site}/`).href : new URL(path, location.href.split('#')[0].replace(/[^/]*$/, '')).href;
}
async function share(r) {
  const link = shareUrl(r);
  const text = t('rt.rec.shareText', '{name} ({grade}) sold for {price}: one of the most expensive Pokémon cards ever', { name: r.card, grade: r.grade, price: fmtUSD(r.priceUsd) });
  try {
    if (navigator.share) { await navigator.share({ title: `${r.card} — PokyVault`, text, url: link }); track('share', { method: 'native', record_id: r.id }); return; }
    await navigator.clipboard.writeText(`${text} ${link}`);
    toast(t('rt.linkCopied', 'Link copied'));
    track('share', { method: 'clipboard', record_id: r.id });
  } catch (err) {
    if (err?.name !== 'AbortError') toast(t('rt.shareFail', 'Could not share: copy the address bar instead'));
  }
}

function renderDetails(r) {
  const rank = state.records.indexOf(r) + 1;
  const live = r.tcgdexId ? state.live[r.tcgdexId] : null;
  const media = $('#rd-media');
  fill(media,
    el('div', { class: 'holo rec-holo' }, r.image ? el('img', { src: r.image, alt: `${r.card} — ${r.set}`, width: 600, height: 825, 'data-optional-art': true }) : placeholder(r, 'd-art'),
      el('span', { class: 'glare', 'aria-hidden': 'true' })),
    r.standIn
      ? el('p', { class: 'media-note', text: t('rt.rec.standIn', 'Shown: the {shown} printing with the same artwork. The card that sold is the {sold} version.', { shown: live?.set || t('rt.rec.english', 'English'), sold: r.set }) })
      : !r.image ? el('p', { class: 'media-note' }, t('rt.rec.noScanNote', 'There is no openly licensed scan of this card, so we don\'t show one. '),
        el('a', { href: r.sources[0].url, target: '_blank', rel: 'noopener noreferrer', 'data-outbound': 'source', text: t('rt.rec.seePhoto', 'See the photo at {source} ↗', { source: r.sources[0].label }) }))
        : el('p', { class: 'media-note', text: t('rt.rec.designNote', 'Image shows the card design, not the exact copy that sold.') }));

  const salesList = salesOfCard(r);
  const body = $('#rd-body');
  fill(body,
    el('p', { class: 'd-rank', text: t('rt.rec.rankAll', '#{rank} of {total} biggest recorded sales', { rank, total: state.records.length }) }),
    el('h2', { id: 'rd-title', text: r.card }),
    el('p', { class: 'd-sub', text: [r.set, r.year, tr(LANGUAGE_KEYS, r.language)].filter(Boolean).join(' · ') }),
    el('div', { class: 'd-price' },
      el('strong', { text: fmtUSD(r.priceUsd) }),
      el('span', { class: `grade-badge g-${r.grader.toLowerCase()}`, text: r.grade })),
    r.note ? el('p', { class: 'rec-note', text: r.note }) : null,
    el('h3', { text: t('rt.rec.h.sale', 'The sale') }),
    factList([
      [t('rt.rec.sold', 'Sold'), fmtDate(r.date)], [t('rt.rec.venue', 'Venue'), tr(VENUE_KEYS, r.venue)],
      [t('rt.rec.seller', 'Seller'), r.seller], [t('rt.rec.buyer', 'Buyer'), r.buyer],
      [t('rt.rec.grade', 'Grade'), r.grade], [t('rt.rec.grader', 'Grading company'), GRADERS.includes(r.grader) ? r.grader : '']
    ]),
    el('h3', { text: t('rt.h.facts', 'Card facts') }),
    factList([
      [t('rt.f.set', 'Set'), live && !r.standIn ? live.set : r.set], [t('rt.rec.year', 'Year'), r.year],
      [t('rt.rec.language', 'Language'), tr(LANGUAGE_KEYS, r.language)],
      [t('rt.f.number', 'Number'), live && !r.standIn && live.number ? `${live.number}${live.setTotal ? `/${live.setTotal}` : ''}` : ''],
      [t('rt.f.rarity', 'Rarity'), live && !r.standIn ? live.rarity : ''], [t('rt.artist', 'Artist'), live?.artist || '']
    ]),
    rawComparison(r) ? el('h3', { text: t('rt.rec.h.raw', 'Graded vs ungraded') }) : null,
    rawComparison(r),
    salesList ? el('h3', { text: t('rt.rec.allSales', 'All recorded sales of this card') }) : null,
    salesList,
    el('h3', { text: t('rt.rec.h.sources', 'Sources') }),
    el('ul', { class: 'source-list' }, ...r.sources.map((s) => el('li', {}, el('a', { href: s.url, target: '_blank', rel: 'noopener noreferrer', 'data-outbound': 'source', text: `${s.label} ↗` })))),
    el('div', { class: 'd-actions' },
      el('button', { type: 'button', class: 'btn btn-ghost', 'data-action': 'share', text: t('rt.share', 'Share') })),
    el('p', { class: 'small muted', text: t('rt.rec.disclaimer', 'Prices as reported by the sources, including buyer\'s premium where stated. Not financial advice.') }));
  $('[data-action="share"]', body).addEventListener('click', () => share(r));

  const pos = state.view.indexOf(r);
  $('#rd-pos').textContent = pos >= 0 ? `${pos + 1} / ${state.view.length}` : '';
  $('#rd-prev').disabled = pos <= 0;
  $('#rd-next').disabled = pos < 0 || pos >= state.view.length - 1;
}

function openDetails(id) {
  const r = state.byId.get(id);
  if (!r) return;
  if (!state.view.includes(r)) { state.cat = 'all'; $$('#rec-cats [data-cat]').forEach((c) => c.setAttribute('aria-checked', String(c.dataset.cat === 'all'))); render(); }
  state.current = id;
  renderDetails(r);
  const dlg = $('#rec-details');
  dlg.classList.remove('is-closing');
  if (!dlg.open) dlg.showModal();
  dlg.scrollTop = 0;
  $('.d-shell', dlg).scrollTop = 0;
  history.replaceState(null, '', `#sale=${encodeURIComponent(id)}`);
  track('record_details', { record_id: id });
}
function stepDetails(delta) {
  const pos = state.view.findIndex((r) => r.id === state.current);
  const next = state.view[pos + delta];
  if (next) openDetails(next.id);
}
function openFromHash() {
  const m = /^#sale=([a-z0-9-]{3,80})$/.exec(location.hash);
  if (m && state.byId.has(m[1])) { openDetails(m[1]); return true; }
  return false;
}

/* ---------------------------------------------------------------- boot */
async function start() {
  try {
    const [res, live] = await Promise.all([
      fetch(url('data/auctions.json'), { cache: 'no-cache' }),
      fetch(url('data/records-live.json'), { cache: 'no-cache' }).then((x) => (x.ok ? x.json() : {})).catch(() => ({}))
    ]);
    const data = await res.json();
    state.records = (data.records || []).map(sanitize).filter(Boolean).sort((a, b) => b.priceUsd - a.priceUsd);
    if (!state.records.length) throw new Error('empty');
    for (const [id, c] of Object.entries(live?.cards || {})) if (ID_RE.test(id)) { const s = sanitizeLive(c); if (s) state.live[id] = s; }
    state.byId = new Map(state.records.map((r) => [r.id, r]));
    state.records.forEach((r, i) => state.tiles.set(r.id, slab(r, i + 1)));
    $('#rec-updated').textContent = t('rt.rec.reviewed', 'Records last reviewed {date}. Know a verified sale we\'re missing? Tell us via the About page.', { date: fmtDate(data.updated) });
  } catch {
    $('#rec-error').hidden = false;
    return;
  }
  renderStats();
  render();
  // staggered "zap" reveal, then lazy reveal for the rest
  const tiles = [...state.tiles.values()];
  if (reduceMotion || !('IntersectionObserver' in window)) tiles.forEach((tile) => tile.classList.add('is-revealed'));
  else {
    let i = 0;
    const io = new IntersectionObserver((entries) => entries.filter((e) => e.isIntersecting).forEach((e) => {
      io.unobserve(e.target);
      setTimeout(() => { e.target.classList.add('is-revealed', 'is-zapped'); setTimeout(() => e.target.classList.remove('is-zapped'), 550); }, (i++ % 6) * 90);
    }), { rootMargin: '0px 0px -30px 0px' });
    tiles.forEach((tile) => io.observe(tile));
  }
  openFromHash();
}

// ---------- wiring ----------
initPage();
$$('.mascot-body').forEach((n) => { if (!n.firstChild) n.append(mascotSvg()); });
const grid = $('#records');
grid.addEventListener('click', (e) => {
  const li = e.target.closest('.tile');
  if (!li) return;
  if (e.target.closest('[data-action="details"]')) { openDetails(li.dataset.id); return; }
  if (e.target.closest('a')) return;
  flip(li);
});
grid.addEventListener('keydown', (e) => {
  const li = e.target.closest('.tile');
  if (!li) return;
  if ((e.key === 'Enter' || e.key === ' ') && e.target.classList.contains('front')) { e.preventDefault(); flip(li, true); }
  if (e.key === 'Escape' && li.classList.contains('is-flipped')) flip(li, false);
});
document.addEventListener('error', (e) => {
  // image missing -> designed placeholder
  const img = e.target;
  if (img?.dataset?.optionalArt == null) return;
  const r = state.byId.get(img.closest('[data-id]')?.dataset.id) || state.byId.get(state.current);
  if (r) img.replaceWith(placeholder(r, img.closest('.slab-window') ? 'slab-art' : 'd-art'));
}, true);
document.addEventListener('click', (e) => {
  const a = e.target.closest('a[data-outbound]');
  if (a) track('outbound_click', { destination: a.dataset.outbound, host: new URL(a.href).hostname });
});
$('#rec-cats').addEventListener('click', (e) => {
  const chip = e.target.closest('[data-cat]');
  if (!chip) return;
  $$('#rec-cats [data-cat]').forEach((c) => c.setAttribute('aria-checked', String(c === chip)));
  state.cat = chip.dataset.cat;
  render();
  track('filter_change', { page: 'records', category: state.cat });
});
$('#rec-sort').addEventListener('change', (e) => { state.sort = e.target.value; render(); });

const dlg = $('#rec-details');
dlg.addEventListener('click', (e) => {
  if (e.target === dlg || e.target.closest('[data-close]')) { closeDialog(dlg); return; }
  const bar = e.target.closest('[data-sale]');
  if (bar && bar.dataset.sale !== state.current) openDetails(bar.dataset.sale);
});
dlg.addEventListener('close', () => {
  history.replaceState(null, '', location.pathname + location.search);
  const li = state.tiles.get(state.current);
  (li?.classList.contains('is-flipped') ? $('.back [data-action="details"]', li) : li && $('.front', li))?.focus({ preventScroll: false });
});
dlg.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowLeft') stepDetails(RTL ? 1 : -1);
  if (e.key === 'ArrowRight') stepDetails(RTL ? -1 : 1);
});
$('#rd-prev').addEventListener('click', () => stepDetails(-1));
$('#rd-next').addEventListener('click', () => stepDetails(1));
addEventListener('hashchange', openFromHash);
bindTilt(grid, '.slab-front');
bindTilt(dlg, '.holo');
start();
