import React from 'react';
import { invoke } from '@forge/bridge';
import { AdfRenderer, Lozenge, DynamicTable, Text, Stack, Inline, Box, xcss } from '@forge/react';

export type Status = 'OVERDUE' | 'DUE_SOON' | 'REVIEW' | 'AIRWORTHY' | 'COMPLIED' | 'NOT_APPLICABLE';
export type VerdictT = 'APPLIES' | 'NOT_APPLICABLE' | 'NEEDS_REVIEW';

export interface Res<T> { ok: boolean; data?: T; error?: string; forbidden?: boolean }

/** invoke() wrapper: resolvers return {ok,data,error}; network failures become errors too. */
export async function call<T>(fn: string, payload: Record<string, unknown> = {}): Promise<Res<T>> {
  try {
    return (await invoke(fn, payload)) as Res<T>;
  } catch (e) {
    return { ok: false, error: (e as Error).message ?? 'Request failed' };
  }
}

/**
 * Single status vocabulary (UI, Confluence, Rovo/MCP output, docs):
 * Overdue · Due soon · Needs decision · Needs due point · Open – not due · Complied · Not applicable.
 * `short` is the same word set compacted for matrix cells.
 */
export const STATUS_META: Record<Status, { label: string; short: string; appearance: 'removed' | 'moved' | 'new' | 'inprogress' | 'success' | 'default' }> = {
  OVERDUE: { label: 'Overdue', short: 'Overdue', appearance: 'removed' },
  DUE_SOON: { label: 'Due soon', short: 'Due soon', appearance: 'moved' },
  REVIEW: { label: 'Needs decision', short: 'Decision', appearance: 'new' },
  AIRWORTHY: { label: 'Open – not due', short: 'Open', appearance: 'inprogress' },
  COMPLIED: { label: 'Complied', short: 'Complied', appearance: 'success' },
  NOT_APPLICABLE: { label: 'Not applicable', short: 'N/A', appearance: 'default' },
};
export const REVIEW_LABEL = { DECISION: { label: 'Needs decision', short: 'Decision' }, DUE_POINT: { label: 'Needs due point', short: 'Due point' } } as const;

export const VERDICT_META: Record<VerdictT, { label: string; appearance: 'removed' | 'new' | 'default' | 'success' | 'inprogress' }> = {
  APPLIES: { label: 'Applies', appearance: 'inprogress' },
  NOT_APPLICABLE: { label: 'Not applicable', appearance: 'default' },
  NEEDS_REVIEW: { label: 'Needs decision', appearance: 'new' },
};

export const StatusLozenge = ({ status, bold, reviewKind }: { status: Status; bold?: boolean; reviewKind?: 'DECISION' | 'DUE_POINT' }) => (
  <Lozenge appearance={STATUS_META[status]?.appearance ?? 'default'} isBold={bold}>{status === 'REVIEW' && reviewKind ? REVIEW_LABEL[reviewKind].label : STATUS_META[status]?.label ?? status}</Lozenge>
);

export const VerdictLozenge = ({ verdict }: { verdict: VerdictT }) => (
  <Lozenge appearance={VERDICT_META[verdict].appearance} isBold>{VERDICT_META[verdict].label}</Lozenge>
);

/** Render AD text with the spans the engine used highlighted (bold + blue), via ADF. */
export function HighlightedText({ text, spans }: { text: string; spans: { start: number; end: number }[] }) {
  const merged = [...spans].sort((a, b) => a.start - b.start).reduce<{ start: number; end: number }[]>((acc, s) => {
    const last = acc[acc.length - 1];
    if (last && s.start <= last.end) last.end = Math.max(last.end, s.end);
    else acc.push({ ...s });
    return acc;
  }, []);
  const paragraphs = text.split('\n');
  let offset = 0;
  const content = paragraphs.map((p) => {
    const pStart = offset;
    offset += p.length + 1;
    const nodes: object[] = [];
    let i = pStart;
    for (const s of merged) {
      if (s.end <= pStart || s.start >= pStart + p.length) continue;
      const a = Math.max(s.start, pStart);
      const b = Math.min(s.end, pStart + p.length);
      if (a > i) nodes.push({ type: 'text', text: text.slice(i, a) });
      nodes.push({ type: 'text', text: text.slice(a, b), marks: [{ type: 'strong' }, { type: 'textColor', attrs: { color: '#0747a6' } }] }); // ADF text-colour palette (dark blue)
      i = b;
    }
    if (i < pStart + p.length) nodes.push({ type: 'text', text: text.slice(i, pStart + p.length) });
    return { type: 'paragraph', content: nodes.length ? nodes : [{ type: 'text', text: ' ' }] };
  });
  return <AdfRenderer document={{ type: 'doc', version: 1, content } as never} />;
}

export interface TraceStepT { check: string; result: 'pass' | 'fail' | 'unknown' | 'info'; detail: string }

const RESULT: Record<TraceStepT['result'], { label: string; appearance: 'success' | 'removed' | 'new' | 'default' }> = {
  pass: { label: 'pass', appearance: 'success' },
  fail: { label: 'fail', appearance: 'removed' },
  unknown: { label: 'unknown', appearance: 'new' },
  info: { label: 'info', appearance: 'default' },
};

export function TraceTable({ trace }: { trace: TraceStepT[] }) {
  return (
    <DynamicTable
      head={{ cells: [{ key: 'c', content: 'Check' }, { key: 'r', content: 'Result' }, { key: 'd', content: 'Detail' }] }}
      rows={trace.map((t, i) => ({ key: `t${i}`, cells: [{ key: 'c', content: t.check }, { key: 'r', content: <Lozenge appearance={RESULT[t.result].appearance}>{RESULT[t.result].label}</Lozenge> }, { key: 'd', content: t.detail }] }))}
    />
  );
}

const keyCol = xcss({ minWidth: '180px' });
const card = xcss({ padding: 'space.150', borderRadius: 'border.radius.200', borderWidth: 'border.width', borderStyle: 'solid', borderColor: 'color.border', backgroundColor: 'elevation.surface.raised' });

export const Card = ({ children }: { children: React.ReactNode }) => <Box xcss={card}>{children as never}</Box>;

export function KeyValues({ rows }: { rows: [string, React.ReactNode][] }) {
  return (
    <Stack space="space.050">
      {rows.map(([k, v]) => (
        <Inline key={k} space="space.100" alignBlock="start">
          <Box xcss={keyCol}><Text weight="semibold">{k}</Text></Box>
          {typeof v === 'string' ? <Text>{v}</Text> : (v as never)}
        </Inline>
      ))}
    </Stack>
  );
}
