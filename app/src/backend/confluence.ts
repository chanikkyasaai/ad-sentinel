import api, { route } from '@forge/api';
import type { MatrixCell } from '../core';
import type { AdSummary, StoredAsset, StoredRecord } from './db';

/**
 * Confluence AD status record, one page per aircraft, shaped after
 * 14 CFR 91.417(a)(2)(v): "The current status of applicable airworthiness
 * directives (AD) including, for each, the method of compliance, the AD number
 * and revision date. If the AD involves recurring action, the time and date
 * when the next action is required."
 */

const JSON_HEADERS = { 'Content-Type': 'application/json', Accept: 'application/json' };
export const SPACE_KEY = 'ADS';

export async function findSpace(key = SPACE_KEY): Promise<{ id: string; key: string } | undefined> {
  const res = await api.asApp().requestConfluence(route`/wiki/api/v2/spaces?keys=${key}`, { headers: JSON_HEADERS });
  if (!res.ok) return undefined;
  const body = (await res.json()) as { results: { id: string; key: string }[] };
  return body.results[0];
}

export async function createSpace(): Promise<{ id: string; key: string }> {
  const res = await api.asApp().requestConfluence(route`/wiki/rest/api/space`, {
    method: 'POST', headers: JSON_HEADERS,
    body: JSON.stringify({ key: SPACE_KEY, name: 'AD Sentinel Records', description: { plain: { value: 'Airworthiness directive status records maintained by AD Sentinel (14 CFR 91.417(a)(2)(v)).', representation: 'plain' } } }),
  });
  if (res.status === 404 || (res.status === 401 && !(await api.asApp().requestConfluence(route`/wiki/api/v2/spaces?limit=1`, { headers: JSON_HEADERS })).ok)) {
    throw new Error('Confluence is not available on this site. Add Confluence (Free works) and run this step again; everything else in AD Sentinel works without it.');
  }
  if (!res.ok) throw new Error(`Could not create Confluence space ${SPACE_KEY} (${res.status}): ${(await res.text()).slice(0, 200)}`);
  const s = (await res.json()) as { id: number; key: string };
  const found = await findSpace(s.key);
  return found ?? { id: String(s.id), key: s.key };
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export interface RecordRow {
  ad: AdSummary;
  asset: StoredAsset;
  cell: MatrixCell;
  record?: StoredRecord;
  issueUrl?: string;
}

const STATUS_COLOUR: Record<string, string> = { REVIEW_DUE: 'Purple', OVERDUE: 'Red', DUE_SOON: 'Yellow', REVIEW: 'Purple', AIRWORTHY: 'Blue', COMPLIED: 'Green', NOT_APPLICABLE: 'Grey' };
const STATUS_LABEL: Record<string, string> = { OVERDUE: 'Overdue', DUE_SOON: 'Due soon', REVIEW: 'Needs decision', REVIEW_DUE: 'Needs due point', AIRWORTHY: 'Open - not due', COMPLIED: 'Complied', NOT_APPLICABLE: 'Not applicable' };

export function recordPageBody(tail: string, aircraft: StoredAsset | undefined, rows: RecordRow[], generatedAt: string, coverage = 'bundled corpus plus imported ADs'): string {
  const lozenge = (s: string) => `<ac:structured-macro ac:name="status"><ac:parameter ac:name="colour">${STATUS_COLOUR[s] ?? 'Grey'}</ac:parameter><ac:parameter ac:name="title">${esc(STATUS_LABEL[s] ?? s)}</ac:parameter></ac:structured-macro>`;
  const tr = rows.map((r) => {
    const recurring = r.ad.plan.requirements.some((q) => q.repeat.length > 0);
    const next = r.cell.dueDate ? `${r.cell.dueDate}${r.cell.dueHours ? ` / ${r.cell.dueHours} h` : ''}${r.cell.dueCycles ? ` / ${r.cell.dueCycles} cyc` : ''}` : r.cell.status === 'COMPLIED' ? '—' : 'To be determined';
    const done = r.record?.lastDone ? `${r.record.lastDone.date}${r.record.lastDone.hours !== undefined ? ` at ${r.record.lastDone.hours} h` : ''}` : '';
    const who = r.record?.signedBy ? `${esc(r.record.signedBy)}${r.record.certificateNo ? ` (cert. ${esc(r.record.certificateNo)})` : ''}` : '';
    const what = r.asset.kind === 'aircraft' ? 'Airframe' : `${r.asset.kind} ${esc(r.asset.model)} S/N ${esc(r.asset.serialNumber)}`;
    return `<tr><td><a href="${esc(r.ad.sourceUrl ?? '#')}">AD ${esc(r.ad.adNumber)}</a> (eff. ${esc(r.ad.effectiveDate ?? '')})<br/>${esc((r.ad.rule.subject ?? r.ad.title.replace(/^Airworthiness Directives;\s*/, '')).slice(0, 80))}</td><td>${what}</td><td>${lozenge(r.cell.status === 'REVIEW' && r.cell.reviewKind === 'DUE_POINT' ? 'REVIEW_DUE' : r.cell.status)}</td><td>${esc(r.record?.method ?? (r.cell.status === 'NOT_APPLICABLE' ? r.cell.reason : ''))}${done ? `<br/>${esc(done)}` : ''}${who ? `<br/>${who}` : ''}</td><td>${recurring ? 'Yes' : 'No'}</td><td>${esc(next)}</td><td>${r.issueUrl ? `<a href="${esc(r.issueUrl)}">${esc(r.record?.issueKey ?? 'work item')}</a>` : ''}</td></tr>`;
  }).join('');
  const header = aircraft ? `${esc(aircraft.make)} ${esc(aircraft.model)}, S/N ${esc(aircraft.serialNumber)}${aircraft.utilisation ? `, ${aircraft.utilisation.hoursTotal} h TSN / ${aircraft.utilisation.cyclesTotal} cycles as of ${aircraft.utilisation.asOf}` : ''}` : '';
  return [
    `<p><strong>Aircraft ${esc(tail)}</strong> — ${header}</p>`,
    `<ac:structured-macro ac:name="info"><ac:rich-text-body><p>Current status of applicable airworthiness directives, maintained by AD Sentinel in the shape of 14 CFR 91.417(a)(2)(v): for each AD the method of compliance, the AD number and revision (effective) date, and for recurring ADs the time and date when the next action is required. Generated ${esc(generatedAt)}. The signed work items in Jira are the source records; this page is regenerated from them. Records under 91.417(a)(2) are retained and transferred with the aircraft (91.417(b)(2)).</p><p><strong>Coverage:</strong> this record lists the ADs in AD Sentinel's library (${coverage}). It is complete only for ADs in that library; run "Backfill ADs for my fleet" and reconcile against the FAA Dynamic Regulatory System before relying on it as the 91.417 record.</p></ac:rich-text-body></ac:structured-macro>`,
    `<table><thead><tr><th>AD / effective / subject</th><th>Item</th><th>Status</th><th>Method of compliance · accomplished · approved by</th><th>Recurring</th><th>Next action due</th><th>Work item</th></tr></thead><tbody>${tr || '<tr><td colspan="7">No applicable ADs recorded.</td></tr>'}</tbody></table>`,
  ].join('');
}

/** Tag record pages so the "AD status (live)" byline item shows only on them. */
async function tagRecord(pageId: string, tail: string): Promise<void> {
  try {
    const list = await api.asApp().requestConfluence(route`/wiki/api/v2/pages/${pageId}/properties?key=ad-sentinel-record`, { headers: JSON_HEADERS });
    if (list.ok && ((await list.json()) as { results: unknown[] }).results.length) return;
    await api.asApp().requestConfluence(route`/wiki/api/v2/pages/${pageId}/properties`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ key: 'ad-sentinel-record', value: { tail } }) });
  } catch {
    // byline simply won't show
  }
}

/** Best effort: show the wide 91.417 table on a full-width page. */
async function fullWidth(pageId: string): Promise<void> {
  try {
    const list = await api.asApp().requestConfluence(route`/wiki/api/v2/pages/${pageId}/properties?key=content-appearance-published`, { headers: JSON_HEADERS });
    const existing = list.ok ? ((await list.json()) as { results: { id: string; version: { number: number } }[] }).results[0] : undefined;
    if (existing) return;
    await api.asApp().requestConfluence(route`/wiki/api/v2/pages/${pageId}/properties`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ key: 'content-appearance-published', value: 'full-width' }) });
  } catch {
    // cosmetic only
  }
}

export async function upsertRecordPage(spaceId: string, title: string, body: string): Promise<{ id: string; url?: string }> {
  const find = await api.asApp().requestConfluence(route`/wiki/api/v2/spaces/${spaceId}/pages?title=${title}&body-format=storage`, { headers: JSON_HEADERS });
  const existing = find.ok ? ((await find.json()) as { results: { id: string; version: { number: number }; _links?: { webui?: string } }[] }).results[0] : undefined;
  if (existing) {
    const res = await api.asApp().requestConfluence(route`/wiki/api/v2/pages/${existing.id}`, {
      method: 'PUT', headers: JSON_HEADERS,
      body: JSON.stringify({ id: existing.id, status: 'current', title, body: { representation: 'storage', value: body }, version: { number: existing.version.number + 1, message: 'Updated by AD Sentinel' } }),
    });
    if (!res.ok) throw new Error(`Could not update page "${title}" (${res.status}): ${(await res.text()).slice(0, 200)}`);
    const p = (await res.json()) as { id: string; _links?: { webui?: string; base?: string } };
    await fullWidth(p.id);
    await tagRecord(p.id, title.replace(/^AD status record — /, ''));
    return { id: p.id, url: p._links?.webui };
  }
  const res = await api.asApp().requestConfluence(route`/wiki/api/v2/pages`, {
    method: 'POST', headers: JSON_HEADERS,
    body: JSON.stringify({ spaceId, status: 'current', title, body: { representation: 'storage', value: body } }),
  });
  if (!res.ok) throw new Error(`Could not create page "${title}" (${res.status}): ${(await res.text()).slice(0, 200)}`);
  const p = (await res.json()) as { id: string; _links?: { webui?: string } };
  await fullWidth(p.id);
  await tagRecord(p.id, title.replace(/^AD status record — /, ''));
  return { id: p.id, url: p._links?.webui };
}

/** Delete the record pages of the given tails only (sample cleanup). */
export async function deleteRecordPages(spaceId: string, tails: string[]): Promise<number> {
  let n = 0;
  for (const tail of [...new Set(tails)]) {
    const title = `AD status record — ${tail}`;
    const res = await api.asApp().requestConfluence(route`/wiki/api/v2/spaces/${spaceId}/pages?title=${title}`, { headers: JSON_HEADERS });
    if (!res.ok) continue;
    for (const p of ((await res.json()) as { results: { id: string }[] }).results) {
      const d = await api.asApp().requestConfluence(route`/wiki/api/v2/pages/${p.id}`, { method: 'DELETE' });
      if (d.ok) n++;
    }
  }
  return n;
}

/** Append raw AI cross-check evaluation lines (public AD data) to an evaluation page in the ADS space. */
export async function appendEvalPage(spaceId: string, lines: string[]): Promise<void> {
  const title = 'AD Sentinel AI cross-check evaluation (raw)';
  const find = await api.asApp().requestConfluence(route`/wiki/api/v2/spaces/${spaceId}/pages?title=${title}&body-format=storage`, { headers: JSON_HEADERS });
  const existing = find.ok ? ((await find.json()) as { results: { id: string; version: { number: number }; body?: { storage?: { value: string } } }[] }).results[0] : undefined;
  const block = lines.map((l) => `<p>${esc(l)}</p>`).join('');
  if (!existing) {
    await api.asApp().requestConfluence(route`/wiki/api/v2/pages`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ spaceId, status: 'current', title, body: { representation: 'storage', value: block } }) });
    return;
  }
  const prev = existing.body?.storage?.value ?? '';
  await api.asApp().requestConfluence(route`/wiki/api/v2/pages/${existing.id}`, { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify({ id: existing.id, status: 'current', title, body: { representation: 'storage', value: prev + block }, version: { number: existing.version.number + 1 } }) });
}
