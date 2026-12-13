import type { AdDocument, AdParagraph, ProductType } from './types';

const ENTITIES: Record<string, string> = {
  '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&#160;': ' ', '&nbsp;': ' ',
};

/** Strip the Federal Register HTML wrapper, entities and page markers. */
export function stripFederalRegisterWrapper(raw: string): string {
  let t = raw;
  const pre = t.match(/<pre>([\s\S]*?)<\/pre>/i);
  if (pre) t = pre[1];
  t = t.replace(/<[^>]+>/g, '');
  t = t.replace(/&#(\d+);/g, (_m, d: string) => String.fromCharCode(Number(d)));
  t = t.replace(/&[a-z]+;|&#\d+;/gi, (m) => ENTITIES[m] ?? ' ');
  t = t.replace(/\r\n?/g, '\n');
  // Page markers sit on their own line between blank lines.
  t = t.replace(/\n?\s*\[\[Page \d+\]\]\s*\n?/g, '\n');
  // FR plain text uses `` '' for quotes.
  t = t.replace(/``/g, '"').replace(/''/g, '"');
  // GPO bracket entities: "R[eacute]gional" -> "Régional".
  t = t.replace(/\[([A-Za-z])(acute|grave|circ|tilde|uml|cedil|ring)\]/g, (_m, ch: string, acc: string) =>
    (ch + ({ acute: '\u0301', grave: '\u0300', circ: '\u0302', tilde: '\u0303', uml: '\u0308', cedil: '\u0327', ring: '\u030A' } as Record<string, string>)[acc]).normalize('NFC'));
  t = t.replace(/\[szlig\]/g, 'ß').replace(/\[deg\]/g, '°').replace(/\[mu\]/g, 'µ').replace(/\[middot\]/g, '·').replace(/\[ndash\]|\[mdash\]/g, '-');
  return t;
}

const TABLE_LINE = /\.{4,}|-{10,}|^\s*\|/;

/**
 * Re-flow hard-wrapped Federal Register text into one line per logical
 * paragraph. A new block starts at an indented line, at a paragraph heading
 * "(x) Heading", or at a table line. Lines ending with "-" are joined without
 * a space (the FR wraps "737-700, -" / "700C").
 */
export function reflow(text: string): string {
  const lines = text.split('\n');
  const out: string[] = [];
  let cur = '';
  const flush = () => {
    if (cur.trim()) out.push(cur.replace(/[ \t]+/g, ' ').trim());
    cur = '';
  };
  for (const line of lines) {
    if (!line.trim()) {
      flush();
      continue;
    }
    const isHeading = /^\s{0,2}\([a-z]{1,2}\)\s+\S/.test(line) && !/[.;:]\s*$/.test(line) && line.trim().length < 90;
    const isIndented = /^\s{3,}\S/.test(line);
    const isTable = TABLE_LINE.test(line);
    if (isHeading || isIndented || isTable) {
      flush();
      cur = line;
      if (isHeading || isTable) flush();
      continue;
    }
    if (!cur) {
      cur = line;
    } else if (/[A-Za-z0-9]-$/.test(cur.trimEnd()) || /\s-$/.test(cur.trimEnd())) {
      cur = cur.trimEnd() + line.trimStart();
    } else {
      cur = cur.trimEnd() + ' ' + line.trimStart();
    }
  }
  flush();
  return out.join('\n');
}

const MONTHS: Record<string, number> = {
  january: 1, february: 2, march: 3, april: 4, may: 5, june: 6, july: 7, august: 8, september: 9, october: 10, november: 11, december: 12,
};

/** "December 15, 2026" -> "2026-12-15" */
export function parseUsDate(s: string): string | undefined {
  const m = s.match(/(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{1,2}),\s*(\d{4})/i);
  if (!m) return undefined;
  const mm = MONTHS[m[1].toLowerCase()];
  return `${m[3]}-${String(mm).padStart(2, '0')}-${m[2].padStart(2, '0')}`;
}

export function productTypeFromTitle(title: string): ProductType {
  // The product noun is the LAST one in the title ("Safran Helicopter Engines" -> engines; "Airbus Helicopters" -> helicopters).
  const t = title.toLowerCase();
  const nouns: [RegExp, ProductType][] = [[/\b(?:governors?|magnetos?|seats?|harness(?:es)?|altimeters?|transponders?|autopilots?|pumps?|valves?|actuators?|batteries|emergency locator transmitters?|fire extinguishers?|oxygen|displays?|avionics|appliances?|cylinders?|turbochargers?|starter[- ]generators?|wheels?|brakes?|hoses?|fuel (?:controls?|nozzles?)|engine (?:controls?|indicat\w+))\b/g, 'appliance'], [/airplanes?\b|aeroplanes?\b/g, 'airplane'], [/helicopters?\b|rotorcraft/g, 'helicopter'], [/engines?\b/g, 'engine'], [/propellers?\b/g, 'propeller'], [/gliders?\b|sailplanes?/g, 'glider'], [/balloons?\b/g, 'balloon']];
  let best: { at: number; type: ProductType } | undefined;
  for (const [re, type] of nouns) {
    for (const m of t.matchAll(re)) if (!best || (m.index ?? 0) > best.at) best = { at: m.index ?? 0, type };
  }
  if (best) return best.type;
  return t.includes('airworthiness directives') ? 'appliance' : 'unknown';
}

export interface NormalizeMeta {
  title?: string;
  frDocumentNumber?: string;
  publicationDate?: string;
  effectiveDate?: string;
  sourceUrl?: string;
}

/**
 * Normalise a Federal Register AD final rule into an AdDocument. Only the
 * regulatory text (the AD itself, starting at its heading line) is kept; the
 * preamble (discussion, comments, costs) is discarded.
 */
export function normalizeAd(raw: string, meta: NormalizeMeta = {}): AdDocument {
  const warnings: string[] = [];
  const flat = reflow(stripFederalRegisterWrapper(raw));
  const title = meta.title ?? (flat.match(/Airworthiness Directives;[^\n]*/)?.[0] ?? 'Airworthiness Directive');

  // Locate the AD heading after the amendatory instruction.
  const amendIdx = Math.max(flat.search(/PART 39\s*-+\s*AIRWORTHINESS DIRECTIVES/i), 0);
  const tail = flat.slice(amendIdx);
  const head = tail.match(/(?:\n|directive:\s*|AD:\s*)(\d{4}-\d{2}-\d{2})(?:\s+|--)([^\n]*?):\s*(Amendment[^\n]*)/);
  let adNumber = '';
  let tcHolder = '';
  let amendment: string | undefined;
  let docket: string | undefined;
  let start = 0;
  if (head && head.index !== undefined) {
    adNumber = head[1];
    tcHolder = head[2].trim();
    amendment = head[3].match(/Amendment\s+(39-\d+)/)?.[1];
    docket = head[3].match(/Docket No\.\s*(FAA-\d{4}-\d+)/)?.[1];
    start = amendIdx + head.index + head[0].indexOf(head[1]);
  } else {
    warnings.push('AD heading line not found; using full text.');
  }
  let text = flat.slice(start);
  // Cut the signature block / FR filing footer.
  const end = text.search(/\n\s*Issued (?:in [^\n]*?)?on [A-Z][a-z]+ \d{1,2}, \d{4}\.|\n\[FR Doc\./);
  if (end > 0) text = text.slice(0, end);

  const paragraphs = splitParagraphs(text);
  if (!paragraphs.find((p) => p.letter === 'c')) warnings.push('No (c) Applicability paragraph found.');

  const effPara = paragraphs.find((p) => /effective date/i.test(p.heading));
  const effectiveDate = meta.effectiveDate ?? (effPara ? parseUsDate(effPara.body) : undefined);
  if (!effectiveDate) warnings.push('Effective date not found.');

  return {
    adNumber,
    frDocumentNumber: meta.frDocumentNumber ?? flat.match(/\[FR Doc No: ([\d-]+)\]/)?.[1],
    title,
    tcHolder,
    amendment,
    docket,
    effectiveDate,
    publicationDate: meta.publicationDate,
    sourceUrl: meta.sourceUrl,
    productType: productTypeFromTitle(title),
    text,
    paragraphs,
    warnings,
  };
}

/** Split AD regulatory text into lettered paragraphs "(a) Effective Date" ... */
export function splitParagraphs(text: string): AdParagraph[] {
  const re = /^\(([a-z]{1,2})\)\s+([^\n]+)$/gm;
  const heads: { letter: string; heading: string; idx: number; bodyStart: number }[] = [];
  let m: RegExpExecArray | null;
  let expect = 'a';
  while ((m = re.exec(text))) {
    // Only accept headings in alphabetical sequence to avoid sub-items like "(i) EASA AD ...".
    if (m[1] !== expect || m[2].trim().length > 80 || /[.,;:]$/.test(m[2].trim())) continue;
    heads.push({ letter: m[1], heading: m[2].trim(), idx: m.index, bodyStart: m.index + m[0].length + 1 });
    expect = nextLetter(expect);
  }
  return heads.map((h, i) => {
    const bodyEnd = i + 1 < heads.length ? heads[i + 1].idx - 1 : text.length;
    const bodyStart = Math.min(h.bodyStart, bodyEnd);
    return {
      letter: h.letter,
      heading: h.heading,
      body: text.slice(bodyStart, bodyEnd),
      span: { start: bodyStart, end: bodyEnd, paragraph: `(${h.letter})` },
    };
  });
}

function nextLetter(l: string): string {
  if (l === 'z') return 'aa';
  if (l.length === 2) return l[0] + String.fromCharCode(l.charCodeAt(1) + 1);
  return String.fromCharCode(l.charCodeAt(0) + 1);
}

/** Stored form of an AD (bundled seed corpus / Forge SQL row). */
export interface StoredAd {
  adNumber: string;
  frDocumentNumber?: string;
  title: string;
  publicationDate?: string;
  effectiveDate?: string;
  sourceUrl?: string;
  /** Regulatory text as produced by normalizeAd (one line per block). */
  text: string;
}

export function toStored(ad: AdDocument): StoredAd {
  return { adNumber: ad.adNumber, frDocumentNumber: ad.frDocumentNumber, title: ad.title, publicationDate: ad.publicationDate, effectiveDate: ad.effectiveDate, sourceUrl: ad.sourceUrl, text: ad.text };
}

/** Rebuild an AdDocument from its stored text without re-flowing. */
export function fromStored(s: StoredAd): AdDocument {
  const head = s.text.match(/^(\d{4}-\d{2}-\d{2})(?:\s+|--)([^\n]*?):\s*(Amendment[^\n]*)/);
  const paragraphs = splitParagraphs(s.text);
  const effPara = paragraphs.find((p) => /effective date/i.test(p.heading));
  return {
    adNumber: s.adNumber,
    frDocumentNumber: s.frDocumentNumber,
    title: s.title,
    tcHolder: head ? head[2].trim() : '',
    amendment: head?.[3].match(/Amendment\s+(39-\d+)/)?.[1],
    docket: head?.[3].match(/Docket No\.\s*(FAA-\d{4}-\d+)/)?.[1],
    effectiveDate: s.effectiveDate ?? (effPara ? parseUsDate(effPara.body) : undefined),
    publicationDate: s.publicationDate,
    sourceUrl: s.sourceUrl,
    productType: productTypeFromTitle(s.title),
    text: s.text,
    paragraphs,
    warnings: [],
  };
}
