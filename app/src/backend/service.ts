import {
  addCalendar, analyseStored, carryRecord, cellFor, decisionKey, evaluate, tailStatus, workloadSummary, type Workload, type ApplicabilityResult, type CellStatus, type MatrixCell, type StoredAd,
} from '../core';
import seedAds from '../seed/ads.json';
import { autoMap, autoMapHistory, historyRows, parseCsv, rowsToAssets, type FleetField } from '../core/csv';
import {
  countAds, deleteSampleAssets, upsertAdsBatch, recentEvents, getAd, getSettings, listAds, listAssets, listRecords, logEvent, saveSettings, summaryToAnalysed, upsertAd, upsertAsset,
  upsertRecord, type AdSummary, type Settings, type StoredAsset, type StoredRecord,
} from './db';
import { sampleFleet } from './sampleFleet';
import { createObject, deleteObject, detectAssets, ensureSchema, readObjects, type AssetsSchemaInfo } from './assets';
import { recordPageBody, upsertRecordPage, deleteRecordPages } from './confluence';
import { deleteIssues } from './jira';
import { enqueue } from './jobs';

export const today = () => new Date().toISOString().slice(0, 10);

// ------------------------------------------------------------------ corpus

/** Load the bundled seed corpus (idempotent). Used on install and as API-down fallback. */
export async function loadSeedCorpus(): Promise<number> {
  const n = await upsertAdsBatch(seedAds as StoredAd[], 'seed');
  await saveSettings({ corpusLoaded: true });
  return n;
}

/** Bump when the engine changes so stored rule/plan JSON is re-analysed on the next install/upgrade job. */
export const ENGINE_VERSION = 7;

export async function ensureCorpus(): Promise<void> {
  const s = await getSettings();
  if (!s.corpusLoaded || (await countAds()) === 0 || (s.engineVersion ?? 0) < ENGINE_VERSION) {
    await loadSeedCorpus();
    await reanalyseImported();
    await saveSettings({ engineVersion: ENGINE_VERSION });
  }
}

/** Re-run the engine over ADs imported from the API (their text is stored). */
async function reanalyseImported(): Promise<void> {
  const seedNums = new Set((seedAds as StoredAd[]).map((x) => x.adNumber));
  for (const a of await listAds()) {
    if (seedNums.has(a.adNumber)) continue;
    const full = await getAd(a.adNumber);
    if (full) await upsertAd({ adNumber: full.adNumber, frDocumentNumber: full.frDoc, title: full.title, publicationDate: full.publicationDate, effectiveDate: full.effectiveDate, sourceUrl: full.sourceUrl, text: full.text }, full.source === 'api' ? 'api' : 'manual');
  }
}

// ------------------------------------------------------------------ matrix

export interface MatrixAd { adNumber: string; title: string; subject?: string; holder?: string; effectiveDate?: string; publicationDate?: string; source: string; affected: number; review: number; references: string[]; sourceUrl?: string }
export interface MatrixAsset { id: string; kind: StoredAsset['kind']; tail?: string; parentId?: string; make: string; model: string; serialNumber: string; status: CellStatus; counts: Record<string, number>; assetsObjectId?: string }
export interface MatrixCellOut extends Omit<MatrixCell, 'projection'> { tail?: string; issueKey?: string; governing?: string }
export interface Matrix { generatedAt: string; today: string; ads: MatrixAd[]; assets: MatrixAsset[]; cells: MatrixCellOut[]; totals: Record<string, number>; adCount: number; fleetSource: Settings['fleetSource']; dueSoonDays: number; pairs: number; autoDecided: number; workload: Workload; evalMs: number }

interface Ctx { ads: AdSummary[]; assets: StoredAsset[]; records: StoredRecord[]; settings: Settings }

async function load(): Promise<Ctx> {
  const [ads, assets, records, settings] = await Promise.all([listAds(), listAssets(), listRecords(), getSettings()]);
  return { ads, assets, records, settings };
}

export function computeCells(ctx: Ctx, onlyAd?: string): { cell: MatrixCell; ad: AdSummary; asset: StoredAsset; verdict: ApplicabilityResult; record?: StoredRecord }[] {
  const t = today();
  const due = ctx.settings.dueSoonDays ?? 30;
  const out: { cell: MatrixCell; ad: AdSummary; asset: StoredAsset; verdict: ApplicabilityResult; record?: StoredRecord }[] = [];
  for (const ad of ctx.ads) {
    if (onlyAd && ad.adNumber !== onlyAd) continue;
    const analysed = summaryToAnalysed(ad);
    for (const asset of ctx.assets) {
      const v = evaluate(ad.rule, asset);
      const record = carryRecord(analysed, ctx.records, asset.id) as StoredRecord | undefined;
      if (v.verdict === 'NOT_APPLICABLE' && !record) continue;
      const cell = cellFor(analysed, asset, t, record, due, v);
      // Constrained AI cross-check: if it DISAGREES with the parser on the requirement that drives the due date,
      // the due point is not trusted -> "Needs due point" with both readings (never a silently wrong date).
      const gov = cell.projection?.requirement;
      const rc = gov ? ad.llm?.reconciled.find((r) => r.paragraph === gov) : undefined;
      if ((rc?.status === 'DISAGREE' || rc?.status === 'PARSER_ONLY') && cell.dueDate && !record?.manualDue && cell.status !== 'COMPLIED' && cell.status !== 'NOT_APPLICABLE') {
        cell.notes.push(`AI cross-check disagrees on ${gov}: parser read ${[...(rc.parser?.initial ?? []), ...(rc.parser?.repeat ?? []).map((x) => 'repeat ' + x)].join(', ') || 'nothing'}; AI quoted ${[...(rc.llm?.initial ?? []).map((x) => `${x.amount} ${x.unit} ("${x.quote}")`), ...(rc.llm?.repeat ?? []).map((x) => `repeat ${x.amount} ${x.unit} ("${x.quote}")`)].join(', ') || 'nothing'}. Confirm the due point.`);
        cell.reason = `${cell.reason} — parser and AI cross-check disagree; confirm the due point`;
        cell.status = 'REVIEW';
        cell.reviewKind = 'DUE_POINT';
      } else if (rc?.status === 'AGREE') {
        cell.notes.push(`AI cross-check agrees on ${gov} (quoted from the AD text).`);
      }
      out.push({ cell, ad, asset, verdict: v, record });
    }
  }
  return out;
}

export async function buildMatrix(): Promise<Matrix> {
  const ctx = await load();
  const t0 = Date.now();
  const rows = computeCells(ctx);
  const evalMs = Date.now() - t0;
  const cells: MatrixCellOut[] = rows.filter((r) => r.cell.status !== 'NOT_APPLICABLE' || r.record).map((r) => {
    const { projection, ...rest } = r.cell;
    return { ...rest, tail: r.asset.tail, issueKey: r.record?.issueKey, governing: projection?.governingTerm?.text };
  });
  const byAd = new Map<string, MatrixCellOut[]>();
  for (const c of cells) (byAd.get(c.adNumber) ?? byAd.set(c.adNumber, []).get(c.adNumber)!).push(c);
  const ads: MatrixAd[] = ctx.ads
    .filter((a) => byAd.has(a.adNumber))
    .map((a) => ({
      adNumber: a.adNumber, title: a.title.replace(/^Airworthiness Directives;\s*/, ''), subject: a.rule.subject, holder: a.rule.tcHolder.split('(')[0].trim(), effectiveDate: a.effectiveDate, publicationDate: a.publicationDate, source: a.source, sourceUrl: a.sourceUrl,
      affected: byAd.get(a.adNumber)!.filter((c) => c.status !== 'NOT_APPLICABLE').length,
      review: byAd.get(a.adNumber)!.filter((c) => c.status === 'REVIEW').length,
      references: a.rule.references.map((r) => r.id),
    }));
  const assets: MatrixAsset[] = ctx.assets.map((a) => {
    const mine = cells.filter((c) => c.assetId === a.id || (a.kind === 'aircraft' && ctx.assets.some((x) => x.parentId === a.id && x.id === c.assetId)));
    const counts: Record<string, number> = {};
    for (const c of mine) counts[c.status] = (counts[c.status] ?? 0) + 1;
    return { id: a.id, kind: a.kind, tail: a.tail, parentId: a.parentId, make: a.make, model: a.model, serialNumber: a.serialNumber, status: mine.length ? tailStatus(mine as MatrixCell[]) : 'AIRWORTHY', counts, assetsObjectId: a.assetsObjectId };
  });
  const totals: Record<string, number> = {};
  for (const c of cells) totals[c.status] = (totals[c.status] ?? 0) + 1;
  // Fleet x AD checks the engine decided without a human (Applies / Not applicable), vs those needing a decision.
  const pairs = ctx.ads.length * ctx.assets.length;
  const human = rows.filter((r) => r.verdict.verdict === 'NEEDS_REVIEW' || r.verdict.trace.some((t) => t.check === 'operator decision')).length;
  return { generatedAt: new Date().toISOString(), today: today(), ads, assets, cells, totals, adCount: ctx.ads.length, fleetSource: ctx.settings.fleetSource, dueSoonDays: ctx.settings.dueSoonDays ?? 30, pairs, autoDecided: pairs - human, workload: workloadSummary(rows.map((r) => r.cell), today()), evalMs };
}

/** Full drill-down for one (AD, asset) cell: AD text, spans, trace, due maths, record. */
export async function cellDetail(adNumber: string, assetId: string) {
  const ad = await getAd(adNumber);
  if (!ad) throw new Error(`AD ${adNumber} not found`);
  const ctx = await load();
  const asset = ctx.assets.find((a) => a.id === assetId);
  if (!asset) throw new Error('Asset not found');
  const analysed = summaryToAnalysed(ad, ad.text);
  const verdict = evaluate(ad.rule, asset);
  const record = carryRecord(analysed, ctx.records, asset.id) as StoredRecord | undefined;
  const cell = cellFor(analysed, asset, today(), record, ctx.settings.dueSoonDays ?? 30, verdict);
  const c = ad.rule.span;
  return {
    ad: { adNumber: ad.adNumber, title: ad.title, effectiveDate: ad.effectiveDate, publicationDate: ad.publicationDate, sourceUrl: ad.sourceUrl, tcHolder: ad.rule.tcHolder, productType: ad.rule.productType, frDoc: ad.frDoc },
    applicability: { start: c.start, text: ad.text.slice(c.start, c.end) },
    spans: verdict.spans.filter((s) => s.start >= c.start && s.end <= c.end).map((s) => ({ start: s.start - c.start, end: s.end - c.start })),
    references: ad.rule.references.map((r) => ({ kind: r.kind, id: r.id, date: r.date })),
    unparsed: ad.rule.unparsed.map((u) => u.text),
    notes: ad.rule.notes,
    requirements: ad.plan.requirements.map((r) => ({ paragraph: r.paragraph, heading: r.heading, action: r.action, initial: r.initial.map((t) => t.text), initialCombinator: r.initialCombinator, repeat: r.repeat.map((t) => t.text), byReference: r.byReference?.id, complex: !!r.complex, beforeFurtherFlight: r.beforeFurtherFlight })),
    supersedes: ad.plan.supersedure.supersedes,
    verdict,
    cell,
    record,
    asset,
  };
}

// ------------------------------------------------------------------ operator decisions

export async function recordDecision(adNumber: string, assetId: string, key: string, decision: 'in' | 'out' | null, actor: string, reason = ''): Promise<void> {
  const assets = await listAssets();
  const a = assets.find((x) => x.id === assetId);
  if (!a) throw new Error('Asset not found');
  const conf = { ...(a.effectivityConfirmations ?? {}) };
  if (decision) conf[key] = decision; else delete conf[key];
  await upsertAsset({ ...a, effectivityConfirmations: conf });
  await logEvent('decision', adNumber, `${a.tail} ${a.kind} ${a.serialNumber}: ${key} -> ${decision ?? 'cleared'}${reason ? ` — ${reason}` : ''}`, actor);
  // A "does not apply" decision stays visible as a Not-applicable record with its reason (never just disappears).
  if (decision === 'out') {
    const prev = (await listRecords()).find((r) => r.adNumber === adNumber && r.assetId === assetId);
    if (!prev || prev.state !== 'COMPLIED') await upsertRecord({ ...(prev ?? {}), adNumber, assetId, state: 'NOT_APPLICABLE', method: `Determined not applicable: ${reason} (${key})`, signedByAccountId: actor, updatedBy: actor });
  }
}

// ------------------------------------------------------------------ sample fleet

export interface SeedResult { assets: number; records: number; fleetSource: 'assets' | 'app'; assetsNote?: string }

export async function loadSampleFleet(actor: string): Promise<SeedResult> {
  await ensureCorpus();
  const t = today();
  const fleet = sampleFleet(t);
  // Assets first (if available); SQL always mirrors for the matrix.
  let fleetSource: 'assets' | 'app' = 'app';
  let assetsNote: string | undefined;
  const status = await detectAssets();
  if (status.available && status.workspaceId) {
    await saveSettings({ assetsWorkspaceId: status.workspaceId });
    try {
      const info = await ensureSchema(status.workspaceId);
      await saveSettings({ assetsSchemaId: info.schemaId, assetsTypeIds: info.typeIds, assetsAttrIds: info.attrIds });
      for (const a of fleet) a.assetsObjectId = await createObject(status.workspaceId, info, a);
      fleetSource = 'assets';
    } catch (e) {
      // Objects created before the failure stay linked (assetsObjectId) so "Remove sample data" deletes them too.
      assetsNote = `Atlassian Assets could not be fully provisioned (for example missing Assets permissions), so the fleet is kept in AD Sentinel's own storage. Everything else works the same. Technical detail is in the Activity tab.`;
      await logEvent('assets-error', null, `Assets provisioning failed: ${(e as Error).message.slice(0, 400)}`, actor);
    }
  } else {
    assetsNote = `Assets is not available on this site (${status.reason}); the fleet is stored in AD Sentinel's own storage (Forge SQL).`;
  }
  for (const a of fleet) await upsertAsset(a);
  const records = await seedSampleRecords(fleet, t);
  await saveSettings({ seeded: true, fleetSource, seedNote: assetsNote });
  await logEvent('seed', null, `Sample fleet loaded: ${fleet.length} assets (${fleetSource === 'assets' ? 'Assets schema ADSF' : 'app storage'}), ${records} sample records`, actor);
  return { assets: fleet.length, records, fleetSource, assetsNote };
}

/**
 * Sample compliance history so the matrix looks like a real operator's:
 * older applicable ADs are marked complied, a few decisions are recorded, one
 * AD is left overdue and one recurring inspection is due soon.
 */
async function seedSampleRecords(fleet: StoredAsset[], t: string): Promise<number> {
  const ads = await listAds();
  const ctx: Ctx = { ads, assets: fleet, records: [], settings: await getSettings() };
  let n = 0;
  const sample = { signedBy: 'Sample A&P/IA (demo data)', certificateNo: 'DEMO-0000' };
  // 1. Decisions: GA aircraft are not transport/commuter category (radio altimeter AD 2026-13-02).
  for (const a of fleet.filter((x) => x.kind === 'aircraft' && ['PA-28-181', 'SR22T', '182R', 'PA-46-600TP', 'EMB-505', 'B300', 'PC-12/47E'].includes(x.model))) {
    if (ads.some((d) => d.adNumber === '2026-13-02')) {
      await upsertRecord({ adNumber: '2026-13-02', assetId: a.id, state: 'NOT_APPLICABLE', method: 'Not a transport or commuter category airplane; no radio altimeter installed (sample decision)', ...sample, updatedBy: 'sample' });
      n++;
    }
  }
  // 1b. Transport/commuter category aircraft do have radio altimeters (AD 2026-13-02 applies).
  for (const a of fleet.filter((x) => x.kind === 'aircraft' && ['A320-214', '737-8H4', 'ATR72-212A', '408'].includes(x.model))) {
    a.effectivityConfirmations = { ...(a.effectivityConfirmations ?? {}), [decisionKey('2026-13-02')]: 'in' };
    await upsertAsset(a);
  }
  // 2. Cirrus upper power lever (AD 2024-24-11): confirmed applicable, inspected 95 h ago -> 110 h repeat due soon.
  const sr = fleet.find((x) => x.model === 'SR22T');
  if (sr && ads.some((d) => d.adNumber === '2024-24-11')) {
    sr.effectivityConfirmations = { ...(sr.effectivityConfirmations ?? {}), [decisionKey('2024-24-11')]: 'in' };
    await upsertAsset(sr);
    const hrs = sr.utilisation!.hoursTotal - 95;
    await upsertRecord({ adNumber: '2024-24-11', assetId: sr.id, state: 'COMPLIED', method: 'Visual inspection of upper power lever per Cirrus SB2X-76-05, no cracks (sample)', lastDone: { date: addCalendar(t, -68, 'days'), hours: hrs }, ...sample, updatedBy: 'sample' });
    n++;
  }
  // 3. A320 by-reference: effectivity confirmed, due point entered from the EASA AD.
  const a320 = fleet.find((x) => x.model === 'A320-214');
  if (a320) {
    const byRef = ads.filter((d) => d.rule.references.some((r) => r.kind === 'EASA_AD') && evaluate(d.rule, a320).verdict === 'NEEDS_REVIEW').slice(0, 2);
    for (const [i, d] of byRef.entries()) {
      const ref = d.rule.references.find((r) => r.kind === 'EASA_AD')!;
      a320.effectivityConfirmations = { ...(a320.effectivityConfirmations ?? {}), [ref.id]: 'in' };
      await upsertRecord({ adNumber: d.adNumber, assetId: a320.id, state: 'OPEN', manualDue: { date: addCalendar(t, i === 0 ? 21 : 140, 'days'), note: `${ref.id} compliance time (sample entry)` }, updatedBy: 'sample' });
      n++;
    }
    await upsertAsset(a320);
  }
  // 4. Older applicable ADs: complied, except one deliberately overdue (N408SA).
  const refreshed = { ...ctx, records: [] as StoredRecord[] };
  for (const r of computeCells(refreshed)) {
    if (r.verdict.verdict !== 'APPLIES' || !r.ad.effectiveDate) continue;
    if (r.asset.tail === 'N408SA' && r.ad.adNumber === '2026-14-10') continue; // left overdue for the demo
    const age = (Date.parse(t) - Date.parse(r.ad.effectiveDate)) / 86_400_000;
    if (age < 45) continue;
    if (r.asset.model === 'SR22T' && r.ad.adNumber === '2024-24-11') continue;
    const doneDate = addCalendar(r.ad.effectiveDate, 14, 'days');
    const days = (Date.parse(t) - Date.parse(doneDate)) / 86_400_000;
    const hours = r.asset.utilisation ? Math.round((r.asset.utilisation.hoursTotal - days * r.asset.utilisation.hoursPerDay) * 10) / 10 : undefined;
    const cycles = r.asset.utilisation ? Math.round(r.asset.utilisation.cyclesTotal - days * r.asset.utilisation.cyclesPerDay) : undefined;
    await upsertRecord({ adNumber: r.ad.adNumber, assetId: r.asset.id, state: 'COMPLIED', method: 'Complied with AD requirements (sample history)', lastDone: { date: doneDate, hours, cycles }, ...sample, updatedBy: 'sample' });
    n++;
  }
  return n;
}

export async function cleanupSampleFleet(actor: string): Promise<{ assets: number; assetsObjects: number; issues: number; issuesFailed: number; pages: number }> {
  const s = await getSettings();
  const assets = await listAssets();
  // Only sample data: the sample aircraft, their records' work items and their record pages. User/CSV data is never touched.
  const sample = assets.filter((a) => a.sample);
  const sampleIds = new Set(sample.map((a) => a.id));
  const sampleTails = [...new Set(sample.filter((a) => a.kind === 'aircraft').map((a) => a.tail ?? ''))].filter((t) => t && !assets.some((x) => !x.sample && x.tail === t));
  const keys = (await listRecords()).filter((r) => sampleIds.has(r.assetId)).flatMap((r) => [r.issueKey, ...(r.issueHistory ?? [])]).filter((k): k is string => !!k);
  const issueRes = keys.length ? await deleteIssues(keys).catch(() => ({ deleted: 0, failed: keys.length })) : { deleted: 0, failed: 0 };
  const pages = s.spaceId ? await deleteRecordPages(s.spaceId, sampleTails).catch(() => 0) : 0;
  let objects = 0;
  if (s.assetsWorkspaceId) {
    for (const a of assets.filter((x) => x.sample && x.assetsObjectId)) {
      try { await deleteObject(s.assetsWorkspaceId, a.assetsObjectId!); objects++; } catch { /* keep going; reported in count */ }
    }
  }
  // User items attached to a sample aircraft are kept, detached (not orphaned silently).
  for (const u of assets.filter((x) => !x.sample && x.parentId && sampleIds.has(x.parentId))) {
    await upsertAsset({ ...u, parentId: undefined });
    await logEvent('asset', null, `Kept ${u.kind} ${u.model} S/N ${u.serialNumber}: its sample aircraft ${u.tail} was removed; re-attach it under Fleet`, actor);
  }
  const n = await deleteSampleAssets();
  await saveSettings({ seeded: false, sampleRemoved: true });
  await saveSettings({ seedNote: undefined });
  await logEvent('cleanup', null, `Sample data removed: ${n} assets, ${objects} Assets objects, ${issueRes.deleted} work items${issueRes.failed ? ` (${issueRes.failed} could not be deleted: the app needs the Delete work items permission in the project)` : ''}, ${pages} record pages`, actor);
  return { assets: n, assetsObjects: objects, issues: issueRes.deleted, issuesFailed: issueRes.failed, pages };
}

// ------------------------------------------------------------------ AD import

export async function importStored(s: StoredAd, source: 'api' | 'manual', actor: string | null): Promise<{ adNumber: string; affected: { tail?: string; assetId: string; verdict: string; reason: string }[] }> {
  await upsertAd(s, source);
  const ctx = await load();
  const rows = computeCells(ctx, s.adNumber);
  const affected = rows.filter((r) => r.verdict.verdict !== 'NOT_APPLICABLE').map((r) => ({ tail: r.asset.tail, assetId: r.asset.id, verdict: r.verdict.verdict, reason: r.verdict.reason }));
  await enqueue('llm-check', { adNumber: s.adNumber }).catch(() => undefined);
  await logEvent(source === 'api' ? 'import' : 'import-manual', s.adNumber, `Imported AD ${s.adNumber}: ${affected.length} fleet item(s) affected or needing review`, actor);
  return { adNumber: s.adNumber, affected };
}

export function analyseForPreview(s: StoredAd) {
  return analyseStored(s);
}

// ------------------------------------------------------------------ Confluence records

export async function publishRecords(siteUrl: string | undefined, tails?: string[]): Promise<{ pages: number; urls: string[] }> {
  const s = await getSettings();
  if (!s.spaceId) throw new Error('No Confluence space configured. Open Setup and create or choose the ADS space.');
  const ctx = await load();
  const rows = computeCells(ctx);
  const aircraft = ctx.assets.filter((a) => a.kind === 'aircraft' && (!tails || tails.includes(a.tail ?? '')));
  const urls: string[] = [];
  for (const ac of aircraft) {
    const mine = rows.filter((r) => r.asset.tail === ac.tail && r.cell.status !== 'NOT_APPLICABLE' || (r.asset.tail === ac.tail && r.record?.state === 'NOT_APPLICABLE'));
    mine.sort((a, b) => a.ad.adNumber.localeCompare(b.ad.adNumber));
    const made = await backfilledMakes();
    const coverage = `${ctx.ads.length} FAA ADs: the bundled corpus (Federal Register, published 2022–2026) plus ADs imported or backfilled${made.length ? ` (backfilled manufacturers: ${made.join(', ')})` : ''}`;
    const body = recordPageBody(ac.tail ?? ac.id, ac, mine.map((r) => ({ ad: r.ad, asset: r.asset, cell: r.cell, record: r.record, issueUrl: r.record?.issueKey && siteUrl ? `${siteUrl}/browse/${r.record.issueKey}` : undefined })), new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC', coverage);
    const p = await upsertRecordPage(s.spaceId, `AD status record — ${ac.tail}`, body);
    if (p.url) urls.push(p.url);
  }
  return { pages: aircraft.length, urls };
}



// ------------------------------------------------------------------ your own fleet

const TAIL = /^[A-Z0-9][A-Z0-9-]{1,9}$/;

function parseParts(s: string): StoredAsset['installedParts'] {
  return s.split(/[,;\n]/).map((x) => x.trim()).filter(Boolean).map((x) => {
    const m = x.match(/^(\S+)(?:\s+S\/N\s+(\S+))?(?:\s+mfg\s+(\d{4}-\d{2}-\d{2}))?/i);
    return { partNumber: m?.[1] ?? x, serialNumber: m?.[2], manufactureDate: m?.[3] };
  });
}

/** Add or update an aircraft/engine entered in the UI (also written to Assets when the ADSF schema exists). */
export async function saveUserAsset(p: Record<string, unknown>, actor: string): Promise<StoredAsset> {
  const s = (k: string, max = 120) => (typeof p[k] === 'string' ? (p[k] as string).trim().slice(0, max) : '');
  const n = (k: string) => (p[k] === '' || p[k] === undefined || Number.isNaN(Number(p[k])) ? undefined : Number(p[k]));
  const kind = p.kind === 'engine' ? 'engine' : 'aircraft';
  const tail = s('tail', 10).toUpperCase();
  if (!TAIL.test(tail)) throw new Error('Enter the registration (tail), e.g. N123AB.');
  const make = s('make');
  const model = s('model', 80);
  const serialNumber = s('serialNumber', 60);
  if (!make || !model || !serialNumber) throw new Error('Make, model (TCDS designation) and serial number are required.');
  const assets = await listAssets();
  const parent = kind === 'engine' ? assets.find((a) => a.kind === 'aircraft' && a.tail === tail) : undefined;
  if (kind === 'engine' && !parent) throw new Error(`Add aircraft ${tail} first.`);
  const id = (`USR-${tail}-${kind === 'engine' ? 'E-' + serialNumber : 'AC'}`).replace(/[^A-Za-z0-9-]/g, '').slice(0, 64);
  const prev = assets.find((a) => a.id === id);
  const hours = n('hoursTotal');
  const asset: StoredAsset = {
    ...(prev ?? {}),
    id, kind, tail, parentId: parent?.id, make, model, serialNumber,
    partNumber: s('partNumber', 60) || undefined,
    manufactureDate: /^\d{4}-\d{2}-\d{2}$/.test(s('manufactureDate', 10)) ? s('manufactureDate', 10) : undefined,
    modifications: s('modifications', 1000).split(/[,;]/).map((x) => x.trim()).filter(Boolean),
    installedParts: parseParts(s('installedParts', 2000)),
    effectivityConfirmations: prev?.effectivityConfirmations ?? {},
    utilisation: hours !== undefined ? { hoursTotal: hours, cyclesTotal: n('cyclesTotal') ?? 0, asOf: today(), hoursPerDay: n('hoursPerDay') ?? 0, cyclesPerDay: n('cyclesPerDay') ?? 0 } : (kind === 'engine' ? parent?.utilisation : prev?.utilisation),
    sample: false,
  };
  const st = await getSettings();
  if (st.assetsWorkspaceId && st.assetsSchemaId && st.assetsTypeIds && st.assetsAttrIds && !prev?.assetsObjectId) {
    try {
      asset.assetsObjectId = await createObject(st.assetsWorkspaceId, { schemaId: st.assetsSchemaId, typeIds: st.assetsTypeIds as AssetsSchemaInfo['typeIds'], attrIds: st.assetsAttrIds as AssetsSchemaInfo['attrIds'] }, asset);
    } catch { /* stays in app storage; Assets sync can link it later */ }
  }
  await upsertAsset(asset);
  await logEvent('asset', null, `${prev ? 'Updated' : 'Added'} ${kind} ${tail} ${model} S/N ${serialNumber}`, actor);
  return asset;
}

/**
 * Pull fleet changes made directly in Assets (ADSF schema) into AD Sentinel:
 * utilisation, modifications, installed parts, and new objects created in Assets.
 */
export async function syncFromAssets(actor: string): Promise<{ updated: number; added: number }> {
  const st = await getSettings();
  if (!st.assetsWorkspaceId || !st.assetsSchemaId || !st.assetsTypeIds || !st.assetsAttrIds) throw new Error('No AD Sentinel Assets schema on this site yet (load the sample fleet on a site with Assets).');
  const info: AssetsSchemaInfo = { schemaId: st.assetsSchemaId, typeIds: st.assetsTypeIds as AssetsSchemaInfo['typeIds'], attrIds: st.assetsAttrIds as AssetsSchemaInfo['attrIds'] };
  const objects = await readObjects(st.assetsWorkspaceId, info);
  const assets = await listAssets();
  let updated = 0, added = 0;
  const num = (v?: string) => (v === undefined || v === '' || Number.isNaN(Number(v)) ? undefined : Number(v));
  for (const o of objects.filter((x) => x.type === 'Aircraft').concat(objects.filter((x) => x.type === 'Engine'))) {
    const a = o.attrs;
    const existing = assets.find((x) => x.assetsObjectId === o.id || (a['AD Sentinel ID'] && x.id === a['AD Sentinel ID']));
    const kind = o.type === 'Aircraft' ? 'aircraft' : 'engine';
    const tail = (kind === 'aircraft' ? a.Registration : a['Installed on'])?.toUpperCase();
    if (!tail || !a.Model || !a['Serial number']) continue;
    const parent = kind === 'engine' ? assets.find((x) => x.kind === 'aircraft' && x.tail === tail) : undefined;
    const hours = num(a['Hours TSN']);
    const next: StoredAsset = {
      ...(existing ?? { id: a['AD Sentinel ID'] || `AST-${o.id}`, modifications: [], installedParts: [], effectivityConfirmations: {}, sample: false }),
      kind, tail, parentId: parent?.id ?? existing?.parentId, make: a.Make ?? existing?.make ?? '', model: a.Model, serialNumber: a['Serial number'],
      partNumber: a['Part number'] || existing?.partNumber, manufactureDate: a['Manufacture date'] || existing?.manufactureDate, assetsObjectId: o.id,
    } as StoredAsset;
    if (a.Modifications !== undefined) next.modifications = a.Modifications.split(/[,;]/).map((x) => x.trim()).filter(Boolean);
    if (a['Installed parts'] !== undefined) next.installedParts = parseParts(a['Installed parts']);
    if (hours !== undefined) next.utilisation = { hoursTotal: hours, cyclesTotal: num(a['Cycles CSN']) ?? 0, asOf: today(), hoursPerDay: num(a['Hours per day']) ?? existing?.utilisation?.hoursPerDay ?? 0, cyclesPerDay: num(a['Cycles per day']) ?? existing?.utilisation?.cyclesPerDay ?? 0 };
    else if (kind === 'engine' && parent?.utilisation) next.utilisation = parent.utilisation;
    await upsertAsset(next);
    if (existing) updated++; else { added++; assets.push(next); }
  }
  await logEvent('assets-sync', null, `Synced from Assets: ${updated} updated, ${added} added`, actor);
  return { updated, added };
}

// ------------------------------------------------------------------ CSV fleet import

export interface CsvPreview {
  headers: string[];
  mapping: Record<number, FleetField | ''>;
  rows: { line: number; label: string; errors: string[]; warnings: string[]; applies: number; review: number }[];
  valid: number;
  invalid: number;
  impact: { applies: number; review: number; ads: number; ms: number };
}

const MAX_ROWS = 300;

function csvAssets(text: string, mapping?: Record<number, FleetField | ''>) {
  const rows = parseCsv(text);
  if (rows.length < 2) throw new Error('Paste a header row and at least one data row.');
  if (rows.length - 1 > MAX_ROWS) throw new Error(`At most ${MAX_ROWS} rows per import.`);
  const map = mapping && Object.keys(mapping).length ? mapping : autoMap(rows[0]);
  return { headers: rows[0], map, results: rowsToAssets(rows, map, today()) };
}

function csvId(a: { kind: string; tail?: string; serialNumber: string }) {
  return (`CSV-${a.tail ?? ""}-${a.kind === 'aircraft' ? 'AC' : `${a.kind[0].toUpperCase()}-${a.serialNumber}`}`).replace(/[^A-Za-z0-9-]/g, '').slice(0, 64);
}

/** Map columns, validate rows and show what the fleet would look like against every AD — before saving anything. */
export async function previewCsv(text: string, mapping?: Record<number, FleetField | ''>): Promise<CsvPreview> {
  const t0 = Date.now();
  const { headers, map, results } = csvAssets(text, mapping);
  const ads = await listAds();
  const fleetNow = await listAssets();
  const sampleTails = new Set(fleetNow.filter((x) => x.sample && x.kind === 'aircraft').map((x) => x.tail ?? ''));
  const knownTails = new Set([...fleetNow.filter((x) => x.kind === 'aircraft').map((x) => x.tail ?? ''), ...results.filter((r) => r.asset?.kind === 'aircraft').map((r) => r.asset!.tail ?? '')]);
  let applies = 0, review = 0;
  const rows = results.map((r) => {
    let a = 0, rv = 0;
    if (r.asset) {
      const asset = { ...r.asset, id: 'preview' } as StoredAsset;
      for (const ad of ads) {
        const v = evaluate(ad.rule, asset).verdict;
        if (v === 'APPLIES') a++; else if (v === 'NEEDS_REVIEW') rv++;
      }
    }
    applies += a; review += rv;
    const errors = [...r.errors];
    if (r.asset?.kind === 'aircraft' && sampleTails.has(r.asset.tail ?? '')) errors.push(`registration ${r.asset.tail} is used by the sample fleet (remove sample data first)`);
    if (r.asset && r.asset.kind !== 'aircraft' && !knownTails.has(r.asset.parentTail ?? r.asset.tail ?? '')) errors.push(`installed on ${r.asset.parentTail ?? r.asset.tail}: no such aircraft in the file or fleet`);
    return { line: r.line, label: r.asset ? `${r.asset.tail} ${r.asset.kind} ${r.asset.model} S/N ${r.asset.serialNumber}` : `row ${r.line}`, errors, warnings: r.warnings, applies: a, review: rv };
  });
  const valid = rows.filter((r) => !r.errors.length).length;
  return { headers, mapping: map, rows, valid, invalid: rows.length - valid, impact: { applies, review, ads: ads.length, ms: Date.now() - t0 } };
}

export async function importCsv(text: string, mapping: Record<number, FleetField | ''> | undefined, actor: string): Promise<{ imported: number; skipped: number }> {
  const { results } = csvAssets(text, mapping);
  const existing = await listAssets();
  const byTail = new Map(existing.filter((a) => a.kind === 'aircraft').map((a) => [a.tail, a]));
  let imported = 0;
  let skipped = 0;
  const st = await getSettings();
  const info = st.assetsWorkspaceId && st.assetsSchemaId && st.assetsTypeIds && st.assetsAttrIds ? { schemaId: st.assetsSchemaId, typeIds: st.assetsTypeIds as AssetsSchemaInfo['typeIds'], attrIds: st.assetsAttrIds as AssetsSchemaInfo['attrIds'] } : undefined;
  // Aircraft first so engines can link to their parent.
  const ordered = [...results.filter((r) => r.asset?.kind === 'aircraft'), ...results.filter((r) => r.asset && r.asset.kind !== 'aircraft')];
  for (const r of ordered) {
    const a = r.asset!;
    const id = csvId(a);
    const parent = a.kind === 'aircraft' ? undefined : byTail.get(a.parentTail ?? a.tail);
    if (a.kind !== 'aircraft' && !parent) { skipped++; continue; } // engine for an unknown aircraft
    if (a.kind === 'aircraft' && existing.some((x) => x.sample && x.tail === a.tail)) { skipped++; continue; } // clashes with a sample tail
    const prev = existing.find((x) => x.id === id);
    const asset: StoredAsset = {
      id, kind: a.kind, tail: a.tail, parentId: parent?.id, make: a.make, model: a.model, serialNumber: a.serialNumber, partNumber: a.partNumber,
      manufactureDate: a.manufactureDate, modifications: a.modifications, installedParts: a.installedParts,
      effectivityConfirmations: prev?.effectivityConfirmations ?? {}, utilisation: a.utilisation ?? parent?.utilisation, sample: false, assetsObjectId: prev?.assetsObjectId,
    };
    if (info && !asset.assetsObjectId && (asset.kind === 'aircraft' || asset.kind === 'engine')) {
      try { asset.assetsObjectId = await createObject(st.assetsWorkspaceId!, info, asset); } catch { /* stays in app storage */ }
    }
    await upsertAsset(asset);
    if (asset.kind === 'aircraft') byTail.set(asset.tail, asset);
    imported++;
  }
  skipped += results.filter((r) => !r.asset).length;
  await logEvent('csv-import', null, `CSV import: ${imported} fleet items, ${skipped} rows skipped`, actor);
  return { imported, skipped };
}

// ------------------------------------------------------------------ compliance history import

export interface HistoryPreview { rows: { line: number; label: string; errors: string[]; outcome: string }[]; valid: number; invalid: number }

async function historyPlan(text: string) {
  const rows = parseCsv(text);
  if (rows.length < 2) throw new Error('Paste a header row and at least one data row.');
  if (rows.length - 1 > MAX_ROWS) throw new Error(`At most ${MAX_ROWS} rows per import.`);
  const parsed = historyRows(rows, autoMapHistory(rows[0]));
  const [assets, ads] = await Promise.all([listAssets(), listAds()]);
  return parsed.map((r) => {
    const errors = [...r.errors];
    const asset = r.serialNumber ? assets.find((a) => a.tail === r.tail && a.serialNumber === r.serialNumber) : assets.find((a) => a.tail === r.tail && a.kind === 'aircraft');
    if (r.tail && !asset) errors.push(r.serialNumber ? `no item S/N ${r.serialNumber} on ${r.tail}` : `aircraft ${r.tail} is not in the fleet`);
    const ad = ads.find((x) => x.adNumber === r.adNumber);
    if (r.adNumber && !ad) errors.push(`AD ${r.adNumber} is not in the library yet (import it or run "Backfill ADs for my fleet")`);
    let outcome = '';
    if (asset && ad) {
      const v = evaluate(ad.rule, asset).verdict;
      if (r.state === 'NOT_APPLICABLE' && v === 'APPLIES') errors.push('engine determines this AD applies; a "not applicable" record is refused (resolve it in the cell instead)');
      outcome = v === 'NOT_APPLICABLE' ? 'engine: not applicable (record kept for history)' : v === 'APPLIES' ? `engine: applies → recorded ${r.state === 'COMPLIED' ? 'complied' : 'not applicable'}` : `engine: needs decision → ${r.state === 'COMPLIED' ? 'accomplishment recorded; the cell stays "Needs decision" until you confirm applicability' : 'recorded not applicable'}`;
    }
    return { r, asset, ad, errors, outcome };
  });
}

export async function previewHistory(text: string): Promise<HistoryPreview> {
  const plan = await historyPlan(text);
  const rows = plan.map((p) => ({ line: p.r.line, label: `${p.r.tail ?? ''}${p.r.serialNumber ? ' S/N ' + p.r.serialNumber : ''} · AD ${p.r.adNumber ?? ''} · ${p.r.date ?? ''}`, errors: p.errors, outcome: p.outcome }));
  const valid = rows.filter((r) => !r.errors.length).length;
  return { rows, valid, invalid: rows.length - valid };
}

export async function importHistory(text: string, actor: string): Promise<{ imported: number; skipped: number }> {
  const plan = await historyPlan(text);
  const existing = await listRecords();
  let imported = 0;
  for (const p of plan.filter((x) => !x.errors.length && x.asset && x.ad)) {
    const prev = existing.find((e) => e.adNumber === p.ad!.adNumber && e.assetId === p.asset!.id);
    // Keep the newest accomplishment.
    if (prev?.lastDone?.date && p.r.date && prev.lastDone.date > p.r.date && prev.state === 'COMPLIED') continue;
    await upsertRecord({ ...(prev ?? {}), adNumber: p.ad!.adNumber, assetId: p.asset!.id, state: p.r.state!, method: `${p.r.method} (imported history)`, lastDone: { date: p.r.date!, hours: p.r.hours, cycles: p.r.cycles }, signedBy: p.r.signedBy, certificateNo: p.r.certificateNo, openIssue: prev?.openIssue ?? false, updatedBy: actor });
    imported++;
  }
  await logEvent('history-import', null, `Compliance history import: ${imported} records, ${plan.length - imported} rows skipped`, actor);
  return { imported, skipped: plan.length - imported };
}

// ------------------------------------------------------------------ backfill ADs for the fleet's manufacturers

const MAKE_STOP = /\b(?:inc|corp|corporation|company|co|ltd|limited|llc|ulc|gmbh|s\.?a\.?s?|s\.?p\.?a\.?|kg|the|technologies)\b\.?/gi;

/** Search terms per manufacturer, e.g. "Textron Aviation Inc." -> "Textron Aviation". */
export function makeTerms(assets: StoredAsset[]): string[] {
  const terms = new Set<string>();
  for (const a of assets) {
    const t = a.make.split('(')[0].replace(MAKE_STOP, ' ').replace(/[,&]/g, ' ').replace(/\s+/g, ' ').trim().split(' ').slice(0, 2).join(' ');
    if (t.length >= 3) terms.add(t);
  }
  return [...terms];
}

export async function backfilledMakes(): Promise<string[]> {
  const ev = await recentEvents(200).catch(() => []);
  return [...new Set(ev.filter((e) => e.kind === 'backfill').map((e) => e.message.match(/^Backfill "([^"]+)"/)?.[1]).filter((x): x is string => !!x))];
}

export { getSettings, saveSettings };
