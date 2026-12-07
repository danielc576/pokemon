/*
 * Shared pricing rules — used by the build script (Node) AND the card scanner (browser),
 * so a scanned card is valued exactly like the Top 100. No DOM, no dependencies.
 *
 * Ranking value per printed variant, sales evidence first:
 *  1. TCGplayer market price (recent sales)               -> 'TCGplayer market'
 *  2. no market price: min(lowest TCGplayer listing,       -> 'Est. from Cardmarket sales'
 *     Cardmarket trend converted to USD). A lone listing is an asking price, not a value.
 *  3. no sales evidence at all                             -> variant not valued
 */
export const VARIANT_LABELS = {
  '1st-edition-holofoil': '1st Edition Holofoil',
  '1st-edition': '1st Edition',
  'unlimited-holofoil': 'Unlimited Holofoil',
  unlimited: 'Unlimited',
  holofoil: 'Holofoil',
  'reverse-holofoil': 'Reverse Holofoil',
  normal: 'Normal'
};
export const variantLabel = (k) => VARIANT_LABELS[k] || k.replace(/-/g, ' ').replace(/\b\w/g, (m) => m.toUpperCase());

export const money = (x) => (typeof x === 'number' && Number.isFinite(x) && x > 0 && x < 10_000_000 ? Math.round(x * 100) / 100 : null);

// Cardmarket reports the regular printing in plain fields and the reverse holo in "*-holo" fields.
export const isReverse = (variantKey) => /reverse/i.test(variantKey);
export function cmFields(cm, reverse) {
  const k = (name) => money(cm?.[reverse ? `${name}-holo` : name]);
  return { trend: k('trend'), avg1: k('avg1'), avg7: k('avg7'), avg30: k('avg30'), low: k('low'), avgSell: k('avg') };
}

/** @returns {{best: {variant,label,value,source,productId}, variants: Object}|null} */
export function bestTcgPrice(tcg, cm, eurUsd) {
  const variants = {};
  let best = null;
  for (const [key, v] of Object.entries(tcg || {})) {
    if (key === 'unit' || key === 'updated' || !/^[A-Za-z0-9-]{1,40}$/.test(key) || !v || typeof v !== 'object') continue;
    const p = { low: money(v.lowPrice), mid: money(v.midPrice), high: money(v.highPrice), market: money(v.marketPrice) };
    if (!p.market && !p.low && !p.mid) continue;
    variants[key] = { label: variantLabel(key), ...p };
    let value = null;
    let source = 'TCGplayer market';
    if (p.market) {
      value = p.market;
      // Thinly traded cards sometimes report a market price wildly off the mid price: be conservative.
      if (p.mid && (p.market / p.mid > 5 || p.mid / p.market > 5)) value = Math.min(p.market, p.mid);
    } else {
      const trend = cmFields(cm, isReverse(key)).trend;
      if (trend) {
        value = Math.min(p.low ?? p.mid, Math.round(trend * eurUsd * 100) / 100);
        source = 'Est. from Cardmarket sales';
      }
    }
    if (!value) continue;
    const productId = Number.isInteger(v.productId) && v.productId > 0 ? v.productId : null;
    if (!best || value > best.value) best = { variant: key, label: variantLabel(key), value, source, productId };
  }
  return best ? { best, variants } : null;
}

/**
 * Japanese cards: TCGdex carries Cardmarket prices only (EUR, European sellers of Japanese cards).
 * Value = median of trend, 7-day and 30-day average, so one odd sale can't move the rank; with only
 * two of them, the lower one. Fewer than two = not enough sales evidence. Returns EUR or null.
 */
export function cardmarketValue(cm) {
  const f = cmFields(cm, false);
  const xs = [f.trend, f.avg7, f.avg30].filter(Boolean).sort((a, b) => a - b);
  if (xs.length < 2) return null;
  return xs.length === 3 ? xs[1] : xs[0];
}

/** Cardmarket numbers for the printing we valued, or nulls when the two marketplaces disagree >5x (bad product match). */
export function cardmarketFor(cm, best, eurUsd) {
  const reverse = isReverse(best.variant);
  const data = cmFields(cm, reverse);
  const cmUsd = data.trend ? data.trend * eurUsd : null;
  const mismatch = Boolean(cmUsd && best.source === 'TCGplayer market' && (best.value / cmUsd > 5 || cmUsd / best.value > 5));
  if (mismatch) for (const k of Object.keys(data)) data[k] = null;
  return { printing: reverse ? 'Reverse holo' : 'Regular', mismatch, ...data };
}
