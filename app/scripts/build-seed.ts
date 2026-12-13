// Builds the bundled seed corpus src/seed/ads.json from data/raw + data/index.json.
// npx tsx scripts/build-seed.ts
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { normalizeAd, toStored } from '../src/core';
const DATA = join(__dirname, '..', '..', 'data');
const index: { document_number: string; title: string; publication_date: string; effective_on?: string; html_url: string; action?: string }[] = JSON.parse(readFileSync(join(DATA, 'index.json'), 'utf8'));
const byDoc = new Map(index.map((d) => [d.document_number, d]));
const out = [];
for (const f of readdirSync(join(DATA, 'raw')).sort()) {
  const doc = f.replace(/\.txt$/, '');
  const meta = byDoc.get(doc);
  if (!meta || /correct/i.test(meta.action ?? '')) continue;
  const ad = normalizeAd(readFileSync(join(DATA, 'raw', f), 'utf8'), { title: meta.title, frDocumentNumber: doc, publicationDate: meta.publication_date, effectiveDate: meta.effective_on ?? undefined, sourceUrl: meta.html_url });
  if (!ad.adNumber || ad.warnings.length) continue;
  out.push(toStored(ad));
}
out.sort((a, b) => (b.publicationDate ?? '').localeCompare(a.publicationDate ?? ''));
writeFileSync(join(__dirname, '..', 'src', 'seed', 'ads.json'), JSON.stringify(out));
console.log(out.length, 'ADs,', Math.round(JSON.stringify(out).length / 1024), 'KiB');
