import React, { useEffect, useState } from 'react';
import ForgeReconciler, { Inline, Lozenge, SectionMessage, Spinner, Stack, Text, Heading } from '@forge/react';
import { call } from './shared';

/** Jira dashboard gadget: the DOM's morning view — what is overdue, due soon and waiting for a decision. */
interface W { applicable: number; applicableAds: number; needsDecision: number; needsDuePoint: number; overdue: number; due30: number; due90: number; complied: number }
interface M { workload?: W; adCount: number; assets: { kind: string }[]; cells: { tail?: string; adNumber: string; status: string; dueDate?: string }[] }

function Gadget() {
  const [m, setM] = useState<M | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { void call<M>('getMatrix').then((r) => (r.ok ? setM(r.data!) : setErr(r.error ?? 'Could not load'))); }, []);
  if (err) return <SectionMessage appearance="warning"><Text>{err}</Text></SectionMessage>;
  if (!m) return <Spinner />;
  const w = m.workload;
  const next = m.cells.filter((c) => c.status === 'OVERDUE' || c.status === 'DUE_SOON').sort((a, b) => (a.dueDate ?? '').localeCompare(b.dueDate ?? '')).slice(0, 5);
  return (
    <Stack space="space.100">
      <Heading size="small">Airworthiness directives — fleet</Heading>
      {w ? (
        <Inline space="space.100" shouldWrap>
          <Lozenge appearance="removed" isBold>{`${w.overdue} overdue`}</Lozenge>
          <Lozenge appearance="moved">{`${w.due30} due in 30 days`}</Lozenge>
          <Lozenge appearance="new">{`${w.needsDecision} need a decision`}</Lozenge>
          <Lozenge appearance="new">{`${w.needsDuePoint} need a due point`}</Lozenge>
          <Lozenge appearance="success">{`${w.complied} complied`}</Lozenge>
        </Inline>
      ) : null}
      {next.map((c) => <Text key={`${c.adNumber}${c.tail}`} size="small">{`${c.status === 'OVERDUE' ? 'Overdue' : 'Due'} ${c.dueDate ?? ''} · ${c.tail ?? ''} · AD ${c.adNumber}`}</Text>)}
      <Text size="small">{`${m.adCount} FAA ADs checked against ${m.assets.length} aircraft and components. Open Apps → AD Sentinel for the evidence.`}</Text>
    </Stack>
  );
}

ForgeReconciler.render(<React.StrictMode><Gadget /></React.StrictMode>);
