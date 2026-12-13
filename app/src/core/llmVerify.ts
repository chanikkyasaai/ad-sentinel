import type { AdDocument, ComplianceRequirement, ComplianceTerm, TermBasis, TermUnit } from './types';

/**
 * Constrained LLM cross-check for compliance times.
 *
 * The LLM never decides anything by itself. It must quote the exact AD sentence
 * for every term; this module (deterministic) keeps a proposed term only if
 *   1. the quote occurs verbatim (whitespace-normalised) in the AD text, and
 *   2. the term's number and unit word occur inside that quote.
 * Then the verified LLM terms are reconciled with the deterministic parser:
 *   - same term set  -> AGREE (confidence raised),
 *   - otherwise      -> DISAGREE: the requirement is shown as "Needs due point"
 *                       with both readings and their quotes for a human.
 */

export interface LlmTerm { amount: number; unit: TermUnit; basis: TermBasis; quote: string }
export interface LlmRequirement { paragraph: string; quote: string; initial: LlmTerm[]; initialCombinator: 'FIRST' | 'LATER' | 'SINGLE'; repeat: LlmTerm[]; beforeFurtherFlight?: boolean; byReference?: boolean }
export interface LlmExtraction { requirements: LlmRequirement[] }

export interface VerifiedTerm extends LlmTerm { verified: boolean; why?: string }
export interface Reconciled {
  paragraph: string;
  status: 'AGREE' | 'DISAGREE' | 'LLM_ONLY' | 'PARSER_ONLY';
  parser?: { initial: string[]; repeat: string[]; combinator: string };
  llm?: { initial: VerifiedTerm[]; repeat: VerifiedTerm[]; combinator: string; quote: string };
  rejected: VerifiedTerm[];
}

const UNITS: TermUnit[] = ['hours', 'cycles', 'days', 'months', 'years'];
const BASES: TermBasis[] = ['EFFECTIVE_DATE', 'SINCE_NEW', 'LAST_DONE', 'IMMEDIATE', 'UNKNOWN'];
const UNIT_WORDS: Record<TermUnit, RegExp> = {
  hours: /\b(?:hours?|FH|TIS|time[- ]in[- ]service|TSN|FHSN)\b/i,
  cycles: /\b(?:cycles?|FCs?|landings?|flights|CSN|PCSN|FCSN)\b/i,
  days: /\bdays?\b/i,
  months: /\bmonths?\b/i,
  years: /\byears?\b/i,
};

const norm = (s: string) => s.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ').trim().toLowerCase();

/** Parse the LLM's JSON answer defensively (it may wrap JSON in prose or code fences). */
export function parseLlmJson(text: string): LlmExtraction | undefined {
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return undefined;
  try {
    const j = JSON.parse(m[0]) as LlmExtraction;
    if (!Array.isArray(j.requirements)) return undefined;
    return j;
  } catch {
    return undefined;
  }
}

export function verifyTerm(t: LlmTerm, adText: string): VerifiedTerm {
  const out: VerifiedTerm = { ...t, verified: false };
  if (!UNITS.includes(t.unit) || !BASES.includes(t.basis) || !(Number(t.amount) >= 0)) return { ...out, why: 'invalid unit/basis/amount' };
  if (t.basis === 'IMMEDIATE') {
    const ok = typeof t.quote === 'string' && norm(adText).includes(norm(t.quote)) && /before further flight/i.test(t.quote);
    return { ...out, verified: ok, why: ok ? undefined : 'IMMEDIATE needs a verbatim "before further flight" quote' };
  }
  if (typeof t.quote !== 'string' || t.quote.length < 8) return { ...out, why: 'no quote' };
  if (!norm(adText).includes(norm(t.quote))) return { ...out, why: 'quote not found verbatim in the AD' };
  const nums = (t.quote.match(/\d[\d,]*/g) ?? []).map((x) => Number(x.replace(/,/g, '')));
  if (!nums.includes(Number(t.amount))) return { ...out, why: `number ${t.amount} not in the quote` };
  if (!UNIT_WORDS[t.unit].test(t.quote)) return { ...out, why: `unit "${t.unit}" not in the quote` };
  return { ...out, verified: true };
}

const termKey = (amount: number, unit: string) => `${amount}|${unit}`;
const keySet = (ts: { amount: number; unit: string }[]) => ts.map((t) => termKey(t.amount, t.unit)).sort().join(',');

function parserTerms(ts: ComplianceTerm[]) {
  return ts.map((t) => ({ amount: t.amount, unit: t.unit }));
}

/** Map an LLM paragraph label to the parser's requirement (exact label, else same top-level letter). */
function matchReq(reqs: ComplianceRequirement[], label: string): ComplianceRequirement | undefined {
  const l = label.replace(/\s+/g, '');
  return reqs.find((r) => r.paragraph === l) ?? reqs.find((r) => l.startsWith(r.paragraph)) ?? reqs.find((r) => r.paragraph.startsWith(l));
}

export function reconcile(ad: AdDocument | { text: string }, parserReqs: ComplianceRequirement[], llm: LlmExtraction | undefined): Reconciled[] {
  const out: Reconciled[] = [];
  const used = new Set<ComplianceRequirement>();
  for (const lr of llm?.requirements ?? []) {
    if (lr.byReference) continue;
    const initial = (lr.initial ?? []).map((t) => verifyTerm(t, ad.text));
    const repeat = (lr.repeat ?? []).map((t) => verifyTerm(t, ad.text));
    const rejected = [...initial, ...repeat].filter((t) => !t.verified);
    const vi = initial.filter((t) => t.verified && t.basis !== 'IMMEDIATE');
    const vr = repeat.filter((t) => t.verified);
    const pr = matchReq(parserReqs, lr.paragraph ?? '');
    if (pr) used.add(pr);
    const llmView = { initial: initial.filter((t) => t.verified), repeat: vr, combinator: lr.initialCombinator, quote: lr.quote };
    if (!pr) {
      if (vi.length || vr.length) out.push({ paragraph: lr.paragraph, status: 'LLM_ONLY', llm: llmView, rejected });
      continue;
    }
    const parser = { initial: pr.initial.map((t) => t.text), repeat: pr.repeat.map((t) => t.text), combinator: pr.initialCombinator };
    const agreeInit = keySet(parserTerms(pr.initial)) === keySet(vi);
    const agreeRep = keySet(parserTerms(pr.repeat)) === keySet(vr);
    const agreeComb = pr.initial.length <= 1 || vi.length <= 1 || pr.initialCombinator === lr.initialCombinator;
    out.push({ paragraph: pr.paragraph, status: agreeInit && agreeRep && agreeComb ? 'AGREE' : 'DISAGREE', parser, llm: llmView, rejected });
  }
  for (const pr of parserReqs) {
    if (used.has(pr) || pr.byReference || (!pr.initial.length && !pr.repeat.length)) continue;
    out.push({ paragraph: pr.paragraph, status: llm ? 'PARSER_ONLY' : 'PARSER_ONLY', parser: { initial: pr.initial.map((t) => t.text), repeat: pr.repeat.map((t) => t.text), combinator: pr.initialCombinator }, rejected: [] });
  }
  return out;
}

/** Requirement paragraphs (g) onwards, trimmed — what the LLM is shown. */
export function requirementText(ad: AdDocument, maxChars = 14000): string {
  const paras = ad.paragraphs.filter((p) => p.letter >= 'f' && !/alternative methods|additional information|material incorporated|related information/i.test(p.heading));
  return paras.map((p) => `(${p.letter}) ${p.heading}\n${p.body}`).join('\n\n').slice(0, maxChars);
}

export const LLM_SYSTEM = `You extract compliance times from FAA Airworthiness Directive text. Output ONLY JSON:
{"requirements":[{"paragraph":"(g)(1)","quote":"<exact sentence>","initial":[{"amount":100,"unit":"hours|cycles|days|months|years","basis":"EFFECTIVE_DATE|SINCE_NEW|LAST_DONE|IMMEDIATE","quote":"<exact words containing the number and unit>"}],"initialCombinator":"FIRST|LATER|SINGLE","repeat":[{"amount":500,"unit":"hours","basis":"LAST_DONE","quote":"<exact words>"}],"beforeFurtherFlight":false,"byReference":false}]}
Rules: copy quotes character-for-character from the text (no paraphrase). Only include times stated in this text; if the AD says to use the compliance times of another document, set "byReference": true and leave initial/repeat empty. "within N ... after the effective date" = EFFECTIVE_DATE; "before accumulating N total ..." = SINCE_NEW; "thereafter at intervals not to exceed N" = repeat LAST_DONE; "before further flight" (unconditional) = IMMEDIATE with amount 0 unit days. Corrective actions "if a crack is found, before further flight" are NOT requirements. "whichever occurs first" = FIRST, "later" = LATER, one term = SINGLE. Use the most specific paragraph label.`;
