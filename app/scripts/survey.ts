// Dev aid: parse every raw AD and print the rule summary.  npx tsx scripts/survey.ts ../data/raw [filter]
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { normalizeAd } from '../src/core/normalize';
import { parseApplicability } from '../src/core/applicability';
const dir = process.argv[2];
const filt = process.argv[3];
for (const f of readdirSync(dir).sort()) {
  if (filt && !f.includes(filt)) continue;
  const ad = normalizeAd(readFileSync(join(dir, f), 'utf8'));
  const r = parseApplicability(ad);
  console.log(`== ${f} ${ad.adNumber} [${ad.productType}] ${ad.tcHolder} eff=${ad.effectiveDate} warn=${ad.warnings.join('|')}`);
  for (const g of r.groups) console.log(`  G${g.label ?? ''} models=${g.models.join(' | ')} serials=${JSON.stringify(g.serials)} conds=${g.conditions.map((c) => c.kind + (c.exclusion ? '!' : '') + ':' + (c.partNumbers ?? c.identifiers ?? [c.dateFrom, c.dateTo]).join(',')).join(' ; ')}`);
  if (r.conditions.length) console.log(`  GLOBAL conds=${r.conditions.map((c) => c.kind + (c.exclusion ? '!' : '') + ':' + (c.partNumbers ?? c.identifiers ?? []).join(',')).join(' ; ')}`);
  if (r.references.length) console.log(`  refs=${r.references.map((x) => x.kind + ':' + x.id + '@' + x.date).join(' ; ')}`);
  if (r.unparsed.length) console.log(`  UNPARSED=${r.unparsed.map((u) => JSON.stringify(u.text.slice(0, 120))).join(' ; ')}`);
}
