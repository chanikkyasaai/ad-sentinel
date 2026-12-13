import api, { route } from '@forge/api';

/**
 * Authorization for resolvers and Rovo/MCP actions.
 *
 * Every resolver that reaches asApp() (Forge SQL, Assets, Jira/Confluence writes)
 * first proves the calling user's permissions with asUser() calls:
 *  - READ  : user can browse Jira projects (any) — the fleet matrix is site-wide data.
 *  - WRITE : user can create issues in the configured compliance project (or, before
 *            setup, is a Jira administrator).
 *  - ADMIN : Jira administrator (seed, cleanup, settings, provisioning).
 * Identity always comes from the Forge context (never from the payload).
 */

export class Forbidden extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = 'Forbidden';
  }
}

async function myPermissions(params: string): Promise<Record<string, { havePermission: boolean }>> {
  const res = await api.asUser().requestJira(route`/rest/api/3/mypermissions?${new URLSearchParams(params)}`, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Forbidden(`Permission check failed (${res.status})`);
  const body = (await res.json()) as { permissions: Record<string, { havePermission: boolean }> };
  return body.permissions;
}

export async function requireRead(accountId: string | undefined): Promise<void> {
  if (!accountId) throw new Forbidden('No user context');
  const p = await myPermissions('permissions=BROWSE_PROJECTS');
  if (!p.BROWSE_PROJECTS?.havePermission) throw new Forbidden('You need the Browse projects permission to view AD Sentinel.');
}

export async function isAdmin(): Promise<boolean> {
  const p = await myPermissions('permissions=ADMINISTER');
  return !!p.ADMINISTER?.havePermission;
}

export async function requireAdmin(accountId: string | undefined): Promise<void> {
  if (!accountId) throw new Forbidden('No user context');
  if (!(await isAdmin())) throw new Forbidden('Only Jira administrators can do this.');
}

export async function requireWrite(accountId: string | undefined, projectKey: string | undefined): Promise<void> {
  if (!accountId) throw new Forbidden('No user context');
  if (!projectKey) {
    if (await isAdmin()) return;
    throw new Forbidden('AD Sentinel is not set up yet; ask a Jira administrator.');
  }
  const p = await myPermissions(`projectKey=${projectKey}&permissions=CREATE_ISSUES,EDIT_ISSUES`);
  if (!p.CREATE_ISSUES?.havePermission || !p.EDIT_ISSUES?.havePermission) {
    throw new Forbidden(`You need Create and Edit work item permissions in project ${projectKey}.`);
  }
}

export async function requireEditIssue(accountId: string | undefined, issueKey: string): Promise<void> {
  if (!accountId) throw new Forbidden('No user context');
  const p = await myPermissions(`issueKey=${issueKey}&permissions=EDIT_ISSUES`);
  if (!p.EDIT_ISSUES?.havePermission) throw new Forbidden(`You cannot edit ${issueKey}.`);
}
