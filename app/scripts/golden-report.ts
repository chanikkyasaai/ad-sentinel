// Prints the golden-set report and writes data/golden/report.json.  npx tsx scripts/golden-report.ts [--detail]
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runGolden, ROOT } from '../test/golden-lib';
const set = process.argv.includes('--holdout4') ? 'holdout4' : process.argv.includes('--holdout3') ? 'holdout3' : process.argv.includes('--holdout2') ? 'holdout2' : process.argv.includes('--holdout') ? 'holdout' : 'labels';
const r = runGolden(set);
writeFileSync(join(ROOT, 'golden', set === 'labels' ? 'report.json' : `report-${set}.json`), JSON.stringify(r, null, 1));
const pct = (a: number, b: number) => `${a}/${b} (${((100 * a) / Math.max(1, b)).toFixed(1)}%)`;
console.log(`ADs: ${r.ads}`);
console.log(`Model set exact: ${pct(r.modelsExact, r.ads)}  precision ${(r.modelPrecision * 100).toFixed(1)}% recall ${(r.modelRecall * 100).toFixed(1)}%`);
console.log(`By-reference sources found: ${pct(r.refsFound, r.refsLabelled)}`);
console.log(`Supersedure exact: ${pct(r.supersedesExact, r.ads)}`);
console.log(`Compliance initial terms exact: ${pct(r.complianceInitialExact, r.complianceLabelled)}`);
console.log(`Repeat intervals exact: ${pct(r.repeatExact, r.repeatLabelled)}`);
console.log(`Verdicts: ${pct(r.verdictCorrect, r.cases)}  unsafe misses: ${r.unsafeMisses}  over-cautious (review): ${r.overCautious}`);
console.log('Confusion:', r.confusion);
if (process.argv.includes('--detail')) {
  for (const a of r.perAd) {
    const bad = a.cases.filter((c) => c.expected !== c.got);
    if (a.modelsOk && !a.refsMissing.length && a.supersedesOk && a.complianceOk !== false && !bad.length) continue;
    console.log(`\n# ${a.frDoc} ${a.adNumber}${a.modelsOk ? '' : ` models missing=${JSON.stringify(a.missingModels)} extra=${JSON.stringify(a.extraModels)}`}${a.refsMissing.length ? ` refsMissing=${JSON.stringify(a.refsMissing)}` : ''}${a.supersedesOk ? '' : ' SUPERSEDES'}${a.complianceOk === false ? ' COMPLIANCE' : ''}`);
    for (const c of bad) console.log(`   ${c.expected} -> ${c.got} | label: ${c.why.slice(0, 110)} | engine: ${c.reason.slice(0, 110)}`);
  }
}
