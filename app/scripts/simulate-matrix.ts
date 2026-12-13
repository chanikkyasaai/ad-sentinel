// Offline matrix simulation: bundled corpus x sample fleet.  npx tsx scripts/simulate-matrix.ts [today]
import ads from '../src/seed/ads.json';
import { analyseStored, cellFor, evaluate, type StoredAd } from '../src/core';
import { sampleFleet } from '../src/backend/sampleFleet';
const today = process.argv[2] ?? '2026-12-13';
const fleet = sampleFleet(today);
const analysed = (ads as StoredAd[]).map(analyseStored);
const counts: Record<string, Record<string, number>> = {};
for (const a of analysed) for (const asset of fleet) {
  const v = evaluate(a.rule, asset);
  if (v.verdict === 'NOT_APPLICABLE') continue;
  const c = cellFor(a, asset, today, undefined, 30, v);
  const k = asset.tail + (asset.kind === 'engine' ? ' eng ' + asset.model : '');
  (counts[k] ??= {})[c.status] = (counts[k][c.status] ?? 0) + 1;
  console.log(`${k.padEnd(26)} ${a.ad.adNumber} ${v.verdict.padEnd(14)} ${c.status.padEnd(9)} ${c.dueDate ?? ''} | ${c.reason.slice(0, 90)}`);
}
console.log(counts);
