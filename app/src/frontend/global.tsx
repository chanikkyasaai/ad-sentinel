import React, { useCallback, useEffect, useMemo, useState } from 'react';
import ForgeReconciler, {
  Badge, Box, Button, ButtonGroup, DatePicker, DynamicTable, EmptyState, Heading, Inline, Link, LoadingButton, Lozenge, Modal, ModalBody, ModalFooter,
  ModalHeader, ModalTitle, ModalTransition, ProgressTracker, SectionMessage, Select, Spinner, Stack, Tab, TabList, TabPanel, Tabs, Text, TextArea, Textfield, Toggle, Label, User, xcss,
} from '@forge/react';
import { realtime, rovo, router } from '@forge/bridge';
import { call, Card, HighlightedText, KeyValues, StatusLozenge, TraceTable, VerdictLozenge, STATUS_META, REVIEW_LABEL, type Status, type TraceStepT, type VerdictT } from './shared';

// ------------------------------------------------------------------ types (mirror backend payloads)

interface Bootstrap {
  settings: { projectKey?: string; spaceKey?: string; fleetSource?: 'assets' | 'app'; seeded: boolean; corpusLoaded: boolean; dueSoonDays: number; lastIngestDate?: string; tourDismissed: string[]; seedNote?: string };
  isAdmin: boolean;
  jobs: Record<string, Job | undefined>;
  events: { id: number; kind: string; adNumber?: string; message: string; at: number; actor?: string; system?: string }[];
  siteUrl?: string;
  today: string;
}
interface Job { id: string; kind: string; state: 'queued' | 'running' | 'done' | 'failed'; message?: string; result?: any }
interface MatrixAd { adNumber: string; title: string; subject?: string; holder?: string; effectiveDate?: string; publicationDate?: string; source: string; affected: number; review: number; references: string[]; sourceUrl?: string }
interface MatrixAsset { id: string; kind: string; tail?: string; parentId?: string; make: string; model: string; serialNumber: string; status: Status; counts: Record<string, number>; assetsObjectId?: string }
interface Cell { adNumber: string; assetId: string; tail?: string; verdict: VerdictT; status: Status; reviewKind?: 'DECISION' | 'DUE_POINT'; reason: string; dueDate?: string; dueHours?: number; dueCycles?: number; notes: string[]; issueKey?: string; governing?: string }
interface Workload { applicable: number; applicableAds: number; needsDecision: number; needsDuePoint: number; overdue: number; due30: number; due90: number; complied: number }
interface Matrix { today: string; ads: MatrixAd[]; assets: MatrixAsset[]; cells: Cell[]; totals: Record<string, number>; adCount: number; fleetSource?: string; dueSoonDays: number; pairs?: number; autoDecided?: number; workload?: Workload; evalMs?: number }

const JOB_LABEL: Record<string, string> = { install: 'Preparing the AD corpus', seed: 'Loading the sample fleet', cleanup: 'Removing sample data', ingest: 'Checking the Federal Register', publish: 'Publishing Confluence records', sync: 'Syncing from Assets', backfill: 'Backfilling ADs for your fleet', 'llm-eval': 'AI cross-check evaluation', 'llm-all': 'AI cross-check of all ADs' };

function jobSummary(kind: string, r: any): string {
  if (!r) return 'Finished.';
  if (kind === 'seed') return `${r.assets} fleet items loaded (${r.fleetSource === 'assets' ? 'in Atlassian Assets' : 'in AD Sentinel storage'}), ${r.records} sample records.`;
  if (kind === 'cleanup') return `Removed ${r.assets} sample items, ${r.assetsObjects} Assets objects, ${r.issues} work items${r.issuesFailed ? ` (${r.issuesFailed} could not be deleted)` : ''}, ${r.pages} record pages.`;
  if (kind === 'publish') return `${r.pages} AD status record pages published in Confluence.`;
  if (kind === 'sync') return `${r.updated} items updated, ${r.added} added from Assets.`;
  if (kind === 'llm-eval') return 'Batch from ' + r.from + ': ' + r.done + ' ADs cross-checked; ' + (r.usage?.calls ?? 0) + ' AI calls so far (at most $' + (r.usage?.usdUpper ?? 0).toFixed(2) + ' of $' + (r.usage?.budgetUsd ?? 10) + ').';
  if (kind === 'backfill') return `Backfill started for ${r.makes?.length ?? 0} manufacturers (${(r.makes ?? []).join(', ')}); new ADs appear as they are imported (see Activity).`;
  if (kind === 'llm-all') return `${r.queued} ADs queued for the AI cross-check; results appear in each AD's due point as they finish.`;
  return 'Finished.';
}

/** Compact matrix label (full wording in the legend and the cell modal). */
function CompactStatus({ status, reviewKind }: { status: Status; reviewKind?: 'DECISION' | 'DUE_POINT' }) {
  const label = status === 'REVIEW' && reviewKind ? REVIEW_LABEL[reviewKind].short : STATUS_META[status].short;
  return <Lozenge appearance={STATUS_META[status].appearance} isBold={status === 'OVERDUE'}>{label}</Lozenge>;
}

const ORDER: Status[] = ['OVERDUE', 'DUE_SOON', 'REVIEW', 'AIRWORTHY', 'COMPLIED', 'NOT_APPLICABLE'];
const worst = (cs: Cell[]): Status => ORDER.find((s) => cs.some((c) => c.status === s)) ?? 'NOT_APPLICABLE';

const pageBox = xcss({ padding: 'space.300' });

// ------------------------------------------------------------------ app

function App() {
  const [boot, setBoot] = useState<Bootstrap | null>(null);
  const [matrix, setMatrix] = useState<Matrix | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [forbidden, setForbidden] = useState(false);
  const [cellOpen, setCellOpen] = useState<{ adNumber: string; tail: string } | null>(null);
  const [rovoOn, setRovoOn] = useState(false);
  const [tab, setTab] = useState(0);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    const [b, m] = await Promise.all([call<Bootstrap>('bootstrap'), call<Matrix>('getMatrix')]);
    if (!b.ok) { setError(b.error ?? 'Could not load'); setForbidden(!!b.forbidden); return; }
    setBoot(b.data!);
    if (m.ok) setMatrix(m.data!); else setError(m.error ?? null);
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => { rovo.isEnabled().then(setRovoOn).catch(() => setRovoOn(false)); }, []);
  // Realtime refresh pings (new AD ingested, sign-off, jobs finished). Polling covers Realtime outages.
  useEffect(() => {
    let sub: { unsubscribe: () => void } | undefined;
    realtime.subscribeGlobal('ad-sentinel-refresh', () => { void refresh(); }).then((s) => { sub = s as never; }).catch(() => undefined);
    return () => sub?.unsubscribe();
  }, [refresh]);
  // While background jobs run, poll.
  const running = (boot && Object.values(boot.jobs).some((j) => j && (j.state === 'queued' || j.state === 'running') && Date.now() - (j as Job & { startedAt?: number }).startedAt! < 20 * 60_000)) || (matrix as { preparing?: boolean } | null)?.preparing;
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => { void refresh(); }, 3000);
    return () => clearInterval(t);
  }, [running, refresh]);

  const startJob = async (kind: string, extra: Record<string, unknown> = {}) => {
    setBusy(true);
    const r = await call<Job>('startJob', { kind, ...extra });
    setBusy(false);
    if (!r.ok) setError(r.error ?? 'Failed');
    await refresh();
  };

  if (forbidden) return <Box xcss={pageBox}><SectionMessage appearance="warning" title="No access">{<Text>{error ?? 'You do not have access to AD Sentinel.'}</Text>}</SectionMessage></Box>;
  if (!boot) return <Box xcss={pageBox}><Inline space="space.100" alignBlock="center"><Spinner /><Text>Loading AD Sentinel…</Text></Inline></Box>;

  const aircraft = matrix?.assets.filter((a) => a.kind === 'aircraft') ?? [];
  const newAdEvents = boot.events.filter((e) => e.kind === 'new-ad' && Date.now() - e.at < 7 * 86_400_000);
  const ingestFailed = boot.events.find((e) => e.kind === 'ingest-failed' && Date.now() - e.at < 2 * 86_400_000);

  return (
    <Box xcss={pageBox}>
      <Stack space="space.200">
        <Stack space="space.100">
          <Stack space="space.050">
            <Text weight="semibold">Airworthiness directive compliance · {aircraft.length} aircraft · {matrix?.adCount ?? 0} FAA ADs tracked · today {boot.today}{boot.settings.lastIngestDate ? ` · Federal Register checked ${boot.settings.lastIngestDate}` : ''}</Text>
          </Stack>
          <ButtonGroup>
            {rovoOn ? <Button onClick={() => rovo.open({ type: 'forge', agentKey: 'airworthiness-planner', agentName: 'Airworthiness Planner', prompt: 'What ADs are overdue or due in the next 30 days?' })}>Ask Airworthiness Planner</Button> : null}
            {boot.isAdmin ? <LoadingButton isLoading={busy} onClick={() => startJob('ingest')}>Check Federal Register now</LoadingButton> : null}
            <Button onClick={() => refresh()}>Refresh</Button>
          </ButtonGroup>
        </Stack>

        {error ? <SectionMessage appearance="error" title="Something went wrong"><Text>{error}</Text></SectionMessage> : null}
        {newAdEvents.map((e) => (
          <SectionMessage key={e.id} appearance="warning" title={`New AD ${e.adNumber ?? ''} affects your fleet`}>
            <Stack space="space.100">
              <Text>{e.message}</Text>
              {e.adNumber ? <Inline><Button appearance="primary" onClick={() => { setTab(0); const c = matrix?.cells.find((x) => x.adNumber === e.adNumber); if (c?.tail) setCellOpen({ adNumber: e.adNumber!, tail: c.tail }); }}>Review now</Button></Inline> : null}
            </Stack>
          </SectionMessage>
        ))}
        {ingestFailed ? <SectionMessage appearance="information" title="Working from the cached AD corpus"><Text>{ingestFailed.message}</Text></SectionMessage> : null}
        {running ? <SectionMessage appearance="information" title="Working in the background"><Inline space="space.100" alignBlock="center"><Spinner size="small" /><Text>{Object.entries(boot.jobs).filter(([, j]) => j && (j.state === 'queued' || j.state === 'running')).map(([k]) => JOB_LABEL[k] ?? k).join(' · ') || 'Preparing the bundled corpus of real FAA ADs…'}</Text></Inline></SectionMessage> : null}
        {Object.entries(boot.jobs).filter(([k, j]) => j && k !== 'install' && k !== 'ingest' && (j.state === 'done' || j.state === 'failed') && Date.now() - ((j as Job & { finishedAt?: number }).finishedAt ?? 0) < 10 * 60_000).map(([k, j]) => (
          <SectionMessage key={k} appearance={j!.state === 'failed' ? 'error' : 'success'} title={`${JOB_LABEL[k] ?? k}: ${j!.state === 'failed' ? 'failed' : 'done'}`}><Text>{j!.state === 'failed' ? j!.message ?? 'Failed' : jobSummary(k, j!.result)}</Text></SectionMessage>
        ))}
        {boot.settings.seedNote ? <SectionMessage appearance="information" title="Fleet kept in AD Sentinel storage"><Text>{boot.settings.seedNote}</Text></SectionMessage> : null}

        <Tour boot={boot} matrix={matrix} onDismiss={async (step) => { await call('dismissTour', { step }); await refresh(); }} onSeed={() => startJob('seed')} onTab={setTab} />

        <Tabs id="main" selected={tab} onChange={(i: number) => setTab(i)}>
          <TabList>
            <Tab>Fleet matrix</Tab>
            <Tab>Airworthiness directives</Tab>
            <Tab>Fleet</Tab>
            <Tab>Activity</Tab>
            <Tab>Setup</Tab>
          </TabList>
          <TabPanel>
            <MatrixView matrix={matrix} boot={boot} onOpen={(adNumber, tail) => setCellOpen({ adNumber, tail })} onSeed={() => startJob('seed')} busy={busy} onReview={() => { const q = decisionQueue(matrix); if (q[0]) setCellOpen(q[0]); }} />
          </TabPanel>
          <TabPanel>
            <AdsView matrix={matrix} onImported={refresh} onOpen={(adNumber, tail) => { setCellOpen({ adNumber, tail }); }} />
          </TabPanel>
          <TabPanel>
            <FleetView matrix={matrix} onChanged={refresh} />
          </TabPanel>
          <TabPanel>
            <ActivityView boot={boot} />
          </TabPanel>
          <TabPanel>
            <SetupView boot={boot} onChanged={refresh} startJob={startJob} />
          </TabPanel>
        </Tabs>
      </Stack>
      <ModalTransition>
        {cellOpen && matrix ? <CellModal key={`${cellOpen.adNumber}|${cellOpen.tail}`} matrix={matrix} adNumber={cellOpen.adNumber} tail={cellOpen.tail} siteUrl={boot.siteUrl} onClose={() => setCellOpen(null)} onChanged={refresh}
          onNext={(() => { const q = decisionQueue(matrix); const i = q.findIndex((x) => x.adNumber === cellOpen.adNumber && x.tail === cellOpen.tail); const n = q[i + 1] ?? (i < 0 ? q[0] : undefined); return n ? () => setCellOpen(n) : undefined; })()} queueLeft={decisionQueue(matrix).length} /> : null}
      </ModalTransition>
    </Box>
  );
}

// ------------------------------------------------------------------ first-run tour

function Tour({ boot, matrix, onDismiss, onSeed, onTab }: { boot: Bootstrap; matrix: Matrix | null; onDismiss: (s: string) => void; onSeed: () => void; onTab: (i: number) => void }) {
  if (boot.settings.tourDismissed.includes('tour')) return null;
  if (boot.settings.projectKey && boot.settings.spaceKey && (matrix?.assets.length ?? 0) > 0 && (matrix?.cells.some((c) => c.issueKey) ?? false)) return null;
  const setupDone = !!boot.settings.projectKey;
  const seeded = boot.settings.seeded || (matrix?.assets.length ?? 0) > 0;
  const imported = matrix?.ads.some((a) => a.source === 'api') ?? false;
  const workItem = matrix?.cells.some((c) => c.issueKey) ?? false;
  const steps = [
    { id: 'setup', label: 'Connect Jira & Confluence', done: setupDone && !!boot.settings.spaceKey },
    { id: 'seed', label: 'Load sample fleet', done: seeded },
    { id: 'import', label: 'Try your own AD number', done: imported },
    { id: 'workitem', label: 'Open a cell → work item', done: workItem },
    { id: 'rovo', label: 'Ask the Planner / MCP', done: false },
  ];
  const current = steps.findIndex((s) => !s.done);
  const next = steps[current];
  return (
    <SectionMessage appearance="discovery" title="Get started with AD Sentinel">
      <Stack space="space.150">
        <ProgressTracker items={steps.map((s, i) => ({ id: s.id, label: s.label, percentageComplete: s.done ? 100 : 0, status: s.done ? 'visited' : i === current ? 'current' : 'unvisited' }))} />
        <Text>
          {next?.id === 'setup' ? 'An administrator creates (one click each) the ADS Jira project for compliance work items and the ADS Confluence space for AD status records.' :
            next?.id === 'seed' ? 'Load a realistic mixed fleet — piston singles, turboprops, a business jet, a regional turboprop, a helicopter, an A320 and a 737 with their engines. It is created in Assets when your site has it, otherwise in app storage.' :
              next?.id === 'import' ? 'Open "Airworthiness directives" and type any FAA AD number from the Federal Register (for example the newest one). AD Sentinel reads the official text and evaluates your whole fleet.' :
                next?.id === 'workitem' ? 'Click any coloured cell in the matrix: you see the AD paragraph the engine used, the evaluation trace and the due-date maths. Create the compliance work item from there.' :
                  'Ask the Rovo agent "Airworthiness Planner" what is due in the next 30 days, or connect Claude/Cursor to the AD Sentinel MCP tools (see JUDGES.md).'}
        </Text>
        <ButtonGroup>
          {next?.id === 'setup' && boot.isAdmin ? <Button appearance="primary" onClick={() => onTab(4)}>Open Setup</Button> : null}
          {next?.id === 'seed' && boot.isAdmin ? <Button appearance="primary" onClick={onSeed}>Load sample fleet</Button> : null}
          {next?.id === 'import' ? <Button appearance="primary" onClick={() => onTab(1)}>Import an AD</Button> : null}
          <Button appearance="subtle" onClick={() => onDismiss('tour')}>Dismiss</Button>
        </ButtonGroup>
      </Stack>
    </SectionMessage>
  );
}

// ------------------------------------------------------------------ matrix

/** Needs-decision cells, most recent AD first: the planner's review queue. */
function decisionQueue(m: Matrix | null): { adNumber: string; tail: string }[] {
  if (!m) return [];
  const seen = new Set<string>();
  const pub = new Map(m.ads.map((a) => [a.adNumber, a.publicationDate ?? '']));
  return m.cells.filter((c) => c.status === 'REVIEW' && c.reviewKind !== 'DUE_POINT' && c.tail)
    .sort((a, b) => (pub.get(b.adNumber) ?? '').localeCompare(pub.get(a.adNumber) ?? ''))
    .map((c) => ({ adNumber: c.adNumber, tail: c.tail! }))
    .filter((x) => { const k = `${x.adNumber}|${x.tail}`; if (seen.has(k)) return false; seen.add(k); return true; });
}

function MatrixView({ matrix, boot, onOpen, onSeed, busy, onReview }: { matrix: Matrix | null; boot: Bootstrap; onOpen: (ad: string, tail: string) => void; onSeed: () => void; busy: boolean; onReview: () => void }) {
  const [statusFilter, setStatusFilter] = useState<string[]>([]);
  const [tailFilter, setTailFilter] = useState<string[]>([]);
  const [q, setQ] = useState('');
  const [hideComplied, setHideComplied] = useState(true);

  const [tailPage, setTailPage] = useState(0);
  const [legend, setLegend] = useState(false);
  const allAircraft = useMemo(() => (matrix?.assets ?? []).filter((a) => a.kind === 'aircraft' && (!tailFilter.length || tailFilter.includes(a.tail ?? ''))), [matrix, tailFilter]);
  // At most 7 aircraft columns fit the page; page through the rest.
  const PER = 7;
  const pages = Math.max(1, Math.ceil(allAircraft.length / PER));
  const aircraft = allAircraft.slice(Math.min(tailPage, pages - 1) * PER, Math.min(tailPage, pages - 1) * PER + PER);
  if (!matrix) return <Spinner />;
  if (!matrix.assets.length) {
    return (
      <EmptyState
        header="No fleet yet"
        description={boot.isAdmin ? 'Load the sample fleet to see AD Sentinel evaluate real FAA ADs against 12 aircraft and their engines. You can remove it at any time from Setup.' : 'Ask a Jira administrator to load a fleet in AD Sentinel → Setup.'}
        primaryAction={boot.isAdmin ? <LoadingButton appearance="primary" isLoading={busy} onClick={onSeed}>Load sample fleet</LoadingButton> : undefined}
      />
    );
  }
  const byKey = new Map<string, Cell[]>();
  for (const c of matrix.cells) {
    const k = `${c.adNumber}|${c.tail}`;
    (byKey.get(k) ?? byKey.set(k, []).get(k)!).push(c);
  }
  const ads = matrix.ads.filter((ad) => {
    if (q && !`${ad.adNumber} ${ad.title}`.toLowerCase().includes(q.toLowerCase())) return false;
    const cells = aircraft.flatMap((t) => byKey.get(`${ad.adNumber}|${t.tail}`) ?? []);
    if (!cells.length) return false;
    const st = worst(cells);
    if (hideComplied && (st === 'COMPLIED' || st === 'NOT_APPLICABLE')) return false;
    if (statusFilter.length && !cells.some((c) => statusFilter.includes(c.status))) return false;
    return true;
  }).sort((a, b) => ORDER.indexOf(worst(aircraft.flatMap((t) => byKey.get(`${a.adNumber}|${t.tail}`) ?? []))) - ORDER.indexOf(worst(aircraft.flatMap((t) => byKey.get(`${b.adNumber}|${t.tail}`) ?? []))) || (b.publicationDate ?? '').localeCompare(a.publicationDate ?? ''));

  const totals = ORDER.filter((s) => s !== 'NOT_APPLICABLE').map((s) => [s, matrix.cells.filter((c) => c.status === s && aircraft.some((t) => t.tail === c.tail)).length] as const);

  return (
    <Stack space="space.200">
      <Inline space="space.150" alignBlock="end" shouldWrap>
        <Stack space="space.050"><Label labelFor="q">Search AD</Label><Textfield id="q" placeholder="AD number or subject" value={q} onChange={(e) => setQ(e.target.value)} /></Stack>
        <Stack space="space.050"><Label labelFor="st">Status</Label>
          <Select inputId="st" isMulti placeholder="Any status" options={ORDER.filter((s) => s !== 'NOT_APPLICABLE').map((s) => ({ label: STATUS_META[s].label, value: s }))} onChange={(v: any) => setStatusFilter((v ?? []).map((x: { value: string }) => x.value))} />
        </Stack>
        <Stack space="space.050"><Label labelFor="tl">Aircraft</Label>
          <Select inputId="tl" isMulti placeholder="All aircraft" options={matrix.assets.filter((a) => a.kind === 'aircraft').map((a) => ({ label: `${a.tail} · ${a.model}`, value: a.tail ?? '' }))} onChange={(v: any) => setTailFilter((v ?? []).map((x: { value: string }) => x.value))} />
        </Stack>
        <Inline space="space.050" alignBlock="center"><Toggle id="hc" isChecked={hideComplied} onChange={() => setHideComplied(!hideComplied)} /><Label labelFor="hc">Hide complied / N/A rows</Label></Inline>
      </Inline>
      {matrix.workload ? (
        <Inline space="space.150" shouldWrap>
          <Card><Stack space="space.0"><Text size="small">Applicable ADs found</Text><Heading size="medium">{String(matrix.workload.applicableAds)}</Heading><Text size="small">{`${matrix.workload.applicable} AD × item, each with cited text`}</Text></Stack></Card>
          <Card><Stack space="space.0"><Text size="small">Overdue</Text><Heading size="medium">{String(matrix.workload.overdue)}</Heading><Text size="small">fix first</Text></Stack></Card>
          <Card><Stack space="space.0"><Text size="small">Due in 30 / 90 days</Text><Heading size="medium">{`${matrix.workload.due30} / ${matrix.workload.due90}`}</Heading><Text size="small">projected from utilisation</Text></Stack></Card>
          <Card><Stack space="space.0"><Text size="small">Need your decision</Text><Heading size="medium">{String(matrix.workload.needsDecision)}</Heading><Text size="small">by-reference or unmodelled wording</Text></Stack></Card>
          <Card><Stack space="space.0"><Text size="small">Need a due point</Text><Heading size="medium">{String(matrix.workload.needsDuePoint)}</Heading><Text size="small">times unclear, disputed or by reference</Text></Stack></Card>
          <Card><Stack space="space.0"><Text size="small">Checked</Text><Heading size="medium">{`${matrix.adCount} ADs`}</Heading><Text size="small">{`× ${matrix.assets.length} items in ${((matrix.evalMs ?? 0) / 1000).toFixed(1)} s`}</Text></Stack></Card>
        </Inline>
      ) : null}
      <Inline space="space.100" shouldWrap>
        {totals.map(([s, n]) => <Inline key={s} space="space.050" alignBlock="center"><StatusLozenge status={s} /><Badge>{n}</Badge></Inline>)}
      </Inline>
      <Inline space="space.100" alignBlock="center"><Heading size="small">Fleet compliance</Heading>{decisionQueue(matrix).length ? <Button appearance="primary" spacing="compact" onClick={onReview}>{`Review decisions (${decisionQueue(matrix).length})`}</Button> : null}<Button spacing="compact" appearance="subtle" onClick={() => setLegend(!legend)}>{legend ? 'Hide legend' : 'What do the cells mean?'}</Button></Inline>
      {legend ? <Text size="small">Cells: Overdue · Due soon · Decision = needs an applicability decision (e.g. defined by an EASA AD or a service bulletin; the safety default, never a silent "not applicable") · Due point = applies, enter the due point from the referenced document · Open = not yet due · Complied. — = not applicable.</Text> : null}
      {pages > 1 ? (
        <Inline space="space.100" alignBlock="center">
          <Text size="small">Aircraft columns:</Text>
          {Array.from({ length: pages }, (_, i) => <Button key={i} spacing="compact" appearance={i === Math.min(tailPage, pages - 1) ? 'primary' : 'default'} onClick={() => setTailPage(i)}>{`${allAircraft[i * PER]?.tail} – ${allAircraft[Math.min(allAircraft.length, i * PER + PER) - 1]?.tail}`}</Button>)}
        </Inline>
      ) : null}
      <DynamicTable
        caption="Fleet × AD matrix (worst status of the airframe and its engines; click a cell for the evidence)"
        rowsPerPage={25}
        head={{ cells: [{ key: 'ad', content: 'AD · subject' }, ...aircraft.map((t) => {
          const cs = matrix.cells.filter((c) => c.tail === t.tail && c.status !== 'NOT_APPLICABLE');
          const st = cs.length ? worst(cs) : null;
          return { key: t.id, content: <Stack space="space.050"><Text weight="bold" size="small">{t.tail ?? ''}</Text><Text size="small">{t.model}</Text>{st ? <CompactStatus status={st} /> : <Lozenge>No ADs</Lozenge>}</Stack> };
        })] }}
        rows={ads.map((ad) => ({
          key: ad.adNumber,
          cells: [
            { key: 'ad', content: <Stack space="space.0"><Text weight="semibold">{ad.adNumber}</Text><Text size="small">{(ad.subject ?? ad.title).slice(0, 48)}</Text><Text size="small" color="color.text.subtlest">{`${(ad.holder ?? '').slice(0, 30)} · eff. ${ad.effectiveDate ?? '—'}`}</Text></Stack> },
            ...aircraft.map((t) => {
              const cs = byKey.get(`${ad.adNumber}|${t.tail}`) ?? [];
              if (!cs.length) return { key: t.id, content: <Text size="small" color="color.text.subtlest">—</Text> };
              const st = worst(cs);
              const rk = st === 'REVIEW' ? (cs.some((c) => c.status === 'REVIEW' && c.reviewKind === 'DECISION') ? 'DECISION' : 'DUE_POINT') : undefined;
              return { key: t.id, content: <Button spacing="compact" appearance="subtle" onClick={() => onOpen(ad.adNumber, t.tail ?? '')}><CompactStatus status={st} reviewKind={rk} /></Button> };
            }),
          ],
        }))}
        emptyView={<Text>No ADs match the filters.</Text>}
      />
    </Stack>
  );
}

// ------------------------------------------------------------------ cell drill-down

interface Detail {
  ad: { adNumber: string; title: string; effectiveDate?: string; sourceUrl?: string; tcHolder: string; productType: string; frDoc?: string };
  applicability: { text: string };
  spans: { start: number; end: number }[];
  references: { kind: string; id: string; date?: string }[];
  unparsed: string[];
  notes: string[];
  requirements: { paragraph: string; heading: string; action: string; initial: string[]; initialCombinator: string; repeat: string[]; byReference?: string; complex: boolean; beforeFurtherFlight: boolean }[];
  supersedes: string[];
  verdict: { verdict: VerdictT; reason: string; trace: TraceStepT[] };
  cell: Cell & { projection?: { explanation: string[]; perTerm: { explanation: string }[] } };
  record?: { state: string; method?: string; lastDone?: { date: string; hours?: number }; signedBy?: string; certificateNo?: string; issueKey?: string; openIssue?: boolean; carriedFrom?: string; manualDue?: { date: string; note: string } };
  asset: { id: string; kind: string; tail?: string; model: string; serialNumber: string; make: string; effectivityConfirmations?: Record<string, string>; utilisation?: { hoursTotal: number; cyclesTotal: number; hoursPerDay: number; cyclesPerDay: number; asOf: string } };
}

function CellModal({ matrix, adNumber, tail, siteUrl, onClose, onChanged, onNext, queueLeft }: { matrix: Matrix; adNumber: string; tail: string; siteUrl?: string; onClose: () => void; onChanged: () => Promise<void>; onNext?: () => void; queueLeft?: number }) {
  const cells = matrix.cells.filter((c) => c.adNumber === adNumber && c.tail === tail);
  const [assetId, setAssetId] = useState(cells.find((c) => c.status !== 'NOT_APPLICABLE')?.assetId ?? cells[0]?.assetId);
  const [d, setD] = useState<Detail | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [easa, setEasa] = useState<Record<string, any>>({});
  const [due, setDue] = useState('');
  const [naReason, setNaReason] = useState('');
  const [dueNote, setDueNote] = useState('');
  const ad = matrix.ads.find((a) => a.adNumber === adNumber);

  const load = useCallback(async () => {
    if (!assetId) return;
    setD(null);
    const r = await call<Detail>('getCell', { adNumber, assetId });
    if (r.ok) setD(r.data!); else setErr(r.error ?? 'Failed');
  }, [adNumber, assetId]);
  useEffect(() => { void load(); }, [load]);

  const act = async (fn: string, payload: Record<string, unknown>) => {
    setBusy(true);
    setErr(null);
    const r = await call<any>(fn, payload);
    setBusy(false);
    if (!r.ok) { setErr(r.error ?? 'Failed'); return null; }
    await onChanged();
    return r.data;
  };

  const assetLabel = (id: string) => {
    const a = matrix.assets.find((x) => x.id === id);
    return a ? (a.kind === 'aircraft' ? `Airframe ${a.model} S/N ${a.serialNumber}` : `${a.kind} ${a.model} S/N ${a.serialNumber}`) : id;
  };

  return (
    <Modal onClose={onClose} width="x-large">
      <ModalHeader><ModalTitle>{`AD ${adNumber} · ${tail}`}</ModalTitle></ModalHeader>
      <ModalBody>
        <Stack space="space.200">
          <Text>{`${ad?.subject ?? ad?.title ?? ''}${ad?.holder ? ` · ${ad.holder}` : ''}${ad?.effectiveDate ? ` · effective ${ad.effectiveDate}` : ''}`}</Text>
          {cells.length > 1 ? (
            <Inline space="space.100" shouldWrap>
              {cells.map((c) => <Button key={c.assetId} appearance={c.assetId === assetId ? 'primary' : 'default'} spacing="compact" onClick={() => setAssetId(c.assetId)}>{`${assetLabel(c.assetId)} · ${STATUS_META[c.status].label}`}</Button>)}
            </Inline>
          ) : null}
          {err ? <SectionMessage appearance="error"><Text>{err}</Text></SectionMessage> : null}
          {!d ? <Spinner /> : (
            <Stack space="space.200">
              <Inline space="space.150" alignBlock="center" shouldWrap>
                <VerdictLozenge verdict={d.verdict.verdict} />
                <StatusLozenge status={d.cell.status} reviewKind={d.cell.reviewKind} bold />
                <Text>{d.cell.status === 'REVIEW' && d.cell.reviewKind === 'DUE_POINT' ? d.cell.reason : d.verdict.reason}</Text>
              </Inline>
              {d.cell.dueDate ? <Text weight="semibold">{`Due ${d.cell.dueDate}${d.cell.dueHours ? ` · ${d.cell.dueHours} h` : ''}${d.cell.dueCycles ? ` · ${d.cell.dueCycles} cycles` : ''}`}</Text> : null}
              {d.record?.carriedFrom ? <SectionMessage appearance="information"><Text>{`Compliance carried forward from superseded AD ${d.record.carriedFrom}. Verify any new requirements.`}</Text></SectionMessage> : null}
              <Tabs id="cell">
                <TabList><Tab>Applicability</Tab><Tab>Evaluation trace</Tab><Tab>Compliance time</Tab><Tab>{`Referenced documents (${d.references.length})`}</Tab></TabList>
                <TabPanel>
                  <Stack space="space.100">
                    <Text size="small">Paragraph (c) of the AD — text the engine relied on is highlighted.</Text>
                    <Card><HighlightedText text={d.applicability.text} spans={d.spans} /></Card>
                    {d.unparsed.length ? <SectionMessage appearance="warning" title="Wording the engine did not model (so it asks a human)"><Stack space="space.050">{d.unparsed.slice(0, 6).map((u, i) => <Text key={i}>{`“${u}”`}</Text>)}</Stack></SectionMessage> : null}
                    {d.verdict.verdict === 'NEEDS_REVIEW' ? <Stack space="space.050"><Label labelFor="nar">Reason (required for "not applicable"; kept in the record and audit log)</Label><Textfield id="nar" placeholder='e.g. "S/N 5123 not in EASA AD 2026-0142 para (1)"' value={naReason} onChange={(e) => setNaReason(String(e.target.value ?? ''))} /></Stack> : null}
                    {d.verdict.verdict === 'NEEDS_REVIEW' && !d.references.length ? (
                      <Inline space="space.100">
                        <LoadingButton isLoading={busy} onClick={async () => { const r = await act('setDecision', { adNumber, assetId, key: `AD ${adNumber}`, decision: 'in' }); if (r) setD(r); }}>Record: applies</LoadingButton>
                        <LoadingButton isLoading={busy} isDisabled={naReason.trim().length < 10} onClick={async () => { const r = await act('setDecision', { adNumber, assetId, key: `AD ${adNumber}`, decision: 'out', reason: naReason }); if (r) setD(r); }}>Record: not applicable</LoadingButton>
                      </Inline>
                    ) : null}
                    <KeyValues rows={[['Design approval holder', d.ad.tcHolder], ['Effective date', d.ad.effectiveDate ?? '—'], ['Supersedes', d.supersedes.join(', ') || 'None']]} />
                  </Stack>
                </TabPanel>
                <TabPanel>
                  <TraceTable trace={d.verdict.trace} />
                </TabPanel>
                <TabPanel>
                  <Stack space="space.150">
                    {d.requirements.length ? (
                      <DynamicTable
                        head={{ cells: [{ key: 'p', content: 'Paragraph' }, { key: 'a', content: 'Action' }, { key: 'i', content: 'Initial' }, { key: 'r', content: 'Repeat' }] }}
                        rows={d.requirements.slice(0, 12).map((r, i) => ({ key: `r${i}`, cells: [
                          { key: 'p', content: r.paragraph },
                          { key: 'a', content: <Text size="small">{r.action.slice(0, 160)}</Text> },
                          { key: 'i', content: <Text size="small">{r.byReference ? `Per ${r.byReference}` : r.initial.length ? `${r.initial.join(' / ')}${r.initial.length > 1 ? ` (whichever ${r.initialCombinator === 'LATER' ? 'later' : 'first'})` : ''}` : r.beforeFurtherFlight ? 'Before further flight' : '—'}{r.complex ? ' · complex' : ''}</Text> },
                          { key: 'r', content: <Text size="small">{r.repeat.join(' / ') || '—'}</Text> },
                        ] }))}
                      />
                    ) : <Text>No compliance times were found in the FAA text.</Text>}
                    {d.cell.projection?.explanation?.length ? <Card><Stack space="space.050"><Text weight="semibold">Due-date maths</Text>{d.cell.projection.explanation.map((e, i) => <Text key={i} size="small">{e}</Text>)}</Stack></Card> : null}
                    {d.asset.utilisation ? <Text size="small">{`Utilisation: ${d.asset.utilisation.hoursTotal} h / ${d.asset.utilisation.cyclesTotal} cycles as of ${d.asset.utilisation.asOf}; ${d.asset.utilisation.hoursPerDay} h/day, ${d.asset.utilisation.cyclesPerDay} cycles/day.`}</Text> : null}
                    {d.record?.manualDue ? <Text>{`Manual due point: ${d.record.manualDue.date} (${d.record.manualDue.note})`}</Text> : null}
                    {d.verdict.verdict === 'APPLIES' && (d.cell.status === 'REVIEW' || d.record?.manualDue) ? (
                      <Card>
                        <Stack space="space.100">
                          <Text weight="semibold">Enter the due point from the referenced document</Text>
                          <Inline space="space.100" alignBlock="end">
                            <Stack space="space.050"><Label labelFor="due">Due date</Label><DatePicker id="due" value={due} onChange={(v: string) => setDue(v)} /></Stack>
                            <Stack space="space.050"><Label labelFor="dn">Source</Label><Textfield id="dn" placeholder="e.g. EASA AD 2026-0142 para (3)" value={dueNote} onChange={(e) => setDueNote(e.target.value)} /></Stack>
                            <LoadingButton isLoading={busy} isDisabled={!due} onClick={async () => { const r = await act('setManualDue', { adNumber, assetId, date: due, note: dueNote }); if (r) setD(r); }}>Save due point</LoadingButton>
                          </Inline>
                        </Stack>
                      </Card>
                    ) : null}
                  </Stack>
                </TabPanel>
                <TabPanel>
                  <Stack space="space.150">
                    {!d.references.length ? <Text>Applicability is fully stated in the FAA AD.</Text> : null}
                    {d.references.map((r) => {
                      const decision = d.asset.effectivityConfirmations?.[r.id];
                      const info = easa[r.id];
                      return (
                        <Card key={r.id}>
                          <Stack space="space.100">
                            <Inline space="space.100" alignBlock="center"><Text weight="semibold">{r.id}</Text>{r.date ? <Text size="small">{`dated ${r.date}`}</Text> : null}{decision ? <Lozenge appearance={decision === 'in' ? 'success' : 'default'}>{decision === 'in' ? 'In effectivity (recorded)' : 'Not in effectivity (recorded)'}</Lozenge> : <Lozenge appearance="new">Not yet decided</Lozenge>}</Inline>
                            <Text size="small">{r.kind === 'EASA_AD' ? 'Applicability is defined by this EASA AD. AD Sentinel can read the public EASA record to confirm the type designation; serial and modification effectivity is in the EASA AD PDF.' : 'Applicability is defined by this document (not public). Check the effectivity for this serial and record the result.'}</Text>
                            {r.kind === 'EASA_AD' ? (
                              <Inline space="space.100" alignBlock="center">
                                <LoadingButton isLoading={busy} onClick={async () => { setBusy(true); const x = await call<any>('getEasa', { id: r.id }); setBusy(false); setEasa({ ...easa, [r.id]: x.ok ? x.data : { error: x.error } }); }}>Read EASA record</LoadingButton>
                                {info && !info.error ? <Link href={info.url} openNewTab>Open on ad.easa.europa.eu</Link> : null}
                                {info?.pdfUrl ? <Link href={info.pdfUrl} openNewTab>AD PDF</Link> : null}
                              </Inline>
                            ) : null}
                            {info?.error ? <Text>{`EASA unavailable: ${info.error}`}</Text> : null}
                            {info && !info.error ? (
                              <KeyValues rows={[
                                ['Approval holder', info.approvalHolder ?? '—'],
                                ['Type designations', (info.typeDesignations ?? []).join(', ') || '—'],
                                ['Model match', (info.typeDesignations ?? []).some((t: string) => t.replace(/[-\s]/g, '').toUpperCase() === d.asset.model.replace(/[-\s]/g, '').toUpperCase()) ? `${d.asset.model} is listed` : `${d.asset.model} not listed — check`],
                                ['Effective', info.effectiveDate ?? '—'],
                              ]} />
                            ) : null}
                            <Inline space="space.100">
                              <LoadingButton isLoading={busy} onClick={async () => { const x = await act('setDecision', { adNumber, assetId, key: r.id, decision: 'in' }); if (x) setD(x); }}>{`S/N ${d.asset.serialNumber} is in effectivity`}</LoadingButton>
                              <LoadingButton isLoading={busy} isDisabled={naReason.trim().length < 10} onClick={async () => { const x = await act('setDecision', { adNumber, assetId, key: r.id, decision: 'out', reason: naReason }); if (x) setD(x); }}>Not in effectivity</LoadingButton>
                              {decision ? <Button appearance="subtle" onClick={async () => { const x = await act('setDecision', { adNumber, assetId, key: r.id, decision: null }); if (x) setD(x); }}>Clear</Button> : null}
                            </Inline>
                          </Stack>
                        </Card>
                      );
                    })}
                  </Stack>
                </TabPanel>
              </Tabs>
            </Stack>
          )}
        </Stack>
      </ModalBody>
      <ModalFooter>
        {d?.ad.sourceUrl ? <Link href={d.ad.sourceUrl} openNewTab>Federal Register text</Link> : null}
        {d?.record?.issueKey ? <Button onClick={() => (siteUrl ? router.open(`${siteUrl}/browse/${d.record!.issueKey}`) : router.navigate(`/browse/${d.record!.issueKey}`))}>{`Open ${d.record.issueKey}`}</Button> : null}
        {d && d.verdict.verdict === 'APPLIES' && d.cell.status !== 'COMPLIED' && d.cell.status !== 'NOT_APPLICABLE' && (!d.record?.issueKey || (d.record.state === 'COMPLIED' && !d.record.openIssue)) ? (
          <LoadingButton appearance="primary" isLoading={busy} onClick={async () => { const r = await act('createWorkItem', { adNumber, assetId }); if (r) await load(); }}>{d.record?.state === 'COMPLIED' ? 'Create next recurring work item' : 'Create compliance work item'}</LoadingButton>
        ) : null}
        {d && d.verdict.verdict === 'NEEDS_REVIEW' && !d.record?.issueKey ? <Text size="small">Record the applicability decision first.</Text> : null}
        {onNext ? <Button onClick={onNext}>{`Next decision → (${queueLeft ?? 0} waiting)`}</Button> : null}
        <Button appearance="subtle" onClick={onClose}>Close</Button>
      </ModalFooter>
    </Modal>
  );
}

// ------------------------------------------------------------------ ADs tab

function AdsView({ matrix, onImported, onOpen }: { matrix: Matrix | null; onImported: () => Promise<void>; onOpen: (ad: string, tail: string) => void }) {
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ adNumber: string; affected: { tail?: string; verdict: VerdictT; reason: string; assetId: string }[]; note?: string } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const run = async () => {
    setBusy(true); setErr(null); setResult(null);
    const r = await call<any>('importAd', { input });
    setBusy(false);
    if (!r.ok) { setErr(r.error ?? 'Import failed'); return; }
    setResult(r.data);
    await onImported();
  };
  return (
    <Stack space="space.200">
      <Card>
        <Stack space="space.100">
          <Heading size="small">Import any FAA AD</Heading>
          <Text>Type an AD number (e.g. 2026-25-07) or a Federal Register document number. AD Sentinel reads the official Federal Register text and evaluates every aircraft and engine in the fleet.</Text>
          <Inline space="space.100" alignBlock="end">
            <Stack space="space.050"><Label labelFor="adn">AD number</Label><Textfield id="adn" placeholder="2026-25-07" value={input} onChange={(e) => setInput(e.target.value)} /></Stack>
            <LoadingButton appearance="primary" isLoading={busy} isDisabled={!input.trim()} onClick={run}>Import and evaluate</LoadingButton>
          </Inline>
          {err ? <SectionMessage appearance="error"><Text>{err}</Text></SectionMessage> : null}
          {result ? (
            <SectionMessage appearance={result.affected.length ? 'warning' : 'success'} title={result.affected.length ? `AD ${result.adNumber}: ${result.affected.length} fleet item(s) affected or needing review` : `AD ${result.adNumber}: no aircraft or engine in the fleet is affected`}>
              <Stack space="space.050">
                {result.note ? <Text>{result.note}</Text> : null}
                {result.affected.map((a, i) => <Inline key={i} space="space.100" alignBlock="center"><VerdictLozenge verdict={a.verdict} /><Button appearance="subtle" spacing="compact" onClick={() => onOpen(result.adNumber, a.tail ?? '')}>{a.tail ?? a.assetId}</Button><Text size="small">{a.reason}</Text></Inline>)}
              </Stack>
            </SectionMessage>
          ) : null}
        </Stack>
      </Card>
      <DynamicTable
        caption={`ADs affecting the fleet (${matrix?.ads.length ?? 0} of ${matrix?.adCount ?? 0} tracked)`}
        rowsPerPage={20}
        head={{ cells: [{ key: 'n', content: 'AD', isSortable: true }, { key: 't', content: 'Subject' }, { key: 'p', content: 'Published', isSortable: true }, { key: 'e', content: 'Effective' }, { key: 'a', content: 'Items' }, { key: 'r', content: 'Defined by' }, { key: 's', content: 'Source' }] }}
        rows={(matrix?.ads ?? []).map((a) => ({ key: a.adNumber, cells: [
          { key: 'n', content: a.adNumber },
          { key: 't', content: <Text size="small">{a.title.slice(0, 80)}</Text> },
          { key: 'p', content: a.publicationDate ?? '' },
          { key: 'e', content: a.effectiveDate ?? '' },
          { key: 'a', content: <Inline space="space.050"><Badge>{a.affected}</Badge>{a.review ? <Lozenge appearance="new">{`${a.review} review`}</Lozenge> : null}</Inline> },
          { key: 'r', content: <Text size="small">{a.references.join(', ') || 'FAA text'}</Text> },
          { key: 's', content: a.sourceUrl ? <Link href={a.sourceUrl} openNewTab>{a.source === 'api' ? 'Imported' : 'Federal Register'}</Link> : a.source },
        ] }))}
      />
    </Stack>
  );
}

// ------------------------------------------------------------------ fleet tab

function FleetView({ matrix, onChanged }: { matrix: Matrix | null; onChanged: () => Promise<void> }) {
  const [adding, setAdding] = useState(false);
  const [csv, setCsv] = useState(false);
  const [hist, setHist] = useState(false);
  const [syncMsg, setSyncMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!matrix) return <Spinner />;
  return (
    <Stack space="space.150">
      <Text>{matrix.fleetSource === 'assets' ? 'The fleet is also held in Atlassian Assets (object schema "AD Sentinel Fleet", key ADSF). Edit hours, cycles, modifications or installed parts in Assets, then "Sync from Assets".' : 'Fleet stored in AD Sentinel app storage (Forge SQL). On sites with Atlassian Assets the sample fleet is created as an Assets object schema.'}</Text>
      <Inline space="space.100">
        <Button appearance="primary" onClick={() => setCsv(true)}>Import fleet CSV</Button>
        <Button onClick={() => setHist(true)}>Import compliance history</Button>
        <LoadingButton isLoading={busy} onClick={async () => { setBusy(true); const r = await call<any>('startJob', { kind: 'backfill' }); setBusy(false); setSyncMsg(r.ok ? 'Backfill started: AD Sentinel is fetching the ADs for each manufacturer in your fleet from the Federal Register (newest 60 per manufacturer). New matches appear in the matrix and the Activity tab.' : r.error ?? 'Failed'); }}>Backfill ADs for my fleet</LoadingButton>
        <Button onClick={() => setAdding(true)}>Add aircraft or engine</Button>
        {matrix.fleetSource === 'assets' ? <LoadingButton isLoading={busy} onClick={async () => { setBusy(true); const r = await call<any>('startJob', { kind: 'sync' }); setBusy(false); setSyncMsg(r.ok ? 'Sync started; the matrix refreshes when it finishes.' : r.error ?? 'Failed'); await onChanged(); }}>Sync from Assets</LoadingButton> : null}
      </Inline>
      {syncMsg ? <SectionMessage appearance="information"><Text>{syncMsg}</Text></SectionMessage> : null}
      <ModalTransition>{csv ? <CsvModal onClose={() => setCsv(false)} onDone={onChanged} /> : null}</ModalTransition>
      <ModalTransition>{hist ? <HistoryModal onClose={() => setHist(false)} onDone={onChanged} /> : null}</ModalTransition>
      <FitCard />
      <ModalTransition>{adding ? <AddAssetModal tails={matrix.assets.filter((a) => a.kind === 'aircraft').map((a) => a.tail ?? '')} onClose={() => setAdding(false)} onSaved={async () => { setAdding(false); await onChanged(); }} /> : null}</ModalTransition>
      <DynamicTable
        rowsPerPage={40}
        head={{ cells: [{ key: 't', content: 'Tail' }, { key: 'k', content: 'Item' }, { key: 'm', content: 'Make / model' }, { key: 's', content: 'Serial' }, { key: 'st', content: 'Status' }, { key: 'c', content: 'Open items' }, { key: 'a', content: 'Assets object' }] }}
        rows={matrix.assets.map((a) => ({ key: a.id, cells: [
          { key: 't', content: a.tail ?? '' },
          { key: 'k', content: a.kind === 'aircraft' ? 'Aircraft' : `↳ ${a.kind}` },
          { key: 'm', content: <Text size="small">{`${a.make} ${a.model}`}</Text> },
          { key: 's', content: a.serialNumber },
          { key: 'st', content: <StatusLozenge status={a.status === 'NOT_APPLICABLE' ? 'COMPLIED' : a.status} /> },
          { key: 'c', content: <Text size="small">{Object.entries(a.counts).filter(([k]) => k !== 'NOT_APPLICABLE' && k !== 'COMPLIED').map(([k, v]) => `${STATUS_META[k as Status]?.label ?? k}: ${v}`).join(' · ') || '—'}</Text> },
          { key: 'a', content: a.assetsObjectId ? `#${a.assetsObjectId}` : '—' },
        ] }))}
      />
    </Stack>
  );
}

const FIELD_OPTIONS = [
  ['', '(ignore)'], ['tail', 'Registration (tail)'], ['kind', 'Item type'], ['parentTail', 'Installed on (tail)'], ['make', 'Make / TC holder'], ['model', 'Model (TCDS)'],
  ['serialNumber', 'Serial number'], ['partNumber', 'Part number'], ['manufactureDate', 'Manufacture date'], ['hoursTotal', 'Total hours (TSN)'], ['cyclesTotal', 'Total cycles'],
  ['hoursPerDay', 'Hours per day'], ['cyclesPerDay', 'Cycles per day'], ['modifications', 'SBs / mods / STCs'], ['installedParts', 'Installed parts'],
].map(([value, label]) => ({ value, label }));

const EXAMPLE = `Registration,Type,Make,Model,Serial Number,Installed On,Manufacture Date,TSN,CSN,Hours per day,Cycles per day,SBs embodied,Installed parts
N123AB,Aircraft,Textron Aviation Inc.,182R,18268312,,1985-03-11,8120,9300,0.8,1.0,,
N123AB,Engine,Lycoming Engines,O-540-J3C5D,L-30101-40A,N123AB,1985-03-11,,,,,,LW-12775
N456CD,Aircraft,Pilatus Aircraft Ltd.,PC-12/47E,2150,,2022-02-01,2400,2100,2.2,1.9,,
N789EF,Aircraft,The Boeing Company,737-8H4,36700,,2012-01-20,36100,20500,9.1,4.4,SB 737-55-1104,`;

function CsvModal({ onClose, onDone }: { onClose: () => void; onDone: () => Promise<void> }) {
  const [text, setText] = useState('');
  const [prev, setPrev] = useState<any>(null);
  const [mapping, setMapping] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const preview = async (m?: Record<number, string>) => {
    setBusy(true); setErr(null);
    const r = await call<any>('previewCsv', { text, mapping: m });
    setBusy(false);
    if (!r.ok) { setErr(r.error ?? 'Preview failed'); return; }
    setPrev(r.data); setMapping(r.data.mapping);
  };
  return (
    <Modal onClose={onClose} width="x-large">
      <ModalHeader><ModalTitle>Import your fleet from CSV</ModalTitle></ModalHeader>
      <ModalBody>
        <Stack space="space.150">
          <Text>Paste an export from your tracking system or spreadsheet (one row per aircraft, engine or propeller). Columns are matched automatically; adjust any mapping, check the preview, then import. Nothing is saved until you click Import.</Text>
          <Inline space="space.100"><Button spacing="compact" onClick={() => setText(EXAMPLE)}>Use example rows</Button></Inline>
          <Label labelFor="csv">CSV</Label>
          <TextArea id="csv" value={text} onChange={(e) => { setText(String(e.target.value ?? '')); setPrev(null); }} placeholder="Registration,Make,Model,Serial Number,TSN,CSN,..." />
          {err ? <SectionMessage appearance="error"><Text>{err}</Text></SectionMessage> : null}
          {prev ? (
            <Stack space="space.150">
              <SectionMessage appearance={prev.invalid ? 'warning' : 'success'} title={`${prev.valid} item(s) ready${prev.invalid ? `, ${prev.invalid} row(s) need fixing` : ''}`}>
                <Text>{`Evaluated against all ${prev.impact.ads} ADs in ${(prev.impact.ms / 1000).toFixed(1)} s: ${prev.impact.applies} AD applicability match(es) and ${prev.impact.review} that will need a human decision.`}</Text>
              </SectionMessage>
              <DynamicTable
                caption="Column mapping"
                head={{ cells: [{ key: 'h', content: 'Your column' }, { key: 'f', content: 'AD Sentinel field' }] }}
                rows={prev.headers.map((h: string, i: number) => ({ key: `m${i}`, cells: [
                  { key: 'h', content: h },
                  { key: 'f', content: <Select inputId={`map${i}`} options={FIELD_OPTIONS} value={FIELD_OPTIONS.find((o) => o.value === (mapping[i] ?? ''))} onChange={(v: any) => { const m = { ...mapping, [i]: v?.value ?? '' }; setMapping(m); void preview(m); }} /> },
                ] }))}
              />
              <DynamicTable
                caption="Preview"
                rowsPerPage={10}
                head={{ cells: [{ key: 'l', content: 'Row' }, { key: 'i', content: 'Item' }, { key: 'a', content: 'ADs applying' }, { key: 'r', content: 'Need decision' }, { key: 'm', content: 'Messages' }] }}
                rows={prev.rows.map((r: any) => ({ key: `r${r.line}`, cells: [
                  { key: 'l', content: String(r.line) },
                  { key: 'i', content: <Text size="small">{r.label}</Text> },
                  { key: 'a', content: <Badge>{r.applies}</Badge> },
                  { key: 'r', content: <Badge>{r.review}</Badge> },
                  { key: 'm', content: <Text size="small">{[...r.errors.map((x: string) => 'Error: ' + x), ...r.warnings].join(' · ') || 'OK'}</Text> },
                ] }))}
              />
            </Stack>
          ) : null}
          {done ? <SectionMessage appearance="success"><Text>{done}</Text></SectionMessage> : null}
        </Stack>
      </ModalBody>
      <ModalFooter>
        <Button appearance="subtle" onClick={onClose}>Cancel</Button>
        <LoadingButton isLoading={busy} isDisabled={!text.trim()} onClick={() => preview(Object.keys(mapping).length ? mapping : undefined)}>Preview</LoadingButton>
        <LoadingButton appearance="primary" isLoading={busy} isDisabled={!prev?.valid} onClick={async () => { setBusy(true); const r = await call<any>('importCsv', { text, mapping }); setBusy(false); if (!r.ok) { setErr(r.error ?? 'Import failed'); return; } setDone(`Imported ${r.data.imported} item(s); the matrix has been re-evaluated. Close this dialog to see them.`); setPrev(null); await onDone(); }}>{`Import ${prev?.valid ?? ''} item(s)`}</LoadingButton>
      </ModalFooter>
    </Modal>
  );
}

const HISTORY_EXAMPLE = `Registration,Item S/N,AD Number,Date Complied,Hours,Cycles,Method of Compliance,Signed By,Certificate No
N22SA,,2024-24-11,2026-10-06,1093,1260,Visual inspection per Cirrus SB2X-76-05 - no cracks,J. Smith,3456789 IA
N481SA,,2024-10-04,2025-08-12,5980,7210,Inspected per Piper SB 1413 - not in effectivity (S/N),J. Smith,3456789 IA`;

function HistoryModal({ onClose, onDone }: { onClose: () => void; onDone: () => Promise<void> }) {
  const [text, setText] = useState('');
  const [prev, setPrev] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  return (
    <Modal onClose={onClose} width="x-large">
      <ModalHeader><ModalTitle>Import compliance history</ModalTitle></ModalHeader>
      <ModalBody>
        <Stack space="space.150">
          <Text>Bring the AD history you already have (one row per AD accomplishment: registration, optional item S/N, AD number, date, hours, cycles, method of compliance, signer, certificate). Recurring ADs then project their next due point from the last accomplishment. A "not applicable" row is refused where the engine determines the AD applies.</Text>
          <Inline space="space.100"><Button spacing="compact" onClick={() => setText(HISTORY_EXAMPLE)}>Use example rows</Button></Inline>
          <Label labelFor="hcsv">CSV</Label>
          <TextArea id="hcsv" value={text} onChange={(e) => { setText(String(e.target.value ?? '')); setPrev(null); }} placeholder="Registration,AD Number,Date Complied,Hours,Cycles,Method of Compliance,Signed By,Certificate No" />
          {err ? <SectionMessage appearance="error"><Text>{err}</Text></SectionMessage> : null}
          {prev ? (
            <DynamicTable caption={`${prev.valid} row(s) ready, ${prev.invalid} need fixing`} rowsPerPage={10}
              head={{ cells: [{ key: 'l', content: 'Row' }, { key: 'i', content: 'Record' }, { key: 'o', content: 'Result' }] }}
              rows={prev.rows.map((r: any) => ({ key: `h${r.line}`, cells: [{ key: 'l', content: String(r.line) }, { key: 'i', content: <Text size="small">{r.label}</Text> }, { key: 'o', content: <Text size="small">{r.errors.length ? r.errors.map((x: string) => 'Error: ' + x).join(' · ') : r.outcome}</Text> }] }))} />
          ) : null}
          {done ? <SectionMessage appearance="success"><Text>{done}</Text></SectionMessage> : null}
        </Stack>
      </ModalBody>
      <ModalFooter>
        <Button appearance="subtle" onClick={onClose}>Close</Button>
        <LoadingButton isLoading={busy} isDisabled={!text.trim()} onClick={async () => { setBusy(true); setErr(null); const r = await call<any>('previewHistory', { text }); setBusy(false); if (!r.ok) setErr(r.error ?? 'Preview failed'); else setPrev(r.data); }}>Preview</LoadingButton>
        <LoadingButton appearance="primary" isLoading={busy} isDisabled={!prev?.valid} onClick={async () => { setBusy(true); const r = await call<any>('importHistory', { text }); setBusy(false); if (!r.ok) { setErr(r.error ?? 'Import failed'); return; } setDone(`Imported ${r.data.imported} record(s); ${r.data.skipped} skipped.`); setPrev(null); await onDone(); }}>{`Import ${prev?.valid ?? ''} record(s)`}</LoadingButton>
      </ModalFooter>
    </Modal>
  );
}

/** Honest positioning: what AD Sentinel adds next to the FAA's DRS and full maintenance-tracking systems. */
function FitCard() {
  return (
    <Card>
      <Stack space="space.100">
        <Text weight="semibold">Where AD Sentinel fits</Text>
        <Text size="small">The FAA Dynamic Regulatory System (DRS) publishes every AD; it does not tell you which of your serial numbers, engines or installed parts are affected. Full maintenance-tracking systems do that through vendor-maintained AD libraries, by subscription. AD Sentinel is for teams that plan maintenance in Jira: it reads the official text itself, shows the sentence behind every verdict, never hides uncertainty ("Needs decision" / "Needs due point"), and keeps the work items, sign-offs and the 14 CFR 91.417 status record where your team already works. Use it as your primary AD check if you have no tracking system, or as an independent second check if you do.</Text>
        <Text size="small">Two minutes to a real picture: (1) Import fleet CSV — columns auto-mapped, every row checked against all ADs before saving; (2) Backfill ADs for my fleet — fetches each manufacturer's ADs from the Federal Register; (3) Import compliance history — your existing AD records, so recurring items continue from the last accomplishment. Or add items one by one, or maintain them in Atlassian Assets and sync.</Text>
      </Stack>
    </Card>
  );
}

function AddAssetModal({ tails, onClose, onSaved }: { tails: string[]; onClose: () => void; onSaved: () => Promise<void> }) {
  const [f, setF] = useState<Record<string, string>>({ kind: 'aircraft' });
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const field = (k: string, label: string, ph = '') => (
    <Stack space="space.050"><Label labelFor={k}>{label}</Label><Textfield id={k} placeholder={ph} value={f[k] ?? ''} onChange={(e) => setF({ ...f, [k]: String(e.target.value ?? '') })} /></Stack>
  );
  return (
    <Modal onClose={onClose} width="large">
      <ModalHeader><ModalTitle>Add aircraft or engine</ModalTitle></ModalHeader>
      <ModalBody>
        <Stack space="space.150">
          <Inline space="space.100">
            <Button appearance={f.kind === 'aircraft' ? 'primary' : 'default'} onClick={() => setF({ ...f, kind: 'aircraft' })}>Aircraft</Button>
            <Button appearance={f.kind === 'engine' ? 'primary' : 'default'} isDisabled={!tails.length} onClick={() => setF({ ...f, kind: 'engine' })}>Engine on an existing aircraft</Button>
          </Inline>
          <Text size="small">Use the type-certificate model designation (TCDS), e.g. 172S, PA-28-181, A320-214, CFM56-7B26 — it is what AD applicability lists.</Text>
          <Inline space="space.100" shouldWrap>{field('tail', 'Registration (tail)', 'N123AB')}{field('make', 'Make (TC holder)', 'Textron Aviation Inc.')}{field('model', 'Model (TCDS)', '172S')}{field('serialNumber', 'Serial number', '172S11234')}</Inline>
          <Inline space="space.100" shouldWrap>{field('manufactureDate', 'Manufacture date', 'YYYY-MM-DD')}{field('hoursTotal', 'Hours TSN')}{field('cyclesTotal', 'Cycles / landings')}{field('hoursPerDay', 'Hours per day')}{field('cyclesPerDay', 'Cycles per day')}</Inline>
          {field('modifications', 'Embodied SBs / mods / STCs (comma separated)', 'SB 737-55-1104, STC SA01795CH')}
          {field('installedParts', 'Installed parts (P/N [S/N x], comma separated)', '19181-002 S/N UPL-0417, LW-13445')}
          {err ? <SectionMessage appearance="error"><Text>{err}</Text></SectionMessage> : null}
        </Stack>
      </ModalBody>
      <ModalFooter>
        <Button appearance="subtle" onClick={onClose}>Cancel</Button>
        <LoadingButton appearance="primary" isLoading={busy} onClick={async () => { setBusy(true); setErr(null); const r = await call<any>('saveAsset', f); setBusy(false); if (!r.ok) { setErr(r.error ?? 'Failed'); return; } await onSaved(); }}>Save and evaluate</LoadingButton>
      </ModalFooter>
    </Modal>
  );
}

// ------------------------------------------------------------------ activity tab

function ActivityView({ boot }: { boot: Bootstrap }) {
  return (
    <DynamicTable
      caption="Audit trail (imports, decisions, work items, sign-offs)"
      head={{ cells: [{ key: 'w', content: 'When' }, { key: 'b', content: 'By' }, { key: 'k', content: 'Event' }, { key: 'a', content: 'AD' }, { key: 'm', content: 'Detail' }] }}
      rows={boot.events.map((e) => ({ key: String(e.id), cells: [
        { key: 'w', content: new Date(e.at).toISOString().slice(0, 16).replace('T', ' ') },
        { key: 'b', content: e.actor ? <User accountId={e.actor} /> : <Text size="small">{e.system === 'rovo-action' ? 'Rovo / MCP action' : e.system === 'sample' ? 'Sample data' : 'AD Sentinel (scheduled)'}</Text> },
        { key: 'k', content: <Lozenge>{e.kind}</Lozenge> },
        { key: 'a', content: e.adNumber ?? '' },
        { key: 'm', content: <Text size="small">{e.message}</Text> },
      ] }))}
      emptyView={<Text>No activity yet.</Text>}
    />
  );
}

// ------------------------------------------------------------------ setup tab

function SetupView({ boot, onChanged, startJob }: { boot: Bootstrap; onChanged: () => Promise<void>; startJob: (k: string, e?: Record<string, unknown>) => Promise<void> }) {
  const [st, setSt] = useState<any>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [projectKey, setProjectKey] = useState('');
  const [spaceKey, setSpaceKey] = useState('');
  const [confirmWipe, setConfirmWipe] = useState(false);
  const [confirmClean, setConfirmClean] = useState(false);
  const [llm, setLlm] = useState<any>(null);
  const load = useCallback(async () => { const r = await call<any>('setupStatus'); if (r.ok) setSt(r.data); else setErr(r.error ?? null); }, []);
  useEffect(() => { if (boot.isAdmin) void load(); }, [boot.isAdmin, load]);
  if (!boot.isAdmin) return <SectionMessage appearance="information" title="Administrators only"><Text>Setup is available to Jira administrators. Everyone with project access can use the matrix, import ADs and create work items.</Text></SectionMessage>;
  const act = async (name: string, fn: string, payload: Record<string, unknown> = {}) => {
    setBusy(name); setErr(null);
    const r = await call<any>(fn, payload);
    setBusy(null);
    if (!r.ok) setErr(r.error ?? 'Failed');
    await load(); await onChanged();
  };
  return (
    <Stack space="space.200">
      {err ? <SectionMessage appearance="error"><Text>{err}</Text></SectionMessage> : null}
      {!st ? <Spinner /> : (
        <Stack space="space.200">
          <Card>
            <Stack space="space.100">
              <Heading size="small">1. Jira compliance project</Heading>
              {st.settings.projectKey ? <Text>{`Using project ${st.settings.projectKey}.`}</Text> : <Text>Compliance work items go into a Jira project. Create the ADS project with one click or use an existing project.</Text>}
              <Inline space="space.100" alignBlock="end">
                <LoadingButton appearance={st.settings.projectKey ? 'default' : 'primary'} isLoading={busy === 'p'} onClick={() => act('p', 'createProject')}>{st.project ? 'Use ADS project' : 'Create ADS project'}</LoadingButton>
                <Stack space="space.050"><Label labelFor="pk">or existing project key</Label><Textfield id="pk" value={projectKey} onChange={(e) => setProjectKey(e.target.value)} /></Stack>
                <Button isDisabled={!projectKey} onClick={() => act('p', 'useProject', { key: projectKey })}>Use</Button>
              </Inline>
            </Stack>
          </Card>
          <Card>
            <Stack space="space.100">
              <Heading size="small">2. Confluence AD status records</Heading>
              <Text>One page per aircraft in the shape of 14 CFR 91.417(a)(2)(v). Requires AD Sentinel to be installed in Confluence on this site.</Text>
              {st.settings.spaceKey ? <Text>{`Using space ${st.settings.spaceKey}.`}</Text> : null}
              <Inline space="space.100" alignBlock="end">
                <LoadingButton appearance={st.settings.spaceKey ? 'default' : 'primary'} isLoading={busy === 's'} onClick={() => act('s', 'createSpace')}>{st.space ? 'Use ADS space' : 'Create ADS space'}</LoadingButton>
                <Stack space="space.050"><Label labelFor="sk">or existing space key</Label><Textfield id="sk" value={spaceKey} onChange={(e) => setSpaceKey(e.target.value)} /></Stack>
                <Button isDisabled={!spaceKey} onClick={() => act('s', 'useSpace', { key: spaceKey })}>Use</Button>
                <LoadingButton isDisabled={!st.settings.spaceKey} isLoading={busy === 'pub'} onClick={() => act('pub', 'publishRecords')}>Publish records now</LoadingButton>
              </Inline>
            </Stack>
          </Card>
          <Card>
            <Stack space="space.100">
              <Heading size="small">3. Fleet</Heading>
              <KeyValues rows={[
                ['Atlassian Assets', st.assets.available ? 'Available — the fleet is created as an Assets object schema (ADSF)' : `Not available (${st.assets.reason}) — fleet stored in app storage`],
                ['ADs in corpus', String(st.adsInDb)],
                ['Sample fleet', boot.settings.seeded ? 'Loaded' : 'Not loaded'],
              ]} />
              <Inline space="space.100">
                <LoadingButton appearance="primary" isLoading={busy === 'seed'} isDisabled={boot.settings.seeded} onClick={async () => { setBusy('seed'); await startJob('seed'); setBusy(null); }}>Load sample fleet</LoadingButton>
                <LoadingButton isLoading={busy === 'clean'} isDisabled={!confirmClean} onClick={async () => { setBusy('clean'); await startJob('cleanup'); setBusy(null); setConfirmClean(false); }}>Remove sample data</LoadingButton>
                <Toggle id="cc" isChecked={confirmClean} onChange={() => setConfirmClean(!confirmClean)} /><Label labelFor="cc">Confirm</Label>
              </Inline>
              <Text size="small">Remove sample data deletes only sample data: the sample aircraft (and their Assets objects), their records, the work items linked to them and their AD status record pages. Aircraft you added or imported, and their work items and pages, are kept.</Text>
            </Stack>
          </Card>
          <Card>
            <Stack space="space.100">
              <Heading size="small">AI cross-check of compliance times</Heading>
              <Text size="small">Each imported AD's compliance times are re-read by a Forge LLM (Claude) that must quote the exact AD sentence; code verifies every quote and number. Agreement confirms the due point; disagreement shows "Needs due point" with both readings. The AI never sets a date on its own.</Text>
              <Inline space="space.100"><LoadingButton isLoading={busy === 'llm'} onClick={async () => { setBusy('llm'); const r = await call<any>('llmUsage'); setBusy(null); setErr(r.ok ? null : r.error ?? null); if (r.ok) setLlm(r.data); }}>Show AI usage</LoadingButton>
                <LoadingButton isLoading={busy === 'all'} onClick={async () => { setBusy('all'); await startJob('llm-all'); setBusy(null); }}>Cross-check all ADs</LoadingButton>
                <LoadingButton isLoading={busy === 'eval'} onClick={async () => { setBusy('eval'); await startJob('llm-eval'); setBusy(null); }}>Run held-out evaluation</LoadingButton></Inline>
              {llm ? <Text size="small">{`${llm.calls} calls · ${llm.inputTokens} in / ${llm.outputTokens} out tokens · ${llm.credits.toFixed(2)} credits · at most $${llm.usdUpper.toFixed(2)} of $${llm.budgetUsd} budget`}</Text> : null}
            </Stack>
          </Card>
          <Card>
            <Stack space="space.100">
              <Heading size="small">Danger zone</Heading>
              <Inline space="space.100" alignBlock="center">
                <Toggle id="cw" isChecked={confirmWipe} onChange={() => setConfirmWipe(!confirmWipe)} /><Label labelFor="cw">I understand this deletes all AD Sentinel app data on this site (Jira work items and Confluence pages are kept as your records)</Label>
                <Button appearance="danger" isDisabled={!confirmWipe} onClick={async () => { await startJob('cleanup', { wipe: true }); setConfirmWipe(false); }}>Remove everything</Button>
              </Inline>
            </Stack>
          </Card>
        </Stack>
      )}
    </Stack>
  );
}

ForgeReconciler.render(<React.StrictMode><App /></React.StrictMode>);
