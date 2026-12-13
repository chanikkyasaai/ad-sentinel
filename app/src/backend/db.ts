import { sql, migrationRunner } from '@forge/sql';
import { LLM_MIGRATION, LLM_RESULT_MIGRATION } from './llm';
import { kvs, WhereConditions } from '@forge/kvs';
import {
  analyseStored, type AnalysedAd, type ApplicabilityRule, type Asset, type CompliancePlan, type ComplianceRecord, type StoredAd,
} from '../core';

/**
 * Forge SQL schema. ADs keep the regulatory text plus the pre-computed rule
 * and plan (JSON) so the matrix never re-parses text on read.
 */
const MIGRATIONS: [string, string][] = [
  ['v001_ads', `CREATE TABLE IF NOT EXISTS ads (
    ad_number VARCHAR(20) PRIMARY KEY,
    fr_doc VARCHAR(20),
    title VARCHAR(500),
    publication_date VARCHAR(10),
    effective_date VARCHAR(10),
    source_url VARCHAR(500),
    source VARCHAR(12),
    body MEDIUMTEXT,
    rule_json MEDIUMTEXT,
    plan_json MEDIUMTEXT,
    imported_at BIGINT
  )`],
  ['v002_assets', `CREATE TABLE IF NOT EXISTS assets (
    id VARCHAR(64) PRIMARY KEY,
    kind VARCHAR(12),
    tail VARCHAR(20),
    parent_id VARCHAR(64),
    make VARCHAR(120),
    model VARCHAR(80),
    serial_number VARCHAR(60),
    part_number VARCHAR(60),
    manufacture_date VARCHAR(10),
    data_json MEDIUMTEXT,
    assets_object_id VARCHAR(40),
    sample TINYINT
  )`],
  ['v003_records', `CREATE TABLE IF NOT EXISTS records (
    ad_number VARCHAR(20),
    asset_id VARCHAR(64),
    state VARCHAR(16),
    method VARCHAR(1000),
    last_done_json VARCHAR(500),
    signed_by VARCHAR(200),
    certificate_no VARCHAR(40),
    issue_key VARCHAR(40),
    carried_from VARCHAR(20),
    updated_by VARCHAR(128),
    updated_at BIGINT,
    PRIMARY KEY (ad_number, asset_id)
  )`],
  ['v004_events', `CREATE TABLE IF NOT EXISTS events (
    id BIGINT PRIMARY KEY AUTO_INCREMENT,
    kind VARCHAR(30),
    ad_number VARCHAR(20),
    message VARCHAR(1000),
    actor VARCHAR(128),
    created_at BIGINT
  )`],
  ['v005_records_manual_due', `ALTER TABLE records ADD COLUMN manual_due_json VARCHAR(500)`],
  ['v006_records_history', `ALTER TABLE records ADD COLUMN issue_history VARCHAR(1000)`],
  ['v007_records_open_issue', `ALTER TABLE records ADD COLUMN open_issue TINYINT`],
  ['v008_records_signer_account', `ALTER TABLE records ADD COLUMN signed_by_account VARCHAR(128)`],
];

export async function migrate(): Promise<void> {
  let r = migrationRunner;
  for (const [name, stmt] of [...MIGRATIONS, LLM_MIGRATION, LLM_RESULT_MIGRATION]) r = r.enqueue(name, stmt);
  await r.run();
}

// ------------------------------------------------------------------ settings (KVS)

export interface Settings {
  projectKey?: string;
  projectId?: string;
  spaceId?: string;
  spaceKey?: string;
  fleetSource?: 'assets' | 'app';
  assetsWorkspaceId?: string;
  assetsSchemaId?: string;
  assetsTypeIds?: Record<string, string>;
  assetsAttrIds?: Record<string, Record<string, string>>;
  dueSoonDays?: number;
  lastIngestDate?: string;
  seeded?: boolean;
  corpusLoaded?: boolean;
  engineVersion?: number;
  seedNote?: string;
  backfilledMakes?: string[];
  sampleRemoved?: boolean;
  tourDismissed?: string[];
}

/**
 * Settings are stored one KVS key per field ("settings:<field>"), so concurrent
 * writers (queue jobs, UI) never overwrite each other's fields with stale copies.
 * The legacy single "settings" object is read as a fallback.
 */
async function listKeys(prefix: string): Promise<{ key: string; value: unknown }[]> {
  const out: { key: string; value: unknown }[] = [];
  let cursor: string | undefined;
  for (let guard = 0; guard < 50; guard++) {
    let q = kvs.query().where('key', WhereConditions.beginsWith(prefix)).limit(100);
    if (cursor) q = q.cursor(cursor);
    const page = await q.getMany<unknown>();
    out.push(...page.results.map((r) => ({ key: r.key, value: r.value })));
    if (!page.nextCursor) break;
    cursor = page.nextCursor;
  }
  return out;
}

export async function getSettings(): Promise<Settings> {
  const legacy = ((await kvs.get<Settings>('settings')) as Settings | undefined) ?? {};
  const fields = await listKeys('settings:');
  const s: Record<string, unknown> = { ...legacy };
  for (const f of fields) s[f.key.slice('settings:'.length)] = f.value;
  return s as Settings;
}

export async function saveSettings(patch: Partial<Settings>): Promise<Settings> {
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) await kvs.delete(`settings:${k}`);
    else await kvs.set(`settings:${k}`, v as never);
  }
  return getSettings();
}

/** Delete every AD Sentinel KVS key (settings, per-user tour state, job status). */
export async function wipeKvs(): Promise<number> {
  let n = 0;
  for (const prefix of ['settings:', 'tour:', 'job:', 'job-latest:']) {
    for (const k of await listKeys(prefix)) { await kvs.delete(k.key); n++; }
  }
  await kvs.delete('settings');
  return n;
}

// ------------------------------------------------------------------ ADs

interface AdRow {
  ad_number: string; fr_doc: string | null; title: string; publication_date: string | null; effective_date: string | null;
  source_url: string | null; source: string; body?: string; rule_json: string; plan_json: string; imported_at: number; llm_json?: string | null;
}

export interface AdSummary {
  adNumber: string; frDoc?: string; title: string; publicationDate?: string; effectiveDate?: string; sourceUrl?: string; source: string; importedAt: number;
  rule: ApplicabilityRule; plan: CompliancePlan;
  /** Constrained LLM cross-check result (reconciled with the parser), if run. */
  llm?: { reconciled: { paragraph: string; status: string; llm?: { initial: { amount: number; unit: string; quote: string }[]; repeat: { amount: number; unit: string; quote: string }[] }; parser?: { initial: string[]; repeat: string[] } }[]; model?: string; error?: string };
}

export async function upsertAd(s: StoredAd, source: 'seed' | 'api' | 'manual'): Promise<AnalysedAd> {
  const a = analyseStored(s);
  await sql
    .prepare(`INSERT INTO ads (ad_number, fr_doc, title, publication_date, effective_date, source_url, source, body, rule_json, plan_json, imported_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON DUPLICATE KEY UPDATE title = VALUES(title), body = VALUES(body), rule_json = VALUES(rule_json), plan_json = VALUES(plan_json), effective_date = VALUES(effective_date)`)
    .bindParams(s.adNumber, s.frDocumentNumber ?? null, s.title.slice(0, 500), s.publicationDate ?? null, a.ad.effectiveDate ?? null, s.sourceUrl ?? null, source, s.text, JSON.stringify(a.rule), JSON.stringify(a.plan), Date.now())
    .execute();
  return a;
}

/** Batched insert for the seed corpus (one statement per 15 ADs). */
export async function upsertAdsBatch(items: StoredAd[], source: 'seed' | 'api'): Promise<number> {
  let n = 0;
  for (let i = 0; i < items.length; i += 15) {
    const chunk = items.slice(i, i + 15);
    const params: unknown[] = [];
    for (const s of chunk) {
      const a = analyseStored(s);
      params.push(s.adNumber, s.frDocumentNumber ?? null, s.title.slice(0, 500), s.publicationDate ?? null, a.ad.effectiveDate ?? null, s.sourceUrl ?? null, source, s.text, JSON.stringify(a.rule), JSON.stringify(a.plan), Date.now());
    }
    await sql
      .prepare(`INSERT INTO ads (ad_number, fr_doc, title, publication_date, effective_date, source_url, source, body, rule_json, plan_json, imported_at)
        VALUES ${chunk.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ')}
        ON DUPLICATE KEY UPDATE body = VALUES(body), rule_json = VALUES(rule_json), plan_json = VALUES(plan_json), effective_date = VALUES(effective_date)`)
      .bindParams(...params)
      .execute();
    n += chunk.length;
  }
  return n;
}

export async function hasAd(adNumber: string): Promise<boolean> {
  const r = await sql.prepare<{ n: number }>('SELECT COUNT(*) AS n FROM ads WHERE ad_number = ?').bindParams(adNumber).execute();
  return Number(r.rows[0]?.n ?? 0) > 0;
}

export async function countAds(): Promise<number> {
  const r = await sql.prepare<{ n: number }>('SELECT COUNT(*) AS n FROM ads').execute();
  return Number(r.rows[0]?.n ?? 0);
}

function rowToSummary(r: AdRow): AdSummary {
  return {
    adNumber: r.ad_number, frDoc: r.fr_doc ?? undefined, title: r.title, publicationDate: r.publication_date ?? undefined,
    effectiveDate: r.effective_date ?? undefined, sourceUrl: r.source_url ?? undefined, source: r.source, importedAt: Number(r.imported_at),
    rule: JSON.parse(r.rule_json), plan: JSON.parse(r.plan_json), llm: r.llm_json ? JSON.parse(r.llm_json) : undefined,
  };
}

export async function listAds(): Promise<AdSummary[]> {
  const r = await sql.prepare<AdRow>('SELECT ad_number, fr_doc, title, publication_date, effective_date, source_url, source, rule_json, plan_json, imported_at, llm_json FROM ads ORDER BY publication_date DESC').execute();
  return r.rows.map(rowToSummary);
}

export async function getAd(adNumber: string): Promise<(AdSummary & { text: string }) | undefined> {
  const r = await sql.prepare<AdRow>('SELECT * FROM ads WHERE ad_number = ?').bindParams(adNumber).execute();
  const row = r.rows[0];
  return row ? { ...rowToSummary(row), text: row.body ?? '' } : undefined;
}

/** Analysed form usable by the core (text omitted unless needed). */
export function summaryToAnalysed(s: AdSummary, text = ''): AnalysedAd {
  return {
    ad: { adNumber: s.adNumber, frDocumentNumber: s.frDoc, title: s.title, tcHolder: s.rule.tcHolder, effectiveDate: s.effectiveDate, publicationDate: s.publicationDate, sourceUrl: s.sourceUrl, productType: s.rule.productType, text, paragraphs: [], warnings: [] },
    rule: s.rule,
    plan: s.plan,
  };
}

// ------------------------------------------------------------------ assets

interface AssetRow {
  id: string; kind: Asset['kind']; tail: string | null; parent_id: string | null; make: string; model: string; serial_number: string;
  part_number: string | null; manufacture_date: string | null; data_json: string; assets_object_id: string | null; sample: number;
}

export interface StoredAsset extends Asset { assetsObjectId?: string; sample?: boolean }

export async function upsertAsset(a: StoredAsset): Promise<void> {
  const data = JSON.stringify({ modifications: a.modifications, installedParts: a.installedParts, effectivityConfirmations: a.effectivityConfirmations ?? {}, utilisation: a.utilisation ?? null });
  await sql
    .prepare(`INSERT INTO assets (id, kind, tail, parent_id, make, model, serial_number, part_number, manufacture_date, data_json, assets_object_id, sample)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON DUPLICATE KEY UPDATE kind = VALUES(kind), tail = VALUES(tail), parent_id = VALUES(parent_id), make = VALUES(make), model = VALUES(model),
      serial_number = VALUES(serial_number), part_number = VALUES(part_number), manufacture_date = VALUES(manufacture_date), data_json = VALUES(data_json),
      assets_object_id = VALUES(assets_object_id)`)
    .bindParams(a.id, a.kind, a.tail ?? null, a.parentId ?? null, a.make, a.model, a.serialNumber, a.partNumber ?? null, a.manufactureDate ?? null, data, a.assetsObjectId ?? null, a.sample ? 1 : 0)
    .execute();
}

export async function listAssets(): Promise<StoredAsset[]> {
  const r = await sql.prepare<AssetRow>('SELECT * FROM assets ORDER BY tail, kind, id').execute();
  return r.rows.map((x) => {
    const d = JSON.parse(x.data_json || '{}');
    return {
      id: x.id, kind: x.kind, tail: x.tail ?? undefined, parentId: x.parent_id ?? undefined, make: x.make, model: x.model, serialNumber: x.serial_number,
      partNumber: x.part_number ?? undefined, manufactureDate: x.manufacture_date ?? undefined, modifications: d.modifications ?? [], installedParts: d.installedParts ?? [],
      effectivityConfirmations: d.effectivityConfirmations ?? {}, utilisation: d.utilisation ?? undefined, assetsObjectId: x.assets_object_id ?? undefined, sample: !!x.sample,
    };
  });
}

export async function deleteSampleAssets(): Promise<number> {
  const r = await sql.prepare<{ id: string }>('SELECT id FROM assets WHERE sample = 1').execute();
  const ids = r.rows.map((x) => x.id);
  for (const id of ids) {
    await sql.prepare('DELETE FROM records WHERE asset_id = ?').bindParams(id).execute();
    await sql.prepare('DELETE FROM assets WHERE id = ?').bindParams(id).execute();
  }
  return ids.length;
}

// ------------------------------------------------------------------ records

interface RecordRow {
  ad_number: string; asset_id: string; state: ComplianceRecord['state']; method: string | null; last_done_json: string | null; signed_by: string | null;
  certificate_no: string | null; issue_key: string | null; carried_from: string | null; updated_by: string | null; updated_at: number;
  manual_due_json?: string | null; issue_history?: string | null; open_issue?: number | null; signed_by_account?: string | null;
}

export interface StoredRecord extends ComplianceRecord { issueKey?: string; issueHistory?: string[]; openIssue?: boolean; signedByAccountId?: string; updatedBy?: string; updatedAt?: number }

export async function upsertRecord(r: StoredRecord): Promise<void> {
  await sql
    .prepare(`INSERT INTO records (ad_number, asset_id, state, method, last_done_json, signed_by, certificate_no, issue_key, carried_from, updated_by, updated_at, manual_due_json, issue_history, open_issue, signed_by_account)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON DUPLICATE KEY UPDATE state = VALUES(state), method = VALUES(method), last_done_json = VALUES(last_done_json), signed_by = VALUES(signed_by),
      certificate_no = VALUES(certificate_no), issue_key = COALESCE(VALUES(issue_key), issue_key), carried_from = VALUES(carried_from), updated_by = VALUES(updated_by), updated_at = VALUES(updated_at),
      manual_due_json = VALUES(manual_due_json), issue_history = COALESCE(VALUES(issue_history), issue_history), open_issue = VALUES(open_issue), signed_by_account = VALUES(signed_by_account)`)
    .bindParams(r.adNumber, r.assetId, r.state, r.method ?? null, r.lastDone ? JSON.stringify(r.lastDone) : null, r.signedBy ?? null, r.certificateNo ?? null, r.issueKey ?? null, r.carriedFrom ?? null, r.updatedBy ?? null, Date.now(),
      r.manualDue ? JSON.stringify(r.manualDue) : null, r.issueHistory?.length ? JSON.stringify(r.issueHistory.slice(-20)) : null, r.openIssue ? 1 : 0, r.signedByAccountId ?? null)
    .execute();
}

export async function listRecords(): Promise<StoredRecord[]> {
  const r = await sql.prepare<RecordRow>('SELECT * FROM records').execute();
  return r.rows.map((x) => ({
    adNumber: x.ad_number, assetId: x.asset_id, state: x.state, method: x.method ?? undefined, lastDone: x.last_done_json ? JSON.parse(x.last_done_json) : undefined,
    signedBy: x.signed_by ?? undefined, certificateNo: x.certificate_no ?? undefined, issueKey: x.issue_key ?? undefined, carriedFrom: x.carried_from ?? undefined,
    updatedBy: x.updated_by ?? undefined, updatedAt: Number(x.updated_at),
    manualDue: x.manual_due_json ? JSON.parse(x.manual_due_json) : undefined, issueHistory: x.issue_history ? JSON.parse(x.issue_history) : undefined, openIssue: !!x.open_issue, signedByAccountId: x.signed_by_account ?? undefined,
  }));
}

/** Link a (new) work item; previous keys are kept in issue_history (recurring ADs get one item per occurrence). */
export async function setIssueKey(adNumber: string, assetId: string, issueKey: string, actor: string): Promise<void> {
  const cur = (await listRecords()).find((r) => r.adNumber === adNumber && r.assetId === assetId);
  const history = [...(cur?.issueHistory ?? []), ...(cur?.issueKey && cur.issueKey !== issueKey ? [cur.issueKey] : [])];
  await sql
    .prepare(`INSERT INTO records (ad_number, asset_id, state, issue_key, updated_by, updated_at, issue_history, open_issue) VALUES (?, ?, 'OPEN', ?, ?, ?, ?, 1)
      ON DUPLICATE KEY UPDATE issue_key = VALUES(issue_key), issue_history = VALUES(issue_history), open_issue = 1`)
    .bindParams(adNumber, assetId, issueKey, actor, Date.now(), history.length ? JSON.stringify(history.slice(-20)) : null)
    .execute();
}

// ------------------------------------------------------------------ events (audit + notifications)

export interface EventRow { id: number; kind: string; ad_number: string | null; message: string; actor: string | null; created_at: number }

export async function logEvent(kind: string, adNumber: string | null, message: string, actor: string | null): Promise<void> {
  await sql.prepare('INSERT INTO events (kind, ad_number, message, actor, created_at) VALUES (?, ?, ?, ?, ?)').bindParams(kind, adNumber, message.slice(0, 1000), actor, Date.now()).execute();
}

export async function recentEvents(limit = 30): Promise<EventRow[]> {
  const r = await sql.prepare<EventRow>(`SELECT * FROM events ORDER BY id DESC LIMIT ${Math.max(1, Math.min(200, Math.floor(limit)))}`).execute();
  return r.rows;
}

export async function wipeAll(): Promise<void> {
  for (const t of ['records', 'assets', 'events', 'ads']) await sql.prepare(`DELETE FROM ${t}`).execute();
  await wipeKvs();
}
