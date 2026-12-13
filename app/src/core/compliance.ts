import type {
  AdDocument, AirworthinessStatus, Asset, ComplianceRequirement, CompliancePlan, ComplianceTerm, DueProjection, TermBasis, TermUnit,
} from './types';
import { findReferences } from './applicability';

/**
 * Compliance-time engine: extracts compliance terms from the requirement
 * paragraphs ((g) onwards) and projects due dates from utilisation.
 */

const SKIP_HEADINGS = /alternative methods|additional (?:ad )?provisions|additional information|related information|material incorporated|incorporation by reference|exceptions?\b|definitions?|credit for previous|special flight permit|no reporting|reporting requirement|no return of parts|paperwork|affected ads|applicability|subject|unsafe condition|effective date|^compliance$|terminating action for|no alternative|provisions for alternative/i;

const UNIT = String.raw`(?:(?:part |flight )?cycles since new|(?:flight )?hours since new|PCSN|CSN|FCSN|TSN|FHSN|hours?\s+(?:time[- ]in[- ]service|TIS)|hours?\s+(?:of\s+)?operation|flight\s+hours?|FH|hours?|flight\s+cycles?|FC|cycles?|landings?|flights|days|calendar\s+months|months?|years?)`;
const TERM_RE = new RegExp(String.raw`(\d[\d,]*)\s+(?:total\s+)?(?:\(\w+\)\s+)?(${UNIT})(?:\s+\((?:TIS|FH|FC)\))?`, 'gi');

function unitOf(s: string): TermUnit {
  const u = s.toLowerCase();
  if (/^(?:pcsn|csn|fcsn)$|cycles since new/.test(u)) return 'cycles';
  if (/^(?:tsn|fhsn)$|hours since new/.test(u)) return 'hours';
  if (/hour|fh|tis/.test(u)) return 'hours';
  if (/cycle|fc|landing|flights/.test(u)) return 'cycles';
  if (/day/.test(u)) return 'days';
  if (/month/.test(u)) return 'months';
  return 'years';
}

function basisOf(before: string, after: string, inRepeat: boolean): TermBasis | 'SKIP' {
  const b = before.slice(-80).toLowerCase();
  const a = after.slice(0, 140).toLowerCase();
  if (/(?<!prior |up |due )\bto\s*$|life limit[^.]*$/.test(b) && !/(?:before|within)\s*$/.test(b)) return 'SKIP';
  if (/(?:for|on) (?:airplanes|engines|helicopters|propellers|parts?)[^,;]*? with\s*$|with more than\s*$|with\s*$|previous\s*$|approximately\s*$|than\s*$|of less than\s*$|or more\s*$|exceeding\s*$/.test(b) && !/before exceeding\s*$/.test(b)) return 'SKIP';
  if (!inRepeat && !/intervals? (?:not to exceed|of)\s*$/.test(b) && /^[^,;]{0,25}(?:or more|or fewer|or less|since (?:the )?last)/.test(a) && !/before|within/.test(b.slice(-25))) return 'SKIP';
  if (/within the (?:last|previous)\s*$/.test(b)) return 'SKIP';
  // "before accumulating 50 flight hours after the effective date" is measured from the effective date.
  if (/^\s*(?:\([A-Z]+\)\s*)?(?:time[- ]in[- ]service\s*)?(?:\([A-Z]+\)\s*)?after (?:the )?effective date of this AD/i.test(a) && !inRepeat) return 'EFFECTIVE_DATE';
  if (inRepeat || /intervals? (?:not to exceed|of)\s*$|thereafter[^.]*?(?:every|within)?\s*$|every\s*$|repeat[^.]*?\s*$/.test(b)) return 'LAST_DONE';
  if (/(?:before|prior to) (?:the )?(?:accumulat(?:ing|ion of)|exceeding|reaching)\s*$|upon reaching\s*$|accumulates?\s*$|since new|since first flight|total\s*$/.test(b) || /^\s*(?:total|since new|since first flight)/.test(a)) return 'SINCE_NEW';
  if (/^[^.;]*?\bafter (?:the )?effective date of this AD/.test(a.split(/whichever|thereafter/)[0] ?? a) || /^[^.;]{0,120}after (?:the )?effective date of this ad/.test(a)) return 'EFFECTIVE_DATE';
  if (/^[^.;]{0,60}after (?:the|accomplishing|doing|completing|any|each|the last)/.test(a)) return 'LAST_DONE';
  if (/within\s*$/.test(b)) return 'EFFECTIVE_DATE';
  return 'UNKNOWN';
}

/** Parse compliance terms in one requirement text. */
export function parseTerms(text: string, base: number, paragraph: string): { initial: ComplianceTerm[]; repeat: ComplianceTerm[]; initialCombinator: ComplianceRequirement['initialCombinator']; repeatCombinator: ComplianceRequirement['repeatCombinator'] } {
  const initial: ComplianceTerm[] = [];
  const repeat: ComplianceTerm[] = [];
  const thereafter = text.search(/\b(?:thereafter|repeat (?:the|this|that)[^.]*?at intervals|at intervals not to exceed)\b/i);
  // The repeat segment is the sentence containing "thereafter" only.
  let repEnd = text.length;
  if (thereafter >= 0) {
    const rest = text.slice(thereafter);
    const e = rest.search(/\.(?:\s|$)|\n/);
    repEnd = e >= 0 ? thereafter + e : text.length;
  }
  const tableStart = text.search(/\nTable \d+ to paragraph/i);
  TERM_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = TERM_RE.exec(text))) {
    const amount = Number(m[1].replace(/,/g, ''));
    if (!Number.isFinite(amount) || amount === 0) continue;
    const before = text.slice(0, m.index);
    const after = text.slice(m.index + m[0].length);
    // "14 CFR 39.17", "(g)(1) ... 2" etc. are not compliance terms; require a time unit (enforced by regex).
    const inRepeat = thereafter >= 0 && m.index > thereafter && m.index < repEnd;
    // F: values inside table rows (dotted leaders / column layout) are not compliance times of this clause.
    const lineStart = text.lastIndexOf('\n', m.index) + 1;
    const lineEnd = text.indexOf('\n', m.index);
    const line = text.slice(lineStart, lineEnd < 0 ? text.length : lineEnd);
    if (/\.{4,}|\s{3,}\S/.test(line) && line.length < 200) continue;
    if (tableStart >= 0 && m.index > tableStart) continue;
    const sinceNewUnit = /^(?:PCSN|CSN|FCSN|TSN|FHSN)$|since new/i.test(m[2]);
    const basis = sinceNewUnit && !inRepeat ? 'SINCE_NEW' : basisOf(before, after, inRepeat);
    if (basis === 'SKIP') continue;
    // Shared basis: "within 100 hours TIS or 6 months after the effective date" -> both EFFECTIVE_DATE.
    const term: ComplianceTerm = { amount, unit: unitOf(m[2]), basis, text: m[0], span: { start: base + m.index, end: base + m.index + m[0].length, paragraph } };
    (basis === 'LAST_DONE' && (inRepeat || /interval/i.test(before.slice(-40))) ? repeat : initial).push(term);
  }
  // Propagate shared basis among initial terms joined by "or".
  const known = initial.find((t) => t.basis === 'EFFECTIVE_DATE');
  if (known) initial.forEach((t) => { if (t.basis === 'UNKNOWN') t.basis = 'EFFECTIVE_DATE'; });
  const comb = (seg: string, n: number): ComplianceRequirement['initialCombinator'] =>
    n <= 1 ? 'SINGLE' : /whichever (?:time )?(?:occurs|comes|is) (?:later|latest|last)/i.test(seg) ? 'LATER' : 'FIRST';
  const initSeg = thereafter >= 0 ? text.slice(0, thereafter) + text.slice(repEnd) : text;
  const repSeg = thereafter >= 0 ? text.slice(thereafter, repEnd) : '';
  // Keep only one compliance clause: dedupe identical terms.
  return {
    initial: dedupeTerms(initial),
    repeat: dedupeTerms(repeat),
    initialCombinator: comb(initSeg, dedupeTerms(initial).length),
    repeatCombinator: comb(repSeg, dedupeTerms(repeat).length),
  };
}

function dedupeTerms(ts: ComplianceTerm[]): ComplianceTerm[] {
  const seen = new Set<string>();
  return ts.filter((t) => {
    const k = `${t.amount}|${t.unit}|${t.basis}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

export function parseSupersedure(ad: AdDocument): { supersedes: string[]; span?: { start: number; end: number; paragraph: string } } {
  const b = ad.paragraphs.find((p) => p.letter === 'b' && /affected/i.test(p.heading));
  if (!b) return { supersedes: [] };
  const out: string[] = [];
  const re = /(?:replaces|supersedes)\s+((?:AD\s+\d{4}-\d{2}-\d{2}[^;.]*?(?:,|and|;)?\s*)+)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(b.body))) {
    for (const n of m[1].matchAll(/AD\s+(\d{4}-\d{2}-\d{2})/g)) out.push(n[1]);
  }
  return { supersedes: [...new Set(out)], span: out.length ? { ...b.span, paragraph: '(b)' } : undefined };
}

export function parseCompliance(ad: AdDocument): CompliancePlan {
  const plan: CompliancePlan = { adNumber: ad.adNumber, requirements: [], supersedure: parseSupersedure(ad), terminatingParagraphs: [], notes: [] };
  const reqParas = ad.paragraphs.filter((p) => p.letter >= 'g' || p.letter.length === 2).filter((p) => !SKIP_HEADINGS.test(p.heading.trim()));
  for (const p of ad.paragraphs) {
    if (/terminating action/i.test(p.heading) || /constitutes terminating action/i.test(p.body)) plan.terminatingParagraphs.push(`(${p.letter})`);
  }
  for (const p of reqParas) {
    // Split into sub-paragraphs "(1) ..." on their own lines.
    const subs: { label: string; text: string; offset: number }[] = [];
    let off = 0;
    let num = '';
    let combineRomans = false;
    for (const line of p.body.split('\n')) {
      const lm = line.match(/^\((\d{1,2})\)\s+/);
      const rm = line.match(/^\(((?:i|ii|iii|iv|v|vi|vii|viii|ix|x))\)\s+/);
      if (lm || subs.length === 0) {
        num = lm ? `(${p.letter})(${lm[1]})` : `(${p.letter})`;
        // "at whichever time occurs latest in paragraphs (g)(1)(i) through (iii)": romans are alternatives of ONE requirement.
        combineRomans = /whichever (?:time )?(?:occurs|comes|is) (?:first|later|latest|earlier|earliest)[^.]*paragraphs? \([a-z]\)\(\d+\)\(i\)/i.test(line);
        subs.push({ label: num, text: line, offset: off });
      } else if (rm && !combineRomans && !/^\((?:i|ii|iii|iv|v)\)\s+(?:Note|If|For the purposes)/i.test(line)) {
        if (/^\([ivx]+\)\s+Thereafter\b/i.test(line) && subs.length) subs[subs.length - 1].text += '\n' + line; // repeat of the previous item
        else subs.push({ label: `${num}(${rm[1]})`, text: line, offset: off });
      } else subs[subs.length - 1].text += '\n' + line;
      off += line.length + 1;
    }
    for (const s of subs) {
      const base = p.span.start + s.offset;
      const byRefMatch = s.text.match(/(?:compliance times|at the (?:applicable )?times?) (?:specified|identified) in(?:,? and in accordance with,?)?\s+(?:the )?([^.;]+)/i)
        ?? s.text.match(/Comply with all required actions and compliance times specified in[^.]*/i);
      const terms = parseTerms(s.text, base, s.label);
      // Unconditional "before further flight" only; "If any crack is found, before further flight, ..." is a corrective action.
      const beforeFurtherFlight = s.text.split(/(?<=\.)\s+/).some((sent) => /before further flight/i.test(sent) && !/\bif\b[^.]*?\b(?:found|exceed|exceeds|detected|is|are|has|have|cannot)\b[^.]*?before further flight/i.test(sent));
      if (!terms.initial.length && !terms.repeat.length && !beforeFurtherFlight && !byRefMatch) continue;
      const refs = byRefMatch ? findReferences(s.text, base) : [];
      const req: ComplianceRequirement = {
        paragraph: s.label,
        heading: p.heading,
        action: firstSentence(s.text.replace(/^\(\d+\)\s+/, '')),
        initial: terms.initial,
        initialCombinator: terms.initialCombinator,
        repeat: terms.repeat,
        repeatCombinator: terms.repeatCombinator,
        beforeFurtherFlight,
        byReference: refs[0] ?? (byRefMatch ? { kind: 'OTHER_AD', id: byRefMatch[1]?.trim().slice(0, 80) ?? 'referenced document', span: { start: base, end: base + s.text.length, paragraph: s.label } } : undefined),
        complex: terms.initial.length > 3 || terms.repeat.length > 2,
        terminatingAction: /terminating action/i.test(p.heading) || /constitutes terminating action/i.test(s.text),
        span: { start: base, end: base + s.text.length, paragraph: s.label },
      };
      plan.requirements.push(req);
    }
  }
  if (!plan.requirements.length) plan.notes.push('No compliance times found in the FAA text; review the AD.');
  return plan;
}

function firstSentence(t: string): string {
  const m = t.match(/^(.{20,240}?[.:])(?:\s|$)/s);
  return (m ? m[1] : t.slice(0, 240)).replace(/\s+/g, ' ').trim();
}

// ------------------------------------------------------------------ projection

const DAY = 86_400_000;

export function addCalendar(iso: string, amount: number, unit: TermUnit): string {
  const d = new Date(iso + 'T00:00:00Z');
  if (unit === 'days') d.setUTCDate(d.getUTCDate() + amount);
  else if (unit === 'months') d.setUTCMonth(d.getUTCMonth() + amount);
  else if (unit === 'years') d.setUTCFullYear(d.getUTCFullYear() + amount);
  return d.toISOString().slice(0, 10);
}

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / DAY);
}

export interface LastDone { date: string; hours?: number; cycles?: number }

/**
 * Project the due point of one requirement for one asset.
 * - EFFECTIVE_DATE terms: calendar from the effective date; hours/cycles from the
 *   reading at the effective date (back/forward-projected from utilisation).
 * - SINCE_NEW: absolute total hours/cycles.
 * - LAST_DONE: from the last recorded accomplishment.
 */
export function projectDue(req: ComplianceRequirement, effectiveDate: string, asset: Asset, opts: { lastDone?: LastDone; useRepeat?: boolean } = {}): DueProjection {
  const terms = opts.useRepeat ? req.repeat : req.initial;
  const combinator = opts.useRepeat ? req.repeatCombinator : req.initialCombinator;
  const u = asset.utilisation;
  const explanation: string[] = [];
  const perTerm: DueProjection['perTerm'] = [];
  let incomplete = false;

  if (req.beforeFurtherFlight && !opts.useRepeat && terms.length === 0) {
    return { requirement: req.paragraph, dueDate: effectiveDate, perTerm, incomplete: false, explanation: ['Before further flight after the effective date'] };
  }
  if (req.complex) {
    explanation.push(`Paragraph ${req.paragraph} states ${req.initial.length + req.repeat.length} compliance values (tables/conditional thresholds); confirm which applies`);
    incomplete = true;
  }
  if (req.byReference && terms.length === 0) {
    return { requirement: req.paragraph, perTerm, incomplete: true, explanation: [`Compliance times are defined in ${req.byReference.id}; enter the due point manually`] };
  }

  const usageAt = (date: string) => {
    if (!u) return undefined;
    const d = daysBetween(u.asOf, date);
    return { hours: u.hoursTotal + d * u.hoursPerDay, cycles: u.cyclesTotal + d * u.cyclesPerDay };
  };
  const dateForUsage = (kind: 'hours' | 'cycles', target: number): string | undefined => {
    if (!u) return undefined;
    const rate = kind === 'hours' ? u.hoursPerDay : u.cyclesPerDay;
    const cur = kind === 'hours' ? u.hoursTotal : u.cyclesTotal;
    if (rate <= 0) return target <= cur ? u.asOf : undefined;
    const days = Math.ceil((target - cur) / rate);
    return addCalendar(u.asOf, days, 'days');
  };

  for (const t of terms) {
    let dueDate: string | undefined;
    let dueHours: number | undefined;
    let dueCycles: number | undefined;
    let ex = '';
    const usageUnit = t.unit === 'hours' || t.unit === 'cycles';
    if (t.basis === 'EFFECTIVE_DATE' || t.basis === 'UNKNOWN' || t.basis === 'IMMEDIATE') {
      if (!usageUnit) {
        dueDate = addCalendar(effectiveDate, t.amount, t.unit);
        ex = `${t.amount} ${t.unit} after effective date ${effectiveDate} = ${dueDate}`;
      } else {
        const at = usageAt(effectiveDate);
        if (!at) { incomplete = true; ex = `needs utilisation to project ${t.amount} ${t.unit}`; }
        else {
          const target = (t.unit === 'hours' ? at.hours : at.cycles) + t.amount;
          if (t.unit === 'hours') dueHours = round(target); else dueCycles = round(target);
          dueDate = dateForUsage(t.unit as "hours" | "cycles", target);
          ex = `${t.unit === 'hours' ? 'TSN' : 'CSN'} at effective date ≈ ${round(t.unit === 'hours' ? at.hours : at.cycles)} + ${t.amount} = ${round(target)} → ${dueDate ?? 'no utilisation rate'}`;
        }
      }
      if (t.basis === 'UNKNOWN') ex += ' (basis assumed: effective date)';
    } else if (t.basis === 'SINCE_NEW') {
      if (!usageUnit) {
        const born = asset.manufactureDate;
        if (!born) { incomplete = true; ex = 'needs manufacture date'; }
        else { dueDate = addCalendar(born, t.amount, t.unit); ex = `${t.amount} ${t.unit} since manufacture ${born} = ${dueDate}`; }
      } else if (!u) { incomplete = true; ex = `needs utilisation to project ${t.amount} total ${t.unit}`; }
      else {
        if (t.unit === 'hours') dueHours = t.amount; else dueCycles = t.amount;
        dueDate = dateForUsage(t.unit as "hours" | "cycles", t.amount);
        ex = `at ${t.amount} total ${t.unit} → ${dueDate}`;
      }
    } else if (t.basis === 'LAST_DONE') {
      const ld = opts.lastDone;
      if (!ld) { incomplete = true; ex = 'needs the last accomplishment record'; }
      else if (!usageUnit) { dueDate = addCalendar(ld.date, t.amount, t.unit); ex = `${t.amount} ${t.unit} after last done ${ld.date} = ${dueDate}`; }
      else {
        const lastVal = t.unit === 'hours' ? ld.hours : ld.cycles;
        if (lastVal === undefined) { incomplete = true; ex = `needs ${t.unit} at last accomplishment`; }
        else {
          const target = lastVal + t.amount;
          if (t.unit === 'hours') dueHours = target; else dueCycles = target;
          dueDate = dateForUsage(t.unit as "hours" | "cycles", target);
          ex = `${lastVal} at last done + ${t.amount} = ${target} → ${dueDate}`;
        }
      }
    }
    perTerm.push({ term: t, dueDate, dueHours, dueCycles, explanation: ex });
    explanation.push(ex);
  }

  const dated = perTerm.filter((p) => p.dueDate);
  let governing: (typeof perTerm)[number] | undefined;
  if (dated.length) {
    governing = dated.reduce((a, b) => {
      if (combinator === 'LATER') return (b.dueDate! > a.dueDate! ? b : a);
      return (b.dueDate! < a.dueDate! ? b : a);
    });
  }
  // With FIRST, an unprojectable term could be earlier: mark incomplete.
  if (combinator !== 'LATER' && perTerm.some((p) => !p.dueDate)) incomplete = true;
  if (combinator === 'LATER' && perTerm.some((p) => !p.dueDate)) incomplete = true;
  if (governing) explanation.push(`${combinator === 'LATER' ? 'Whichever occurs later' : combinator === 'FIRST' ? 'Whichever occurs first' : 'Single term'}: due ${governing.dueDate} (${governing.term.text})`);
  if (req.beforeFurtherFlight && !opts.useRepeat) explanation.unshift('Includes a "before further flight" condition (on finding a defect)');
  return {
    requirement: req.paragraph,
    dueDate: governing?.dueDate,
    dueHours: governing?.dueHours,
    dueCycles: governing?.dueCycles,
    governingTerm: governing?.term,
    perTerm,
    incomplete,
    explanation,
  };
}

function round(n: number): number {
  return Math.round(n * 10) / 10;
}

export function statusFor(dueDate: string | undefined, today: string, dueSoonDays = 30): AirworthinessStatus {
  if (!dueDate) return 'REVIEW';
  const d = daysBetween(today, dueDate);
  if (d < 0) return 'OVERDUE';
  if (d <= dueSoonDays) return 'DUE_SOON';
  return 'AIRWORTHY';
}
