import type {
  AdDocument, ApplicabilityResult, ApplicabilityRule, AirworthinessStatus, Asset, CompliancePlan, DueProjection,
} from './types';
import { normalizeAd, fromStored, type NormalizeMeta, type StoredAd } from './normalize';
import { parseApplicability } from './applicability';
import { evaluate } from './evaluate';
import { parseCompliance, projectDue, statusFor, addCalendar, type LastDone } from './compliance';

export * from './types';
export { normalizeAd, fromStored, toStored, parseUsDate, splitParagraphs, stripFederalRegisterWrapper, reflow } from './normalize';
export { parseApplicability, expandModelList, parseSerials, modelKey } from './applicability';
export { evaluate, evaluateMachine, decisionKey, holderGate, canonicalModel, partMatches, serialMatches } from './evaluate';
export { parseCompliance, projectDue, statusFor, addCalendar, parseSupersedure } from './compliance';
export type { LastDone } from './compliance';
export type { StoredAd, NormalizeMeta } from './normalize';

export interface AnalysedAd {
  ad: AdDocument;
  rule: ApplicabilityRule;
  plan: CompliancePlan;
}

export function analyseAd(raw: string, meta: NormalizeMeta = {}): AnalysedAd {
  return analyseDocument(normalizeAd(raw, meta));
}

export function analyseDocument(ad: AdDocument): AnalysedAd {
  return { ad, rule: parseApplicability(ad), plan: parseCompliance(ad) };
}

export function analyseStored(s: StoredAd): AnalysedAd {
  return analyseDocument(fromStored(s));
}

/** A compliance record (what a Jira work item captures). */
export interface ComplianceRecord {
  adNumber: string;
  assetId: string;
  state: 'OPEN' | 'COMPLIED' | 'NOT_APPLICABLE';
  /** Method of compliance text, e.g. "Inspected per SB 123, no findings". */
  method?: string;
  lastDone?: LastDone;
  signedBy?: string;
  certificateNo?: string;
  /** AD under which the record was originally made (supersedure carry-over). */
  carriedFrom?: string;
  /** Due point entered by the planner from a referenced document (e.g. EASA AD compliance times). */
  manualDue?: { date: string; note: string };
}

export type CellStatus = AirworthinessStatus | 'NOT_APPLICABLE' | 'COMPLIED';

export interface MatrixCell {
  adNumber: string;
  assetId: string;
  verdict: ApplicabilityResult['verdict'];
  status: CellStatus;
  reason: string;
  dueDate?: string;
  dueHours?: number;
  dueCycles?: number;
  projection?: DueProjection;
  /** Why a REVIEW cell needs a human: an applicability decision, or a due point. */
  reviewKind?: 'DECISION' | 'DUE_POINT';
  notes: string[];
}

/** Single status order used by the UI, Rovo/MCP and tail roll-ups (most urgent first). */
export const STATUS_ORDER: CellStatus[] = ['OVERDUE', 'DUE_SOON', 'REVIEW', 'AIRWORTHY', 'COMPLIED', 'NOT_APPLICABLE'];

/**
 * Combine verdict, compliance plan, record and utilisation into a matrix cell.
 * Policy: anything uncertain surfaces as REVIEW, never as airworthy.
 */
export function cellFor(a: AnalysedAd, asset: Asset, today: string, record?: ComplianceRecord, dueSoonDays = 30, verdictOverride?: ApplicabilityResult): MatrixCell {
  const v = verdictOverride ?? evaluate(a.rule, asset);
  const base = { adNumber: a.ad.adNumber, assetId: asset.id, verdict: v.verdict, reason: v.reason, notes: [] as string[] };
  // A recorded "not applicable" resolves a Needs-review verdict only; it never silently overrides "Applies".
  if (record?.state === 'NOT_APPLICABLE' && v.verdict !== 'APPLIES') return { ...base, status: 'NOT_APPLICABLE', reason: `Recorded not applicable${record.signedBy ? ` by ${record.signedBy}` : ''}: ${record.method ?? ''}`.trim() };
  if (record?.state === 'NOT_APPLICABLE' && v.verdict === 'APPLIES') return { ...base, status: 'REVIEW', reviewKind: 'DECISION', reason: `Conflict: engine says Applies (${v.reason}) but a record says not applicable — resolve` };
  if (v.verdict === 'NOT_APPLICABLE') return { ...base, status: 'NOT_APPLICABLE' };
  if (v.verdict === 'NEEDS_REVIEW') return { ...base, status: 'REVIEW', reviewKind: 'DECISION' };

  if (record?.manualDue && record.state === 'OPEN') {
    const st = statusFor(record.manualDue.date, today, dueSoonDays);
    return { ...base, status: st, dueDate: record.manualDue.date, reason: `Due ${record.manualDue.date} (entered from ${record.manualDue.note})`, notes: ['Due point entered manually from the referenced document'] };
  }
  const eff = a.ad.effectiveDate;
  if (!eff) return { ...base, status: 'REVIEW', reviewKind: 'DUE_POINT', reason: 'Effective date unknown' };
  const reqs = a.plan.requirements.filter((r) => !r.terminatingAction);
  if (!reqs.length) return { ...base, status: record?.state === 'COMPLIED' ? 'COMPLIED' : 'REVIEW', reviewKind: record?.state === 'COMPLIED' ? undefined : 'DUE_POINT', reason: record?.state === 'COMPLIED' ? 'Complied' : 'Applies; no machine-readable compliance time — enter the due point' };
  if (record?.carriedFrom) base.notes.push(`Compliance carried from superseded AD ${record.carriedFrom}; verify any new requirements.`);

  // Earliest due across requirements (initial, or repeat when complied).
  let best: DueProjection | undefined;
  let anyIncomplete = false;
  let allComplied = record?.state === 'COMPLIED';
  for (const r of reqs) {
    const complied = record?.state === 'COMPLIED';
    if (complied && r.repeat.length === 0) continue; // one-time action done
    const p = projectDue(r, eff, asset, { lastDone: record?.lastDone, useRepeat: complied && r.repeat.length > 0 });
    if (p.incomplete) anyIncomplete = true;
    if (p.dueDate && (!best || !best.dueDate || p.dueDate < best.dueDate)) best = p;
    allComplied = false;
  }
  if (allComplied) return { ...base, status: 'COMPLIED', reason: `Complied${record?.lastDone ? ` on ${record.lastDone.date}` : ''}` };
  if (!best?.dueDate) return { ...base, status: 'REVIEW', reviewKind: 'DUE_POINT', reason: 'Applies; due point needs utilisation or a referenced document — enter it', projection: best };
  const status = statusFor(best.dueDate, today, dueSoonDays);
  const cell: MatrixCell = { ...base, status, dueDate: best.dueDate, dueHours: best.dueHours, dueCycles: best.dueCycles, projection: best, reason: `${best.requirement}: due ${best.dueDate}` };
  if (anyIncomplete) cell.notes.push('Some compliance terms could not be projected; earliest shown, confirm.');
  if (anyIncomplete && status === 'AIRWORTHY') { cell.status = 'REVIEW'; cell.reviewKind = 'DUE_POINT'; }
  return cell;
}

/**
 * Supersedure: when AD `next` replaces AD `prev`, an existing record for `prev`
 * is carried forward (flagged) so repetitive intervals continue from the last
 * accomplishment instead of restarting.
 */
export function carryRecord(next: AnalysedAd, records: ComplianceRecord[], assetId: string): ComplianceRecord | undefined {
  const own = records.find((r) => r.adNumber === next.ad.adNumber && r.assetId === assetId);
  if (own) return own;
  for (const prev of next.plan.supersedure.supersedes) {
    const old = records.find((r) => r.adNumber === prev && r.assetId === assetId && r.state === 'COMPLIED');
    if (old) return { ...old, adNumber: next.ad.adNumber, carriedFrom: prev };
  }
  return undefined;
}

export function tailStatus(cells: MatrixCell[]): CellStatus {
  for (const s of STATUS_ORDER) if (cells.some((c) => c.status === s)) return s;
  return 'NOT_APPLICABLE';
}

/** What a Director of Maintenance asks first: what applies, what needs me, what is due. */
export interface Workload {
  /** AD × item pairs the engine determined apply, each with a cited sentence and trace. */
  applicable: number;
  /** Distinct ADs among them. */
  applicableAds: number;
  needsDecision: number;
  needsDuePoint: number;
  overdue: number;
  due30: number;
  due90: number;
  complied: number;
}

export function workloadSummary(cells: MatrixCell[], today: string): Workload {
  const in30 = addCalendar(today, 30, 'days');
  const in90 = addCalendar(today, 90, 'days');
  const open = cells.filter((c) => c.status !== 'COMPLIED' && c.status !== 'NOT_APPLICABLE');
  const applies = cells.filter((c) => c.verdict === 'APPLIES');
  return {
    applicable: applies.length,
    applicableAds: new Set(applies.map((c) => c.adNumber)).size,
    needsDecision: cells.filter((c) => c.status === 'REVIEW' && c.reviewKind !== 'DUE_POINT').length,
    needsDuePoint: cells.filter((c) => c.status === 'REVIEW' && c.reviewKind === 'DUE_POINT').length,
    overdue: open.filter((c) => c.status === 'OVERDUE').length,
    due30: open.filter((c) => c.status !== 'OVERDUE' && c.dueDate && c.dueDate <= in30).length,
    due90: open.filter((c) => c.status !== 'OVERDUE' && c.dueDate && c.dueDate <= in90).length,
    complied: cells.filter((c) => c.status === 'COMPLIED').length,
  };
}
