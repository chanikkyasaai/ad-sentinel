// Dev aid: print lettered paragraphs of an AD.  npx tsx scripts/show-para.ts ../data/raw/<doc>.txt gh
import { readFileSync } from 'node:fs';
import { normalizeAd } from '../src/core/normalize';
const [f, letters] = process.argv.slice(2);
const ad = normalizeAd(readFileSync(f, 'utf8'));
for (const p of ad.paragraphs.filter((x) => letters.includes(x.letter))) console.log(`(${p.letter}) ${p.heading}\n${p.body.slice(0, 2500)}\n`);
