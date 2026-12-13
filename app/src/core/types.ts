/**
 * AD Sentinel core types. Pure data, no Forge imports: the core library runs in
 * Forge functions, in unit tests and in the MCP tool handlers unchanged.
 */

/** Character span into the normalised AD text (AdDocument.text). */
export interface Span {
  start: number;
  end: number;
  /** Paragraph label, e.g. "(c)", "(g)(1)". */
  paragraph?: string;
}

export type ProductType = 'airplane' | 'helicopter' | 'engine' | 'propeller' | 'appliance' | 'glider' | 'balloon' | 'unknown';

export interface AdParagraph {
  /** e.g. "c", "g", "h" */
  letter: string;
  heading: string;
  /** Body text (normalised). */
  body: string;
  /** Span of the body in AdDocument.text. */
  span: Span;
}

/** A normalised Airworthiness Directive (FAA final rule). */
export interface AdDocument {
  /** FAA AD number, e.g. "2026-22-11". */
  adNumber: string;
  /** Federal Register document number, e.g. "2026-22897". */
  frDocumentNumber?: string;
  title: string;
  /** Design approval holder as written in the AD heading. */
  tcHolder: string;
  amendment?: string;
  docket?: string;
  effectiveDate?: string; // ISO yyyy-mm-dd
  publicationDate?: string;
  sourceUrl?: string;
  productType: ProductType;
  /** Normalised regulatory text (from the AD heading line to the end). */
  text: string;
  paragraphs: AdParagraph[];
  /** Warnings produced during normalisation (never silently dropped). */
  warnings: string[];
}

// ---------------------------------------------------------------- applicability

export interface SerialRange {
  /** Inclusive lower bound (raw), undefined = open */
  from?: string;
  /** Inclusive upper bound (raw), undefined = open */
  to?: string;
  /** True if the AD said "up to N" meaning <= N. */
  inclusive: boolean;
}

export interface SerialSpec {
  all: boolean;
  list: string[];
  ranges: SerialRange[];
  /** Serials explicitly excluded ("except S/N 1383 and 1388"). */
  excluded?: string[];
}

export type ReferenceKind = 'EASA_AD' | 'TCCA_AD' | 'ANAC_AD' | 'CAA_AD' | 'CASA_AD' | 'JCAB_AD' | 'OTHER_AD' | 'SERVICE_BULLETIN' | 'TABLE';

export interface SourceReference {
  kind: ReferenceKind;
  /** e.g. "EASA AD 2025-0150", "Boeing Alert Requirements Bulletin 737-55A1104 RB" */
  id: string;
  /** Dated revision, if stated. */
  date?: string;
  span: Span;
}

export type ConditionKind =
  | 'PART_INSTALLED'
  | 'PART_SERIAL'
  | 'MOD_EMBODIED'
  | 'MOD_NOT_EMBODIED'
  | 'STC_INSTALLED'
  | 'DATE_OF_MANUFACTURE'
  | 'EQUIPPED_WITH'
  | 'OTHER';

/**
 * A condition that narrows applicability beyond model/serial. Each condition
 * keeps its source span; conditions the engine cannot evaluate from asset data
 * yield a "Needs review" verdict rather than being dropped.
 */
export interface Condition {
  kind: ConditionKind;
  /** true = the condition EXCLUDES matching assets ("does not apply if", "except"). */
  exclusion: boolean;
  partNumbers?: string[];
  serials?: SerialSpec;
  /** Modification / service bulletin / STC identifiers. */
  identifiers?: string[];
  dateFrom?: string;
  dateTo?: string;
  /** What the AD says to do when the asset data cannot answer the condition. */
  ifUnknown?: 'APPLIES' | 'REVIEW';
  /** For product date conditions: which event the date refers to. Delivery and certificate dates are on/after manufacture. */
  dateEvent?: 'manufacture' | 'delivery' | 'certificate';
  text: string;
  span: Span;
}

export interface ApplicabilityGroup {
  label?: string;
  /** Model designations as written (expanded), e.g. ["737-700", "737-800"]. */
  models: string[];
  /** Models carved out of this group ("except for Model 737-200"). */
  excludedModels?: string[];
  /** Serial restrictions that apply to one model only (key = modelKey). */
  modelSerials?: Record<string, SerialSpec>;
  serials: SerialSpec;
  conditions: Condition[];
  span: Span;
}

export interface ApplicabilityRule {
  adNumber: string;
  /** Short subject from paragraph (d), e.g. "ATA 32 Landing gear". */
  subject?: string;
  productType: ProductType;
  tcHolder: string;
  /** Applies if ANY group matches. */
  groups: ApplicabilityGroup[];
  /** Applicability defined (partly) by another document. */
  references: SourceReference[];
  /** Global conditions applying to all groups. */
  conditions: Condition[];
  /** The full (c) paragraph span. */
  span: Span;
  /** Phrases that were recognised as applicability-relevant but not modelled. */
  unparsed: { text: string; span: Span }[];
  /** Parser confidence notes. */
  notes: string[];
}

// ---------------------------------------------------------------- fleet

export type AssetKind = 'aircraft' | 'engine' | 'propeller' | 'appliance';

export interface InstalledPart {
  partNumber: string;
  serialNumber?: string;
  description?: string;
  manufactureDate?: string;
}

export interface Utilisation {
  /** Total hours time-in-service (TSN/TT) at asOf. */
  hoursTotal: number;
  /** Total cycles / landings at asOf. */
  cyclesTotal: number;
  /** ISO date of the reading. */
  asOf: string;
  hoursPerDay: number;
  cyclesPerDay: number;
}

export interface Asset {
  id: string;
  kind: AssetKind;
  /** Registration for aircraft (e.g. N123AB); parent tail for components. */
  tail?: string;
  parentId?: string;
  make: string;
  model: string;
  serialNumber: string;
  partNumber?: string;
  manufactureDate?: string;
  /** Embodied modifications / SBs / STCs, e.g. ["SB 737-55-1104", "STC ST01518SE", "mod 12345"]. */
  modifications: string[];
  installedParts: InstalledPart[];
  /** Explicit operator decisions for by-reference effectivity, keyed by reference id. */
  effectivityConfirmations?: Record<string, 'in' | 'out'>;
  utilisation?: Utilisation;
}

// ---------------------------------------------------------------- verdicts

export type Verdict = 'APPLIES' | 'NOT_APPLICABLE' | 'NEEDS_REVIEW';

export interface TraceStep {
  check: string;
  result: 'pass' | 'fail' | 'unknown' | 'info';
  detail: string;
  span?: Span;
}

export interface ApplicabilityResult {
  adNumber: string;
  assetId: string;
  verdict: Verdict;
  /** One-line human explanation. */
  reason: string;
  trace: TraceStep[];
  /** Spans to highlight in the AD text. */
  spans: Span[];
}

// ---------------------------------------------------------------- compliance

export type TermUnit = 'hours' | 'cycles' | 'days' | 'months' | 'years';

export type TermBasis =
  /** "within N ... after the effective date of this AD" */
  | 'EFFECTIVE_DATE'
  /** "before accumulating N total hours TIS" / "since first flight" */
  | 'SINCE_NEW'
  /** "at intervals not to exceed N" (relative to last accomplishment) */
  | 'LAST_DONE'
  /** "before further flight" */
  | 'IMMEDIATE'
  | 'UNKNOWN';

export interface ComplianceTerm {
  amount: number;
  unit: TermUnit;
  basis: TermBasis;
  text: string;
  span: Span;
}

export interface ComplianceRequirement {
  /** Paragraph label, e.g. "(g)", "(h)(1)" */
  paragraph: string;
  heading: string;
  /** Short action description (first sentence). */
  action: string;
  initial: ComplianceTerm[];
  /** How initial terms combine. */
  initialCombinator: 'FIRST' | 'LATER' | 'SINGLE';
  repeat: ComplianceTerm[];
  repeatCombinator: 'FIRST' | 'LATER' | 'SINGLE';
  beforeFurtherFlight: boolean;
  /** Compliance times defined in a referenced document. */
  byReference?: SourceReference;
  terminatingAction: boolean;
  /** More compliance values than the engine can attribute confidently (tables, conditional thresholds). */
  complex?: boolean;
  span: Span;
}

export interface SupersedureInfo {
  supersedes: string[];
  span?: Span;
}

export interface CompliancePlan {
  adNumber: string;
  requirements: ComplianceRequirement[];
  supersedure: SupersedureInfo;
  /** e.g. "(j) Terminating action" paragraphs */
  terminatingParagraphs: string[];
  notes: string[];
}

export interface DueProjection {
  requirement: string;
  /** Earliest (or latest, per combinator) projected due date (ISO). */
  dueDate?: string;
  dueHours?: number;
  dueCycles?: number;
  /** Which term drives the due date. */
  governingTerm?: ComplianceTerm;
  perTerm: { term: ComplianceTerm; dueDate?: string; dueHours?: number; dueCycles?: number; explanation: string }[];
  /** True if a term could not be projected (e.g. missing utilisation). */
  incomplete: boolean;
  explanation: string[];
}

export type AirworthinessStatus = 'AIRWORTHY' | 'DUE_SOON' | 'OVERDUE' | 'REVIEW';
