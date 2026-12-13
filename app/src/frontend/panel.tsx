import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Button, DatePicker, Inline, Label, Link, LoadingButton, RadioGroup, SectionMessage, Spinner, Stack, Text, TextArea, Textfield, Heading, User,
} from '@forge/react';
import { call, Card, HighlightedText, StatusLozenge, TraceTable, VerdictLozenge, type Status, type TraceStepT, type VerdictT } from './shared';

interface PanelData {
  linked: boolean;
  canSignOff?: boolean;
  supersededBy?: string;
  issueKey?: string;
  ad?: { adNumber: string; title: string; effectiveDate?: string; sourceUrl?: string };
  applicability?: { text: string };
  spans?: { start: number; end: number }[];
  verdict?: { verdict: VerdictT; reason: string; trace: TraceStepT[] };
  cell?: { status: Status; dueDate?: string; dueHours?: number; dueCycles?: number; projection?: { explanation: string[] } };
  record?: { state: string; method?: string; lastDone?: { date: string; hours?: number; cycles?: number }; signedBy?: string; certificateNo?: string };
  requirements?: { paragraph: string; initial: string[]; repeat: string[]; byReference?: string }[];
  asset?: { tail?: string; kind: string; model: string; serialNumber: string; utilisation?: { hoursTotal: number; cyclesTotal: number } };
  transitioned?: boolean;
  published?: boolean;
}

function Panel() {
  const [d, setD] = useState<PanelData | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [submitErr, setSubmitErr] = useState<string | null>(null);
  const [showTrace, setShowTrace] = useState(false);
  const [form, setForm] = useState({ state: 'COMPLIED', method: '', date: new Date().toISOString().slice(0, 10), hours: '', cycles: '', signedBy: '', certificateNo: '' });
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);

  const load = async () => {
    const r = await call<PanelData>('getIssuePanel');
    if (r.ok) {
      setD(r.data!);
      const u = r.data?.asset?.utilisation;
      if (u) setForm((f) => ({ ...f, hours: f.hours || String(u.hoursTotal), cycles: f.cycles || String(u.cyclesTotal) }));
    } else setErr(r.error ?? 'Could not load');
  };
  useEffect(() => { void load(); }, []);

  if (err) return <SectionMessage appearance="warning"><Text>{err}</Text></SectionMessage>;
  if (!d) return <Spinner />;
  if (!d.linked) return <Text>This work item is not linked to an AD Sentinel record.</Text>;

  const submit = async () => {
    if (busy) return;
    setBusy(true); setSubmitErr(null);
    const r = await call<PanelData>('signOff', form);
    setBusy(false);
    if (!r.ok) { setSubmitErr(r.error ?? 'Sign-off failed'); return; }
    setD({ ...d, ...r.data, linked: true, canSignOff: false });
    setDone(`Recorded.${r.data?.transitioned ? ' Work item moved to Done.' : ''}${r.data?.published ? ' Confluence AD status record updated.' : ''}`);
  };
  const set = (k: keyof typeof form) => (e: { target: { value?: any } }) => setForm({ ...form, [k]: String(e.target.value ?? "") });

  return (
    <Stack space="space.150">
      <Inline space="space.100" alignBlock="center" shouldWrap>
        <Heading size="small">{`AD ${d.ad!.adNumber}`}</Heading>
        <VerdictLozenge verdict={d.verdict!.verdict} />
        <StatusLozenge status={d.cell!.status} reviewKind={(d.cell as { reviewKind?: 'DECISION' | 'DUE_POINT' }).reviewKind} bold />
      </Inline>
      <Text size="small">{d.ad!.title.replace(/^Airworthiness Directives;\s*/, '')}</Text>
      <Text>{`${d.asset!.tail} · ${d.asset!.kind} ${d.asset!.model} S/N ${d.asset!.serialNumber}`}</Text>
      <Text>{d.verdict!.reason}</Text>
      {d.cell!.dueDate ? <Text weight="semibold">{`Next due ${d.cell!.dueDate}${d.cell!.dueHours ? ` · ${d.cell!.dueHours} h` : ''}${d.cell!.dueCycles ? ` · ${d.cell!.dueCycles} cycles` : ''}`}</Text> : null}
      {d.cell!.projection?.explanation?.length ? <Card><Stack space="space.050">{d.cell!.projection.explanation.map((e, i) => <Text key={i} size="small">{e}</Text>)}</Stack></Card> : null}
      <Card><HighlightedText text={d.applicability!.text} spans={d.spans ?? []} /></Card>
      <Button appearance="subtle" onClick={() => setShowTrace(!showTrace)}>{showTrace ? 'Hide evaluation trace' : 'Show evaluation trace'}</Button>
      {showTrace ? <TraceTable trace={d.verdict!.trace} /> : null}
      {d.record?.state === 'COMPLIED' || d.record?.state === 'NOT_APPLICABLE' ? (
        <SectionMessage appearance="success" title={d.canSignOff ? 'Previous accomplishment' : d.record.state === 'COMPLIED' ? 'Compliance recorded' : 'Recorded as not applicable'}>
          <Stack space="space.050">
            <Text>{`${d.record.lastDone?.date ?? ''}${d.record.lastDone?.hours !== undefined ? ` at ${d.record.lastDone.hours} h` : ''} — ${d.record.method ?? ''}`}</Text>
            <Text>{`Approved by ${d.record.signedBy ?? '—'}, certificate ${d.record.certificateNo ?? '—'}`}</Text>
            {(d.record as { signedByAccountId?: string }).signedByAccountId ? <Inline space="space.050" alignBlock="center"><Text size="small">Entered by</Text><User accountId={(d.record as { signedByAccountId?: string }).signedByAccountId!} /></Inline> : null}
          </Stack>
        </SectionMessage>
      ) : null}
      {done ? <SectionMessage appearance="success"><Text>{done}</Text></SectionMessage> : null}
      {d.supersededBy ? <SectionMessage appearance="information" title="Previous cycle"><Text>{`This is a previous cycle's work item. The current one is ${d.supersededBy}.`}</Text></SectionMessage> : null}
      {d.canSignOff === false ? null : (
      <Card>
        <Stack space="space.100">
          <Text weight="semibold">Sign off (14 CFR 91.417(a)(2)(v) record)</Text>
          <RadioGroup name="state" value={form.state} onChange={set('state')} options={[{ name: 'state', value: 'COMPLIED', label: 'Complied with the AD' }, ...(d.verdict!.verdict === 'NEEDS_REVIEW' ? [{ name: 'state', value: 'NOT_APPLICABLE', label: 'Determined not applicable' }] : [])]} />
          <Label labelFor="m">Method of compliance</Label>
          <TextArea id="m" placeholder="e.g. Inspected per AD paragraph (g) and SB 123-45 Rev 2; no cracks found" value={form.method} onChange={set('method')} />
          <Inline space="space.100" shouldWrap>
            <Stack space="space.050"><Label labelFor="dt">Date</Label><DatePicker id="dt" value={form.date} onChange={(v: string) => setForm({ ...form, date: v })} /></Stack>
            <Stack space="space.050"><Label labelFor="h">Hours (TSN)</Label><Textfield id="h" value={form.hours} onChange={set('hours')} /></Stack>
            <Stack space="space.050"><Label labelFor="c">Cycles</Label><Textfield id="c" value={form.cycles} onChange={set('cycles')} /></Stack>
          </Inline>
          <Inline space="space.100" shouldWrap>
            <Stack space="space.050"><Label labelFor="s">Approved by (name)</Label><Textfield id="s" value={form.signedBy} onChange={set('signedBy')} /></Stack>
            <Stack space="space.050"><Label labelFor="cn">Certificate no.</Label><Textfield id="cn" placeholder="A&P / IA / repair station no." value={form.certificateNo} onChange={set('certificateNo')} /></Stack>
          </Inline>
          {submitErr ? <SectionMessage appearance="error"><Text>{submitErr}</Text></SectionMessage> : null}
          <Inline><LoadingButton appearance="primary" isLoading={busy} isDisabled={busy} onClick={submit}>Record sign-off</LoadingButton></Inline>
        </Stack>
      </Card>
      )}
      {d.ad!.sourceUrl ? <Link href={d.ad!.sourceUrl} openNewTab>Federal Register text</Link> : null}
    </Stack>
  );
}

ForgeReconciler.render(<React.StrictMode><Panel /></React.StrictMode>);
