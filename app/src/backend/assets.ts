import api, { route } from '@forge/api';
import type { StoredAsset } from './db';

/**
 * Atlassian Assets integration. Assets is only available on paid plans, so the
 * app detects it at runtime and falls back to Forge SQL as the fleet store.
 * When available, the sample fleet is created as a real Assets object schema
 * ("AD Sentinel Fleet", key ADSF) with Aircraft and Engine object types, and
 * every SQL asset row keeps the Assets object id for traceability.
 */

type Req = (path: ReturnType<typeof route>, init?: { method?: string; body?: string }) => Promise<{ ok: boolean; status: number; json: () => Promise<any>; text: () => Promise<string> }>;

const asApp: Req = (path, init = {}) =>
  api.asApp().requestJira(path, { method: init.method ?? 'GET', body: init.body, headers: { 'Content-Type': 'application/json', Accept: 'application/json' } }) as never;

export interface AssetsStatus {
  available: boolean;
  workspaceId?: string;
  reason?: string;
}

export async function detectAssets(): Promise<AssetsStatus> {
  try {
    const res = await asApp(route`/rest/servicedeskapi/assets/workspace`);
    if (!res.ok) return { available: false, reason: `workspace lookup returned ${res.status}` };
    const data = (await res.json()) as { values?: { workspaceId: string }[] };
    const workspaceId = data.values?.[0]?.workspaceId;
    if (!workspaceId) return { available: false, reason: 'no Assets workspace on this site (Assets needs a paid Jira or JSM plan)' };
    return { available: true, workspaceId };
  } catch (e) {
    return { available: false, reason: (e as Error).message };
  }
}

const AIRCRAFT_ATTRS = ['Registration', 'Make', 'Model', 'Serial number', 'Manufacture date', 'Hours TSN', 'Cycles CSN', 'Hours per day', 'Cycles per day', 'Modifications', 'AD Sentinel ID'];
const ENGINE_ATTRS = ['Installed on', 'Make', 'Model', 'Serial number', 'Part number', 'Installed parts', 'AD Sentinel ID'];

export interface AssetsSchemaInfo {
  schemaId: string;
  typeIds: Record<'Aircraft' | 'Engine', string>;
  attrIds: Record<'Aircraft' | 'Engine', Record<string, string>>;
}

async function must(res: Awaited<ReturnType<Req>>, what: string): Promise<any> {
  if (!res.ok) throw new Error(`${what} failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
  return res.json();
}

/** Create (or reuse) the AD Sentinel object schema with Aircraft and Engine types. */
export async function ensureSchema(ws: string): Promise<AssetsSchemaInfo> {
  const list = await must(await asApp(route`/jsm/assets/workspace/${ws}/v1/objectschema/list`), 'List object schemas');
  let schema = (list.values ?? []).find((s: { objectSchemaKey: string }) => s.objectSchemaKey === 'ADSF');
  if (!schema) {
    schema = await must(await asApp(route`/jsm/assets/workspace/${ws}/v1/objectschema/create`, {
      method: 'POST', body: JSON.stringify({ name: 'AD Sentinel Fleet', objectSchemaKey: 'ADSF', description: 'AD Sentinel fleet' }),
    }), 'Create object schema');
  }
  const schemaId = String(schema.id);
  const icons = await must(await asApp(route`/jsm/assets/workspace/${ws}/v1/icon/global`), 'List icons');
  const iconId = String((icons.find?.((i: { name: string }) => /plane|flight|travel/i.test(i.name)) ?? icons[0])?.id ?? '1');
  const types = await must(await asApp(route`/jsm/assets/workspace/${ws}/v1/objectschema/${schemaId}/objecttypes/flat`), 'List object types');
  const typeIds = {} as AssetsSchemaInfo['typeIds'];
  const attrIds = { Aircraft: {}, Engine: {} } as AssetsSchemaInfo['attrIds'];
  for (const [name, attrs] of [['Aircraft', AIRCRAFT_ATTRS], ['Engine', ENGINE_ATTRS]] as const) {
    let t = (types as { id: string; name: string }[]).find((x) => x.name === name);
    if (!t) {
      t = await must(await asApp(route`/jsm/assets/workspace/${ws}/v1/objecttype/create`, {
        method: 'POST', body: JSON.stringify({ name, description: `${name} (AD Sentinel)`, iconId, objectSchemaId: schemaId }),
      }), `Create object type ${name}`);
    }
    const typeId = String(t!.id);
    typeIds[name] = typeId;
    const existing = (await must(await asApp(route`/jsm/assets/workspace/${ws}/v1/objecttype/${typeId}/attributes`), 'List attributes')) as { id: string; name: string }[];
    const map: Record<string, string> = Object.fromEntries(existing.map((a) => [a.name, String(a.id)]));
    for (const a of attrs) {
      if (map[a]) continue;
      const created = await must(await asApp(route`/jsm/assets/workspace/${ws}/v1/objecttypeattribute/${typeId}`, {
        method: 'POST', body: JSON.stringify({ name: a, type: 0, defaultTypeId: 0 }),
      }), `Create attribute ${a}`);
      map[a] = String(created.id);
    }
    attrIds[name] = map;
  }
  return { schemaId, typeIds, attrIds };
}

function values(map: Record<string, string>, v: Record<string, string | number | undefined>) {
  return Object.entries(v)
    .filter(([k, val]) => map[k] && val !== undefined && val !== '')
    .map(([k, val]) => ({ objectTypeAttributeId: map[k], objectAttributeValues: [{ value: String(val) }] }));
}

/** Create one Assets object for a fleet asset; returns the object id. */
export async function createObject(ws: string, info: AssetsSchemaInfo, a: StoredAsset): Promise<string> {
  const type = a.kind === 'aircraft' ? 'Aircraft' : 'Engine';
  const map = info.attrIds[type];
  const name = a.kind === 'aircraft' ? `${a.tail} ${a.model}` : `${a.tail} ${a.model} S/N ${a.serialNumber}`;
  const attrs = a.kind === 'aircraft'
    ? { Name: name, Registration: a.tail, Make: a.make, Model: a.model, 'Serial number': a.serialNumber, 'Manufacture date': a.manufactureDate, 'Hours TSN': a.utilisation?.hoursTotal, 'Cycles CSN': a.utilisation?.cyclesTotal, 'Hours per day': a.utilisation?.hoursPerDay, 'Cycles per day': a.utilisation?.cyclesPerDay, Modifications: a.modifications.join(', '), 'AD Sentinel ID': a.id }
    : { Name: name, 'Installed on': a.tail, Make: a.make, Model: a.model, 'Serial number': a.serialNumber, 'Part number': a.partNumber, 'Installed parts': a.installedParts.map((p) => `${p.partNumber}${p.serialNumber ? ' S/N ' + p.serialNumber : ''}`).join(', '), 'AD Sentinel ID': a.id };
  const body = { objectTypeId: info.typeIds[type], attributes: values(map, attrs) };
  const res = await must(await asApp(route`/jsm/assets/workspace/${ws}/v1/object/create`, { method: 'POST', body: JSON.stringify(body) }), `Create ${name}`);
  return String(res.id);
}

export async function deleteObject(ws: string, objectId: string): Promise<void> {
  const res = await asApp(route`/jsm/assets/workspace/${ws}/v1/object/${objectId}`, { method: 'DELETE' });
  if (!res.ok && res.status !== 404) throw new Error(`Delete object ${objectId} failed (${res.status})`);
}

export function assetsObjectUrl(siteUrl: string, schemaId: string, objectId: string): string {
  return `${siteUrl}/jira/assets/object-schema/${schemaId}?objectId=${objectId}`;
}

export interface AssetsObjectOut { id: string; type: string; attrs: Record<string, string> }

/** Read every object in the AD Sentinel schema (AQL), with attribute values keyed by attribute name. */
export async function readObjects(ws: string, info: AssetsSchemaInfo): Promise<AssetsObjectOut[]> {
  const nameById: Record<string, string> = {};
  for (const t of ['Aircraft', 'Engine'] as const) for (const [n, id] of Object.entries(info.attrIds[t] ?? {})) nameById[id] = n;
  const typeById: Record<string, string> = Object.fromEntries(Object.entries(info.typeIds).map(([n, id]) => [id, n]));
  const out: AssetsObjectOut[] = [];
  for (let start = 0, guard = 0; guard < 20; guard++, start += 100) {
    const q = new URLSearchParams({ startAt: String(start), maxResults: '100', includeAttributes: 'true' });
    const res = await asApp(route`/jsm/assets/workspace/${ws}/v1/object/aql?${q}`, { method: 'POST', body: JSON.stringify({ qlQuery: `objectSchemaId = ${Number(info.schemaId)}` }) });
    const body = await must(res, 'Read Assets objects');
    for (const o of body.values ?? []) {
      const attrs: Record<string, string> = {};
      for (const a of o.attributes ?? []) {
        const n = nameById[String(a.objectTypeAttributeId)];
        const v = a.objectAttributeValues?.[0];
        if (n && v) attrs[n] = String(v.value ?? v.displayValue ?? '');
      }
      out.push({ id: String(o.id), type: typeById[String(o.objectType?.id)] ?? o.objectType?.name ?? '', attrs });
    }
    if (body.isLast !== false || !(body.values ?? []).length) break;
  }
  return out;
}
