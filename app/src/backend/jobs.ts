import { Queue } from '@forge/events';
import { kvs } from '@forge/kvs';
import { publishGlobal } from '@forge/realtime';

/**
 * Long-running work (corpus load, sample fleet, scheduled ingest, Confluence
 * publishing) runs in a queue consumer (900 s budget) instead of a 25 s
 * resolver. The UI polls job status and also listens for a Realtime ping.
 */

export const QUEUE_KEY = 'ad-sentinel-jobs';
export const REFRESH_CHANNEL = 'ad-sentinel-refresh';

export type JobKind = 'install' | 'seed' | 'cleanup' | 'ingest' | 'publish' | 'sync' | 'backfill' | 'backfill-make' | 'llm-check' | 'llm-eval' | 'llm-all';

export interface JobStatus {
  id: string;
  kind: JobKind;
  state: 'queued' | 'running' | 'done' | 'failed';
  message?: string;
  result?: unknown;
  startedAt: number;
  finishedAt?: number;
}

export async function enqueue(kind: JobKind, payload: Record<string, unknown> = {}): Promise<JobStatus> {
  const id = `${kind}-${Date.now()}`;
  const status: JobStatus = { id, kind, state: 'queued', startedAt: Date.now() };
  await kvs.set(`job:${id}`, status);
  await kvs.set(`job-latest:${kind}`, id);
  await new Queue({ key: QUEUE_KEY }).push({ body: { id, kind, ...payload } });
  return status;
}

export async function setJob(id: string, patch: Partial<JobStatus>): Promise<void> {
  const cur = ((await kvs.get(`job:${id}`)) as JobStatus | undefined) ?? ({ id, kind: 'ingest', state: 'running', startedAt: Date.now() } as JobStatus);
  await kvs.set(`job:${id}`, { ...cur, ...patch });
}

export async function getJob(id: string): Promise<JobStatus | undefined> {
  return (await kvs.get(`job:${id}`)) as JobStatus | undefined;
}

export async function latestJob(kind: JobKind): Promise<JobStatus | undefined> {
  const id = (await kvs.get(`job-latest:${kind}`)) as string | undefined;
  return id ? getJob(id) : undefined;
}

/** Non-sensitive refresh ping (global channels are not context-secured). */
export async function ping(reason: string, adNumber?: string): Promise<void> {
  try {
    await publishGlobal(REFRESH_CHANNEL, { reason, adNumber: adNumber ?? null, at: Date.now() });
  } catch {
    // Realtime is best effort; the UI also polls.
  }
}
