#!/usr/bin/env node
/**
 * IndexNow: tell Bing (and through it DuckDuckGo, Yahoo, ChatGPT search), Yandex, Seznam and Naver
 * which pages exist, right after a deploy. Google doesn't use IndexNow: that's Search Console.
 *
 *   node scripts/indexnow.mjs https://pokyvault.xyz/            submit every URL in the live sitemap
 *   node scripts/indexnow.mjs https://pokyvault.xyz/ --dry-run  only list what would be sent
 *
 * The key is public by design: public/<32 hex>.txt holds the key and is served at the site root,
 * which proves we own the host. Zero dependencies, no account needed.
 */
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENDPOINT = 'https://api.indexnow.org/indexnow';
const MAX_URLS = 10_000; // per request (protocol limit)
const DRY = process.argv.includes('--dry-run');
const log = (...a) => console.log('[indexnow]', ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function findKey() {
  for (const f of await readdir(path.join(ROOT, 'public'))) {
    const m = /^([0-9a-f]{32})\.txt$/.exec(f);
    if (m && (await readFile(path.join(ROOT, 'public', f), 'utf8')).trim() === m[1]) return m[1];
  }
  throw new Error('no key file: add public/<32 hex chars>.txt containing the same 32 characters');
}

/** The deploy just finished: give the CDN a few tries to serve the new files. */
async function fetchText(url, check, tries = 6) {
  let last = '';
  for (let i = 1; i <= tries; i++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': 'pokyvault-indexnow/1.0' }, signal: AbortSignal.timeout(30_000) });
      const text = res.ok ? await res.text() : '';
      if (res.ok && check(text)) return text;
      last = `HTTP ${res.status}`;
    } catch (err) { last = err.message; }
    if (i < tries) await sleep(15_000);
  }
  throw new Error(`${url}: ${last || 'unexpected content'}`);
}

async function main() {
  const arg = process.argv.slice(2).find((a) => !a.startsWith('--')) || process.env.SITE_URL || '';
  const site = new URL(arg.endsWith('/') ? arg : `${arg}/`);
  if (site.protocol !== 'https:') throw new Error(`need the live https site URL, got "${arg}"`);
  const key = await findKey();
  const keyLocation = `${site.href}${key}.txt`;
  await fetchText(keyLocation, (t) => t.trim() === key);

  const xml = await fetchText(`${site.href}sitemap.xml`, (t) => t.includes('<urlset'));
  const urls = [...new Set([...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1].replace(/&amp;/g, '&')))]
    .filter((u) => { try { return new URL(u).host === site.host; } catch { return false; } });
  if (!urls.length) throw new Error('sitemap has no URLs for this host');
  log(`${urls.length} URLs from ${site.href}sitemap.xml, key verified at ${keyLocation}`);
  if (DRY) { log('dry run, first URLs:', urls.slice(0, 5).join(' ')); return; }

  for (let i = 0; i < urls.length; i += MAX_URLS) {
    const urlList = urls.slice(i, i + MAX_URLS);
    const res = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ host: site.host, key, keyLocation, urlList }),
      signal: AbortSignal.timeout(60_000)
    });
    // 200 = accepted, 202 = accepted, key check pending; 403 key not valid; 422 URLs don't match the host; 429 too many requests
    const body = (await res.text()).slice(0, 300);
    if (res.status !== 200 && res.status !== 202) throw new Error(`IndexNow HTTP ${res.status} ${body}`);
    log(`submitted ${urlList.length} URLs: HTTP ${res.status}`);
  }
}

main().catch((err) => {
  console.error('[indexnow]', err.message);
  process.exit(1);
});
