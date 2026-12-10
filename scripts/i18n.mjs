#!/usr/bin/env node
/**
 * Translation tooling (zero dependencies).
 *
 *   import { localizePage, loadDict } from './i18n.mjs'   used by build.mjs
 *   node scripts/i18n.mjs --check                          list missing / unused keys per language
 *
 * Source pages (public/index.html, records.html, scan.html) mark text with
 *   data-i18n="key"                    -> element content is replaced (may contain a few inline tags)
 *   data-i18n-attr="attr:key;attr:key" -> attribute values are replaced
 * Runtime strings live in the JS as t('rt.key', 'English') and are inlined per page as JSON.
 * Translations: public/assets/i18n/<code>.json (flat { key: text }).
 */
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LANGS } from '../public/assets/js/i18n.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = path.join(ROOT, 'public');
export const I18N_DIR = path.join(PUBLIC, 'assets', 'i18n');
export const PAGES = ['index.html', 'records.html', 'scan.html', 'japan.html'];
// Links that stay inside the language folder; everything else relative goes up to the site root.
const LOCAL_LINK = /^(\.\/|index\.html|records\.html|scan\.html|japan\.html|sets\/(?:[a-z0-9-]+\/)?)([#?].*)?$/;

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export async function loadDict(code) {
  try { return JSON.parse(await readFile(path.join(I18N_DIR, `${code}.json`), 'utf8')); } catch { return {}; }
}

/** Translations are our own files, but keep them to a tiny safe subset of HTML anyway. */
const ALLOWED_TAG = /^<(\/?(em|strong|b|small|code|bdi)|br ?\/?)>$|^<a href="(\.\/|records\.html|scan\.html|japan\.html|about\.html|privacy\.html|terms\.html|https:\/\/[^"<>\s]+)">$|^<\/a>$/;
export function safeHtml(key, value) {
  if (typeof value !== 'string') throw new Error(`i18n ${key}: not a string`);
  for (const tag of value.match(/<[^>]*>?/g) || []) {
    if (!ALLOWED_TAG.test(tag)) throw new Error(`i18n ${key}: tag not allowed: ${tag}`);
  }
  return value.replace(/&(?!(amp|lt|gt|quot|#39|nbsp|#\d+);)/g, '&amp;');
}

/** Index just past the element that opens at `start`, matching nested tags of the same name. */
function elementEnd(html, tag, contentStart) {
  const re = new RegExp(`<${tag}\\b|</${tag}\\s*>`, 'gi');
  re.lastIndex = contentStart;
  let depth = 1;
  let m;
  while ((m = re.exec(html))) {
    depth += m[0][1] === '/' ? -1 : 1;
    if (depth === 0) return { innerEnd: m.index, outerEnd: m.index + m[0].length };
  }
  throw new Error(`unclosed <${tag}>`);
}

/** Remove SEO tags the build adds with SITE_URL, so a translated copy never inherits English ones. */
function stripSeo(html) {
  return html
    .replace(/\n?<link rel="canonical"[^>]*>/g, '')
    .replace(/\n?<meta property="og:url"[^>]*>/g, '')
    .replace(/\n?<link rel="alternate" hreflang="[^"]*"[^>]*>/g, '')
    .replace(/<meta property="og:image" content="[^"]*?(og-image(?:-[a-z]+)?\.png)">/, '<meta property="og:image" content="$1">');
}

/**
 * English source page -> page for `lang` living one folder down (e.g. public/ja/records.html).
 * `missing` collects keys without a translation (the English text stays).
 */
export function localizePage(source, lang, dict, missing = new Set()) {
  let html = stripSeo(source);
  html = html.replace(/<html lang="[^"]*"( dir="[^"]*")?>/, `<html lang="${lang.code}" dir="${lang.dir}">`);

  // element content
  const open = /<([a-zA-Z][a-zA-Z0-9]*)\b[^>]*\sdata-i18n="([^"]+)"[^>]*>/g;
  let out = '';
  let last = 0;
  let m;
  while ((m = open.exec(html))) {
    const [tagText, tag, key] = m;
    const contentStart = m.index + tagText.length;
    const { innerEnd, outerEnd } = elementEnd(html, tag, contentStart);
    const inner = html.slice(contentStart, innerEnd);
    if (inner.includes('data-i18n=')) throw new Error(`nested data-i18n inside ${key}`);
    let text = inner;
    if (key in dict) text = tag.toLowerCase() === 'title' || tag.toLowerCase() === 'option' ? esc(dict[key]) : safeHtml(key, dict[key]);
    else missing.add(key);
    out += html.slice(last, contentStart) + text + html.slice(innerEnd, outerEnd);
    last = outerEnd;
    open.lastIndex = outerEnd;
  }
  html = out + html.slice(last);

  // attributes
  html = html.replace(/<[a-zA-Z][^>]*\sdata-i18n-attr="([^"]+)"[^>]*>/g, (tagText, spec) => {
    let t = tagText;
    for (const pair of spec.split(';')) {
      const [attr, key] = pair.split(':').map((x) => x.trim());
      if (!attr || !key) continue;
      if (!(key in dict)) { missing.add(key); continue; }
      const re = new RegExp(`(\\s${attr}=")[^"]*(")`);
      t = re.test(t) ? t.replace(re, (_, a, b) => `${a}${esc(dict[key])}${b}`) : t;
    }
    return t;
  });
  html = html.replace(/\sdata-i18n(-attr)?="[^"]*"/g, '');

  // paths: the page now lives one folder below the site root
  html = html.replace(/\s(href|src)="([^"]*)"/g, (all, attr, v) => {
    if (!v || /^(#|[a-z][a-z0-9+.-]*:|\/)/i.test(v) || LOCAL_LINK.test(v)) return all;
    return ` ${attr}="../${v}"`;
  });
  html = html.replace('<meta name="site-root" content="./">', '<meta name="site-root" content="../">');
  html = html.replace(/<meta property="og:image" content="(og-image(?:-[a-z]+)?\.png)">/, '<meta property="og:image" content="../$1">');

  // runtime strings for the page's scripts (not executed: CSP-safe)
  const runtime = Object.fromEntries(Object.entries(dict).filter(([k]) => k.startsWith('rt.')));
  html = html.replace('</head>', `<script type="application/json" id="i18n">${JSON.stringify(runtime).replace(/</g, '\\u003c')}</script>\n</head>`);
  return html;
}

/* ---------------------------------------------------------------- --check */
async function usedKeys() {
  const keys = new Set();
  for (const page of PAGES) {
    const html = await readFile(path.join(PUBLIC, page), 'utf8');
    for (const m of html.matchAll(/data-i18n="([^"]+)"/g)) keys.add(m[1]);
    for (const m of html.matchAll(/data-i18n-attr="([^"]+)"/g)) for (const p of m[1].split(';')) keys.add(p.split(':')[1].trim());
  }
  const jsDir = path.join(PUBLIC, 'assets', 'js');
  for (const f of await readdir(jsDir)) {
    if (!f.endsWith('.js')) continue;
    const js = await readFile(path.join(jsDir, f), 'utf8');
    for (const m of js.matchAll(/['"](rt\.[A-Za-z0-9.]+)['"]/g)) keys.add(m[1]);
  }
  const build = await readFile(path.join(ROOT, 'scripts', 'build.mjs'), 'utf8');
  // card and set-guide pages are built in Node: any quoted key there counts (prefix filters such as 'rt.consent.' end with a dot)
  for (const m of build.matchAll(/['"]((?:card|rt|common|set)\.[A-Za-z0-9.]*[A-Za-z0-9])['"]/g)) keys.add(m[1]);
  return keys;
}

async function check() {
  const keys = await usedKeys();
  let bad = 0;
  for (const lang of LANGS.slice(1)) {
    const dict = await loadDict(lang.code);
    const missing = [...keys].filter((k) => !(k in dict));
    const unused = Object.keys(dict).filter((k) => !keys.has(k));
    for (const [k, v] of Object.entries(dict)) { try { safeHtml(k, v); } catch (e) { console.log(`  ${lang.code}: ${e.message}`); bad++; } }
    console.log(`${lang.code}: ${Object.keys(dict).length} strings, ${missing.length} missing, ${unused.length} unused`);
    if (missing.length) console.log(`  missing: ${missing.join(', ')}`);
    if (unused.length) console.log(`  unused: ${unused.join(', ')}`);
    bad += missing.length;
  }
  console.log(`${keys.size} keys in use`);
  process.exitCode = bad ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url) && process.argv.includes('--check')) check();
