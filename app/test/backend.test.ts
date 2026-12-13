import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ads from '../src/seed/ads.json';
import { analyseStored, cellFor, evaluate, type StoredAd } from '../src/core';
import { parseEasaPage } from '../src/backend/ingest';
import { recordPageBody } from '../src/backend/confluence';
import { sampleFleet } from '../src/backend/sampleFleet';

describe('EASA public AD page parser', () => {
  it('extracts holder, type designations, dates and the PDF link (fixture: EASA AD 2024-0001)', () => {
    const html = readFileSync(join(__dirname, 'fixtures', 'easa-2024-0001.html'), 'utf8');
    const info = parseEasaPage('2024-0001', 'https://ad.easa.europa.eu/ad/2024-0001', html);
    expect(info.approvalHolder).toBe('AIRBUS S.A.S.');
    expect(info.typeDesignations).toContain('A310-304');
    expect(info.effectiveDate).toBe('2024-01-18');
    expect(info.pdfUrl).toMatch(/^https:\/\/ad\.easa\.europa\.eu\/blob\/EASA_AD_2024_0001\.pdf/);
  });
});

describe('bundled corpus × sample fleet', () => {
  const today = '2026-12-13';
  const fleet = sampleFleet(today);
  const analysed = (ads as StoredAd[]).map(analyseStored);
  it('bundles at least 200 real ADs and every one has an AD number and applicability', () => {
    expect(analysed.length).toBeGreaterThanOrEqual(200);
    expect(analysed.every((a) => /^\d{4}-\d{2}-\d{2}$/.test(a.ad.adNumber))).toBe(true);
  });
  it('evaluates the whole matrix quickly and produces all three verdicts', () => {
    const t0 = Date.now();
    const verdicts = new Set<string>();
    for (const a of analysed) for (const asset of fleet) {
      const v = evaluate(a.rule, asset);
      verdicts.add(v.verdict);
      if (v.verdict !== 'NOT_APPLICABLE') cellFor(a, asset, today, undefined, 30, v);
    }
    expect([...verdicts].sort()).toEqual(['APPLIES', 'NEEDS_REVIEW', 'NOT_APPLICABLE']);
    expect(Date.now() - t0).toBeLessThan(5000);
  });
  it('the newest AD in the corpus (2026-25-07, A320 family by EASA reference) asks for review on N320SA', () => {
    const a = analysed.find((x) => x.ad.adNumber === '2026-25-07')!;
    const n320 = fleet.find((x) => x.tail === 'N320SA' && x.kind === 'aircraft')!;
    const v = evaluate(a.rule, n320);
    expect(v.verdict).toBe('NEEDS_REVIEW');
    expect(a.rule.references.map((r) => r.id)).toContain('EASA AD 2026-0142');
    expect(evaluate(a.rule, fleet.find((x) => x.tail === 'N738SA' && x.kind === 'aircraft')!).verdict).toBe('NOT_APPLICABLE');
  });
  it('serial-range AD: PC-12/47E S/N 2104 is inside 2001-2476', () => {
    const a = analysed.find((x) => x.ad.adNumber === '2026-12-01')!;
    expect(evaluate(a.rule, fleet.find((x) => x.tail === 'N47SA' && x.kind === 'aircraft')!).verdict).toBe('APPLIES');
  });
});

describe('Confluence AD status record', () => {
  it('has the 91.417(a)(2)(v) columns and escapes text', () => {
    const a = analyseStored((ads as StoredAd[])[0]);
    const asset = sampleFleet('2026-12-13')[0];
    const html = recordPageBody('N481SA', asset, [{ ad: { adNumber: a.ad.adNumber, title: 'Airworthiness Directives; <Test>', effectiveDate: a.ad.effectiveDate, source: 'seed', importedAt: 0, rule: { ...a.rule, subject: undefined }, plan: a.plan }, asset, cell: { adNumber: a.ad.adNumber, assetId: asset.id, verdict: 'APPLIES', status: 'DUE_SOON', reason: 'x', dueDate: '2027-01-01', notes: [] } }], '2026-12-13 10:00 UTC');
    for (const col of ['AD / effective / subject', 'Method of compliance', 'Recurring', 'Next action due', 'approved by']) expect(html).toContain(col);
    expect(html).toContain('&lt;Test&gt;');
    expect(html).toContain('91.417(a)(2)(v)');
  });
});
