// Bundles held-out 4 AD texts (public data) for the in-Forge LLM evaluation job.  npx tsx scripts/build-eval.ts
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { normalizeAd, toStored } from '../src/core';
const DATA = join(__dirname, '..', '..', 'data');
const docs = readFileSync(join(DATA, 'holdout4_selection.txt'), 'utf8').split(/\s+/).filter(Boolean);
const out = docs.map((d) => toStored(normalizeAd(readFileSync(join(DATA, 'raw', `${d}.txt`), 'utf8'), { frDocumentNumber: d }))).filter((s) => s.adNumber);
mkdirSync(join(__dirname, '..', 'src', 'eval'), { recursive: true });
writeFileSync(join(__dirname, '..', 'src', 'eval', 'holdout4.json'), JSON.stringify(out));
console.log(out.length, 'eval ADs');
