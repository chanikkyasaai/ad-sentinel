import { describe, expect, it } from 'vitest';
import { runGolden } from './golden-lib';

// Golden set: 62 real FAA ADs, labels written blind to the parser (see data/golden/LABELING_GUIDE.md).
// These thresholds are regression floors, not targets; the honest numbers are printed by scripts/golden-report.ts.
describe('golden set', () => {
  const r = runGolden();
  it('has at least 50 labelled ADs', () => expect(r.ads).toBeGreaterThanOrEqual(50));
  it('never returns an unsafe verdict (Not applicable / Applies where the label needs Applies / Review)', () => {
    const bad = r.perAd.flatMap((a) => a.cases.filter((c) => c.got !== c.expected && (c.got === 'NOT_APPLICABLE' || (c.got === 'APPLIES' && c.expected === 'NEEDS_REVIEW'))).map((c) => `${a.adNumber}: ${c.expected}->${c.got} ${c.why}`));
    expect(bad).toEqual([]);
  });
  it('verdict accuracy floor', () => expect(r.verdictCorrect / r.cases).toBeGreaterThanOrEqual(0.84));
  it('model-set exact floor', () => expect(r.modelsExact / r.ads).toBeGreaterThanOrEqual(0.88));
  it('supersedure floor', () => expect(r.supersedesExact / r.ads).toBeGreaterThanOrEqual(0.95));
});

// Held-out set (18 ADs labelled after the parser was tuned on the dev set). The first run is kept verbatim
// in data/golden/holdout-first-run.txt (51/54, 1 unsafe); one fix followed (attached parentheticals in model names).
describe('golden held-out set', () => {
  const r = runGolden('holdout');
  it('has 18 ADs', () => expect(r.ads).toBe(18));
  it('no unsafe verdicts', () => expect(r.unsafeMisses).toBe(0));
});

// Held-out batch 2 (24 ADs, incl. 8 never-bundled GA ADs) labelled after the compliance work. First run kept verbatim in
// data/golden/holdout2-first-run.txt (67/72, 3 unsafe); two general fixes followed (title product noun, restrictive notes).
describe('golden held-out set 2', () => {
  const r = runGolden('holdout2');
  it('has 24 ADs', () => expect(r.ads).toBe(24));
  it('no unsafe verdicts', () => expect(r.unsafeMisses).toBe(0));
});

// Held-out batch 3 (12 never-surveyed 2022–2024 GA ADs, labelled after the due-date work). First run kept verbatim in
// data/golden/holdout3-first-run.txt (25/36, 4 unsafe); general fixes followed (", and Model" groups, model series, "Models Affected").
describe('golden held-out set 3', () => {
  const r = runGolden('holdout3');
  it('has 12 ADs', () => expect(r.ads).toBe(12));
  it('no unsafe verdicts', () => expect(r.unsafeMisses).toBe(0));
});

// Held-out batch 4 (74 never-seen ADs: rotorcraft, engines, propellers/governors, appliances, GA). First run kept verbatim
// in data/golden/holdout4-first-run.txt (187/222, 10 unsafe); systematic fixes followed (see README Accuracy).
describe('golden held-out set 4', () => {
  const r = runGolden('holdout4');
  it('has 74 ADs', () => expect(r.ads).toBe(74));
  it('no unsafe verdicts', () => expect(r.unsafeMisses).toBe(0));
});
