// Scores the AI cross-check on held-out 4 (labels never used for tuning compliance extraction).
// Input: raw JSON lines (one per AD) exported from the in-Forge evaluation job.  npx tsx scripts/score-llm.ts <lines.jsonl>
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { analyseAd } from '../src/core';
import { reconcile, type LlmExtraction } from '../src/core/llmVerify';

const ROOT = join(__dirname, '..', '..', 'data');
const lines = readFileSync(process.argv[2], 'utf8').split('\n').filter((l) => l.trim().startsWith('{'));
const llmByDoc = new Map<string, LlmExtraction | null>();
for (const l of lines) { try { const j = JSON.parse(l); llmByDoc.set(j.frDoc, j.extraction); } catch { /* skip */ } }

type T = { amount: number; unit: string; basis: string };
const key = (ts: T[]) => ts.map((t) => `${t.amount}|${t.unit}`).sort().join(',');
const out = { requirements: 0, parserCorrect: 0, parserWrongShown: 0, parserMissing: 0, confirmedCorrect: 0, falseAlarm: 0, caught: 0, wrongConfirmed: 0, llmVerifiedCorrect: 0, rejectedQuotes: 0, adsWithLlm: 0 };
const details: string[] = [];
for (const f of readdirSync(join(ROOT, 'golden', 'holdout4')).filter((x) => x.endsWith('.json'))) {
  const l = JSON.parse(readFileSync(join(ROOT, 'golden', 'holdout4', f), 'utf8'));
  if (l.compliance.byReference || !llmByDoc.has(l.frDoc)) continue;
  out.adsWithLlm++;
  const a = analyseAd(readFileSync(join(ROOT, 'raw', `${l.frDoc}.txt`), 'utf8'));
  const rec = reconcile(a.ad, a.plan.requirements, llmByDoc.get(l.frDoc) ?? undefined);
  out.rejectedQuotes += rec.reduce((n, r) => n + r.rejected.length, 0);
  for (const lr of l.compliance.requirements as { paragraph: string; initial: T[]; repeat: T[] }[]) {
    const want = key((lr.initial ?? []).filter((t) => t.basis !== 'IMMEDIATE'));
    if (!want) continue;
    out.requirements++;
    const pr = a.plan.requirements.find((r) => key(r.initial) === want);
    const prSame = pr ?? a.plan.requirements.find((r) => r.paragraph === lr.paragraph || lr.paragraph.startsWith(r.paragraph));
    const rc = prSame ? rec.find((r) => r.paragraph === prSame.paragraph) : undefined;
    const llmOk = rec.some((r) => key((r.llm?.initial ?? []).filter((t) => t.basis !== 'IMMEDIATE')) === want);
    if (llmOk) out.llmVerifiedCorrect++;
    if (pr) {
      out.parserCorrect++;
      if (rc?.status === 'AGREE') out.confirmedCorrect++; else out.falseAlarm++;
    } else if (prSame && prSame.initial.length) {
      out.parserWrongShown++;
      if (rc?.status === 'AGREE') { out.wrongConfirmed++; details.push(`WRONG+AGREED ${l.frDoc} ${lr.paragraph}`); } else { out.caught++; details.push(`caught ${l.frDoc} ${lr.paragraph} (${rc?.status ?? 'no AI reading'})`); }
    } else {
      out.parserMissing++;
    }
  }
}
console.log(JSON.stringify(out, null, 1));
console.log(details.join('\n'));
