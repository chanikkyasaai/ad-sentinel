# JUDGES.md — testing AD Sentinel in 10 minutes

**Install link:** _added after production deploy + sharing (`ship/release-checklist.md`)._ Install into **Jira** and **Confluence** on the same site.
**App ID (for MCP):** `8b4f1530-ffa4-4a80-b7cb-da50a445271f`

## 1. Setup (Jira administrator, 1 minute)
Jira → Apps → **AD Sentinel**. The getting-started strip guides you:
1. **Setup → Create ADS project** (business project "AD Sentinel Compliance", key ADS). Or type an existing project key.
2. **Setup → Create ADS space** (Confluence space "AD Sentinel Records"). Or type an existing space key.
3. The **sample fleet is created at install** (if you removed it, Setup → **Load sample fleet**). Runs in the background (about a minute; the page refreshes itself). Creates 12 aircraft and 18 engines of a fictional operator, "Sentinel Air", plus sample compliance history. If your site has **Atlassian Assets** (paid plans), the fleet is created as the Assets object schema *AD Sentinel Fleet* (ADSF); otherwise a notice explains it is stored in app storage.

The 215 bundled real FAA ADs load automatically at install.

## 2. What you should see
Verified on a One Atlassian demo site (development build, Dec 13 2026):
- Workload tiles: Applicable ADs found (with cited text) · Overdue · Due in 30 / 90 days · Need your decision · Need a due point · Checked (ADs × items, seconds).
- Matrix columns N130SA … N738SA (status in each header). Overdue: N408SA AD 2026-14-10. Due soon: N22SA AD 2024-24-11 (110 h repeat, 1,203 h / Dec 24 2026); N320SA: two EASA-referenced ADs with effectivity recorded "in" and a due point entered from the EASA AD (sample decisions). "Decide" = by-reference or unmodelled wording; "Set due" = applies, due point from the referenced document. 17 sample records are Complied.
- Fleet in Assets: object schema *AD Sentinel Fleet* (ADSF) with 30 objects (12 aircraft, 18 engines).
- Confluence: 12 pages "AD status record — <tail>" in space ADS after *Publish records now*; each record page shows the **AD status (live)** byline item (live Jira work items for that tail, as you). Insert the **Fleet AD status** macro on any page (`/Fleet AD status`; optional tail in its config).
- **AD 2026-25-07** (published Dec 14 2026; A320 family, defined by EASA AD 2026-0142) → on N320SA it depends on the sample decisions (Due soon if it is one of the two with a recorded EASA effectivity, otherwise *Needs decision*); every other aircraft: not affected.

## 3. Try your own AD
**Airworthiness directives → Import any FAA AD** → type an AD number or a Federal Register document number (verified live: document 2024-24531 → AD 2024-20-03, evaluated in seconds; the Federal Register can rate-limit shared Forge egress, so the app retries and falls back to the identical GPO text on govinfo.gov) from https://www.federalregister.gov (search "Airworthiness Directives"), e.g. a new one published today. Results list each affected aircraft/engine with the reason. ADs not in the Federal Register (pre-1994, some emergency ADs) are reported as such.

## 3b. Bring your own fleet
**Fleet → Import fleet CSV**: paste an export (or "Use example rows"); columns are auto-mapped (registration, make, model, serial, installed on, TSN/CSN, utilisation, SBs, installed parts), each row is validated and evaluated against all ADs before anything is saved; then Import. Or **Add aircraft or engine**. On Assets sites, edit in Assets and **Sync from Assets**.

## 4. Evidence and work items
Click a coloured matrix cell (a "not applicable" decision requires a written reason, which is kept in the record and the audit log):
- **Applicability**: paragraph (c) with the text the engine used in bold blue; any wording it did not model is quoted under "Wording the engine did not model".
- **Evaluation trace**: every check (product type, model, serial, part numbers, conditions, references, decisions).
- **Compliance time**: parsed terms per paragraph and the due-date maths from utilisation.
- **Referenced documents**: for EASA ADs, **Read EASA record** fetches the public EASA page (type designations, PDF). Record "in / not in effectivity" for this serial.
- **Create compliance work item** → Jira issue in ADS with due date. Open it: the **Airworthiness directive** panel shows the same evidence and a **sign-off** form (method of compliance, date, hours, cycles, approver and certificate number). Sign-off comments the issue, moves it to Done, and refreshes the Confluence page *AD status record — <tail>*.

## 5. Rovo agent and MCP (bonus: Best Atlassian MCP)
- Rovo chat → **Airworthiness Planner** (also the "Ask Airworthiness Planner" button) → "What ADs are due in the next 30 days?" Verified live: it calls `due-soon` and lists N408SA overdue and N22SA due 2026-12-24, plus the count needing a decision.
- MCP (2-minute guide: `ship/mcp-setup.md`): site admin enables third-party AI clients for AD Sentinel (Administration → Apps → Sites → Connected apps). Add `https://mcp.atlassian.com/forge/<APP_ID>` to Claude Code / Cursor; load `skills/ad-sentinel/SKILL.md`. Tools: `fleet-ad-status`, `due-soon`, `check-ad-applicability`, `explain-ad`, `create-compliance-work-item`.

## 6. Cleanup
**Setup → Remove sample data** (with a Confirm toggle) deletes only sample data: the sample aircraft (and their Assets objects), their records, the work items linked to them and their record pages. Aircraft you added or imported are kept. **Remove everything** (with confirmation) also clears the AD corpus and settings.

## Degraded states (by design)
- No Assets → app storage, notice shown. No Confluence install → record publishing reports the error; everything else works.
- Federal Register down → import falls back to the bundled copy when the AD is in the corpus; scheduled ingest logs "Working from the cached AD corpus".
- Rovo not enabled → the "Ask Airworthiness Planner" button is hidden.
- Non-admins can use the matrix, import ADs and create/sign work items (with project permissions) but not Setup.

## Scopes
| Scope | Why |
|---|---|
| read:jira-work, write:jira-work | permission checks, create work items, comments, transitions, issue property `ad-sentinel`, cleanup search |
| manage:jira-configuration | the one-click "Create ADS project" (admin only); not used otherwise |
| storage:app | settings and job status (KVS) |
| read:servicedesk-request | Assets workspace discovery |
| read/write cmdb-schema, cmdb-type, cmdb-attribute, cmdb-object; delete:cmdb-object; read:cmdb-icon | create the ADSF schema, types, attributes and sample objects; delete sample objects on cleanup |
| read/write:space:confluence, write:confluence-space | find or create the ADS space (the classic scope is required by the space-create endpoint) |
| read/write/delete:page:confluence | create/update/delete the AD status record pages |
| Egress www.federalregister.gov, www.govinfo.gov, ad.easa.europa.eu | public AD texts (govinfo = same GPO text, fallback when the Federal Register rate-limits); only AD identifiers are sent |
