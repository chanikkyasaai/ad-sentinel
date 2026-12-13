import React, { useEffect, useState } from 'react';
import ForgeReconciler, { DynamicTable, Label, Link, Lozenge, SectionMessage, Spinner, Stack, Text, Textfield, useConfig, Inline } from '@forge/react';
import { call } from './shared';

/**
 * Confluence side of AD Sentinel (macro "Fleet AD status" and the byline item on AD status record pages).
 * Live data comes straight from the Jira compliance work items, queried AS THE VIEWER, so a reader only
 * sees work items they may browse in Jira.
 */

interface Item { key: string; summary: string; due?: string; status: string; category: string; overdue: boolean; url: string }
interface Live { tail?: string; items: Item[]; open: number; overdue: number; dueSoon: number; asOf: string; jiraBase?: string; note?: string }

function LiveStatus() {
  const config = useConfig() as { tail?: string } | undefined;
  const [d, setD] = useState<Live | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    void call<Live>('liveStatus', { tail: config?.tail ?? '' }).then((r) => (r.ok ? setD(r.data!) : setErr(r.error ?? 'Could not load')));
  }, [config?.tail]);
  if (err) return <SectionMessage appearance="warning" title="AD Sentinel"><Text>{err}</Text></SectionMessage>;
  if (!d) return <Inline space="space.100" alignBlock="center"><Spinner size="small" /><Text>Loading live AD status from Jira…</Text></Inline>;
  return (
    <Stack space="space.100">
      <Inline space="space.100" alignBlock="center" shouldWrap>
        <Text weight="semibold">{d.tail ? `Live AD work items — ${d.tail}` : 'Live AD work items — fleet'}</Text>
        {d.overdue ? <Lozenge appearance="removed" isBold>{`${d.overdue} overdue`}</Lozenge> : null}
        {d.dueSoon ? <Lozenge appearance="moved">{`${d.dueSoon} due in 30 days`}</Lozenge> : null}
        <Lozenge appearance={d.open ? 'inprogress' : 'success'}>{`${d.open} open`}</Lozenge>
      </Inline>
      {d.note ? <Text size="small">{d.note}</Text> : null}
      <DynamicTable
        rowsPerPage={10}
        head={{ cells: [{ key: 'k', content: 'Work item' }, { key: 's', content: 'AD · item' }, { key: 'd', content: 'Due' }, { key: 'st', content: 'Status' }] }}
        rows={d.items.map((i) => ({ key: i.key, cells: [
          { key: 'k', content: <Link href={i.url} openNewTab>{i.key}</Link> },
          { key: 's', content: <Text size="small">{i.summary}</Text> },
          { key: 'd', content: <Text size="small">{i.due ?? '—'}</Text> },
          { key: 'st', content: <Lozenge appearance={i.category === 'done' ? 'success' : i.overdue ? 'removed' : 'inprogress'}>{i.overdue && i.category !== 'done' ? 'Overdue' : i.status}</Lozenge> },
        ] }))}
        emptyView={<Text>No AD Sentinel work items{d.tail ? ` for ${d.tail}` : ''} that you can see.</Text>}
      />
      <Text size="small">{`From Jira, as of ${d.asOf}. The work items and their sign-offs are the source records; the table on this page is regenerated from them.`}</Text>
    </Stack>
  );
}

function Config() {
  return (
    <Stack space="space.050">
      <Label labelFor="tail">Aircraft registration (leave empty for the whole fleet, or on an "AD status record — N…" page to use that aircraft)</Label>
      <Textfield id="tail" name="tail" placeholder="N22SA" />
    </Stack>
  );
}

ForgeReconciler.render(<React.StrictMode><LiveStatus /></React.StrictMode>);
ForgeReconciler.addConfig(<Config />);
