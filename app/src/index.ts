import Resolver from '@forge/resolver';
import { kvs } from '@forge/kvs';
import api, { route } from '@forge/api';
import { InvocationError, InvocationErrorCode } from '@forge/events';
import {
  addCalendar, analyseStored, evaluate, type Asset, type StoredAd,
} from './core';
import { Forbidden, isAdmin, requireAdmin, requireEditIssue, requireRead, requireWrite } from './backend/auth';
import {
  getAd, getSettings, hasAd, listAssets, listRecords, logEvent, migrate, recentEvents, saveSettings, upsertRecord, wipeAll, setIssueKey, listAds,
} from './backend/db';
import { AD_NUMBER, FR_DOC, adNumberFromListing, fetchAdByNumber, fetchEasaAd, fetchListed, listByTerm, listNewAds } from './backend/ingest';
import { enqueue, getJob, latestJob, ping, setJob, type JobKind } from './backend/jobs';
import { addSignOffComment, createProject, createWorkItem, findProject, getIssueLink, transitionToDone } from './backend/jira';
import { createSpace, findSpace } from './backend/confluence';
import { detectAssets } from './backend/assets';
import {
  ENGINE_VERSION, buildMatrix, cellDetail, cleanupSampleFleet, syncFromAssets, saveUserAsset, previewCsv, importCsv, previewHistory, importHistory, makeTerms, ensureCorpus, importStored, loadSampleFleet, publishRecords, recordDecision, today,
} from './backend/service';
import seedAds from './seed/ads.json';
import evalAds from './eval/holdout4.json';
import { crossCheck, saveCrossCheck, spentUsd, llmUsage, LLM_BUDGET_USD } from './backend/llm';
import { appendEvalPage } from './backend/confluence';

// ------------------------------------------------------------------ helpers

interface Ctx { accountId?: string; siteUrl?: string; extension?: { issue?: { key?: string; id?: string } } }
type Handler = (payload: any, ctx: Ctx) => Promise<unknown>;

/** Errors are returned as data (never thrown) so the UI never hangs on a rejected invoke. */
function wrap(level: 'read' | 'write' | 'admin' | 'none', fn: Handler) {
  return async (req: { payload: any; context: Ctx }) => {
    try {
      const ctx = req.context ?? {};
      if (level === 'read') await requireRead(ctx.accountId);
      if (level === 'admin') await requireAdmin(ctx.accountId);
      if (level === 'write') await requireWrite(ctx.accountId, (await getSettings()).projectKey);
      return { ok: true, data: await fn(req.payload ?? {}, ctx) };
    } catch (e) {
      const err = e as Error;
      return { ok: false, forbidden: err instanceof Forbidden, error: err.message ?? String(e) };
    }
  };
}

const str = (v: unknown, max = 200): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const isoDate = (v: unknown): string | undefined => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined);
const num = (v: unknown): number | undefined => (v === '' || v === undefined || v === null || Number.isNaN(Number(v)) ? undefined : Number(v));

// ------------------------------------------------------------------ resolvers

const resolver = new Resolver();

resolver.define('bootstrap', wrap('read', async (_p, ctx) => {
  const kinds: JobKind[] = ['install', 'seed', 'cleanup', 'ingest', 'publish', 'sync', 'backfill', 'llm-eval', 'llm-all'];
  const [settings, admin, jobList, events, tour] = await Promise.all([getSettings(), isAdmin(), Promise.all(kinds.map((k) => latestJob(k))), recentEvents(15).catch(() => []), kvs.get(`tour:${ctx.accountId}`)]);
  const jobs = Object.fromEntries(kinds.map((k, i) => [k, jobList[i]]));
  return {
    settings: { projectKey: settings.projectKey, spaceKey: settings.spaceKey, fleetSource: settings.fleetSource, seeded: !!settings.seeded, corpusLoaded: !!settings.corpusLoaded, dueSoonDays: settings.dueSoonDays ?? 30, lastIngestDate: settings.lastIngestDate, tourDismissed: (tour as string[] | undefined) ?? [], seedNote: settings.seeded ? settings.seedNote : undefined },
    isAdmin: admin,
    jobs,
    events: events.map((e) => ({ id: e.id, kind: e.kind, adNumber: e.ad_number, message: e.message, at: Number(e.created_at), actor: e.actor && /^[0-9a-f:-]{10,}$/i.test(e.actor) ? e.actor : undefined, system: e.actor && !/^[0-9a-f:-]{10,}$/i.test(e.actor) ? e.actor : undefined })),
    siteUrl: ctx.siteUrl,
    today: today(),
  };
}));

resolver.define('getMatrix', wrap('read', async () => {
  await ensureCorpusQuick();
  try {
    return await buildMatrix();
  } catch (e) {
    // Tables are created by the install job; until it finishes, show an empty, "preparing" matrix.
    if (/doesn't exist|does not exist|no such table|Unknown table/i.test((e as Error).message)) {
      return { generatedAt: new Date().toISOString(), today: today(), ads: [], assets: [], cells: [], totals: {}, adCount: 0, fleetSource: undefined, dueSoonDays: 30, preparing: true };
    }
    throw e;
  }
}));

resolver.define('getCell', wrap('read', async (p) => cellDetail(str(p.adNumber, 20), str(p.assetId, 64))));

resolver.define('getFleet', wrap('read', async () => listAssets()));

resolver.define('getEvents', wrap('read', async () => recentEvents(50)));

resolver.define('getJob', wrap('read', async (p) => getJob(str(p.id, 80))));

resolver.define('importAd', wrap('write', async (p, ctx) => {
  const input = str(p.input, 30);
  if (!AD_NUMBER.test(input) && !FR_DOC.test(input)) throw new Error('Enter an AD number like 2026-25-07 or a Federal Register document number like 2026-25320.');
  let stored: StoredAd;
  let note: string | undefined;
  try {
    stored = await fetchAdByNumber(input);
  } catch (e) {
    const cached = (seedAds as StoredAd[]).find((s) => s.adNumber === input || s.frDocumentNumber === input);
    if (!cached) throw e;
    stored = cached;
    note = `Federal Register unavailable (${(e as Error).message}); used the bundled copy of AD ${cached.adNumber}.`;
  }
  const r = await importStored(stored, 'api', ctx.accountId ?? null);
  await ping('import', r.adNumber);
  return { ...r, note };
}));

resolver.define('setDecision', wrap('write', async (p, ctx) => {
  const d = p.decision === 'in' || p.decision === 'out' ? p.decision : null;
  const reason = str(p.reason, 500);
  if (d === 'out' && reason.length < 10) throw new Error('Record why it does not apply (e.g. "S/N 5123 not listed in EASA AD 2026-0142 para (1)").');
  await recordDecision(str(p.adNumber, 20), str(p.assetId, 64), str(p.key, 120), d, ctx.accountId ?? 'unknown', reason);
  return cellDetail(str(p.adNumber, 20), str(p.assetId, 64));
}));

resolver.define('setManualDue', wrap('write', async (p, ctx) => {
  const date = isoDate(p.date);
  if (!date) throw new Error('Enter the due date as YYYY-MM-DD.');
  const adNumber = str(p.adNumber, 20);
  const assetId = str(p.assetId, 64);
  const existing = (await listRecords()).find((r) => r.adNumber === adNumber && r.assetId === assetId);
  // Keep the record's state (a COMPLIED recurring record keeps its history); the manual due point drives the next due.
  await upsertRecord({ ...(existing ?? { adNumber, assetId }), adNumber, assetId, state: existing?.state === 'NOT_APPLICABLE' ? 'OPEN' : existing?.state ?? 'OPEN', manualDue: { date, note: str(p.note, 200) || 'referenced document' }, updatedBy: ctx.accountId });
  await logEvent('manual-due', adNumber, `Due point ${date} entered for ${assetId}`, ctx.accountId ?? null);
  return cellDetail(adNumber, assetId);
}));

resolver.define('createWorkItem', wrap('write', async (p, ctx) => {
  const settings = await getSettings();
  if (!settings.projectKey) throw new Error('No Jira project configured. Open Setup first.');
  const detail = await cellDetail(str(p.adNumber, 20), str(p.assetId, 64));
  const rec = detail.record as { issueKey?: string; openIssue?: boolean; state?: string } | undefined;
  if (rec?.issueKey && (rec.openIssue || rec.state !== 'COMPLIED')) return { key: rec.issueKey, existing: true };
  const issue = await createWorkItem({
    projectKey: settings.projectKey, adNumber: detail.ad.adNumber, adTitle: detail.ad.title, effectiveDate: detail.ad.effectiveDate, sourceUrl: detail.ad.sourceUrl,
    asset: detail.asset, cell: detail.cell, applicabilityText: detail.applicability.text,
    trace: detail.verdict.trace.map((t) => `${t.check}: ${t.result} — ${t.detail}`),
  });
  await setIssueKey(detail.ad.adNumber, detail.asset.id, issue.key, ctx.accountId ?? 'unknown');
  await logEvent('work-item', detail.ad.adNumber, `Created ${issue.key} for ${detail.asset.tail}`, ctx.accountId ?? null);
  return { key: issue.key, existing: false };
}));

resolver.define('getIssuePanel', wrap('read', async (_p, ctx) => {
  const key = ctx.extension?.issue?.key;
  if (!key) return { linked: false };
  const link = await getIssueLink(key);
  if (!link) return { linked: false, issueKey: key };
  const detail = await cellDetail(link.adNumber, link.assetId);
  const rec = detail.record as { state?: string; issueKey?: string; openIssue?: boolean; updatedBy?: string } | undefined;
  // This work item still needs a sign-off unless its own record was signed (previous cycles / sample history don't count).
  const isCurrent = !rec?.issueKey || rec.issueKey === key;
  const signedHere = !!rec && (rec.state === 'COMPLIED' || rec.state === 'NOT_APPLICABLE') && rec.issueKey === key && !rec.openIssue && rec.updatedBy !== 'sample';
  return { linked: true, issueKey: key, canSignOff: isCurrent && !signedHere, supersededBy: isCurrent ? undefined : rec?.issueKey, ...detail };
}));

resolver.define('signOff', wrap('read', async (p, ctx) => {
  const key = ctx.extension?.issue?.key;
  if (!key) throw new Error('Sign-off is only available on a work item.');
  await requireEditIssue(ctx.accountId, key);
  const link = await getIssueLink(key);
  if (!link) throw new Error('This work item is not linked to an AD Sentinel record.');
  const state = p.state === 'NOT_APPLICABLE' ? 'NOT_APPLICABLE' : 'COMPLIED';
  const method = str(p.method, 1000);
  const signedBy = str(p.signedBy, 200);
  const certificateNo = str(p.certificateNo, 40);
  const date = isoDate(p.date) ?? today();
  if (!method) throw new Error('Describe the method of compliance (required by 14 CFR 91.417(a)(2)(v)).');
  if (!signedBy || !certificateNo) throw new Error('Enter the name and certificate number of the person approving the work.');
  const before = await cellDetail(link.adNumber, link.assetId);
  const cur = before.record as { issueKey?: string } | undefined;
  if (cur?.issueKey && cur.issueKey !== key) throw new Error(`This is a previous cycle's work item; the current one is ${cur.issueKey}. Sign off there.`);
  if (state === 'NOT_APPLICABLE' && before.verdict.verdict === 'APPLIES') {
    throw new Error('The engine determined this AD applies; "not applicable" can only resolve a Needs-review verdict. If you believe the engine is wrong, record the reason as a comment and contact your Director of Maintenance.');
  }
  const existing = (await listRecords()).find((r) => r.adNumber === link.adNumber && r.assetId === link.assetId);
  await upsertRecord({ ...(existing ?? {}), adNumber: link.adNumber, assetId: link.assetId, state, method, lastDone: { date, hours: num(p.hours), cycles: num(p.cycles) }, signedBy, certificateNo, issueKey: key, manualDue: undefined, openIssue: false, signedByAccountId: ctx.accountId, updatedBy: ctx.accountId });
  const detail = await cellDetail(link.adNumber, link.assetId);
  await addSignOffComment(key, [
    `AD ${link.adNumber} — ${state === 'COMPLIED' ? 'complied' : 'determined not applicable'} on ${date}${num(p.hours) !== undefined ? ` at ${num(p.hours)} h` : ''}${num(p.cycles) !== undefined ? ` / ${num(p.cycles)} cycles` : ''}`,
    `Method of compliance: ${method}`,
    `Approved by: ${signedBy}, certificate no. ${certificateNo} (entered by Atlassian account ${ctx.accountId})`,
    detail.cell.dueDate ? `Next action due: ${detail.cell.dueDate}${detail.cell.dueHours ? ` / ${detail.cell.dueHours} h` : ''} (recurring)` : 'No recurring action',
  ]);
  const transitioned = await transitionToDone(key);
  await logEvent('sign-off', link.adNumber, `${key} signed off by ${signedBy} (${certificateNo})`, ctx.accountId ?? null);
  const settings = await getSettings();
  let published = false;
  if (settings.spaceId && link.tail) {
    try { await publishRecords(ctx.siteUrl, [link.tail]); published = true; } catch { /* reported via flag */ }
  }
  await ping('sign-off', link.adNumber);
  return { ...detail, transitioned, published };
}));

resolver.define('previewCsv', wrap('write', async (p) => previewCsv(String(p.text ?? '').slice(0, 200_000), p.mapping)));
resolver.define('importCsv', wrap('write', async (p, ctx) => importCsv(String(p.text ?? '').slice(0, 200_000), p.mapping, ctx.accountId ?? 'unknown')));

resolver.define('previewHistory', wrap('write', async (p) => previewHistory(String(p.text ?? '').slice(0, 200_000))));
resolver.define('importHistory', wrap('write', async (p, ctx) => importHistory(String(p.text ?? '').slice(0, 200_000), ctx.accountId ?? 'unknown')));

resolver.define('saveAsset', wrap('write', async (p, ctx) => saveUserAsset(p, ctx.accountId ?? 'unknown')));

resolver.define('getEasa', wrap('read', async (p) => fetchEasaAd(str(p.id, 40))));

// --- setup (admin)
resolver.define('setupStatus', wrap('admin', async () => {
  const [settings, project, space, assets] = await Promise.all([getSettings(), findProject(), findSpace().catch(() => undefined), detectAssets()]);
  return { settings, project, space, assets, adsInDb: (await listAds()).length };
}));

resolver.define('createProject', wrap('admin', async (_p, ctx) => {
  const existing = await findProject();
  const p = existing ?? (await createProject(ctx.accountId!));
  await saveSettings({ projectKey: p.key, projectId: p.id });
  return p;
}));

resolver.define('useProject', wrap('admin', async (p) => {
  const key = str(p.key, 20).toUpperCase();
  const found = await findProject(key);
  if (!found) throw new Error(`Project ${key} not found or not visible to the app.`);
  await saveSettings({ projectKey: found.key, projectId: found.id });
  return found;
}));

resolver.define('createSpace', wrap('admin', async () => {
  const s = (await findSpace()) ?? (await createSpace());
  await saveSettings({ spaceKey: s.key, spaceId: s.id });
  return s;
}));

resolver.define('useSpace', wrap('admin', async (p) => {
  const key = str(p.key, 40);
  const s = await findSpace(key);
  if (!s) throw new Error(`Space ${key} not found or not visible to the app.`);
  await saveSettings({ spaceKey: s.key, spaceId: s.id });
  return s;
}));

resolver.define('startJob', wrap('admin', async (p, ctx) => {
  const kind = str(p.kind, 20) as JobKind;
  if (!['install', 'seed', 'cleanup', 'ingest', 'publish', 'sync', 'backfill', 'llm-eval', 'llm-all'].includes(kind)) throw new Error('Unknown job');
  const prev = await latestJob(kind);
  if (prev && (prev.state === 'queued' || prev.state === 'running') && Date.now() - prev.startedAt < 15 * 60_000) return prev;
  if (kind === 'seed' && (await getSettings()).seeded) throw new Error('The sample fleet is already loaded. Remove it first to reload.');
  return enqueue(kind, { actor: ctx.accountId ?? null, siteUrl: ctx.siteUrl ?? null, wipe: !!p.wipe });
}));

resolver.define('publishRecords', wrap('write', async (_p, ctx) => enqueue('publish', { actor: ctx.accountId ?? null, siteUrl: ctx.siteUrl ?? null })));

resolver.define('llmUsage', wrap('admin', async () => llmUsage()));

resolver.define('saveSettings', wrap('admin', async (p) => {
  const patch: Record<string, unknown> = {};
  if (p.dueSoonDays !== undefined) patch.dueSoonDays = Math.max(1, Math.min(365, Math.floor(Number(p.dueSoonDays) || 30)));
  return saveSettings(patch);
}));

resolver.define('dismissTour', wrap('read', async (p, ctx) => {
  // Per user: one person dismissing the tour does not hide it for everyone.
  const key = `tour:${ctx.accountId}`;
  const cur = ((await kvs.get(key)) as string[] | undefined) ?? [];
  await kvs.set(key, [...new Set([...cur, str(p.step, 40)])]);
  return true;
}));

export const handler = resolver.getDefinitions();

// ------------------------------------------------------------------ Confluence side (macro + byline item)

const confluenceResolver = new Resolver();

interface CfCtx { accountId?: string; extension?: { content?: { id?: string } } }

/**
 * Live AD work-item status for an aircraft (or the fleet), read from Jira AS THE VIEWER.
 * No app-level data is exposed: Jira returns only work items the viewer may browse.
 */
confluenceResolver.define('liveStatus', async (req: { payload: { tail?: string }; context: CfCtx }) => {
  try {
    if (!req.context?.accountId) return { ok: false, error: 'Sign in to see live AD status.' };
    let tail = str(req.payload?.tail, 12).toUpperCase();
    const contentId = req.context.extension?.content?.id;
    if (!tail && contentId) {
      const pr = await api.asUser().requestConfluence(route`/wiki/api/v2/pages/${contentId}`, { headers: { Accept: 'application/json' } });
      if (pr.ok) tail = ((await pr.json()) as { title: string }).title.match(/AD status record\s*[—-]\s*([A-Z0-9-]+)/i)?.[1]?.toUpperCase() ?? '';
    }
    if (tail && !/^[A-Z0-9][A-Z0-9-]{1,9}$/.test(tail)) return { ok: false, error: 'Invalid registration.' };
    const jql = `labels = airworthiness-directive${tail ? ` AND labels = "tail-${tail.replace(/[^\w-]/g, '')}"` : ' AND statusCategory != Done'} ORDER BY duedate ASC`;
    const res = await api.asUser().requestJira(route`/rest/api/3/search/jql`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ jql, maxResults: 50, fields: ['summary', 'duedate', 'status'] }),
    });
    if (!res.ok) return { ok: false, error: res.status === 401 || res.status === 403 ? 'You do not have access to the AD Sentinel work items in Jira.' : `Jira returned ${res.status}` };
    const body = (await res.json()) as { issues: { key: string; fields: { summary: string; duedate?: string; status: { name: string; statusCategory: { key: string } } } }[] };
    const t = today();
    const soon = addCalendar(t, 30, 'days');
    const base = `https://${(req.context as { siteUrl?: string }).siteUrl?.replace(/^https?:\/\//, '') ?? ''}`;
    const items = body.issues.map((i) => ({
      key: i.key, summary: i.fields.summary.replace(/^AD /, '').slice(0, 90), due: i.fields.duedate, status: i.fields.status.name, category: i.fields.status.statusCategory.key,
      overdue: !!i.fields.duedate && i.fields.duedate < t && i.fields.status.statusCategory.key !== 'done', url: `${base}/browse/${i.key}`,
    }));
    const open = items.filter((i) => i.category !== 'done');
    return { ok: true, data: { tail: tail || undefined, items, open: open.length, overdue: open.filter((i) => i.overdue).length, dueSoon: open.filter((i) => !i.overdue && i.due && i.due <= soon).length, asOf: new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC' } };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
});

export const confluenceHandler = confluenceResolver.getDefinitions();

async function ensureCorpusQuick(): Promise<void> {
  const s = await getSettings();
  if (!s.corpusLoaded || (s.engineVersion ?? 0) < ENGINE_VERSION) {
    const job = await latestJob('install');
    // (Re)start the install job if it never ran, failed, or has been stuck for 15 minutes.
    if (!job || job.state === 'failed' || (job.state !== 'done' && Date.now() - job.startedAt > 15 * 60_000)) await enqueue('install', {});
  }
}

// ------------------------------------------------------------------ lifecycle + queue

export async function onInstall(): Promise<void> {
  await enqueue('install', {});
}

export async function jobConsumer(event: { body: { id: string; kind: JobKind; actor?: string | null; siteUrl?: string | null; wipe?: boolean; term?: string } }) {
  const { id, kind, actor, siteUrl } = event.body;
  await setJob(id, { state: 'running' });
  try {
    let result: unknown;
    if (kind !== 'install') await migrate(); // idempotent; new tables (e.g. llm_calls) exist before any job uses them
    if (kind === 'install') {
      await migrate();
      await ensureCorpus();
      // Install-time demo data (removable in one click): a realistic sample fleet, in Assets when available.
      const st = await getSettings();
      let seeded: unknown = undefined;
      if (!st.seeded && !st.sampleRemoved && (await listAssets()).length === 0) seeded = await loadSampleFleet('install');
      result = { ads: (await listAds()).length, seeded };
    } else if (kind === 'seed') {
      await migrate();
      result = await loadSampleFleet(actor ?? 'unknown');
    } else if (kind === 'cleanup') {
      const fleet = await cleanupSampleFleet(actor ?? 'unknown');
      if (event.body.wipe) await wipeAll();
      result = { ...fleet, wiped: !!event.body.wipe };
    } else if (kind === 'ingest') {
      result = await ingestNew(actor ?? null);
    } else if (kind === 'publish') {
      result = await publishRecords(siteUrl ?? undefined);
    } else if (kind === 'sync') {
      result = await syncFromAssets(actor ?? 'unknown');
    } else if (kind === 'llm-check') {
      // AI cross-check of compliance times for one AD (after import). Only the reconciled view is stored.
      const n = String((event.body as { adNumber?: string }).adNumber ?? '');
      const ad = await getAd(n);
      if (ad) {
        const a = analyseStored({ adNumber: ad.adNumber, frDocumentNumber: ad.frDoc, title: ad.title, effectiveDate: ad.effectiveDate, publicationDate: ad.publicationDate, sourceUrl: ad.sourceUrl, text: ad.text });
        const c = await crossCheck(a.ad, a.plan.requirements, 'import');
        await saveCrossCheck(n, c);
        result = { adNumber: n, statuses: c.reconciled.map((r) => `${r.paragraph}:${r.status}`), error: c.error };
      }
    } else if (kind === 'llm-all') {
      // Cross-check every stored AD that has directly stated compliance times and no AI reading yet.
      let queued = 0;
      for (const a of await listAds()) {
        if (a.llm || !a.plan.requirements.some((r) => r.initial.length || r.repeat.length)) continue;
        await enqueue('llm-check', { adNumber: a.adNumber });
        queued++;
      }
      result = { queued };
    } else if (kind === 'llm-eval') {
      // Evaluation on the bundled held-out set (public AD texts); raw outputs go to a Confluence page for offline scoring.
      const from = Number((event.body as { from?: number }).from ?? 0);
      const batch = (evalAds as StoredAd[]).slice(from, from + 8);
      const lines: string[] = [];
      for (const s of batch) {
        const a = analyseStored(s);
        const c = await crossCheck(a.ad, a.plan.requirements, 'eval');
        lines.push(JSON.stringify({ frDoc: s.frDocumentNumber, adNumber: s.adNumber, extraction: c.extraction ?? null, error: c.error ?? null }));
      }
      const st = await getSettings();
      if (st.spaceId) await appendEvalPage(st.spaceId, lines);
      if (from + 8 < (evalAds as StoredAd[]).length && (await spentUsd()) < LLM_BUDGET_USD) await enqueue('llm-eval', { actor, from: from + 8 });
      result = { from, done: batch.length, usage: await llmUsage() };
    } else if (kind === 'backfill') {
      // Fan out: one job per manufacturer keeps each run inside the 900 s budget and polite to the Federal Register.
      const terms = makeTerms(await listAssets());
      for (const [i, term] of terms.entries()) await enqueue('backfill-make', { actor, term, last: i === terms.length - 1 });
      result = { makes: terms };
    } else if (kind === 'backfill-make') {
      result = await backfillMake(String((event.body as { term?: string }).term ?? ''), actor ?? null);
    }
    await setJob(id, { state: 'done', result, finishedAt: Date.now() });
    await ping(kind);
  } catch (e) {
    const msg = (e as Error).message ?? String(e);
    await setJob(id, { state: 'failed', message: msg, finishedAt: Date.now() });
    // Permissions are eventually consistent right after install: retry the install job.
    if (kind === 'install' && /401|403|not.*permit/i.test(msg)) {
      return new InvocationError({ retryAfter: 60, retryReason: InvocationErrorCode.FUNCTION_RETRY_REQUEST });
    }
  }
  return undefined;
}

/** Scheduled + on-demand ingest of new AD final rules from the Federal Register. */
async function ingestNew(actor: string | null) {
  await migrate();
  await ensureCorpus();
  const s = await getSettings();
  const since = s.lastIngestDate ?? addCalendar(today(), -10, 'days');
  let listed;
  try {
    listed = await listNewAds(since, 40);
  } catch (e) {
    await logEvent('ingest-failed', null, `Federal Register unreachable: ${(e as Error).message}. Using the cached corpus.`, actor);
    return { imported: 0, error: (e as Error).message };
  }
  let imported = 0;
  const affecting: string[] = [];
  for (const d of listed) {
    const n = adNumberFromListing(d);
    if (!n || (await hasAd(n))) continue;
    try {
      const stored = await fetchListed(d);
      const r = await importStored(stored, 'api', actor);
      imported++;
      if (r.affected.length) {
        affecting.push(n);
        await logEvent('new-ad', n, `New AD ${n} affects ${r.affected.length} fleet item(s): ${[...new Set(r.affected.map((x) => x.tail))].join(', ')}`, actor);
      }
    } catch (e) {
      await logEvent('ingest-error', n, `Could not import ${n}: ${(e as Error).message}`, actor);
    }
  }
  await saveSettings({ lastIngestDate: today() });
  for (const n of affecting) await ping('new-ad', n);
  return { imported, affecting, since };
}

/** Import the newest AD final rules for one manufacturer (up to 60), skipping ADs already in the library. */
async function backfillMake(term: string, actor: string | null) {
  if (!term) return { imported: 0 };
  const listed = await listByTerm(term, 60);
  let imported = 0, affecting = 0;
  for (const d of listed) {
    const n = adNumberFromListing(d);
    if (!n || (await hasAd(n))) continue;
    try {
      const r = await importStored(await fetchListed(d), 'api', actor);
      imported++;
      if (r.affected.length) affecting++;
    } catch (e) {
      await logEvent('ingest-error', n, `Backfill could not import AD ${n}: ${(e as Error).message}`, actor);
    }
    await new Promise((res) => setTimeout(res, 700));
  }
  // Coverage is derived from these 'backfill' events (no shared read-modify-write between parallel jobs).
  await logEvent('backfill', null, `Backfill "${term}": ${imported} ADs imported, ${affecting} affect the fleet`, actor);
  await ping('backfill');
  return { term, imported, affecting };
}

export async function scheduledIngest(): Promise<void> {
  await enqueue('ingest', { actor: null });
}

// ------------------------------------------------------------------ Rovo actions / MCP tools

/**
 * Actions run as the invoking user. Authorization is checked with asUser()
 * before any asApp()/SQL access; inputs are never trusted for identity.
 */
async function actionGuard(): Promise<void> {
  // The asUser() permission call inside requireRead is the real check (it fails without a user).
  await requireRead('action-invoker');
}

/** Status words for Rovo/MCP output, same vocabulary as the UI. */
export function statusWord(status: string, reviewKind?: string): string {
  if (status === 'REVIEW') return reviewKind === 'DUE_POINT' ? 'NEEDS_DUE_POINT' : 'NEEDS_DECISION';
  if (status === 'AIRWORTHY') return 'OPEN_NOT_DUE';
  return status;
}

function fmtCell(c: { adNumber: string; tail?: string; status: string; reviewKind?: string; dueDate?: string; reason: string }) {
  return `${c.tail ?? ''} · AD ${c.adNumber} · ${statusWord(c.status, c.reviewKind)}${c.dueDate ? ` · due ${c.dueDate}` : ''} · ${c.reason}`;
}

async function safeAction(fn: () => Promise<unknown>) {
  try {
    await actionGuard();
    return await fn();
  } catch (e) {
    return { error: (e as Error).message };
  }
}

export async function actionFleetStatus(payload: { tail?: string }) {
  return safeAction(async () => {
    const m = await buildMatrix();
    const tail = str(payload?.tail, 20).toUpperCase();
    const assets = m.assets.filter((a) => a.kind === 'aircraft' && (!tail || a.tail === tail));
    if (tail && !assets.length) return { error: `No aircraft ${tail} in the fleet.` };
    return {
      asOf: m.today,
      workload: m.workload,
      aircraft: assets.map((a) => ({ tail: a.tail, model: a.model, serial: a.serialNumber, status: statusWord(a.status), counts: Object.fromEntries(Object.entries(a.counts).map(([k, v]) => [statusWord(k), v])) })),
      openItems: m.cells.filter((c) => (!tail || c.tail === tail) && ['OVERDUE', 'DUE_SOON', 'REVIEW', 'AIRWORTHY'].includes(c.status)).slice(0, 40).map(fmtCell),
      note: 'Statuses: OVERDUE, DUE_SOON, NEEDS_DECISION (applicability needs a human decision), NEEDS_DUE_POINT (applies; due point from the referenced document), OPEN_NOT_DUE, COMPLIED. Deterministic engine; verify against the AD text.',
    };
  });
}

export async function actionDueSoon(payload: { days?: number; tail?: string }) {
  return safeAction(async () => {
    const days = Math.max(1, Math.min(365, Math.floor(Number(payload?.days) || 30)));
    const tail = str(payload?.tail, 20).toUpperCase();
    const m = await buildMatrix();
    const limit = addCalendar(m.today, days, 'days');
    const items = m.cells
      .filter((c) => (!tail || c.tail === tail) && c.status !== 'COMPLIED' && c.status !== 'NOT_APPLICABLE' && ((c.dueDate && c.dueDate <= limit) || c.status === 'OVERDUE'))
      .sort((a, b) => (a.dueDate ?? '').localeCompare(b.dueDate ?? ''));
    const review = m.cells.filter((c) => (!tail || c.tail === tail) && c.status === 'REVIEW').length;
    return { window: `${m.today} to ${limit}`, count: items.length, items: items.map(fmtCell), needsReview: review, note: review ? `${review} item(s) need a human applicability decision and have no due date yet.` : undefined };
  });
}

export async function actionCheckApplicability(payload: { adNumber?: string; tail?: string }) {
  return safeAction(async () => {
    const n = str(payload?.adNumber, 30);
    if (!AD_NUMBER.test(n)) return { error: 'adNumber must look like 2026-25-07' };
    const tail = str(payload?.tail, 20).toUpperCase();
    const ad = await getAd(n);
    let source = 'stored';
    let rule = ad?.rule;
    if (!ad) {
      // Read-only: analyse the live Federal Register text without storing it.
      const live = await fetchAdByNumber(n).catch(() => (seedAds as StoredAd[]).find((s) => s.adNumber === n));
      if (!live) return { error: `AD ${n} not found in the Federal Register.` };
      rule = analyseStored(live).rule;
      source = 'federal-register (not imported)';
    }
    const assets = (await listAssets()).filter((a) => !tail || a.tail === tail);
    const results = assets.map((a: Asset) => ({ asset: `${a.tail} ${a.kind} ${a.model} S/N ${a.serialNumber}`, ...evaluate(rule!, a) }))
      .filter((r) => r.verdict !== 'NOT_APPLICABLE' || tail)
      .map((r) => ({ asset: r.asset, verdict: r.verdict === 'NEEDS_REVIEW' ? 'NEEDS_DECISION' : r.verdict, reason: r.reason, trace: r.trace.slice(0, 6).map((t) => `${t.check}: ${t.result} — ${t.detail}`) }));
    return { adNumber: n, source, models: rule!.groups.flatMap((g) => g.models).slice(0, 40), references: rule!.references.map((r) => r.id), results, unaffectedCount: assets.length - results.length };
  });
}

export async function actionExplainAd(payload: { adNumber?: string }) {
  return safeAction(async () => {
    const n = str(payload?.adNumber, 30);
    if (!AD_NUMBER.test(n)) return { error: 'adNumber must look like 2026-25-07' };
    const stored = await getAd(n);
    const a = stored ? { rule: stored.rule, plan: stored.plan, title: stored.title, eff: stored.effectiveDate, url: stored.sourceUrl } : await fetchAdByNumber(n).then((s) => { const x = analyseStored(s); return { rule: x.rule, plan: x.plan, title: s.title, eff: x.ad.effectiveDate, url: s.sourceUrl }; });
    return {
      adNumber: n, title: a.title, effectiveDate: a.eff, source: a.url, designHolder: a.rule.tcHolder, productType: a.rule.productType,
      applicability: a.rule.groups.map((g) => ({ group: g.label, models: g.models.slice(0, 30), serials: g.serials.all ? 'all' : g.serials, conditions: g.conditions.map((c) => `${c.exclusion ? 'except ' : ''}${c.kind}: ${(c.partNumbers ?? c.identifiers ?? []).join(', ')}`) })),
      definedByReference: a.rule.references.map((r) => r.id),
      needsHumanReading: a.rule.unparsed.map((u) => u.text).slice(0, 5),
      compliance: a.plan.requirements.slice(0, 6).map((r) => ({ paragraph: r.paragraph, action: r.action, initial: r.initial.map((t) => t.text), combinator: r.initialCombinator, repeat: r.repeat.map((t) => t.text), byReference: r.byReference?.id })),
      supersedes: a.plan.supersedure.supersedes,
    };
  });
}

function callerOf(context: unknown): string {
  const c = context as { principal?: { accountId?: string }; accountId?: string } | undefined;
  return c?.principal?.accountId ?? c?.accountId ?? 'rovo-action';
}

export async function actionCreateWorkItem(payload: { adNumber?: string; tail?: string }, context?: unknown) {
  const caller = callerOf(context);
  return safeAction(async () => {
    const settings = await getSettings();
    await requireWrite('rovo-user', settings.projectKey);
    const n = str(payload?.adNumber, 30);
    const tail = str(payload?.tail, 20).toUpperCase();
    if (!settings.projectKey) return { error: 'AD Sentinel is not set up (no Jira project).' };
    const m = await buildMatrix();
    const cells = m.cells.filter((c) => c.adNumber === n && c.tail === tail && c.verdict === 'APPLIES' && c.status !== 'COMPLIED' && c.status !== 'NOT_APPLICABLE');
    if (!cells.length) {
      const review = m.cells.filter((c) => c.adNumber === n && c.tail === tail && c.verdict === 'NEEDS_REVIEW');
      return { error: review.length ? `AD ${n} on ${tail} needs a human applicability decision first (open the cell in AD Sentinel).` : `AD ${n} has no open applicable item on ${tail}.` };
    }
    const created: string[] = [];
    for (const c of cells) {
      const detail = await cellDetail(c.adNumber, c.assetId);
      const rec = detail.record as { issueKey?: string; openIssue?: boolean; state?: string } | undefined;
      if (rec?.issueKey && (rec.openIssue || rec.state !== 'COMPLIED')) { created.push(`${rec.issueKey} (existing)`); continue; }
      const issue = await createWorkItem({ projectKey: settings.projectKey, adNumber: n, adTitle: detail.ad.title, effectiveDate: detail.ad.effectiveDate, sourceUrl: detail.ad.sourceUrl, asset: detail.asset, cell: detail.cell, applicabilityText: detail.applicability.text, trace: detail.verdict.trace.map((t) => `${t.check}: ${t.result} — ${t.detail}`) });
      await setIssueKey(n, c.assetId, issue.key, caller);
      await logEvent('work-item', n, `Created ${issue.key} for ${tail} via Rovo/MCP action`, caller);
      created.push(issue.key);
    }
    return { created };
  });
}

