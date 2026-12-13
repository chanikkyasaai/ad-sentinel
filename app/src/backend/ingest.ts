import api from '@forge/api';
import { normalizeAd, toStored, type StoredAd } from '../core';

/**
 * Federal Register + EASA access. Egress is limited (manifest) to
 * www.federalregister.gov, www.govinfo.gov (same GPO text, fallback) and ad.easa.europa.eu. No user data is sent; requests
 * carry only public AD identifiers.
 */

const FR = 'https://www.federalregister.gov/api/v1/documents.json';
const FIELDS = ['document_number', 'title', 'publication_date', 'effective_on', 'raw_text_url', 'html_url', 'docket_ids', 'action'];
const UA = { 'User-Agent': 'ad-sentinel-forge-app', Accept: 'application/json' };

interface FrDoc { document_number: string; title: string; publication_date: string; effective_on?: string | null; raw_text_url: string; html_url: string; docket_ids?: string[]; action?: string }

function frQuery(params: [string, string][]): string {
  const q = new URLSearchParams([
    ['conditions[agencies][]', 'federal-aviation-administration'],
    ['conditions[type][]', 'RULE'],
    ...params,
    ...FIELDS.map((f) => ['fields[]', f] as [string, string]),
  ]);
  return `${FR}?${q.toString()}`;
}

export const AD_NUMBER = /^(?:19|20)\d{2}-\d{2}-\d{2}$/;
export const FR_DOC = /^20\d{2}-\d{4,6}$/;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** GET with retry on 429/5xx (Forge egress IPs are shared, so public APIs may rate-limit). */
async function fetchRetry(url: string, headers: Record<string, string>, attempts = 3): Promise<Awaited<ReturnType<typeof api.fetch>>> {
  let res = await api.fetch(url, { headers });
  for (let i = 1; i < attempts && (res.status === 429 || res.status >= 500); i++) {
    await sleep(1200 * i);
    res = await api.fetch(url, { headers });
  }
  return res;
}

async function getJson<T>(url: string): Promise<T> {
  const res = await fetchRetry(url, UA);
  if (!res.ok) throw new Error(res.status === 429 ? 'The Federal Register API is rate-limiting requests right now (429); try again in a minute' : `Federal Register API returned ${res.status}`);
  return (await res.json()) as T;
}

function adNumberOf(d: FrDoc): string | undefined {
  return d.docket_ids?.map((x) => x.match(/^AD (\d{4}-\d{2}-\d{2})$/)?.[1]).find(Boolean) ?? undefined;
}

async function fetchDoc(d: FrDoc): Promise<StoredAd> {
  let res = await fetchRetry(d.raw_text_url, { 'User-Agent': UA['User-Agent'] });
  if (!res.ok) {
    // Same GPO text, second official source: govinfo.gov FR package.
    const gi = `https://www.govinfo.gov/content/pkg/FR-${d.publication_date}/html/${encodeURIComponent(d.document_number)}.htm`;
    const alt = await fetchRetry(gi, { 'User-Agent': UA['User-Agent'] }, 2);
    if (!alt.ok) throw new Error(`Federal Register full text returned ${res.status} and govinfo.gov returned ${alt.status}`);
    res = alt;
  }
  const raw = await res.text();
  const ad = normalizeAd(raw, { title: d.title, frDocumentNumber: d.document_number, publicationDate: d.publication_date, effectiveDate: d.effective_on ?? undefined, sourceUrl: d.html_url });
  if (!ad.adNumber) throw new Error(`Document ${d.document_number} is not an AD final rule we can read`);
  return toStored(ad);
}

/** Find an AD final rule by AD number ("2026-25-07") or FR document number ("2026-25320"). */
export async function fetchAdByNumber(input: string): Promise<StoredAd> {
  const id = input.trim();
  if (FR_DOC.test(id) && !AD_NUMBER.test(id)) {
    const d = await getJson<FrDoc>(`https://www.federalregister.gov/api/v1/documents/${encodeURIComponent(id)}.json?${FIELDS.map((f) => `fields[]=${f}`).join('&')}`);
    return fetchDoc(d);
  }
  if (!AD_NUMBER.test(id)) throw new Error('Enter an AD number like 2026-25-07 or a Federal Register document number like 2026-25320.');
  const res = await getJson<{ results?: FrDoc[] }>(frQuery([['conditions[term]', `"${id}"`], ['per_page', '20'], ['order', 'newest']]));
  const hit = (res.results ?? []).find((d) => adNumberOf(d) === id && d.title.startsWith('Airworthiness Directives') && !/correct/i.test(d.action ?? ''));
  if (!hit) throw new Error(`No Federal Register final rule found for AD ${id}. (ADs before 1994 and some emergency ADs are not in the Federal Register.)`);
  return fetchDoc(hit);
}

/** Newest AD final rules published on or after `since` (yyyy-mm-dd). */
export async function listNewAds(since: string, max = 20): Promise<FrDoc[]> {
  const res = await getJson<{ results?: FrDoc[] }>(frQuery([['conditions[term]', '"Airworthiness Directives"'], ['conditions[publication_date][gte]', since], ['per_page', String(max)], ['order', 'newest']]));
  return (res.results ?? []).filter((d) => d.title.startsWith('Airworthiness Directives;') && !/correct/i.test(d.action ?? '') && adNumberOf(d));
}

/** AD final rules whose text matches a manufacturer term, newest first (Federal Register covers 1994 onwards). */
export async function listByTerm(term: string, max = 60): Promise<FrDoc[]> {
  const res = await getJson<{ results?: FrDoc[] }>(frQuery([['conditions[term]', `"Airworthiness Directives" "${term.replace(/"/g, '')}"`], ['per_page', String(Math.min(100, max))], ['order', 'newest']]));
  return (res.results ?? []).filter((d) => d.title.startsWith('Airworthiness Directives;') && !/correct/i.test(d.action ?? '') && adNumberOf(d) && d.title.toLowerCase().includes(term.split(' ')[0].toLowerCase()));
}

export async function fetchListed(d: FrDoc): Promise<StoredAd> {
  return fetchDoc(d);
}

export function adNumberFromListing(d: FrDoc): string | undefined {
  return adNumberOf(d);
}

// ------------------------------------------------------------------ EASA

export interface EasaAdInfo {
  id: string;
  url: string;
  issueDate?: string;
  effectiveDate?: string;
  approvalHolder?: string;
  typeDesignations: string[];
  supersedure?: string;
  pdfUrl?: string;
}

/**
 * Public EASA AD detail page (no login). We use the Approval Holder / Type
 * Designation list to confirm the model is in scope and link the PDF; serial /
 * modification effectivity inside the PDF is left to the planner.
 */
export async function fetchEasaAd(easaNumber: string): Promise<EasaAdInfo> {
  const n = easaNumber.replace(/^EASA AD\s*/i, '').trim();
  if (!/^\d{4}-\d{4}(?:R\d+)?(?:-E)?$/.test(n)) throw new Error('Not an EASA AD number');
  const url = `https://ad.easa.europa.eu/ad/${encodeURIComponent(n)}`;
  const res = await api.fetch(url, { headers: { 'User-Agent': UA['User-Agent'] } });
  if (!res.ok) throw new Error(`EASA returned ${res.status}`);
  const html = await res.text();
  return parseEasaPage(n, url, html);
}

export function parseEasaPage(n: string, url: string, html: string): EasaAdInfo {
  const text = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
  const between = (a: string, b: string) => {
    const i = text.indexOf(a);
    if (i < 0) return undefined;
    const j = text.indexOf(b, i + a.length);
    return text.slice(i + a.length, j > 0 ? j : i + a.length + 600).trim();
  };
  const holderBlock = between('Approval Holder / Type Designation', 'Revision') ?? '';
  const tokens = holderBlock.split(' ').filter(Boolean);
  // First tokens up to the first designation containing a digit form the holder name.
  const firstDes = tokens.findIndex((t) => /\d/.test(t));
  const approvalHolder = firstDes > 0 ? tokens.slice(0, firstDes).join(' ') : undefined;
  const typeDesignations = firstDes >= 0 ? tokens.slice(firstDes).filter((t) => /[A-Z0-9]/.test(t)) : [];
  const pdf = html.match(/href="(https:\/\/ad\.easa\.europa\.eu\/blob\/[^"]+\.pdf[^"]*)"/i)?.[1];
  return {
    id: `EASA AD ${n}`,
    url,
    issueDate: between('Issue date', 'Effective date')?.slice(0, 10),
    effectiveDate: between('Effective date', 'EASA approval')?.slice(0, 10),
    approvalHolder,
    typeDesignations,
    supersedure: between('Supersedure', 'Publication'),
    pdfUrl: pdf,
  };
}
