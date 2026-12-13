import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { analyseAd, evaluate, modelKey, type Asset, type Verdict } from '../src/core';

export const ROOT = join(__dirname, '..', '..', 'data');

interface LabelTerm { amount: number; unit: string; basis: string }
export interface Label {
  frDoc: string;
  adNumber: string;
  effectiveDate: string;
  productType: string;
  applicability: {
    models: string[];
    serials: { all: boolean; ranges?: { from?: string; to?: string }[]; list?: string[]; excluded?: string[] };
    partNumbers: string[];
    byReference: { kind: string; id: string }[];
    otherConditions: string[];
  };
  supersedes: string[];
  compliance: { byReference: boolean; requirements: { paragraph: string; initial: LabelTerm[]; initialCombinator: string; repeat: LabelTerm[]; repeatCombinator: string; beforeFurtherFlight: boolean }[] };
  testCases: { asset: Partial<Asset> & { model: string }; expected: Verdict; why: string }[];
  notes?: string;
}

export function loadLabels(set: 'labels' | 'holdout' | 'holdout2' | 'holdout3' | 'holdout4' = 'labels'): Label[] {
  const dir = join(ROOT, 'golden', set);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')) as Label);
}

const refKey = (id: string) => id.toUpperCase().replace(/^(?:EUROPEAN UNION AVIATION SAFETY AGENCY|EASA)\s*(?:\(EASA\)\s*)?/, 'EASA ').replace(/\s+/g, ' ').replace(/[^A-Z0-9]/g, '').replace(/^TRANSPORTCANADAAD/, 'TCCAAD').replace(/^TCCA/, 'TCCAAD').replace(/ADAD/, 'AD');
const refCore = (id: string) => (id.match(/\d{4}-\d{4}(?:R\d+)?|CF-\d{4}-\d+(?:R\d+)?|\d{4}-\d{2}-\d{2}R?\d*|[A-Z0-9]+-\d{2}[A-Z]?\d{3,4}[A-Z0-9-]*|[A-Z]{2,}[-\d]+[A-Z0-9-]*/i)?.[0] ?? refKey(id)).toUpperCase();

export interface GoldenReport {
  ads: number;
  modelsExact: number;
  modelPrecision: number;
  modelRecall: number;
  refsLabelled: number;
  refsFound: number;
  supersedesExact: number;
  complianceLabelled: number;
  complianceInitialExact: number;
  repeatLabelled: number;
  repeatExact: number;
  cases: number;
  verdictCorrect: number;
  unsafeMisses: number;
  overCautious: number;
  confusion: Record<string, number>;
  perAd: { frDoc: string; adNumber: string; modelsOk: boolean; missingModels: string[]; extraModels: string[]; refsMissing: string[]; supersedesOk: boolean; complianceOk: boolean | null; cases: { expected: Verdict; got: Verdict; why: string; reason: string }[] }[];
}

export function runGolden(set: 'labels' | 'holdout' | 'holdout2' | 'holdout3' | 'holdout4' = 'labels'): GoldenReport {
  const labels = loadLabels(set);
  const rep: GoldenReport = { ads: 0, modelsExact: 0, modelPrecision: 0, modelRecall: 0, refsLabelled: 0, refsFound: 0, supersedesExact: 0, complianceLabelled: 0, complianceInitialExact: 0, repeatLabelled: 0, repeatExact: 0, cases: 0, verdictCorrect: 0, unsafeMisses: 0, overCautious: 0, confusion: {}, perAd: [] };
  let tp = 0, fp = 0, fn = 0;
  for (const l of labels) {
    const raw = readFileSync(join(ROOT, 'raw', `${l.frDoc}.txt`), 'utf8');
    const a = analyseAd(raw);
    rep.ads++;
    const got = new Set(a.rule.groups.flatMap((g) => g.models).map(modelKey));
    const exp = new Set(l.applicability.models.map(modelKey));
    const missing = [...exp].filter((m) => !got.has(m));
    const extra = [...got].filter((m) => !exp.has(m));
    tp += [...exp].filter((m) => got.has(m)).length; fn += missing.length; fp += extra.length;
    const modelsOk = missing.length === 0 && extra.length === 0;
    if (modelsOk) rep.modelsExact++;
    const gotRefs = a.rule.references.map((r) => refCore(r.id));
    const refsMissing = l.applicability.byReference.filter((r) => !gotRefs.includes(refCore(r.id))).map((r) => r.id);
    rep.refsLabelled += l.applicability.byReference.length;
    rep.refsFound += l.applicability.byReference.length - refsMissing.length;
    const supOk = JSON.stringify([...a.plan.supersedure.supersedes].sort()) === JSON.stringify([...(l.supersedes ?? [])].sort());
    if (supOk) rep.supersedesExact++;
    // Compliance: first labelled requirement with initial terms vs any parsed requirement with the same initial term set.
    let complianceOk: boolean | null = null;
    const lr = l.compliance.byReference ? undefined : l.compliance.requirements.find((r) => r.initial?.length);
    if (lr) {
      rep.complianceLabelled++;
      const key = (ts: LabelTerm[]) => ts.map((t) => `${t.amount}|${t.unit}|${t.basis}`).sort().join(',');
      const want = key(lr.initial);
      // "before further flight" is represented as a flag; labels may encode it as an IMMEDIATE term.
      const immediateOnly = lr.initial.every((t) => t.basis === 'IMMEDIATE');
      complianceOk = a.plan.requirements.some((r) => key(r.initial) === want || (immediateOnly && r.beforeFurtherFlight && r.initial.length === 0));
      if (complianceOk) rep.complianceInitialExact++;
    }
    // Repeat intervals: every labelled requirement with repeat terms must match some parsed requirement's repeat set.
    if (!l.compliance.byReference) {
      const keyR = (ts: LabelTerm[]) => ts.map((t) => `${t.amount}|${t.unit}`).sort().join(',');
      for (const r of l.compliance.requirements.filter((x) => x.repeat?.length)) {
        rep.repeatLabelled++;
        if (a.plan.requirements.some((p) => keyR(p.repeat) === keyR(r.repeat))) rep.repeatExact++;
      }
    }
    const cases = l.testCases.map((tc) => {
      const asset: Asset = {
        id: 'golden', kind: tc.asset.kind ?? 'aircraft', make: tc.asset.make ?? '', model: tc.asset.model, serialNumber: tc.asset.serialNumber ?? '',
        partNumber: tc.asset.partNumber, manufactureDate: tc.asset.manufactureDate, modifications: tc.asset.modifications ?? [],
        installedParts: tc.asset.installedParts ?? [], effectivityConfirmations: tc.asset.effectivityConfirmations,
      };
      const r = evaluate(a.rule, asset);
      rep.cases++;
      const k = `${tc.expected}->${r.verdict}`;
      rep.confusion[k] = (rep.confusion[k] ?? 0) + 1;
      if (r.verdict === tc.expected) rep.verdictCorrect++;
      else if (r.verdict === 'NOT_APPLICABLE' || (r.verdict === 'APPLIES' && tc.expected === 'NEEDS_REVIEW')) rep.unsafeMisses++;
      else if (r.verdict === 'NEEDS_REVIEW') rep.overCautious++;
      return { expected: tc.expected, got: r.verdict, why: tc.why, reason: r.reason };
    });
    rep.perAd.push({ frDoc: l.frDoc, adNumber: l.adNumber, modelsOk, missingModels: missing, extraModels: extra, refsMissing, supersedesOk: supOk, complianceOk, cases });
  }
  rep.modelPrecision = tp / Math.max(1, tp + fp);
  rep.modelRecall = tp / Math.max(1, tp + fn);
  return rep;
}
