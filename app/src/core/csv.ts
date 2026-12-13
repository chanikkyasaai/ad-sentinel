import type { Asset, AssetKind } from './types';

/**
 * Fleet CSV import: tolerant parser + automatic column mapping (with synonyms
 * used by common maintenance-tracking exports), row validation and conversion
 * to Assets. Pure: used by the resolver preview and import.
 */

export type FleetField =
  | 'kind' | 'tail' | 'parentTail' | 'make' | 'model' | 'serialNumber' | 'partNumber' | 'manufactureDate'
  | 'hoursTotal' | 'cyclesTotal' | 'hoursPerDay' | 'cyclesPerDay' | 'modifications' | 'installedParts';

export const FIELD_LABELS: Record<FleetField, string> = {
  kind: 'Item type (aircraft/engine/propeller)', tail: 'Registration (tail)', parentTail: 'Installed on (tail)', make: 'Make / TC holder',
  model: 'Model (TCDS designation)', serialNumber: 'Serial number', partNumber: 'Part number', manufactureDate: 'Manufacture date',
  hoursTotal: 'Total hours (TSN)', cyclesTotal: 'Total cycles / landings', hoursPerDay: 'Hours per day', cyclesPerDay: 'Cycles per day',
  modifications: 'Embodied SBs / mods / STCs', installedParts: 'Installed parts (P/N [S/N])',
};

const SYNONYMS: Record<FleetField, RegExp> = {
  kind: /^(?:item ?type|type|category|asset ?type|kind|component ?type)$/i,
  tail: /^(?:reg(?:istration)?(?: ?(?:no|number|mark))?|tail(?: ?(?:no|number))?|n[- ]?number|aircraft(?: ?reg(?:istration)?)?|a\/c(?: ?reg)?)$/i,
  parentTail: /^(?:installed ?on|parent(?: ?(?:tail|aircraft|reg(?:istration)?))?|on ?aircraft|position ?aircraft)$/i,
  make: /^(?:make|manufacturer|mfr|mfg|oem|tc ?holder|type ?certificate ?holder)$/i,
  model: /^(?:model|type ?designation|tcds ?model|aircraft ?model|engine ?model|model ?(?:no|number))$/i,
  serialNumber: /^(?:s\/?n|serial(?: ?(?:no|number))?|msn|esn|psn|manufacturer ?serial(?: ?number)?)$/i,
  partNumber: /^(?:p\/?n|part(?: ?(?:no|number))?)$/i,
  manufactureDate: /^(?:(?:date of )?manufacture(?:d)?(?: ?date)?|mfg ?date|build ?date|dom|year(?: of manufacture)?)$/i,
  hoursTotal: /^(?:tsn|tt(?:af|sn)?|total ?(?:time|hours)(?: ?(?:in service|tis))?|hours(?: ?total)?|airframe ?hours|fh|flight ?hours)$/i,
  cyclesTotal: /^(?:csn|total ?(?:cycles|landings)|cycles|landings|fc|flight ?cycles)$/i,
  hoursPerDay: /^(?:hours ?(?:per|\/) ?day|fh ?(?:per|\/) ?day|daily ?(?:hours|utili[sz]ation)|utili[sz]ation(?: ?(?:hours|fh))?)$/i,
  cyclesPerDay: /^(?:cycles ?(?:per|\/) ?day|landings ?(?:per|\/) ?day|daily ?(?:cycles|landings))$/i,
  modifications: /^(?:mods?|modifications|(?:sbs?|service ?bulletins?|stcs?|mods?)(?: ?(?:done|embodied|incorporated|complied))?|embodied(?: ?mods)?)$/i,
  installedParts: /^(?:installed ?parts|parts|components|p\/?ns? ?installed)$/i,
};

/** RFC-4180-ish CSV parser (quotes, escaped quotes, CRLF), also accepts ; or tab separators. */
export function parseCsv(text: string): string[][] {
  const firstLine = text.split(/\r?\n/, 1)[0] ?? '';
  const sep = [',', ';', '\t'].map((c) => [c, firstLine.split(c).length] as const).sort((a, b) => b[1] - a[1])[0][0];
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === sep) { row.push(cell.trim()); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell.trim()); cell = '';
      if (row.some((c) => c !== '')) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell.trim());
  if (row.some((c) => c !== '')) rows.push(row);
  return rows;
}

export function autoMap(headers: string[]): Record<number, FleetField | ''> {
  const used = new Set<FleetField>();
  const out: Record<number, FleetField | ''> = {};
  headers.forEach((h, i) => {
    const norm = h.replace(/[_.#()]/g, ' ').replace(/\s+/g, ' ').trim();
    const f = (Object.keys(SYNONYMS) as FleetField[]).find((k) => !used.has(k) && SYNONYMS[k].test(norm));
    out[i] = f ?? '';
    if (f) used.add(f);
  });
  return out;
}

export interface CsvRowResult {
  line: number;
  asset?: Omit<Asset, 'id'> & { parentTail?: string };
  errors: string[];
  warnings: string[];
}

const num = (s: string | undefined) => {
  if (s === undefined || s.trim() === '') return undefined;
  const n = Number(s.replace(/[,\s]/g, ''));
  return Number.isFinite(n) ? n : NaN;
};

function toIsoDate(s: string | undefined): string | undefined | 'bad' {
  if (!s) return undefined;
  const t = s.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return t;
  if (/^\d{4}$/.test(t)) return `${t}-07-01`; // year only: mid-year, flagged as warning
  const us = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (us) return `${us[3]}-${us[1].padStart(2, '0')}-${us[2].padStart(2, '0')}`;
  return 'bad';
}

function kindOf(s: string | undefined, hasParent: boolean): AssetKind {
  const t = (s ?? '').toLowerCase();
  if (/engine|eng\b|powerplant|motor/.test(t)) return 'engine';
  if (/prop/.test(t)) return 'propeller';
  if (/appliance|component|part/.test(t)) return 'appliance';
  if (/aircraft|airplane|aeroplane|helicopter|airframe|a\/c/.test(t)) return 'aircraft';
  return hasParent ? 'engine' : 'aircraft';
}

export function rowsToAssets(rows: string[][], mapping: Record<number, FleetField | ''>, today: string): CsvRowResult[] {
  const idx = (f: FleetField) => Number(Object.keys(mapping).find((k) => mapping[Number(k)] === f) ?? -1);
  const get = (r: string[], f: FleetField) => { const i = idx(f); return i >= 0 ? r[i] : undefined; };
  return rows.slice(1).map((r, n) => {
    const errors: string[] = [];
    const warnings: string[] = [];
    const parentTail = get(r, 'parentTail')?.toUpperCase();
    const kind = kindOf(get(r, 'kind'), !!parentTail);
    const tail = (get(r, 'tail') || parentTail || '').toUpperCase();
    const model = get(r, 'model') ?? '';
    const serialNumber = get(r, 'serialNumber') ?? '';
    const make = get(r, 'make') ?? '';
    if (!tail) errors.push('missing registration');
    if (!model) errors.push('missing model');
    if (!serialNumber) errors.push('missing serial number');
    if (!make) warnings.push('no make: manufacturer checks are skipped');
    const md = toIsoDate(get(r, 'manufactureDate'));
    if (md === 'bad') errors.push(`manufacture date "${get(r, 'manufactureDate')}" not understood (use YYYY-MM-DD)`);
    if (/^\d{4}$/.test(get(r, 'manufactureDate') ?? '')) warnings.push('manufacture year only: date conditions may need review');
    const h = num(get(r, 'hoursTotal'));
    const c = num(get(r, 'cyclesTotal'));
    const hpd = num(get(r, 'hoursPerDay'));
    const cpd = num(get(r, 'cyclesPerDay'));
    for (const [k, v] of [['hours', h], ['cycles', c], ['hours/day', hpd], ['cycles/day', cpd]] as const) if (Number.isNaN(v)) errors.push(`${k} is not a number`);
    if (h === undefined && kind === 'aircraft') warnings.push('no total hours: hour-based due dates need review');
    if (kind === 'aircraft' && /^7\d7-\d[0-9A-Z]{2}$/i.test(model)) warnings.push(`${model} looks like a Boeing customer code; mapped to its series automatically`);
    const mods = (get(r, 'modifications') ?? '').split(/[;|]|,(?![^(]*\))/).map((x) => x.trim()).filter(Boolean);
    const parts = (get(r, 'installedParts') ?? '').split(/[;|]|,(?![^(]*\))/).map((x) => x.trim()).filter(Boolean).map((x) => {
      const m = x.match(/^(\S+)(?:\s+S\/N\s+(\S+))?/i);
      return { partNumber: m?.[1] ?? x, serialNumber: m?.[2] };
    });
    if (errors.length) return { line: n + 2, errors, warnings };
    return {
      line: n + 2,
      errors, warnings,
      asset: {
        kind, tail, parentTail: kind === 'aircraft' ? undefined : parentTail ?? tail, make, model, serialNumber,
        partNumber: get(r, 'partNumber') || undefined,
        manufactureDate: md === 'bad' ? undefined : md,
        modifications: mods, installedParts: parts,
        utilisation: h !== undefined && !Number.isNaN(h) ? { hoursTotal: h, cyclesTotal: c && !Number.isNaN(c) ? c : 0, asOf: today, hoursPerDay: hpd && !Number.isNaN(hpd) ? hpd : 0, cyclesPerDay: cpd && !Number.isNaN(cpd) ? cpd : 0 } : undefined,
      },
    };
  });
}

export const EXAMPLE_CSV = `Registration,Type,Make,Model,Serial Number,Installed On,Manufacture Date,TSN,CSN,Hours per day,Cycles per day,SBs embodied,Installed parts
N123AB,Aircraft,Textron Aviation Inc.,182R,18268312,,1985-03-11,8120,9300,0.8,1.0,,
N123AB,Engine,Lycoming Engines,O-540-J3C5D,L-30101-40A,N123AB,1985-03-11,,,,,,LW-12775
N456CD,Aircraft,Pilatus Aircraft Ltd.,PC-12/47E,2150,,2022-02-01,2400,2100,2.2,1.9,,
N789EF,Aircraft,The Boeing Company,737-8H4,36700,,2012-01-20,36100,20500,9.1,4.4,SB 737-55-1104,`;

// ------------------------------------------------------------------ compliance history import

export type HistoryField = 'tail' | 'serialNumber' | 'adNumber' | 'date' | 'hours' | 'cycles' | 'method' | 'signedBy' | 'certificateNo' | 'status';

const HISTORY_SYNONYMS: Record<HistoryField, RegExp> = {
  tail: /^(?:reg(?:istration)?|tail(?: ?(?:no|number))?|n[- ]?number|aircraft)$/i,
  serialNumber: /^(?:s\/?n|serial(?: ?(?:no|number))?|item ?s\/?n|component ?s\/?n|esn|psn)$/i,
  adNumber: /^(?:ad|ad ?(?:no|number|#)|airworthiness ?directive)$/i,
  date: /^(?:date|complied ?(?:on|date)|accomplished|date ?(?:done|accomplished|complied)|last ?done)$/i,
  hours: /^(?:hours|tsn|tt|hours ?at ?compliance|fh|hobbs|tach)$/i,
  cycles: /^(?:cycles|csn|landings|cycles ?at ?compliance)$/i,
  method: /^(?:method(?: of compliance)?|moc|compliance ?method|remarks|notes)$/i,
  signedBy: /^(?:signed(?: ?by)?|signature|technician|mechanic|inspector|approved ?by)$/i,
  certificateNo: /^(?:cert(?:ificate)?(?: ?(?:no|number))?|a&p|ia|license)$/i,
  status: /^(?:status|state|result)$/i,
};

export function autoMapHistory(headers: string[]): Record<number, HistoryField | ''> {
  const used = new Set<HistoryField>();
  const out: Record<number, HistoryField | ''> = {};
  headers.forEach((h, i) => {
    const norm = h.replace(/[_.#()]/g, ' ').replace(/\s+/g, ' ').trim();
    const f = (Object.keys(HISTORY_SYNONYMS) as HistoryField[]).find((k) => !used.has(k) && HISTORY_SYNONYMS[k].test(norm));
    out[i] = f ?? '';
    if (f) used.add(f);
  });
  return out;
}

export interface HistoryRow {
  line: number;
  tail?: string;
  serialNumber?: string;
  adNumber?: string;
  state?: 'COMPLIED' | 'NOT_APPLICABLE';
  date?: string;
  hours?: number;
  cycles?: number;
  method?: string;
  signedBy?: string;
  certificateNo?: string;
  errors: string[];
}

export function historyRows(rows: string[][], mapping: Record<number, HistoryField | ''>): HistoryRow[] {
  const col = (f: HistoryField) => Number(Object.keys(mapping).find((k) => mapping[Number(k)] === f) ?? -1);
  const get = (r: string[], f: HistoryField) => { const i = col(f); return i >= 0 ? (r[i] ?? '').trim() : ''; };
  return rows.slice(1).map((r, n) => {
    const errors: string[] = [];
    const tail = get(r, 'tail').toUpperCase();
    const ad = get(r, 'adNumber').replace(/^AD\s*/i, '');
    const d = toIsoDate(get(r, 'date'));
    const status = get(r, 'status').toLowerCase();
    if (!tail) errors.push('missing registration');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(ad)) errors.push(`AD number "${get(r, 'adNumber')}" not in YYYY-NN-NN form`);
    if (!d || d === 'bad') errors.push('missing or unreadable date');
    const method = get(r, 'method');
    if (!method) errors.push('missing method of compliance (required by 14 CFR 91.417(a)(2)(v))');
    const h = num(get(r, 'hours'));
    const c = num(get(r, 'cycles'));
    if (Number.isNaN(h)) errors.push('hours is not a number');
    if (Number.isNaN(c)) errors.push('cycles is not a number');
    return {
      line: n + 2, tail, serialNumber: get(r, 'serialNumber') || undefined, adNumber: ad,
      state: /n\/?a|not applicable/.test(status) ? 'NOT_APPLICABLE' : 'COMPLIED',
      date: d && d !== 'bad' ? d : undefined, hours: h !== undefined && !Number.isNaN(h) ? h : undefined, cycles: c !== undefined && !Number.isNaN(c) ? c : undefined,
      method, signedBy: get(r, 'signedBy') || undefined, certificateNo: get(r, 'certificateNo') || undefined, errors,
    };
  });
}

export const EXAMPLE_HISTORY_CSV = `Registration,Item S/N,AD Number,Date Complied,Hours,Cycles,Method of Compliance,Signed By,Certificate No
N22SA,,2024-24-11,2026-10-06,1093,1260,Visual inspection per Cirrus SB2X-76-05 - no cracks,J. Smith,3456789 IA
N481SA,,2024-10-04,2025-08-12,5980,7210,Inspected per Piper SB 1413 - not in effectivity (S/N),J. Smith,3456789 IA`;
