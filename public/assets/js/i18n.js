/*
 * Languages + runtime translations. Shared by the browser and scripts/build.mjs (no DOM needed at import).
 *
 * How it works
 *  - English pages in public/ are the source. scripts/build.mjs writes a translated copy of each one
 *    to public/<path>/ (ja/, es/, zh/, he/, pt/, de/, fr/) from public/assets/i18n/<code>.json, and inlines the
 *    runtime strings ("rt.*" keys) as <script type="application/json" id="i18n">.
 *  - In code, every UI string goes through t("rt.<name>", "English text", { vars }). English needs no
 *    dictionary: the fallback IS the English text. `node scripts/i18n.mjs --check` lists missing keys.
 */
export const LANGS = [
  { code: 'en', path: '', label: 'English', short: 'EN', locale: 'en-US', dir: 'ltr',
    offer: 'This page is also available in English', go: 'Switch to English' },
  { code: 'ja', path: 'ja/', label: '日本語', short: 'JA', locale: 'ja-JP', dir: 'ltr',
    offer: 'このサイトは日本語でもご覧いただけます', go: '日本語で見る' },
  { code: 'es', path: 'es/', label: 'Español', short: 'ES', locale: 'es', dir: 'ltr',
    offer: 'Este sitio también está disponible en español', go: 'Ver en español' },
  { code: 'zh-Hant', path: 'zh/', label: '繁體中文', short: '中文', locale: 'zh-TW', dir: 'ltr',
    offer: '本網站也提供繁體中文版', go: '切換為中文' },
  { code: 'he', path: 'he/', label: 'עברית', short: 'HE', locale: 'he-IL', dir: 'rtl',
    offer: 'האתר זמין גם בעברית', go: 'מעבר לעברית' },
  { code: 'pt-BR', path: 'pt/', label: 'Português (Brasil)', short: 'PT', locale: 'pt-BR', dir: 'ltr',
    offer: 'Este site também está disponível em português', go: 'Ver em português' },
  { code: 'de', path: 'de/', label: 'Deutsch', short: 'DE', locale: 'de-DE', dir: 'ltr',
    offer: 'Diese Seite gibt es auch auf Deutsch', go: 'Auf Deutsch ansehen' },
  { code: 'fr', path: 'fr/', label: 'Français', short: 'FR', locale: 'fr-FR', dir: 'ltr',
    offer: 'Ce site est aussi disponible en français', go: 'Voir en français' }
];
export const DEFAULT_LANG = LANGS[0];
export const langByCode = (code) => LANGS.find((l) => l.code.toLowerCase() === String(code || '').toLowerCase());

const doc = typeof document === 'undefined' ? null : document;
export const LANG = langByCode(doc?.documentElement.lang) || DEFAULT_LANG;

let dict = {};
try {
  const node = doc?.getElementById('i18n');
  if (node) dict = JSON.parse(node.textContent) || {};
} catch { dict = {}; }

/** t('rt.viewDetails', 'View details') or t('rt.ofN', '{n} of {total}', { n: 1, total: 9 }) */
export function t(key, fallback, vars) {
  const s = typeof dict[key] === 'string' ? dict[key] : fallback;
  return vars ? s.replace(/\{(\w+)\}/g, (m, k) => (vars[k] ?? m)) : s;
}
