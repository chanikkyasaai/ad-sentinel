import type {
  AdDocument, ApplicabilityGroup, ApplicabilityRule, Condition, SerialSpec, SourceReference, Span,
} from './types';
import { parseUsDate } from './normalize';

/**
 * Applicability parser: turns paragraph (c) of an FAA AD into a rule object.
 *
 * Design rules:
 *  - Every extracted element keeps a span into AdDocument.text.
 *  - Restrictive language that is not modelled is recorded in `unparsed`;
 *    the verdict engine then answers "Needs review" instead of guessing.
 */

const PRODUCT_NOUN = '(?:airplanes|aeroplanes|helicopters|rotorcraft|engines|propellers|gliders|sailplanes|balloons|aircraft|turbofan engines|turboprop engines|turboshaft engines|reciprocating engines|powered sailplanes)';

/** Words that make a clause restrictive (it narrows applicability). */
const RESTRICTIVE = /\b(with|except|excluding|having|equipped|identified|unless|only|if|that (?:have|has|were|was)|which|manufactured|delivered|installed|on which|does not apply|not applicable|serial|S\/N|P\/N|part number|modification|modified|mod\b|service bulletin|STC|accumulated|issued|before|after|prior)\b/i;

const DATE = '[A-Z][a-z]+ \\d{1,2}, \\d{4}';

export function emptySerials(all = true): SerialSpec {
  return { all, list: [], ranges: [] };
}

/** Comparison key for model designations: upper-case, no spaces/hyphens/slashes-spacing. */
export function modelKey(m: string): string {
  return m.toUpperCase().replace(/[\s\-–]/g, '').replace(/SERIES$/, '');
}

function span(base: number, start: number, end: number, paragraph = '(c)'): Span {
  return { start: base + start, end: base + end, paragraph };
}

/** Replace the content of (possibly nested) parentheses with spaces, preserving offsets. */
export function maskParens(s: string): string {
  let depth = 0;
  let out = '';
  for (const ch of s) {
    if (ch === '(') { depth++; out += ' '; continue; }
    if (ch === ')') { depth = Math.max(0, depth - 1); out += ' '; continue; }
    out += depth > 0 ? ' ' : ch;
  }
  return out;
}

// ------------------------------------------------------------------ references

const REF_PATTERNS: { kind: SourceReference['kind']; prefix: string; re: RegExp }[] = [
  { kind: 'EASA_AD', prefix: 'EASA AD ', re: new RegExp(`(?:European Union Aviation Safety Agency(?: \\(EASA\\))?|European Aviation Safety Agency \\(EASA\\)|EASA)(?: Emergency)?(?: AD)? (\\d{4}-\\d{4}(?:R\\d+)?(?:-E)?)(?:,? dated (${DATE}))?`, 'g') },
  { kind: 'TCCA_AD', prefix: 'Transport Canada AD ', re: new RegExp(`Transport Canada (?:Civil Aviation \\(TCCA\\) )?(?:Emergency )?AD (CF-\\d{4}-\\d+(?:R\\d+)?)(?:,? dated (${DATE}))?`, 'g') },
  { kind: 'ANAC_AD', prefix: 'ANAC AD ', re: new RegExp(`(?:Ag[eê]ncia Nacional de Avia[cç][aã]o Civil \\(ANAC\\)|ANAC)(?: Emergency)? AD (\\d{4}-\\d{2}-\\d{2}R?\\d*)(?:,? (?:effective|dated) (${DATE}))?`, 'g') },
  { kind: 'CAA_AD', prefix: 'UK CAA AD ', re: new RegExp(`(?:Civil Aviation Authority(?: \\(CAA\\))?|UK CAA|CAA) AD (G-\\d{4}-\\d{4}(?:R\\d+)?)(?:,? dated (${DATE}))?`, 'g') },
  { kind: 'CASA_AD', prefix: 'CASA ', re: new RegExp(`(?:Civil Aviation Safety Authority \\(CASA\\)|CASA) AD (AD\\/[A-Z0-9/\\-]+)(?:,? dated (${DATE}))?`, 'g') },
  { kind: 'JCAB_AD', prefix: 'JCAB AD ', re: new RegExp(`(?:Japan Civil Aviation Bureau \\(JCAB\\)|JCAB) AD (TCD-[\\d\\-]+)(?:,? dated (${DATE}))?`, 'g') },
];

const SB_KIND = '(?:Alert Requirements Bulletin|Special Attention Requirements Bulletin|Requirements Bulletin|Alert Service Bulletin|Mandatory Service Bulletin|Service Bulletin|Safety Advisory|Mandatory Service Letter|Service Letter|Alert Safety Advisory)';
const SB_RE = new RegExp(`((?:[A-Z][\\w.&'\\-]*\\s){0,3}(?:Alert |Special Attention |Mandatory )?${SB_KIND}\\s+(?:No\\.\\s+)?[A-Z0-9][A-Z0-9.\\-/]*(?: RB)?)(?:,\\s*((?:Issue|Revision) [\\w ]+?))?,\\s*dated (${DATE})`, 'g');

export function findReferences(body: string, base: number): SourceReference[] {
  const refs: SourceReference[] = [];
  const seen = new Set<string>();
  for (const { kind, prefix, re } of REF_PATTERNS) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(body))) {
      const id = prefix + m[1];
      if (seen.has(id)) continue;
      seen.add(id);
      refs.push({ kind, id, date: m[2] ? parseUsDate(m[2]) : undefined, span: span(base, m.index, m.index + m[0].length) });
    }
  }
  SB_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = SB_RE.exec(body))) {
    const lead = m[1].replace(/^(?:as|in|and|or|the|identified|of|this|AD|on|to)\s+/gi, '').replace(/^(?:as|in|and|or|the|identified|of|this|AD|on|to)\s+/gi, '');
    const id = (lead + (m[2] ? `, ${m[2]}` : '')).replace(/\s+/g, ' ').trim();
    if (seen.has(id)) continue;
    seen.add(id);
    refs.push({ kind: 'SERVICE_BULLETIN', id, date: parseUsDate(m[3]), span: span(base, m.index, m.index + m[0].length) });
  }
  return refs;
}

// ------------------------------------------------------------------ models

const MODEL_STOP = new RegExp(
  `(?:\\b${PRODUCT_NOUN}\\b|\\bseries\\b|,\\s*certifi|,\\s*all\\b|\\s+all serial|\\s+with\\b|\\s+that\\b|\\s+as identified|\\s+having\\b|\\s+equipped|\\s+identified in|\\s+on which|\\s+except|\\s+including|\\s+installed|\\s+serial numbers?|\\s+S\\/Ns?\\b|;|\\.(?:\\s|$)|:)`,
  'i',
);

const BAD_MODEL = /\b(?:part numbers?|P\/N|except|installed|seats?|these|various|which|airplanes|helicopters|engines|propellers|certificated|identified|paragraph|affected|revision|dated|issue|following|listed|table)\b|[.;:]/i;

function segShape(seg: string): 'digit' | 'alpha' {
  return /^\d/.test(seg) ? 'digit' : 'alpha';
}

/**
 * Split a model list "737-600, -700, -700C, and -900ER" into full designations.
 * Suffix-only items inherit from the previous full item: when the suffix has the
 * same shape as the last segment (digit vs letter start) it replaces it
 * ("737-600, -700" -> 737-700); otherwise it is appended ("O-235, -A" -> O-235-A).
 */
export function expandModelList(list: string): { models: string[]; notes: string[]; rejected: string[] } {
  const notes: string[] = [];
  const rejected: string[] = [];
  let s = list
    // Attached parentheticals are part of the designation ("SA226-T(B)"); spaced ones are names ("SA227-AC (C-26A)").
    .replace(/(^|\s)\((?:[^()]|\([^()]*\))*\)/g, ' ')
    .replace(/\band-/g, 'and -')
    .replace(/\bModels?\b/gi, ' ')
    .replace(/\/\s+/g, '/')
    .replace(/\s+/g, ' ')
    .trim();
  s = s.replace(/,?\s*\b(?:and|or)\b\s*/g, ', ');
  const raw = s.split(/\s*,\s*/).map((x) => x.trim()).filter(Boolean);
  const out: string[] = [];
  let lastFull = '';
  for (let tok of raw) {
    tok = tok.replace(/\s*-\s*/g, '-').replace(/\bseries\b/i, '').replace(/^the\s+/i, '').trim();
    if (!tok) continue;
    if (tok.startsWith('-')) {
      if (!lastFull) {
        notes.push(`suffix "${tok}" has no base model`);
        rejected.push(tok);
        continue;
      }
      const i = lastFull.lastIndexOf('-');
      const lastSeg = i > 0 ? lastFull.slice(i + 1) : '';
      if (i > 0 && segShape(lastSeg) === segShape(tok.slice(1))) out.push(lastFull.slice(0, i) + tok);
      else out.push(lastFull + tok);
      continue;
    }
    // "772-60" after "RB211 Trent 768-60": inherit the multi-word prefix.
    if (/^\d/.test(tok) && !tok.includes(' ') && lastFull.includes(' ')) {
      const words = lastFull.split(' ');
      const lastWord = words[words.length - 1];
      if (/^\d/.test(lastWord) && !tok.startsWith(lastWord.split('-')[0] + '-') ) {
        const full = words.slice(0, -1).join(' ') + ' ' + tok;
        notes.push(`"${tok}" expanded to "${full}"`);
        out.push(full);
        continue;
      }
    }
    // "900" after "737-800" (missing dash in source) -> "737-900"; "747SP" stays.
    const base = lastFull.includes('-') ? lastFull.slice(0, lastFull.lastIndexOf('-')) : '';
    const lastSuffix = lastFull.includes('-') ? lastFull.slice(lastFull.lastIndexOf('-') + 1) : '';
    if (/^\d{2,3}$/.test(tok) && base && !tok.startsWith(base) && /^\d+$/.test(lastSuffix) && lastSuffix.length === tok.length) {
      notes.push(`"${tok}" interpreted as suffix of ${base}`);
      out.push(`${base}-${tok}`);
      continue;
    }
    if (tok.length > 40 || BAD_MODEL.test(tok) || !/[A-Z0-9]/i.test(tok) || /^(?:19|20)\d{2}$/.test(tok)) {
      rejected.push(tok);
      continue;
    }
    out.push(tok);
    lastFull = tok;
  }
  return { models: out, notes, rejected };
}

function holderBase(tcHolder: string): string {
  return tcHolder.split('(')[0].replace(/^the\s+/i, '').trim();
}

/** Strip a leading design-holder name ("The Boeing Company", "Airbus Helicopters") from a phrase. */
function stripHolder(inner: string, tcHolder: string): string {
  let rest = inner.replace(/^\s*(?:all |certain )?(?:the\s+)?/i, '');
  const words = holderBase(tcHolder).split(/\s+/).filter(Boolean);
  for (const w of words) {
    const esc = w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/[.,]$/, '');
    const r = rest.match(new RegExp(`^\\s*${esc}[.,]?`, 'i'));
    if (!r) break;
    rest = rest.slice(r[0].length);
  }
  // A parenthetical right after the holder: "(MDHI)", "(type certificate previously held by ...)".
  const m = rest.match(/^\s*\((?:[^()]|\([^()]*\))*\)/);
  if (m) rest = rest.slice(m[0].length);
  return rest;
}

interface ModelHit { models: string[]; start: number; end: number; notes: string[]; rejected: string[] }

/** Find the model list(s) inside one applicability clause. */
export function extractModels(clause: string, tcHolder: string): ModelHit | null {
  const masked = maskParens(clause);
  const hits: ModelHit[] = [];
  const re = /\bModels?\s+/g;
  let mm: RegExpExecArray | null;
  while ((mm = re.exec(masked))) {
    const start = mm.index + mm[0].length;
    // "equipped with Rolls-Royce ... Model Trent 1000 engines" names installed equipment, not the product.
    const prevEnd = hits.length ? hits[hits.length - 1].end : 0;
    if (hits.length && /\b(?:equipped with|with|having)\b[^.;]*$/i.test(masked.slice(prevEnd, mm.index))) continue;
    const restMasked = masked.slice(start);
    const stop = restMasked.search(MODEL_STOP);
    let end = stop >= 0 ? start + stop : clause.length;
    // "...and -P3C; O-540-A1A, -A1A5": a semicolon followed by another designation continues the list.
    for (let g = 0; g < 10; g++) {
      const cont = masked.slice(end).match(/^;\s*(?:and\s+)?(?=[A-Z0-9]{1,6}-[A-Z0-9])/);
      if (!cont) break;
      const s2 = end + cont[0].length;
      const st2 = masked.slice(s2).search(MODEL_STOP);
      end = st2 >= 0 ? s2 + st2 : clause.length;
    }
    const listText = clause.slice(start, end).replace(/;/g, ',');
    if (/^\s*(?:and )?serial number/i.test(listText) || /^\s*affected\b/i.test(listText) || !listText.trim()) continue;
    const exp = expandModelList(listText);
    if (exp.models.length) hits.push({ models: exp.models, start, end, notes: exp.notes, rejected: exp.rejected });
  }
  if (hits.length) {
    return {
      models: hits.flatMap((h) => h.models),
      start: hits[0].start,
      end: hits[hits.length - 1].end,
      notes: hits.flatMap((h) => h.notes),
      rejected: hits.flatMap((h) => h.rejected),
    };
  }
  // No "Model" keyword: "all Airbus Helicopters SA 365 N helicopters", "(RRD) Trent 1000-AE3, ... model engines".
  const lead = masked.match(/applies to /i);
  if (!lead || lead.index === undefined) return null;
  const innerStart = lead.index + lead[0].length;
  const nounRe = new RegExp(`\\b${PRODUCT_NOUN}\\b`, 'gi');
  nounRe.lastIndex = innerStart;
  let nm: RegExpExecArray | null;
  while ((nm = nounRe.exec(masked))) {
    if (nm.index - innerStart > 500) break;
    const innerRaw = clause.slice(innerStart, nm.index);
    const inner = stripHolder(innerRaw, tcHolder);
    if (!inner.trim()) continue; // the noun was part of the holder name ("Airbus Helicopters")
    const offset = innerStart + (innerRaw.length - inner.length);
    let trimmed = inner.trim();
    const modelSuffix = /\s+models?$/i.test(trimmed);
    trimmed = trimmed.replace(/\s+models?$/i, '');
    if ((trimmed.length > 60 && !modelSuffix) || /\b(?:part number|P\/N|identified|listed|serial)\b/i.test(trimmed)) return null;
    const holderWords = new Set(holderBase(tcHolder).toUpperCase().replace(/[.,]/g, '').split(/\s+/));
    const exp = expandModelList(trimmed);
    exp.models = exp.models.filter((m) => !holderWords.has(m.toUpperCase().replace(/[.,]/g, '')));
    if (!exp.models.length) return null;
    return { models: exp.models, start: offset, end: offset + inner.length, notes: exp.notes, rejected: exp.rejected };
  }
  return null;
}

/**
 * Parse Federal Register dotted-leader model tables ("O-235 ...... -C1, -C1B").
 * Continuation lines are joined; GPO wrapping drops the leading "-" of the first
 * suffix on a continuation line ("-C2C,\n E1,"), so short bare tokens are suffixes.
 */
export function parseModelTable(body: string): string[] {
  const rows: { series: string; items: string }[] = [];
  for (const line of body.split('\n')) {
    if (/^-{10,}$/.test(line.trim()) || /^Table \d/i.test(line) || /\b(?:series|model)\b/i.test(line) && !/\.{4,}/.test(line)) continue;
    const m = line.match(/^\s*([A-Z0-9][A-Z0-9\-/]*)\s*\.{4,}\s*(.*)$/i);
    if (m) { rows.push({ series: m[1].replace(/-$/, ''), items: m[2] }); continue; }
    const last = rows[rows.length - 1];
    if (!last || !line.trim()) continue;
    last.items = /-\s*$/.test(last.items) ? last.items.replace(/\s+$/, '') + line.trim() : `${last.items} ${line.trim()}`;
  }
  const models: string[] = [];
  for (const r of rows) {
    for (const it of r.items.replace(/\((?:[^()]|\([^()]*\))*\)/g, ' ').split(/,\s*|\s+and\s+/)) {
      const t = it.trim().replace(/[.,]$/, '');
      if (!t) continue;
      if (t.startsWith('-')) models.push(r.series + t);
      else if (/^[A-Z][A-Z0-9]{0,5}$/i.test(t)) models.push(`${r.series}-${t}`);
      else if (t.includes('-')) models.push(t);
      else if (/^[A-Z0-9]{1,6}$/i.test(t)) models.push(`${r.series}-${t}`);
    }
  }
  return models;
}

function isModelTable(text: string): boolean {
  const header = text.split('\n').slice(1).find((l) => /model/i.test(l) && !/\.{4,}/.test(l) && !/^Table/i.test(l) && !/^-+$/.test(l));
  return /\.{4,}/.test(text) && !!header && !/\bP\/N\b|part number/i.test(header);
}

// ------------------------------------------------------------------ serials & part numbers

const NUM = '(?=[A-Z0-9\\-/.]*\\d)-?[A-Z0-9][A-Z0-9\\-/.]*';

/**
 * Parse serial-number expressions: lists, ranges ("X through Y"), "up to N",
 * "N and subsequent", multiple segments joined by "and", and "except S/N ...".
 */
export function parseSerials(clause: string): { spec: SerialSpec; start: number; end: number } | null {
  const sm = clause.match(/\b(?:all )?(?:manufacturer )?(?:serial numbers?|S\/Ns?|MSNs?)\b(?:\s*\((?:S\/N|MSN)s?\))?/i);
  if (!sm || sm.index === undefined) return null;
  const s0 = sm.index;
  const isAll = /^all\b/i.test(sm[0].trim());
  const spec: SerialSpec = { all: false, list: [], ranges: [] };
  let pos = s0 + sm[0].length;
  let any = false;
  for (let guard = 0; guard < 40; guard++) {
    const tail = clause.slice(pos, pos + 200);
    const upTo = tail.match(new RegExp(`^\\s*(?:up to and including|up to|through)\\s+(${NUM})`, 'i'));
    const range = tail.match(new RegExp(`^\\s*(?:from\\s+)?(${NUM})\\s*(?:through|to|thru|and up to|-\\s(?=\\d))\\s*(${NUM})(?:\\s*,?\\s*inclusive)?`, 'i'));
    const andSub = tail.match(new RegExp(`^\\s*(${NUM})\\s+and (?:subsequent|on|higher|later)`, 'i'));
    const lower = tail.match(new RegExp(`^\\s*(?:higher than|greater than|above)\\s+(${NUM})`, 'i'));
    const single = tail.match(new RegExp(`^\\s*(${NUM})(?![\\w/])`, 'i'));
    let used = 0;
    if (upTo) { spec.ranges.push({ to: clean(upTo[1]), inclusive: true }); used = upTo[0].length; }
    else if (range) { spec.ranges.push({ from: clean(range[1]), to: clean(range[2]), inclusive: true }); used = range[0].length; }
    else if (andSub) { spec.ranges.push({ from: clean(andSub[1]), inclusive: true }); used = andSub[0].length; }
    else if (lower) { spec.ranges.push({ from: clean(lower[1]), inclusive: false }); used = lower[0].length; }
    else if (single && /\d/.test(single[1])) { spec.list.push(clean(single[1])); used = single[0].length; }
    if (!used) break;
    any = true;
    pos += used;
    const cont = clause.slice(pos).match(new RegExp(`^\\s*(?:inclusive\\b)?\\s*(?:,\\s*(?:and\\s+|or\\s+)?|\\s+(?:and|or)\\s+)(?:(?:serial numbers?|S\\/Ns?|MSNs?)\\s+)?(?=(?:up to|through)\\s|${NUM}(?![\\w/]))`, 'i'));
    if (!cont) {
      const incl = clause.slice(pos).match(/^\s*,?\s*inclusive\b/i);
      if (incl) pos += incl[0].length;
      break;
    }
    pos += cont[0].length;
  }
  if (!any && !isAll) return null;
  if (isAll && spec.ranges.length === 0 && spec.list.length === 0) spec.all = true;
  // "except S/N 1383 and 1388"
  const ex = clause.slice(pos).match(/^\s*,?\s*(?:except|excluding)\s+(?:serial numbers?|S\/Ns?|MSNs?)\s+([A-Z0-9\-/.]+(?:\s*,\s*(?:and )?[A-Z0-9\-/.]+|\s+and\s+[A-Z0-9\-/.]+)*)/i);
  if (ex) {
    spec.excluded = ex[1].split(/\s*,\s*(?:and )?|\s+and\s+/).map(clean).filter((x) => /\d/.test(x));
    pos += ex[0].length;
  }
  return { spec, start: s0, end: pos };
}

function clean(x: string): string {
  return x.trim().replace(/[.,;]$/, '');
}

/** Part-number token; "X" runs are wildcards ("2057-11XXXXXX"). */
const PN_TOKEN = '(?:P\\/N\\s+)?[A-Z0-9][A-Z0-9\\-./]*(?:[A-Z0-9]|\\(\\s*\\))(?:\\s*\\((?:[^()]|\\([^()]*\\))*\\))?';

export function extractPartNumbers(text: string, from = 0): { pns: string[]; start: number; end: number } | null {
  const re = /\b(?:part numbers?(?:\s*\(P\/Ns?\))?|P\/Ns?)\s+/gi;
  re.lastIndex = from;
  const m = re.exec(text);
  if (!m) return null;
  const after = text.slice(m.index + m[0].length);
  const listRe = new RegExp(`^(${PN_TOKEN}(?:\\s*,\\s*(?:and |or )?${PN_TOKEN}|\\s+(?:and|or)\\s+${PN_TOKEN})*)`, 'i');
  const lm = after.match(listRe);
  if (!lm) return null;
  const pns = lm[1]
    .replace(/\(\s*\)/g, '*')                       // "011-02571-0( )" = any dash number -> wildcard
    .replace(/\((?:[^()]|\([^()]*\))*\)/g, '')
    .split(/\s*,\s*(?:and |or )?|\s+(?:and|or)\s+/)
    .map((x) => x.replace(/^P\/N\s+/i, '').trim())
    .flatMap(expandSlashSuffixes)
    .filter((x) => /\d/.test(x));
  if (!pns.length) return null;
  return { pns, start: m.index, end: m.index + m[0].length + lm[1].length };
}

/** "369H7531-9/-11/-13" -> 369H7531-9, 369H7531-11, 369H7531-13 (a "/-" introduces another dash number). */
export function expandSlashSuffixes(pn: string): string[] {
  if (!/\/-/.test(pn)) return [pn];
  const [first, ...rest] = pn.split('/');
  const base = first.includes('-') ? first.slice(0, first.lastIndexOf('-')) : first;
  return [first, ...rest.map((r) => (r.startsWith('-') ? base + r : r))];
}

/** Part numbers listed in a P/N table (uses the column whose header is "P/N"). */
function tablePartNumbers(text: string): string[] {
  const out: string[] = [];
  const lines = text.split('\n');
  const header = lines.find((l) => /\bP\/N\b|part number/i.test(l) && !/\.{4,}/.test(l) && !/^Table/i.test(l));
  const firstCol = header ? /^\s*(?:P\/N|Part number)/i.test(header) : false;
  for (const line of lines) {
    if (!/\.{4,}/.test(line)) continue;
    const toks = line.split(/\.{2,}|\s{2,}/).map((t) => t.trim()).filter(Boolean);
    const cand = firstCol ? toks[0] : toks[toks.length - 1];
    if (cand && /\d/.test(cand) && /^[A-Z0-9][A-Z0-9\-./]+$/i.test(cand) && !/^\d{1,2}\/\d{1,2}\/\d{4}/.test(cand)) out.push(cand);
  }
  return out;
}

// ------------------------------------------------------------------ conditions

function conditionsFromClause(clause: string, base: number, paragraph: string): { conditions: Condition[]; consumed: [number, number][] } {
  const conditions: Condition[] = [];
  const consumed: [number, number][] = [];
  // Part installed / part serials (possibly several P/N lists in one clause).
  let from = 0;
  for (let guard = 0; guard < 6; guard++) {
    const pn = extractPartNumbers(clause, from);
    if (!pn) break;
    from = pn.end;
    const after = clause.slice(pn.end, pn.end + 220);
    const sn = parseSerials(after);
    const snNear = sn && sn.start < 40 ? sn : null;
    const window = clause.slice(Math.max(0, pn.start - 160), Math.min(clause.length, pn.end + 120));
    const pre = clause.slice(Math.max(0, pn.start - 120), pn.start);
    const exclusion = /\b(?:does not apply|except|excluding|not affected)\b/i.test(pre);
    const cond: Condition = {
      kind: snNear ? 'PART_SERIAL' : 'PART_INSTALLED',
      exclusion,
      partNumbers: pn.pns,
      text: window.trim(),
      span: span(base, pn.start, pn.end, paragraph),
    };
    let condEnd = pn.end;
    if (snNear) {
      cond.serials = snNear.spec;
      condEnd = pn.end + snNear.end;
      cond.span = span(base, pn.start, condEnd, paragraph);
    }
    const mfg = clause.match(new RegExp(`(?:manufactured|dated) (?:between|from) (${DATE}),? (?:to|and|through) (${DATE})`));
    if (mfg) {
      cond.kind = 'DATE_OF_MANUFACTURE';
      cond.dateFrom = parseUsDate(mfg[1]);
      cond.dateTo = parseUsDate(mfg[2]);
    }
    conditions.push(cond);
    // Consume the descriptive lead-in ("with an installed ... blade having") and trailing "installed".
    const lead = clause.slice(Math.max(0, pn.start - 160), pn.start);
    const leadMasked = maskParens(lead);
    let w = Math.max(leadMasked.lastIndexOf(' with '), leadMasked.lastIndexOf('equipped with '));
    if (w < 0) w = leadMasked.lastIndexOf(' having ');
    if (w >= 0 && /[;.]/.test(leadMasked.slice(w))) w = -1;
    let leadStart = w >= 0 ? pn.start - lead.length + w : pn.start;
    // Extend over "that are equipped" / "which have" / "equipped" just before the connector.
    const pre2 = clause.slice(Math.max(0, leadStart - 40), leadStart).match(/(?:\b(?:that|which)\s+(?:are|is|have|has|were|was)\s+)?(?:equipped|fitted)?\s*$/i);
    if (pre2 && pre2[0].trim()) leadStart -= pre2[0].length;
    const trail = clause.slice(condEnd).match(new RegExp(`^[\\s,]*(?:installed|that (?:was|were) manufactured [^.;]*?\\d{4})?`, 'i'));
    consumed.push([leadStart, condEnd + (trail ? trail[0].length : 0)]);
    if (mfg && mfg.index !== undefined) consumed.push([mfg.index, mfg.index + mfg[0].length]);
  }
  if (/\.{4,}/.test(clause) && /\bP\/N\b|part number/i.test(clause) && !isModelTable(clause)) {
    const tp = tablePartNumbers(clause);
    if (tp.length) {
      conditions.push({ kind: 'PART_INSTALLED', exclusion: false, partNumbers: tp, text: 'Part numbers listed in table to paragraph (c)', span: span(base, 0, clause.length, paragraph) });
      const t0 = clause.search(/\n/);
      consumed.push([t0 >= 0 ? t0 : 0, clause.length]);
    }
  }
  // Modification / SB embodied (or not)
  const modRe = /\b(?:on which|with|that have|having|unless|except those (?:on which|with))\b[^.;]*?\b((?:Airbus |Boeing |ATR |Embraer )?(?:modification|mod\.?|Service Bulletin|SB|production modification)\s*\(?(?:mod\)?\s*)?[A-Z0-9][A-Z0-9\-./]*)[^.;]*?\b(embodied|incorporated|done|accomplished|applied)\b/gi;
  let mm: RegExpExecArray | null;
  while ((mm = modRe.exec(clause))) {
    const pre = clause.slice(Math.max(0, mm.index - 60), mm.index + mm[0].length);
    const negated = /\bnot\b|\bunless\b|\bexcept\b|\bdoes not apply\b/i.test(pre);
    conditions.push({
      kind: negated ? 'MOD_NOT_EMBODIED' : 'MOD_EMBODIED',
      exclusion: /\bexcept\b|\bdoes not apply\b|\bunless\b/i.test(pre),
      identifiers: [mm[1].replace(/\s+/g, ' ').trim()],
      text: mm[0].trim(),
      span: span(base, mm.index, mm.index + mm[0].length, paragraph),
    });
    consumed.push([mm.index, mm.index + mm[0].length]);
  }
  // STC installed: "modified by STC SR00223IB", "that have ... STC No. SA01795CH installed".
  const stcRe = /\b(?:modified (?:by|in accordance with)|that have|having|with)\s+(?:[A-Z][\w,.\- ]{0,40}?\s)?(?:(?:FAA )?Supplemental Type Certificate \(STC\)|STC)\s+(?:No\.\s*)?([A-Z]{2}\d{4,6}[A-Z]{2,3})(?:\s+installed)?/g;
  while ((mm = stcRe.exec(clause))) {
    const tail = clause.slice(mm.index + mm[0].length, mm.index + mm[0].length + 30);
    if (/^\s*,?\s*with or without/i.test(tail)) {
      // "with or without X" does not narrow applicability on X.
    }
    conditions.push({
      kind: 'STC_INSTALLED',
      exclusion: /\bexcept\b|\bdoes not apply\b/i.test(clause.slice(Math.max(0, mm.index - 60), mm.index)),
      identifiers: [`STC ${mm[1]}`],
      text: mm[0].trim(),
      span: span(base, mm.index, mm.index + mm[0].length, paragraph),
    });
    consumed.push([mm.index, mm.index + mm[0].length]);
  }
  // Delivery / manufacture dates on the product itself.
  const dm = clause.match(new RegExp(`\\b(?:that were |with an? (?:helicopter|airplane|aircraft) )?(delivered|manufactured|manufacture date|(?:original (?:export )?(?:certificate of airworthiness|airworthiness certificate)[^.;]{0,80}?)issued) (before|after|on or before|on or after|prior to) (${DATE})`, 'i'));
  if (dm && dm.index !== undefined && !conditions.some((c) => c.kind === 'DATE_OF_MANUFACTURE')) {
    const d = parseUsDate(dm[3]);
    const before = /before|prior/i.test(dm[2]);
    conditions.push({
      kind: 'DATE_OF_MANUFACTURE',
      exclusion: false,
      dateFrom: before ? undefined : d,
      dateTo: before ? d : undefined,
      dateEvent: /deliver/i.test(dm[1]) ? 'delivery' : /certificate/i.test(dm[1]) ? 'certificate' : 'manufacture',
      text: dm[0],
      span: span(base, dm.index, dm.index + dm[0].length, paragraph),
    });
    consumed.push([dm.index, dm.index + dm[0].length]);
  }
  // "equipped with X" / "that have an X installed" without a P/N -> configuration condition (needs data)
  if (!conditions.some((c) => c.kind === 'PART_INSTALLED' || c.kind === 'PART_SERIAL' || c.kind === 'STC_INSTALLED')) {
    const eq = clause.match(/\bequipped with ([^,.;]+)|\bthat have (?:an? )?([^,.;]+?) installed\b/i);
    if (eq && eq.index !== undefined) {
      conditions.push({ kind: 'EQUIPPED_WITH', exclusion: false, identifiers: [(eq[1] ?? eq[2]).trim()], text: eq[0], span: span(base, eq.index, eq.index + eq[0].length, paragraph) });
      consumed.push([eq.index, eq.index + eq[0].length]);
    }
  }
  return { conditions, consumed };
}

// ------------------------------------------------------------------ main

const BOILERPLATE = [
  /certificated in any category/gi,
  /certified in any category/gi,
  /This AD applies to/gi,
  /(?:as )?(?:identified|specified|listed) in paragraphs? \(c\)(?:\(\d+\))?(?:[\s,]*(?:and|through|or)?\s*(?:\(c\))?\(\d+\))*\s+of this AD/gi,
  /\bwith or without [^,.;]+/gi,
  /\bmodel and serial number (?:airplanes|helicopters|engines)\b/gi,
  /\((?:type certificate|TC) previously held by(?:[^()]|\([^()]*\))*\)/gi,
];

const STC_INFO = /Installation of (?:Supplemental Type Certificate \(STC\) |STC )?[A-Z0-9, and]+ does not affect the ability to accomplish the actions required by this AD[\s\S]*?14 CFR 39\.17\.?/i;

function splitClauses(body: string): { text: string; offset: number; label?: string }[] {
  const lines = body.split('\n');
  const out: { text: string; offset: number; label?: string }[] = [];
  let off = 0;
  const push = (text: string, offset: number) => {
    // Split inline "(1) ... (2) ..." sub-items.
    const parts: { t: string; o: number }[] = [];
    const re = /(?:^|\s)\((\d{1,2})\)\s+(?=[A-Z])/g;
    let last = 0;
    let m: RegExpExecArray | null;
    const cuts: number[] = [];
    while ((m = re.exec(text))) cuts.push(m.index + (m[0].startsWith(' ') ? 1 : 0));
    // "...up to 1999; and Model MBB-BK 117 C-2 ... all S/Ns" is a separate group.
    const re2 = /[;,]\s*and\s+(?=Models?\s)/g;
    while ((m = re2.exec(text))) cuts.push(m.index + m[0].length);
    cuts.sort((a, b) => a - b);
    for (const c of cuts) {
      if (c > last) parts.push({ t: text.slice(last, c), o: offset + last });
      last = c;
    }
    parts.push({ t: text.slice(last), o: offset + last });
    for (const p of parts) {
      if (!p.t.trim()) continue;
      const lm = p.t.match(/^\((\d{1,2}|[ivx]+)\)\s+/);
      out.push({ text: p.t, offset: p.o, label: lm ? `(${lm[1]})` : undefined });
    }
  };
  let inTable = false;
  for (const line of lines) {
    const tableish = TABLEISH.test(line) || /^Table \d/i.test(line) || /^(?:Engine|Model|Aircraft|Part|P\/N)\b.*\b(?:model|P\/N|series|part|date)\b/i.test(line);
    if (tableish) inTable = true;
    else if (/^\(\d{1,2}\)\s|^Note\b|^(?:If|This AD)\b/.test(line) || line.length > 90) inTable = false;
    if ((tableish || inTable) && out.length) {
      out[out.length - 1].text += '\n' + line;
    } else {
      push(line, off);
    }
    off += line.length + 1;
  }
  return out;
}
const TABLEISH = /\.{4,}|-{10,}/;

export function parseApplicability(ad: AdDocument): ApplicabilityRule {
  const para = ad.paragraphs.find((p) => p.letter === 'c' && /applicab/i.test(p.heading)) ?? ad.paragraphs.find((p) => p.letter === 'c');
  const rule: ApplicabilityRule = {
    adNumber: ad.adNumber,
    productType: ad.productType,
    tcHolder: ad.tcHolder,
    groups: [],
    references: [],
    conditions: [],
    span: para ? para.span : { start: 0, end: 0 },
    unparsed: [],
    notes: [],
  };
  const subj = ad.paragraphs.find((p) => /^subject$/i.test(p.heading.trim()));
  if (subj) {
    const m = subj.body.match(/Code (\d{2})[,:]?\s*([^.\n]+)/i);
    rule.subject = (m ? `ATA ${m[1]} ${m[2]}` : subj.body.split('\n')[0]).replace(/\s+/g, ' ').trim().slice(0, 80);
  }
  if (!para) {
    rule.notes.push('No applicability paragraph; every asset will need review.');
    rule.unparsed.push({ text: 'Applicability paragraph not found', span: { start: 0, end: 0 } });
    return rule;
  }
  const base = para.span.start;
  const body = para.body;
  rule.references = findReferences(body, base);
  // The subject of paragraph (c) outranks a truncated title: "applies to the McCauley ... governors".
  const subject = body.match(/applies to (.{0,160}?)\b(governors?|magnetos?|seats?|altimeters?|transponders?|autopilots?|pumps?|valves?|actuators?|batteries|emergency locator transmitters?|fire extinguishers?|hoses?|cylinders?|turbochargers?|wheels?|brakes?|airplanes|helicopters|engines|propellers|gliders|balloons)\b/i);
  if (subject && /^(?:governor|magneto|seat|altimeter|transponder|autopilot|pump|valve|actuator|batter|emergency|fire|hose|cylinder|turbocharger|wheel|brake)/i.test(subject[2]) && !/\b(?:airplanes|helicopters|engines)\b/i.test(subject[1])) {
    rule.productType = 'appliance';
    rule.notes.push(`Product type from paragraph (c): ${subject[2]}`);
  }

  const clauses = splitClauses(body);
  const aliasNotes: { from: string; to: string }[] = [];

  for (const c of clauses) {
    const text = c.text;
    const cbase = base + c.offset;
    if (/^Note \d* ?to paragraph/i.test(text)) {
      const aliasRe = /with an? ([A-Z0-9][A-Z0-9 \-+/]*?) designation are (?:Model )?([A-Z0-9][A-Z0-9 \-+/]*?) (?:helicopters|airplanes|engines)/g;
      let am: RegExpExecArray | null;
      let isAlias = false;
      while ((am = aliasRe.exec(text))) { aliasNotes.push({ from: am[1].trim(), to: am[2].trim() }); isAlias = true; }
      rule.notes.push(`Note: ${text.slice(0, 200)}`);
      // A note that narrows applicability (e.g. "only riveted brackets are affected") must be read by a human.
      const narrowing = /\b(?:only|not affected|not applicable|does not apply|are affected|is affected|applies only|excluded?|unless|riveted|installed)\b/i.test(text) && !/may also be identified as|designation are/i.test(text);
      if (!isAlias && narrowing) rule.unparsed.push({ text: `Note: ${text.slice(0, 200)}`, span: span(cbase, 0, text.length) });
      continue;
    }
    const consumed: [number, number][] = [];
    const mark = (s: number, e: number) => consumed.push([s, e]);
    const stc = text.match(STC_INFO);
    if (stc && stc.index !== undefined) {
      rule.notes.push('STC installation does not affect the required actions (informational, not an applicability condition).');
      mark(stc.index, stc.index + stc[0].length);
    }
    for (const re of BOILERPLATE) {
      re.lastIndex = 0;
      let bm: RegExpExecArray | null;
      while ((bm = re.exec(text))) mark(bm.index, bm.index + bm[0].length);
    }
    for (const r of rule.references) {
      const rs = r.span.start - cbase;
      if (rs >= 0 && rs < text.length) {
        // include the lead-in "as identified in" / "identified as Group 3 in"
        const lead = text.slice(Math.max(0, rs - 60), rs).match(/(?:,\s*)?(?:as )?identified (?:as [^,]{1,30}? )?in\s*$/i);
        mark(lead ? rs - lead[0].length : rs, r.span.end - cbase);
        // trailing "(EASA AD 2025-0150)" short-form
        const tail = text.slice(r.span.end - cbase).match(/^\s*\([^()]{0,60}\)/);
        if (tail) mark(r.span.end - cbase, r.span.end - cbase + tail[0].length);
      }
    }
    const textNoStc = stc && stc.index !== undefined ? text.slice(0, stc.index) + ' '.repeat(stc[0].length) + text.slice(stc.index + stc[0].length) : text;

    const isExclusionClause = /\b(?:does not apply|not applicable|is not affected|are not affected)\b/i.test(textNoStc) && !/\bapplies to\b/i.test(textNoStc);
    const models = isExclusionClause ? null : extractModels(textNoStc, ad.tcHolder);
    let tableModels: string[] = [];
    if (isModelTable(textNoStc)) tableModels = parseModelTable(textNoStc);

    const { conditions, consumed: cc } = conditionsFromClause(textNoStc, cbase, '(c)' + (c.label ?? ''));
    cc.forEach(([s, e]) => mark(s, e));

    if (isExclusionClause) {
      conditions.forEach((x) => (x.exclusion = true));
      if (conditions.length === 0) rule.unparsed.push({ text: text.trim(), span: span(cbase, 0, text.length) });
      else rule.conditions.push(...conditions);
      continue;
    }
    if (/cannot be determined, this AD is applicable/i.test(text)) {
      rule.notes.push('AD states: if the date of manufacture cannot be determined, the AD applies.');
      const m = text.match(/If the date of manufacture[^.]*cannot be determined, this AD is applicable\./i);
      if (m && m.index !== undefined) mark(m.index, m.index + m[0].length);
      const m2 = text.match(new RegExp(`If the [^.]*installed prior to (${DATE}), this AD is not applicable\\.`, 'i'));
      if (m2 && m2.index !== undefined) mark(m2.index, m2.index + m2[0].length);
      conditions.forEach((x) => { if (x.kind === 'DATE_OF_MANUFACTURE') x.ifUnknown = 'APPLIES'; });
    }

    // Model exclusions: "except for Model 737-200 and -200C series airplanes"
    const excludedModels: string[] = [];
    const exm = maskParens(textNoStc).match(/\bexcept (?:for )?(?:the )?Models? ([^;.]*?)(?:series )?(?:airplanes|helicopters|engines)\b/i);
    if (exm && exm.index !== undefined) {
      excludedModels.push(...expandModelList(exm[1]).models);
      mark(exm.index, exm.index + exm[0].length);
    }

    let modelList = [...(models?.models ?? []), ...tableModels];
    if (models && exm && exm.index !== undefined && models.start > exm.index) modelList = tableModels; // the only "Model" was the exclusion
    if (models) mark(models.start, models.end);
    if (models?.notes.length) rule.notes.push(...models.notes);
    if (models?.rejected.length) rule.unparsed.push(...models.rejected.map((r) => ({ text: `Unrecognised model token: ${r}`, span: span(cbase, models.start, models.end) })));
    if (tableModels.length) {
      const t0 = textNoStc.indexOf('\n');
      if (t0 >= 0) mark(t0, textNoStc.length);
      const tref = textNoStc.match(/(?:identified|listed) in table \d+ to paragraph \(c\) of this AD/i);
      if (tref && tref.index !== undefined) mark(tref.index, tref.index + tref[0].length);
    }

    // Per-model serials in a parenthetical: "S-61NM (serial number (S/N) 61454)".
    const modelSerials: Record<string, SerialSpec> = {};
    let snText = textNoStc;
    const pmRe = /([A-Z0-9][A-Z0-9\-/+ ]{1,25}?)\s+\(((?:serial numbers?|S\/Ns?|MSNs?)\b(?:[^()]|\([^()]*\))*)\)/g;
    let pm: RegExpExecArray | null;
    while ((pm = pmRe.exec(textNoStc))) {
      const ps = parseSerials(pm[2]);
      const mdl = (models?.models ?? []).find((x) => modelKey(x) === modelKey(pm![1].trim().split(/\s+(?=[A-Z0-9-]+$)/).pop() ?? '') || modelKey(pm![1]).endsWith(modelKey(x)));
      if (ps && mdl) {
        modelSerials[modelKey(mdl)] = ps.spec;
        const ps0 = pm.index + pm[0].indexOf('(');
        snText = snText.slice(0, ps0) + ' '.repeat(pm[0].length - pm[0].indexOf('(')) + snText.slice(ps0 + pm[0].length - pm[0].indexOf('('));
        mark(ps0, pm.index + pm[0].length);
      }
    }
    // Narrowing parentheticals that were dropped from model names ("(604 Variant)").
    const varRe = /\((?:[^()]*\b(?:Variants?|serial|S\/N|mod(?:ification)?|configuration|equipped|with)\b[^()]*)\)/gi;
    let vm: RegExpExecArray | null;
    while ((vm = varRe.exec(snText))) {
      if (/\bVariants?\b/i.test(vm[0])) rule.unparsed.push({ text: `Model qualifier ${vm[0]} (variant is not a separate TC model; confirm)`, span: span(cbase, vm.index, vm.index + vm[0].length) });
    }
    // Serials apply to the product unless consumed as part serials.
    let serials = emptySerials(true);
    const sn = parseSerials(snText);
    const snIsPart = sn && conditions.some((x) => x.kind === 'PART_SERIAL' && x.span.start - cbase <= sn.start && x.span.end - cbase >= sn.end);
    if (sn && !snIsPart) {
      serials = sn.spec;
      // "serial numbers -0012 through -0051" inherit the model prefix (408-0012).
      const m0 = modelList[0];
      if (m0) {
        const fix = (s?: string) => (s && s.startsWith('-') ? m0 + s : s);
        serials.list = serials.list.map((x) => fix(x) as string);
        serials.ranges = serials.ranges.map((r) => ({ ...r, from: fix(r.from), to: fix(r.to) }));
      }
      mark(sn.start, sn.end);
    }

    if (modelList.length > 0) {
      const g: ApplicabilityGroup = {
        label: c.label,
        models: dedupe(modelList),
        serials,
        conditions,
        span: span(cbase, 0, text.length, '(c)' + (c.label ?? '')),
      };
      if (excludedModels.length) g.excludedModels = excludedModels;
      if (Object.keys(modelSerials).length) g.modelSerials = modelSerials;
      rule.groups.push(g);
    } else if (conditions.length) {
      rule.conditions.push(...conditions);
    } else if (sn && !snIsPart && rule.groups.length) {
      // A serial-only sub-item narrows the previous group.
      rule.groups[rule.groups.length - 1].serials = serials;
    }

    const leftover = remainder(text, consumed);
    for (const piece of leftover) {
      const t = piece.text.replace(/^[\s,;.:()\d]+|[\s,;.:]+$/g, '');
      if (t.length < 4) continue;
      if (RESTRICTIVE.test(t)) rule.unparsed.push({ text: t, span: span(cbase, piece.start, piece.end) });
    }
  }

  for (const a of aliasNotes) {
    for (const g of rule.groups) {
      if (g.models.some((m) => modelKey(m) === modelKey(a.to)) && !g.models.some((m) => modelKey(m) === modelKey(a.from))) g.models.push(a.from);
    }
  }
  if (rule.groups.length === 0 && rule.conditions.length === 0) {
    rule.notes.push('No model list recognised.');
    rule.unparsed.push({ text: 'No model list recognised in paragraph (c)', span: rule.span });
  }
  return rule;
}

function dedupe(a: string[]): string[] {
  const seen = new Set<string>();
  return a.filter((x) => {
    const k = modelKey(x);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

function remainder(text: string, consumed: [number, number][]): { text: string; start: number; end: number }[] {
  const mask = new Array<boolean>(text.length).fill(false);
  for (const [s, e] of consumed) for (let i = Math.max(0, s); i < Math.min(text.length, e); i++) mask[i] = true;
  const out: { text: string; start: number; end: number }[] = [];
  let i = 0;
  while (i < text.length) {
    if (mask[i]) { i++; continue; }
    const s = i;
    while (i < text.length && !mask[i]) i++;
    out.push({ text: text.slice(s, i), start: s, end: i });
  }
  return out;
}
