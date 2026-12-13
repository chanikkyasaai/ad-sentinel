// Dev aid: print compliance plans.  npx tsx scripts/survey-compliance.ts ../data/raw [filter]
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { normalizeAd } from '../src/core/normalize';
import { parseCompliance } from '../src/core/compliance';
const dir = process.argv[2];
const filt = process.argv[3];
for (const f of readdirSync(dir).sort()) {
  if (filt && !f.includes(filt)) continue;
  const ad = normalizeAd(readFileSync(join(dir, f), 'utf8'));
  const p = parseCompliance(ad);
  console.log(`== ${f} ${ad.adNumber} supersedes=${p.supersedure.supersedes.join(',')} term=${p.terminatingParagraphs.join(',')}`);
  for (const r of p.requirements) {
    const fmt = (ts: typeof r.initial) => ts.map((t) => `${t.amount}${t.unit[0]}@${t.basis}`).join(' ');
    console.log(`  ${r.paragraph} [${r.heading.slice(0, 30)}] init=${fmt(r.initial)}/${r.initialCombinator} rep=${fmt(r.repeat)}/${r.repeatCombinator}${r.beforeFurtherFlight ? ' BFF' : ''}${r.byReference ? ' BYREF=' + r.byReference.id : ''}`);
  }
}
