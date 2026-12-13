import type {
  ApplicabilityGroup, ApplicabilityResult, ApplicabilityRule, Asset, Condition, SerialRange, SerialSpec, Span, TraceStep, Verdict,
} from './types';
import { modelKey } from './applicability';

/**
 * Three-way applicability verdict for one asset against one AD rule.
 * Every step is recorded in the trace; spans point back into the AD text.
 */

type Tri = 'yes' | 'no' | 'unknown';

/** Boeing customer codes: 737-8H4 -> 737-800, 777-36N -> 777-300 (TCDS model). */
export function canonicalModel(model: string): { model: string; note?: string } {
  const m = model.trim().toUpperCase().match(/^(7[0-9]7)-(\d)([0-9A-Z]{2})$/);
  if (m && !/^\d0$/.test(m[3]) && !/^[A-Z]{2}$/.test(m[3])) {
    const canon = `${m[1]}-${m[2]}00`;
    return { model: canon, note: `customer designation ${model} treated as ${canon} series (TCDS model)` };
  }
  return { model: model.trim() };
}

export function modelMatches(assetModel: string, models: string[]): string | undefined {
  const key = modelKey(assetModel);
  return models.find((m) => modelKey(m) === key);
}

/** Split serial into (prefix, number, suffix) for range comparison. */
function serialParts(s: string): { prefix: string; num: number | null; raw: string } {
  const u = s.toUpperCase().trim();
  const m = u.match(/^(.*?)(\d+)([A-Z]*)$/);
  if (!m) return { prefix: u, num: null, raw: u };
  return { prefix: m[1].replace(/[-\s]+$/, ''), num: Number(m[2]), raw: u };
}

function sameSerial(a: string, b: string): boolean {
  const pa = serialParts(a);
  const pb = serialParts(b);
  if (pa.num !== null && pb.num !== null) return pa.prefix === pb.prefix && pa.num === pb.num;
  return pa.raw.replace(/[-\s]/g, '') === pb.raw.replace(/[-\s]/g, '');
}

function inRange(serial: string, r: SerialRange): Tri {
  const s = serialParts(serial);
  const lo = r.from ? serialParts(r.from) : undefined;
  const hi = r.to ? serialParts(r.to) : undefined;
  const ref = lo ?? hi;
  if (s.num === null || !ref || ref.num === null) return 'unknown';
  // Prefixes must agree when the range has one (FL-1 and subsequent vs FM-12).
  if (ref.prefix && s.prefix !== ref.prefix) {
    // tolerate model prefix like "408-0012" vs serial "0012"
    if (s.prefix !== '') return 'no';
  }
  if (lo && lo.num !== null && (r.inclusive ? s.num < lo.num : s.num <= lo.num)) return 'no';
  if (hi && hi.num !== null && s.num > hi.num) return 'no';
  return 'yes';
}

export function serialMatches(serial: string | undefined, spec: SerialSpec): { result: Tri; detail: string } {
  if (spec.excluded?.length && serial && spec.excluded.some((x) => sameSerial(x, serial))) {
    return { result: 'no', detail: `S/N ${serial} is explicitly excluded` };
  }
  if (spec.all && spec.list.length === 0 && spec.ranges.length === 0) return { result: 'yes', detail: 'all serial numbers' };
  if (!serial) return { result: 'unknown', detail: 'asset has no serial number recorded' };
  if (spec.list.some((x) => sameSerial(x, serial))) return { result: 'yes', detail: `S/N ${serial} is listed` };
  let unknown = false;
  for (const r of spec.ranges) {
    const t = inRange(serial, r);
    if (t === 'yes') return { result: 'yes', detail: `S/N ${serial} is within ${r.from ?? '…'}–${r.to ?? '…'}` };
    if (t === 'unknown') unknown = true;
  }
  if (unknown) return { result: 'unknown', detail: `cannot compare S/N ${serial} with the stated range` };
  const desc = [...spec.list, ...spec.ranges.map((r) => `${r.from ?? '…'}–${r.to ?? '…'}`)].join(', ');
  return { result: 'no', detail: `S/N ${serial} is not in ${desc}` };
}

/** Part-number match with "X" wildcards ("2057-11XXXXXX"). */
export function partMatches(pn: string, pattern: string): boolean {
  const norm = (x: string) => x.toUpperCase().replace(/\s+/g, '');
  const p = norm(pattern);
  const v = norm(pn);
  if (p.endsWith('*')) return v.startsWith(p.slice(0, -1)); // family "011-02571-0( )"
  if (/X{2,}|Y{2,}/.test(p)) {
    const re = new RegExp('^' + p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/X|Y/g, '[A-Z0-9]') + '$');
    return re.test(v);
  }
  return p === v;
}

function normId(s: string): string {
  return s.toUpperCase().replace(/^(?:STC|SB|MOD(?:IFICATION)?|SERVICE BULLETIN)\s*/, '').replace(/[\s\-–.()]/g, '');
}

function hasModification(asset: Asset, id: string): boolean {
  const k = normId(id);
  return asset.modifications.some((m) => normId(m) === k || normId(m).endsWith(k));
}

function evalCondition(asset: Asset, c: Condition): { result: Tri; detail: string } {
  const allParts = asset.installedParts;
  switch (c.kind) {
    case 'PART_INSTALLED':
    case 'PART_SERIAL':
    case 'DATE_OF_MANUFACTURE': {
      if (c.partNumbers?.length) {
        const own = asset.partNumber ? [{ partNumber: asset.partNumber, serialNumber: asset.serialNumber, manufactureDate: asset.manufactureDate }] : [];
        const hits = [...own, ...allParts].filter((p) => c.partNumbers!.some((pn) => partMatches(p.partNumber, pn)));
        if (!hits.length) {
          if (allParts.length === 0 && !asset.partNumber) return { result: 'unknown', detail: `no installed-parts data to check P/N ${c.partNumbers.join(', ')}` };
          return { result: 'no', detail: `none of P/N ${c.partNumbers.join(', ')} recorded as installed` };
        }
        const hit = hits[0];
        if (c.serials) {
          const s = serialMatches(hit.serialNumber, c.serials);
          if (s.result !== 'yes') return { result: s.result, detail: `P/N ${hit.partNumber} installed; part ${s.detail}` };
        }
        if (c.kind === 'DATE_OF_MANUFACTURE' && (c.dateFrom || c.dateTo)) {
          if (!hit.manufactureDate) return { result: c.ifUnknown === 'APPLIES' ? 'yes' : 'unknown', detail: `P/N ${hit.partNumber} installed; manufacture date unknown${c.ifUnknown === 'APPLIES' ? ' (AD: applies if it cannot be determined)' : ''}` };
          const d = hit.manufactureDate;
          if ((c.dateFrom && d < c.dateFrom) || (c.dateTo && d > c.dateTo)) return { result: 'no', detail: `P/N ${hit.partNumber} manufactured ${d}, outside ${c.dateFrom ?? '…'}–${c.dateTo ?? '…'}` };
        }
        return { result: 'yes', detail: `P/N ${hit.partNumber}${hit.serialNumber ? ` S/N ${hit.serialNumber}` : ''} installed` };
      }
      // Product manufacture / delivery / certificate date
      if (!asset.manufactureDate) return { result: 'unknown', detail: 'asset manufacture date not recorded' };
      const d = asset.manufactureDate;
      const ev = c.dateEvent ?? 'manufacture';
      if (ev === 'manufacture') {
        if ((c.dateFrom && d < c.dateFrom) || (c.dateTo && d >= c.dateTo)) return { result: 'no', detail: `manufactured ${d}, outside the AD window` };
        return { result: 'yes', detail: `manufactured ${d}, inside the AD window` };
      }
      // Delivery/certificate happen on or after manufacture: manufacture date bounds them from below only.
      if (c.dateTo && d >= c.dateTo) return { result: 'no', detail: `manufactured ${d}, so ${ev} cannot be before ${c.dateTo}` };
      return { result: 'unknown', detail: `${ev} date not recorded (manufactured ${d}); confirm against ${c.dateTo ? 'before ' + c.dateTo : 'after ' + c.dateFrom}` };
    }
    case 'MOD_EMBODIED':
    case 'STC_INSTALLED': {
      const id = c.identifiers?.[0] ?? '';
      if (hasModification(asset, id)) return { result: 'yes', detail: `${id} recorded as embodied` };
      return { result: 'unknown', detail: `${id} not recorded on the asset (absence of a record is not proof)` };
    }
    case 'MOD_NOT_EMBODIED': {
      const id = c.identifiers?.[0] ?? '';
      if (hasModification(asset, id)) return { result: 'no', detail: `${id} recorded as embodied` };
      return { result: 'unknown', detail: `${id} not recorded; confirm it is not embodied` };
    }
    case 'EQUIPPED_WITH': {
      const what = (c.identifiers?.[0] ?? '').toLowerCase();
      const words = what.split(/\W+/).filter((w) => w.length > 3);
      const hay = [...asset.modifications, ...allParts.map((p) => `${p.description ?? ''} ${p.partNumber}`)].join(' ').toLowerCase();
      if (words.length && words.every((w) => hay.includes(w))) return { result: 'yes', detail: `equipment "${c.identifiers?.[0]}" recorded` };
      return { result: 'unknown', detail: `configuration "${c.identifiers?.[0]}" not recorded` };
    }
    default:
      return { result: 'unknown', detail: 'condition requires manual review' };
  }
}

const tri2res = (t: Tri): TraceStep['result'] => (t === 'yes' ? 'pass' : t === 'no' ? 'fail' : 'unknown');

function productFits(rule: ApplicabilityRule, asset: Asset): boolean {
  const pt = rule.productType;
  if (pt === 'engine') return asset.kind === 'engine';
  if (pt === 'propeller') return asset.kind === 'propeller';
  if (pt === 'airplane' || pt === 'helicopter' || pt === 'glider' || pt === 'balloon') return asset.kind === 'aircraft';
  return true; // appliance / unknown: anything may carry the part
}

/** Key under which an operator's whole-AD applicability decision is stored on the asset. */
export const decisionKey = (adNumber: string) => `AD ${adNumber}`;

/**
 * Verdict including any recorded operator decision. A decision only resolves a
 * "Needs review" verdict; it never overrides a definite machine verdict.
 */
export function evaluate(rule: ApplicabilityRule, asset: Asset): ApplicabilityResult {
  const r = evaluateMachine(rule, asset);
  const d = asset.effectivityConfirmations?.[decisionKey(rule.adNumber)];
  if (r.verdict === 'NEEDS_REVIEW' && d) {
    r.trace.push({ check: 'operator decision', result: d === 'in' ? 'pass' : 'fail', detail: d === 'in' ? 'recorded: applies to this asset' : 'recorded: does not apply to this asset' });
    return { ...r, verdict: d === 'in' ? 'APPLIES' : 'NOT_APPLICABLE', reason: d === 'in' ? 'Operator confirmed applicable (was: ' + r.reason + ')' : 'Operator confirmed not applicable (was: ' + r.reason + ')' };
  }
  return r;
}

export function evaluateMachine(rule: ApplicabilityRule, asset: Asset): ApplicabilityResult {
  const trace: TraceStep[] = [];
  const spans: Span[] = [];
  const done = (verdict: Verdict, reason: string): ApplicabilityResult => ({ adNumber: rule.adNumber, assetId: asset.id, verdict, reason, trace, spans });

  if (!productFits(rule, asset)) {
    trace.push({ check: 'product type', result: 'fail', detail: `AD is for ${rule.productType}s; asset is ${asset.kind}` });
    return done('NOT_APPLICABLE', `AD covers ${rule.productType}s, not ${asset.kind}s`);
  }
  trace.push({ check: 'product type', result: 'pass', detail: `${rule.productType} AD, ${asset.kind} asset` });

  const canon = canonicalModel(asset.model);
  if (canon.note) trace.push({ check: 'model designation', result: 'info', detail: canon.note });

  // Appliance-style ADs defined only by installed P/N (no product groups).
  if (rule.groups.length === 0) {
    const gate = holderGate(rule, asset);
    if (gate) {
      trace.push({ check: 'design approval holder', result: 'fail', detail: gate });
      return done('NOT_APPLICABLE', gate);
    }
    if (rule.conditions.length === 0) {
      trace.push({ check: 'applicability', result: 'unknown', detail: 'applicability could not be parsed', span: rule.span });
      spans.push(rule.span);
      return done('NEEDS_REVIEW', 'Applicability paragraph not machine-readable; review the AD text');
    }
    return evalConditionsOnly(rule, asset, trace, spans, done);
  }

  let best: { verdict: Verdict; reason: string } | null = null;
  const groupOutcomes: Verdict[] = [];
  for (const g of rule.groups) {
    const out = evalGroup(rule, g, asset, canon.model, trace, spans);
    groupOutcomes.push(out.verdict);
    if (out.verdict === 'APPLIES') { best = out; break; }
    if (out.verdict === 'NEEDS_REVIEW' && !best) best = out;
  }
  if (!best) {
    const matchedModel = rule.groups.some((g) => modelMatches(canon.model, g.models));
    return done('NOT_APPLICABLE', matchedModel ? 'Model listed, but serial/configuration excludes this asset' : `Model ${asset.model} is not listed`);
  }
  if (best.verdict === 'NOT_APPLICABLE') return done('NOT_APPLICABLE', best.reason);

  // Global conditions (e.g. "(2) This AD does not apply if ...").
  const groupPns = new Set(rule.groups.flatMap((g) => g.conditions.filter((c) => !c.exclusion).flatMap((c) => c.partNumbers ?? [])).map((p) => p.toUpperCase()));
  for (const c of rule.conditions) {
    if (c.exclusion && c.partNumbers?.length && c.partNumbers.every((p) => groupPns.has(p.toUpperCase()))) {
      spans.push(c.span);
      trace.push({ check: `exclusion: ${c.kind}`, result: 'unknown', detail: `the exclusion names the same P/N (${c.partNumbers.join(', ')}); the distinguishing feature is not in the asset record`, span: c.span });
      if (best.verdict === 'APPLIES') best = { verdict: 'NEEDS_REVIEW', reason: 'Included and excluded parts share a P/N; confirm which one is installed' };
      continue;
    }
    const r = evalCondition(asset, c);
    spans.push(c.span);
    trace.push({ check: c.exclusion ? `exclusion: ${c.kind}` : `condition: ${c.kind}`, result: tri2res(r.result), detail: r.detail, span: c.span });
    if (c.exclusion && r.result === 'yes') return done('NOT_APPLICABLE', `Excluded: ${r.detail}`);
    if (!c.exclusion && r.result === 'no') return done('NOT_APPLICABLE', r.detail);
    if (r.result === 'unknown' && best.verdict === 'APPLIES') best = { verdict: 'NEEDS_REVIEW', reason: r.detail };
  }

  // Unmodelled restrictive language.
  if (best.verdict === 'APPLIES' && rule.unparsed.length) {
    for (const u of rule.unparsed) {
      spans.push(u.span);
      trace.push({ check: 'unmodelled text', result: 'unknown', detail: `"${u.text.slice(0, 140)}"`, span: u.span });
    }
    best = { verdict: 'NEEDS_REVIEW', reason: 'Model matches; part of the applicability text needs a human reading' };
  }

  // By-reference applicability.
  if (best.verdict === 'APPLIES' && rule.references.length) {
    // A reference inside a group's sub-paragraph applies to that group only.
    // Only labelled sub-paragraphs ((c)(1), (c)(2)...) scope a reference to one group; groups split from one sentence share it.
    const inside = (r: { span: Span }, g: ApplicabilityGroup) => !!g.label && r.span.start >= g.span.start && r.span.end <= g.span.end;
    const matched = rule.groups.find((g) => modelMatches(canon.model, g.models));
    const refs = rule.references.filter((r) => !rule.groups.some((g) => inside(r, g)) || (matched && inside(r, matched)));
    for (const ref of refs) {
      spans.push(ref.span);
      const decision = asset.effectivityConfirmations?.[ref.id];
      if (decision === 'out') {
        trace.push({ check: `effectivity in ${ref.id}`, result: 'fail', detail: 'operator recorded: not in effectivity', span: ref.span });
        return done('NOT_APPLICABLE', `Operator confirmed not in effectivity of ${ref.id}`);
      }
      if (decision === 'in') {
        trace.push({ check: `effectivity in ${ref.id}`, result: 'pass', detail: 'operator recorded: in effectivity', span: ref.span });
        continue;
      }
      trace.push({ check: `effectivity in ${ref.id}`, result: 'unknown', detail: `applicability defined by ${ref.id}${ref.date ? ` (dated ${ref.date})` : ''}; confirm this serial`, span: ref.span });
      best = { verdict: 'NEEDS_REVIEW', reason: `Model matches; applicability is defined by ${ref.id} — confirm effectivity` };
    }
  }
  return done(best.verdict, best.reason);
}

function evalGroup(rule: ApplicabilityRule, g: ApplicabilityGroup, asset: Asset, model: string, trace: TraceStep[], spans: Span[]): { verdict: Verdict; reason: string } {
  const label = g.label ? `group ${g.label}` : 'models';
  const hit = modelMatches(model, g.models);
  // A listed SERIES without a variant ("IO-550" for an IO-550-N): never conclude "not applicable" — ask.
  const series = !hit ? g.models.find((m) => !/\d[A-Z]*$/i.test(m.split('-').pop() ?? '') || /^[A-Z]{1,4}-?\d{3}$/i.test(m) ? modelKey(model).startsWith(modelKey(m)) && modelKey(model) !== modelKey(m) : false) : undefined;
  if (!hit && series) {
    spans.push(g.span);
    trace.push({ check: `${label}: model`, result: 'unknown', detail: `${asset.model} belongs to the listed series ${series}; confirm the AD covers this variant`, span: g.span });
    return { verdict: 'NEEDS_REVIEW', reason: `Listed as series ${series}; confirm ${asset.model} is covered` };
  }
  if (!hit) {
    trace.push({ check: `${label}: model`, result: 'fail', detail: `${asset.model} not in [${g.models.slice(0, 8).join(', ')}${g.models.length > 8 ? ', …' : ''}]`, span: g.span });
    return { verdict: 'NOT_APPLICABLE', reason: `Model ${asset.model} not listed` };
  }
  spans.push(g.span);
  trace.push({ check: `${label}: model`, result: 'pass', detail: `${asset.model} matches ${hit}`, span: g.span });
  if (g.excludedModels && modelMatches(model, g.excludedModels)) {
    trace.push({ check: `${label}: excluded models`, result: 'fail', detail: `${asset.model} is carved out` });
    return { verdict: 'NOT_APPLICABLE', reason: `Model ${asset.model} is excepted` };
  }
  const perModel = g.modelSerials?.[modelKey(hit)];
  const s = serialMatches(asset.serialNumber, perModel ?? g.serials);
  trace.push({ check: `${label}: serial`, result: tri2res(s.result), detail: s.detail });
  if (s.result === 'no') return { verdict: 'NOT_APPLICABLE', reason: s.detail };
  let verdict: Verdict = s.result === 'unknown' ? 'NEEDS_REVIEW' : 'APPLIES';
  let reason = s.result === 'unknown' ? s.detail : `${asset.model} S/N ${asset.serialNumber} is in scope`;
  // Alternative part lists: satisfied if ANY is installed; unknown if none is but data is missing; no only if all are no.
  const partConds = g.conditions.filter((c) => !c.exclusion && c.partNumbers?.length);
  const others = partConds.length > 1 ? g.conditions.filter((c) => !partConds.includes(c)) : g.conditions;
  if (partConds.length > 1) {
    const results = partConds.map((c) => ({ c, r: evalCondition(asset, c) }));
    results.forEach(({ c, r }) => { spans.push(c.span); trace.push({ check: `${label}: condition (any of) ${c.kind}`, result: tri2res(r.result), detail: r.detail, span: c.span }); });
    const yes = results.find((x) => x.r.result === 'yes');
    if (!yes) {
      if (results.every((x) => x.r.result === 'no')) return { verdict: 'NOT_APPLICABLE', reason: 'none of the listed part numbers is recorded as installed' };
      verdict = 'NEEDS_REVIEW';
      reason = results.find((x) => x.r.result === 'unknown')!.r.detail;
    }
  }
  const inclusionPns = new Set(g.conditions.filter((c) => !c.exclusion).flatMap((c) => c.partNumbers ?? []).map((p) => p.toUpperCase()));
  for (const c of others) {
    // An exclusion naming the SAME P/N as the inclusion is distinguished by something else (e.g. hose material): undecidable from P/N.
    if (c.exclusion && c.partNumbers?.length && c.partNumbers.every((p) => inclusionPns.has(p.toUpperCase()))) {
      spans.push(c.span);
      trace.push({ check: `${label}: exclusion ${c.kind}`, result: 'unknown', detail: `the exclusion names the same P/N (${c.partNumbers.join(', ')}); the distinguishing feature is not in the asset record` , span: c.span });
      verdict = 'NEEDS_REVIEW';
      reason = 'Included and excluded parts share a P/N; confirm which one is installed';
      continue;
    }
    const r = evalCondition(asset, c);
    spans.push(c.span);
    trace.push({ check: `${label}: ${c.exclusion ? 'exclusion' : 'condition'} ${c.kind}`, result: tri2res(r.result), detail: r.detail, span: c.span });
    if (c.exclusion) {
      if (r.result === 'yes') return { verdict: 'NOT_APPLICABLE', reason: `Excluded: ${r.detail}` };
      if (r.result === 'unknown') { verdict = 'NEEDS_REVIEW'; reason = r.detail; }
    } else {
      if (r.result === 'no') return { verdict: 'NOT_APPLICABLE', reason: r.detail };
      if (r.result === 'unknown') { verdict = 'NEEDS_REVIEW'; reason = r.detail; }
    }
  }
  void rule;
  return { verdict, reason };
}

function evalConditionsOnly(
  rule: ApplicabilityRule, asset: Asset, trace: TraceStep[], spans: Span[],
  done: (v: Verdict, r: string) => ApplicabilityResult,
): ApplicabilityResult {
  let verdict: Verdict = 'APPLIES';
  let reason = '';
  for (const c of rule.conditions) {
    const r = evalCondition(asset, c);
    spans.push(c.span);
    trace.push({ check: `condition ${c.kind}`, result: tri2res(r.result), detail: r.detail, span: c.span });
    if (c.exclusion ? r.result === 'yes' : r.result === 'no') return done('NOT_APPLICABLE', r.detail);
    if (r.result === 'unknown') { verdict = 'NEEDS_REVIEW'; reason = r.detail; }
    else if (!reason) reason = r.detail;
  }
  if (verdict === 'APPLIES' && rule.unparsed.length) {
    rule.unparsed.forEach((u) => { spans.push(u.span); trace.push({ check: 'unmodelled text', result: 'unknown', detail: `"${u.text.slice(0, 140)}"`, span: u.span }); });
    return done('NEEDS_REVIEW', 'Installed part matches; part of the applicability text needs a human reading');
  }
  return done(verdict, reason);
}

const HOLDER_STOP = new Set(['INC', 'CORP', 'CORPORATION', 'COMPANY', 'AIRCRAFT', 'AVIATION', 'ENGINES', 'ENGINE', 'LIMITED', 'LTD', 'INTERNATIONAL', 'TECHNOLOGIES',
  'GMBH', 'SAS', 'S.A.', 'SA', 'INDUSTRIES', 'DIVISION', 'CANADA', 'TYPE', 'CERTIFICATE', 'PREVIOUSLY', 'HELD', 'FORMERLY', 'THE', 'AND', 'LLC', 'ULC', 'CO', 'KG',
  'AEROSPACE', 'HELICOPTERS', 'AIRPLANES', 'PARTNERSHIP', 'S.P.A.', 'SPA', 'S.P.A', 'MANUFACTURING', 'ENGINEERING', 'GROUP', 'PLC']);

function holderTokens(s: string): string[] {
  return s.toUpperCase().replace(/[(),;.&]/g, ' ').split(/\s+/).filter((w) => w.length >= 3 && !HOLDER_STOP.has(w));
}

/**
 * Products are covered by their type certificate holder. When an AD has no
 * machine-readable model list, an asset from a different manufacturer
 * (including previous TC holders named in the heading) is out of scope.
 * Returns a reason when the gate excludes the asset.
 */
export function holderGate(rule: ApplicabilityRule, asset: Asset): string | undefined {
  if (!['engine', 'airplane', 'helicopter', 'propeller', 'glider'].includes(rule.productType)) return undefined;
  if (/various|category/i.test(rule.tcHolder) || !rule.tcHolder || !asset.make.trim()) return undefined;
  const h = new Set(holderTokens(rule.tcHolder));
  if (h.size === 0) return undefined;
  const a = holderTokens(asset.make);
  if (a.some((t) => h.has(t))) return undefined;
  return `AD is for ${rule.tcHolder.split('(')[0].trim()} products; asset make is ${asset.make}`;
}
