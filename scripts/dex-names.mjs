#!/usr/bin/env node
/**
 * Writes data/dex-names.json: { "<national dex no.>": ["English name", "Japanese name"] }.
 * Used by build.mjs to give Japanese cards an English name ("リザードンex" → "Charizard ex").
 * Source: PokeAPI's open data (BSD-3-Clause), pokemon_species_names.csv (language 9 = English, 11 = Japanese).
 * Run again only when new Pokémon are released:  node scripts/dex-names.mjs
 */
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = 'https://raw.githubusercontent.com/PokeAPI/pokeapi/master/data/v2/csv/pokemon_species_names.csv';
const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'dex-names.json');

const res = await fetch(SRC, { signal: AbortSignal.timeout(60_000) });
if (!res.ok) throw new Error(`HTTP ${res.status}`);
const names = {};
for (const line of (await res.text()).split('\n').slice(1)) {
  const [id, lang, name] = line.split(','); // names never contain commas; the genus column may, and we ignore it
  if (!/^\d{1,4}$/.test(id) || !name) continue;
  const slot = lang === '9' ? 0 : lang === '11' ? 1 : -1;
  if (slot < 0) continue;
  (names[id] ||= ['', ''])[slot] = name.trim().slice(0, 40);
}
const complete = Object.fromEntries(Object.entries(names).filter(([, [en, ja]]) => en && ja));
if (Object.keys(complete).length < 1000) throw new Error(`only ${Object.keys(complete).length} species: source changed?`);
await writeFile(OUT, `${JSON.stringify(complete)}\n`);
console.log(`[dex-names] wrote ${Object.keys(complete).length} species to ${path.relative(process.cwd(), OUT)}`);
