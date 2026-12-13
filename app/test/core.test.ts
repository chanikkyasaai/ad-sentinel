import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  analyseAd, addCalendar, canonicalModel, carryRecord, cellFor, evaluate, expandModelList, parseSerials, partMatches, projectDue,
  statusFor, type Asset,
} from '../src/core';

const RAW = join(__dirname, '..', '..', 'data', 'raw');
const load = (fr: string) => analyseAd(readFileSync(join(RAW, `${fr}.txt`), 'utf8'));

const aircraft = (model: string, serialNumber: string, extra: Partial<Asset> = {}): Asset => ({
  id: `${model}-${serialNumber}`, kind: 'aircraft', make: 'x', model, serialNumber, modifications: [], installedParts: [], ...extra,
});

describe('model list expansion', () => {
  it('replaces same-shape suffixes', () => {
    expect(expandModelList('737-600, -700, -700C, -800, -900, and -900ER').models).toEqual(['737-600', '737-700', '737-700C', '737-800', '737-900', '737-900ER']);
  });
  it('appends different-shape suffixes (Lycoming O-235, -A)', () => {
    expect(expandModelList('O-235, -A, -C1, O-235-K2B, -K2C').models).toEqual(['O-235', 'O-235-A', 'O-235-C1', 'O-235-K2B', 'O-235-K2C']);
  });
  it('keeps full tokens that start with the base (747SP)', () => {
    expect(expandModelList('747-400, 747SP, and 747SR').models).toEqual(['747-400', '747SP', '747SR']);
  });
  it('inherits multi-word prefixes (RB211 Trent)', () => {
    expect(expandModelList('RB211 Trent 768-60, 772-60, and 772B-60').models).toEqual(['RB211 Trent 768-60', 'RB211 Trent 772-60', 'RB211 Trent 772B-60']);
  });
  it('drops parenthetical names', () => {
    expect(expandModelList('SA227-AC (C-26A), SA227-TT (300)').models).toEqual(['SA227-AC', 'SA227-TT']);
  });
});

describe('serial parsing', () => {
  it('range plus extra serial', () => {
    const s = parseSerials('Model P2006T airplanes, serial numbers (S/N) 001 through 434 and S/N 442, certificated')!;
    expect(s.spec.ranges).toEqual([{ from: '001', to: '434', inclusive: true }]);
    expect(s.spec.list).toEqual(['442']);
  });
  it('"up to" upper bound', () => {
    const s = parseSerials('all serial numbers (S/N) up to 1999;')!;
    expect(s.spec.ranges).toEqual([{ to: '1999', inclusive: true }]);
  });
  it('exclusions', () => {
    const s = parseSerials('serial numbers 1003 through 1389, except S/N 1383 and 1388')!;
    expect(s.spec.excluded).toEqual(['1383', '1388']);
  });
});

describe('applicability verdicts on real ADs', () => {
  it('2026-21-09 (AHD): EC135 S/N up to 1999, MBB-BK 117 all S/Ns', () => {
    const a = load('2026-21855');
    expect(evaluate(a.rule, aircraft('EC135T2+', '1500')).verdict).toBe('APPLIES');
    expect(evaluate(a.rule, aircraft('EC135T2+', '2100')).verdict).toBe('NOT_APPLICABLE');
    expect(evaluate(a.rule, aircraft('MBB-BK 117 C-2', '9123')).verdict).toBe('APPLIES');
    // Note to paragraph (c): EC135P3H is Model EC135P3
    expect(evaluate(a.rule, aircraft('EC135P3H', '1200')).verdict).toBe('APPLIES');
    expect(evaluate(a.rule, aircraft('AS350B3', '1200')).verdict).toBe('NOT_APPLICABLE');
  });
  it('2026-22-11 (A350, by EASA reference): needs review with citation; operator decision resolves', () => {
    const a = load('2026-22897');
    const r = evaluate(a.rule, aircraft('A350-941', '0123'));
    expect(r.verdict).toBe('NEEDS_REVIEW');
    expect(r.reason).toContain('EASA AD 2025-0150');
    const span = a.rule.references[0].span;
    expect(a.ad.text.slice(span.start, span.end)).toContain('EASA');
    expect(evaluate(a.rule, aircraft('A350-941', '0123', { effectivityConfirmations: { 'EASA AD 2025-0150': 'out' } })).verdict).toBe('NOT_APPLICABLE');
    expect(evaluate(a.rule, aircraft('A350-941', '0123', { effectivityConfirmations: { 'EASA AD 2025-0150': 'in' } })).verdict).toBe('APPLIES');
    expect(evaluate(a.rule, aircraft('A350-1041', '0123')).verdict).toBe('NOT_APPLICABLE');
  });
  it('2026-21-05 (MD 369): installed coupling P/N with part serial range', () => {
    const a = load('2026-21664');
    const withPart = (sn: string) => aircraft('369D', '1234', { installedParts: [{ partNumber: '369H5660', serialNumber: sn }] });
    expect(evaluate(a.rule, withPart('8564-0100')).verdict).toBe('APPLIES');
    expect(evaluate(a.rule, withPart('8564-0400')).verdict).toBe('NOT_APPLICABLE');
    expect(evaluate(a.rule, aircraft('369D', '1234')).verdict).toBe('NEEDS_REVIEW'); // no parts data
    expect(evaluate(a.rule, aircraft('369D', '1234', { installedParts: [{ partNumber: '369H5000', serialNumber: '1' }] })).verdict).toBe('NOT_APPLICABLE');
  });
  it('2026-24-10 (Engine Alliance GP7200): unmodelled exclusions force review', () => {
    const a = load('2026-24950');
    const eng: Asset = { id: 'e1', kind: 'engine', make: 'EA', model: 'GP7270', serialNumber: 'X1', modifications: [], installedParts: [] };
    expect(evaluate(a.rule, eng).verdict).toBe('NEEDS_REVIEW');
    expect(evaluate(a.rule, { ...eng, kind: 'aircraft' }).verdict).toBe('NOT_APPLICABLE');
  });
  it('2026-13-13 (737 SP-77): model carve-out "except for Model 737-200"', () => {
    const a = load('2026-13206');
    const g = a.rule.groups[0];
    expect(g.excludedModels).toEqual(expect.arrayContaining(['737-200', '737-200C']));
    expect(evaluate(a.rule, aircraft('737-200', '1')).verdict).toBe('NOT_APPLICABLE');
  });
  it('Boeing customer codes map to TCDS series', () => {
    expect(canonicalModel('737-8H4').model).toBe('737-800');
    expect(canonicalModel('737-800').model).toBe('737-800');
    expect(canonicalModel('737-8').model).toBe('737-8');
  });
  it('part-number wildcards', () => {
    expect(partMatches('2057-11ABC123', '2057-11XXXXXX')).toBe(true);
    expect(partMatches('2057-12ABC123', '2057-11XXXXXX')).toBe(false);
  });
});

describe('compliance engine', () => {
  it('Cirrus SB2X-76-05 AD 2024-24-11: whichever later of 1,200 h TSN / 10 h / 15 days; repeat 110 h', () => {
    const a = load('2024-28552');
    const r = a.plan.requirements[0];
    expect(r.initialCombinator).toBe('LATER');
    expect(r.initial.map((t) => [t.amount, t.unit, t.basis])).toEqual([[1200, 'hours', 'SINCE_NEW'], [10, 'hours', 'EFFECTIVE_DATE'], [15, 'days', 'EFFECTIVE_DATE']]);
    expect(r.repeat.map((t) => [t.amount, t.unit, t.basis])).toEqual([[110, 'hours', 'LAST_DONE']]);
  });
  it('projects whichever-first from utilisation', () => {
    const a = load('2024-21112'); // 60 h TIS or 6 months after effective date, whichever first
    const r = a.plan.requirements[0];
    const eff = a.ad.effectiveDate!;
    const asset = aircraft('172S', '1', { utilisation: { hoursTotal: 1000, cyclesTotal: 900, asOf: eff, hoursPerDay: 1, cyclesPerDay: 1 } });
    const p = projectDue(r, eff, asset);
    expect(p.dueDate).toBe(addCalendar(eff, 60, 'days')); // 60 h at 1 h/day beats 6 months
    expect(p.dueHours).toBe(1060);
    const slow = { ...asset, utilisation: { ...asset.utilisation!, hoursPerDay: 0.1 } };
    expect(projectDue(r, eff, slow).dueDate).toBe(addCalendar(eff, 6, 'months'));
  });
  it('supersedure is parsed and records carry forward', () => {
    const a = load('2026-14110');
    expect(a.plan.supersedure.supersedes).toEqual(['2025-17-12']);
    const rec = carryRecord(a, [{ adNumber: '2025-17-12', assetId: 'x', state: 'COMPLIED', lastDone: { date: '2026-01-01' } }], 'x');
    expect(rec?.carriedFrom).toBe('2025-17-12');
  });
  it('status thresholds', () => {
    expect(statusFor('2026-12-01', '2026-12-13')).toBe('OVERDUE');
    expect(statusFor('2026-12-20', '2026-12-13')).toBe('DUE_SOON');
    expect(statusFor('2027-03-01', '2026-12-13')).toBe('AIRWORTHY');
    expect(statusFor(undefined, '2026-12-13')).toBe('REVIEW');
  });
  it('cell: by-reference compliance times never show as airworthy', () => {
    const a = load('2026-22897');
    const asset = aircraft('A350-941', '1', { effectivityConfirmations: { 'EASA AD 2025-0150': 'in' } });
    const c = cellFor(a, asset, '2026-12-13');
    expect(c.verdict).toBe('APPLIES');
    expect(c.status).toBe('REVIEW');
  });
});

describe('operator decisions and holder gate', () => {
  it('a decision resolves Needs review but never overrides a definite verdict', async () => {
    const { decisionKey } = await import('../src/core');
    const a = load('2026-22897');
    const asset = aircraft('A350-941', '1', { effectivityConfirmations: { [decisionKey(a.ad.adNumber)]: 'out' } });
    expect(evaluate(a.rule, asset).verdict).toBe('NOT_APPLICABLE');
    const other = aircraft('A320-214', '1', { effectivityConfirmations: { [decisionKey(a.ad.adNumber)]: 'in' } });
    expect(evaluate(a.rule, other).verdict).toBe('NOT_APPLICABLE'); // model not listed stays N/A
  });
  it('engine AD without a model list does not flag another manufacturer', () => {
    const a = load('2023-05339'); // Continental crankshaft AD, models in an unparsed list
    const lyc: Asset = { id: 'e', kind: 'engine', make: 'Lycoming Engines', model: 'O-360-A4M', serialNumber: '1', modifications: [], installedParts: [] };
    expect(evaluate(a.rule, lyc).verdict).toBe('NOT_APPLICABLE');
    expect(evaluate(a.rule, { ...lyc, make: 'Continental Aerospace Technologies, Inc.', model: 'IO-550-N' }).verdict).toBe('NEEDS_REVIEW');
  });
});

describe('records never silently override the engine', () => {
  it('a not-applicable record on an Applies cell becomes a conflict to resolve', () => {
    const a = load('2026-21855');
    const asset = aircraft('EC135T2+', '1500');
    const c = cellFor(a, asset, '2026-12-13', { adNumber: a.ad.adNumber, assetId: asset.id, state: 'NOT_APPLICABLE', method: 'x' });
    expect(c.status).toBe('REVIEW');
    expect(c.reviewKind).toBe('DECISION');
  });
  it('a not-applicable record resolves a Needs-review cell', () => {
    const a = load('2026-22897');
    const asset = aircraft('A350-941', '1');
    expect(cellFor(a, asset, '2026-12-13', { adNumber: a.ad.adNumber, assetId: asset.id, state: 'NOT_APPLICABLE', method: 'not in EASA effectivity' }).status).toBe('NOT_APPLICABLE');
  });
  it('manual due point drives status for by-reference compliance times', () => {
    const a = load('2026-22897');
    const asset = aircraft('A350-941', '1', { effectivityConfirmations: { 'EASA AD 2025-0150': 'in' } });
    const c = cellFor(a, asset, '2026-12-13', { adNumber: a.ad.adNumber, assetId: asset.id, state: 'OPEN', manualDue: { date: '2026-12-20', note: 'EASA AD 2025-0150' } });
    expect(c.status).toBe('DUE_SOON');
  });
});

describe('fleet CSV import', () => {
  it('auto-maps common export headers and builds assets with engines linked to tails', async () => {
    const { parseCsv, autoMap, rowsToAssets, EXAMPLE_CSV } = await import('../src/core/csv');
    const rows = parseCsv(EXAMPLE_CSV);
    const map = autoMap(rows[0]);
    expect(Object.values(map)).toEqual(expect.arrayContaining(['tail', 'kind', 'make', 'model', 'serialNumber', 'parentTail', 'manufactureDate', 'hoursTotal', 'cyclesTotal', 'hoursPerDay', 'cyclesPerDay', 'modifications', 'installedParts']));
    const res = rowsToAssets(rows, map, '2026-12-13');
    expect(res.every((r) => r.errors.length === 0)).toBe(true);
    expect(res[1].asset?.kind).toBe('engine');
    expect(res[1].asset?.parentTail).toBe('N123AB');
    expect(res[3].asset?.modifications).toEqual(['SB 737-55-1104']);
    expect(res[3].warnings.join(' ')).toMatch(/customer code/);
  });
  it('reports row errors instead of guessing', async () => {
    const { parseCsv, autoMap, rowsToAssets } = await import('../src/core/csv');
    const rows = parseCsv('Tail;Model;S/N;TSN\nN1;;123;abc\n');
    const res = rowsToAssets(rows, autoMap(rows[0]), '2026-12-13');
    expect(res[0].errors).toEqual(expect.arrayContaining(['missing model', 'hours is not a number']));
  });
});

describe('compliance history CSV', () => {
  it('maps common headers and validates rows', async () => {
    const { parseCsv, autoMapHistory, historyRows, EXAMPLE_HISTORY_CSV } = await import('../src/core/csv');
    const rows = parseCsv(EXAMPLE_HISTORY_CSV);
    const res = historyRows(rows, autoMapHistory(rows[0]));
    expect(res[0]).toMatchObject({ tail: 'N22SA', adNumber: '2024-24-11', date: '2026-10-06', hours: 1093, state: 'COMPLIED', errors: [] });
    const bad = historyRows(parseCsv('Tail,AD,Date\nN1,24-11,'), autoMapHistory(['Tail', 'AD', 'Date']));
    expect(bad[0].errors.length).toBeGreaterThanOrEqual(3);
  });
});

describe('workload summary', () => {
  it('counts what a DOM asks first', async () => {
    const { workloadSummary } = await import('../src/core');
    const cell = (p: object) => ({ adNumber: 'A', assetId: 'x', verdict: 'APPLIES', status: 'AIRWORTHY', reason: '', notes: [], ...p }) as never;
    const w = workloadSummary([
      cell({ status: 'OVERDUE', dueDate: '2026-12-01' }), cell({ adNumber: 'B', status: 'DUE_SOON', dueDate: '2026-12-20' }), cell({ adNumber: 'B', dueDate: '2027-02-01' }),
      cell({ verdict: 'NEEDS_REVIEW', status: 'REVIEW', reviewKind: 'DECISION' }), cell({ status: 'REVIEW', reviewKind: 'DUE_POINT' }), cell({ status: 'COMPLIED' }),
    ], '2026-12-13');
    expect(w).toMatchObject({ applicable: 5, applicableAds: 2, overdue: 1, due30: 1, due90: 2, needsDecision: 1, needsDuePoint: 1, complied: 1 });
  });
});

describe('LLM cross-check verification (deterministic)', () => {
  it('keeps only quoted, verifiable terms and reconciles with the parser', async () => {
    const { reconcile, verifyTerm } = await import('../src/core/llmVerify');
    const a = load('2024-28552'); // Cirrus: 1,200 h since new / 10 h / 15 days, whichever later; repeat 110 h
    const good = { amount: 110, unit: 'hours', basis: 'LAST_DONE', quote: 'thereafter at intervals not to exceed 110 hours time-in-service (TIS)' } as const;
    expect(verifyTerm(good, a.ad.text).verified).toBe(true);
    expect(verifyTerm({ ...good, amount: 120 }, a.ad.text).verified).toBe(false); // number not in quote
    expect(verifyTerm({ ...good, quote: 'at intervals not to exceed 110 hours (made up)' }, a.ad.text).verified).toBe(false); // not verbatim
    const llm = { requirements: [{ paragraph: '(g)(1)', quote: '', initialCombinator: 'LATER' as const, initial: [
      { amount: 1200, unit: 'hours' as const, basis: 'SINCE_NEW' as const, quote: 'accumulates 1,200 hours TIS' },
      { amount: 10, unit: 'hours' as const, basis: 'EFFECTIVE_DATE' as const, quote: 'Within 10 hours TIS on the upper power lever after the effective date of this AD' },
      { amount: 15, unit: 'days' as const, basis: 'EFFECTIVE_DATE' as const, quote: 'Within 15 days after the effective date of this AD' }], repeat: [good] }] };
    const r = reconcile(a.ad, a.plan.requirements, llm);
    expect(r.find((x) => x.paragraph === '(g)(1)')?.status).toBe('AGREE');
    const wrong = { requirements: [{ ...llm.requirements[0], repeat: [{ ...good, amount: 100, quote: 'If no crack(s) are found' }] }] };
    expect(reconcile(a.ad, a.plan.requirements, wrong).find((x) => x.paragraph === '(g)(1)')?.status).toBe('DISAGREE');
  });
});
