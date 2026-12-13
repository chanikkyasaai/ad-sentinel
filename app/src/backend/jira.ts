import api, { route } from '@forge/api';
import type { MatrixCell } from '../core';
import type { StoredAsset } from './db';

/** Jira: compliance project, work items, issue properties, comments, transitions. */

const JSON_HEADERS = { 'Content-Type': 'application/json', Accept: 'application/json' };
export const PROJECT_KEY = 'ADS';
export const PROPERTY = 'ad-sentinel';

export async function findProject(key = PROJECT_KEY): Promise<{ id: string; key: string; name: string } | undefined> {
  const res = await api.asApp().requestJira(route`/rest/api/3/project/${key}`, { headers: JSON_HEADERS });
  if (!res.ok) return undefined;
  const p = (await res.json()) as { id: string; key: string; name: string };
  return { id: p.id, key: p.key, name: p.name };
}

/** Create the ADS business project (needs the app + calling admin). */
export async function createProject(leadAccountId: string): Promise<{ id: string; key: string }> {
  const res = await api.asApp().requestJira(route`/rest/api/3/project`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({
      key: PROJECT_KEY,
      name: 'AD Sentinel Compliance',
      projectTypeKey: 'business',
      projectTemplateKey: 'com.atlassian.jira-core-project-templates:jira-core-simplified-task-tracking',
      leadAccountId,
      assigneeType: 'UNASSIGNED',
      description: 'Airworthiness directive compliance work items created by AD Sentinel.',
    }),
  });
  if (!res.ok) throw new Error(`Could not create project ${PROJECT_KEY} (${res.status}): ${(await res.text()).slice(0, 200)}`);
  const p = (await res.json()) as { id: number; key: string };
  return { id: String(p.id), key: p.key };
}

async function issueTypeId(projectKey: string): Promise<string> {
  const res = await api.asApp().requestJira(route`/rest/api/3/issue/createmeta/${projectKey}/issuetypes`, { headers: JSON_HEADERS });
  if (!res.ok) throw new Error(`Cannot read issue types for ${projectKey} (${res.status})`);
  const body = (await res.json()) as { issueTypes?: { id: string; name: string; subtask: boolean }[]; values?: { id: string; name: string; subtask: boolean }[] };
  const types = (body.issueTypes ?? body.values ?? []).filter((t) => !t.subtask);
  const t = types.find((x) => /^task$/i.test(x.name)) ?? types[0];
  if (!t) throw new Error(`Project ${projectKey} has no usable issue type`);
  return t.id;
}

// ADF helpers
const text = (t: string, marks?: { type: string }[]) => ({ type: 'text', text: t, ...(marks ? { marks } : {}) });
const para = (...content: object[]) => ({ type: 'paragraph', content });
const heading = (level: number, t: string) => ({ type: 'heading', attrs: { level }, content: [text(t)] });
const bullets = (items: string[]) => ({ type: 'bulletList', content: items.map((i) => ({ type: 'listItem', content: [para(text(i))] })) });

export interface WorkItemInput {
  projectKey: string;
  adNumber: string;
  adTitle: string;
  effectiveDate?: string;
  sourceUrl?: string;
  asset: StoredAsset;
  cell: MatrixCell;
  trace: string[];
  applicabilityText: string;
}

/** Create a compliance work item as the calling user (so Jira records who raised it). */
export async function createWorkItem(w: WorkItemInput): Promise<{ key: string; id: string }> {
  const typeId = await issueTypeId(w.projectKey);
  const what = w.asset.kind === 'aircraft' ? `${w.asset.tail} (${w.asset.model} S/N ${w.asset.serialNumber})` : `${w.asset.tail} ${w.asset.kind} ${w.asset.model} S/N ${w.asset.serialNumber}`;
  const description = {
    type: 'doc', version: 1,
    content: [
      para(text('Airworthiness Directive ', [{ type: 'strong' }]), text(`AD ${w.adNumber}`, [{ type: 'strong' }]), text(` — ${w.adTitle.replace(/^Airworthiness Directives;\s*/, '')}`)),
      para(text(`Applies to: ${what}. Effective date: ${w.effectiveDate ?? 'unknown'}.`)),
      heading(3, 'Applicability (paragraph (c))'),
      { type: 'blockquote', content: [para(text(w.applicabilityText.slice(0, 3000) || '(see AD)'))] },
      heading(3, 'Evaluation trace'),
      bullets(w.trace.slice(0, 20)),
      heading(3, 'Due'),
      para(text(w.cell.dueDate ? `Projected due ${w.cell.dueDate}${w.cell.dueHours ? ` / ${w.cell.dueHours} h` : ''}${w.cell.dueCycles ? ` / ${w.cell.dueCycles} cycles` : ''}.` : 'Due point needs review (see AD Sentinel panel).')),
      ...(w.cell.projection?.explanation.length ? [bullets(w.cell.projection.explanation)] : []),
      para(text('Created by AD Sentinel. Verify against the AD text and the referenced documents before sign-off.', [{ type: 'em' }])),
      ...(w.sourceUrl ? [para({ type: 'text', text: 'Federal Register source', marks: [{ type: 'link', attrs: { href: w.sourceUrl } }] })] : []),
    ],
  };
  const fields: Record<string, unknown> = {
    project: { key: w.projectKey },
    issuetype: { id: typeId },
    summary: `AD ${w.adNumber} · ${w.asset.tail}${w.asset.kind !== 'aircraft' ? ` ${w.asset.kind} ${w.asset.serialNumber}` : ''} · ${w.adTitle.replace(/^Airworthiness Directives;\s*/, '').slice(0, 120)}`,
    description,
    labels: ['airworthiness-directive', `ad-${w.adNumber}`, `tail-${w.asset.tail}`.replace(/[^\w-]/g, '')],
  };
  if (w.cell.dueDate) fields.duedate = w.cell.dueDate;
  const res = await api.asUser().requestJira(route`/rest/api/3/issue`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ fields }) });
  if (!res.ok) {
    // Some projects hide the due date field: retry without it.
    if (res.status === 400 && fields.duedate) {
      delete fields.duedate;
      const r2 = await api.asUser().requestJira(route`/rest/api/3/issue`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ fields }) });
      if (r2.ok) return finish((await r2.json()) as { key: string; id: string }, w);
    }
    throw new Error(`Could not create the work item (${res.status}): ${(await res.text()).slice(0, 300)}`);
  }
  return finish((await res.json()) as { key: string; id: string }, w);
}

async function finish(issue: { key: string; id: string }, w: WorkItemInput) {
  await api.asApp().requestJira(route`/rest/api/3/issue/${issue.key}/properties/${PROPERTY}`, {
    method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify({ adNumber: w.adNumber, assetId: w.asset.id, tail: w.asset.tail }),
  });
  return issue;
}

export async function getIssueLink(issueKey: string): Promise<{ adNumber: string; assetId: string; tail?: string } | undefined> {
  // asUser: proves the caller can see the issue.
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}/properties/${PROPERTY}`, { headers: JSON_HEADERS });
  if (!res.ok) return undefined;
  const body = (await res.json()) as { value?: { adNumber: string; assetId: string; tail?: string } };
  return body.value;
}

export async function addSignOffComment(issueKey: string, lines: string[]): Promise<void> {
  const body = { body: { type: 'doc', version: 1, content: [para(text('AD compliance record (AD Sentinel)', [{ type: 'strong' }])), bullets(lines)] } };
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}/comment`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`Could not add the sign-off comment (${res.status})`);
}

/** Move the issue to the first "done" status if a transition exists; best effort. */
export async function transitionToDone(issueKey: string): Promise<boolean> {
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}/transitions`, { headers: JSON_HEADERS });
  if (!res.ok) return false;
  const body = (await res.json()) as { transitions: { id: string; to: { statusCategory: { key: string } } }[] };
  const t = body.transitions.find((x) => x.to?.statusCategory?.key === 'done');
  if (!t) return false;
  const r2 = await api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}/transitions`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ transition: { id: t.id } }) });
  return r2.ok;
}

/**
 * Delete specific work items (cleanup of SAMPLE data only — keys come from the
 * sample aircraft's records). Returns deleted and failed counts.
 */
export async function deleteIssues(keys: string[]): Promise<{ deleted: number; failed: number }> {
  let deleted = 0, failed = 0;
  for (const k of [...new Set(keys)]) {
    const d = await api.asApp().requestJira(route`/rest/api/3/issue/${k}`, { method: 'DELETE' });
    if (d.ok || d.status === 404) deleted++; else failed++;
  }
  return { deleted, failed };
}
