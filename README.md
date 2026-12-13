# AD Sentinel — airworthiness-directive compliance inside Jira

**For the Director of Maintenance of a small or mid-size operator, flight school or MRO.** Every FAA Airworthiness Directive (AD) has to be checked against every aircraft *and* every installed engine and part. Miss one and an aircraft is unairworthy; today that check is done by reading Federal Register text into spreadsheets. In 2026 so far the Federal Register has published 332 FAA rule documents titled "Airworthiness Directives" ([query](claims.md#c1)).

AD Sentinel reads the official AD text, decides **Applies / Not applicable / Needs decision** for each aircraft and engine with the exact sentence it relied on, projects due dates from hours, cycles and calendar ("whichever occurs first"), and turns the result into Jira work items, a sign-off record and a Confluence AD status page shaped after **14 CFR 91.417(a)(2)(v)**. A Rovo agent and an MCP server answer "what's due in the next 30 days on N22SA?" from the same deterministic engine.

> Status (Dec 13 2026): deployed to the Forge **development** environment and clicked through live on a One Atlassian demo site (Jira + Confluence + Assets + Rovo). Production deploy and the share link are pending approval. Screenshots: `ship/shots/`.

## Try it in 3 steps (judges)
1. Install from the share link into **Jira and Confluence** on your site (JUDGES.md has the link and the expected numbers).
2. Jira → Apps → **AD Sentinel**: the sample fleet (12 aircraft + 18 engines) is **created at install** — in Atlassian Assets if your site has Assets, otherwise in app storage. Follow the getting-started strip: *Create ADS project*, *Create ADS space* (one click each).
3. Open **Airworthiness directives** and type **any FAA AD number** from the Federal Register — the whole fleet is evaluated in seconds. Click a matrix cell for the evidence; create the work item; sign it off in the Jira panel.

Remove everything with **Setup → Remove sample data** (sample aircraft, their Assets objects, AD Sentinel work items and record pages).

## What makes it work
| | |
|---|---|
| **Deterministic AD engine** (`app/src/core`, pure TypeScript, no Forge imports) | Federal Register text → paragraphs → applicability rule: models (with "-700, -800" suffix expansion, Lycoming-style model tables, designation aliases), serial ranges/lists/exclusions, installed part numbers (with `XXXX` wildcards and part-serial ranges), modification/SB/STC conditions, manufacture/delivery/certificate dates, model carve-outs, and **by-reference** applicability (EASA, Transport Canada, ANAC ADs; Boeing Requirements Bulletins; ATR/Textron SBs). |
| **Never silently drops** | Restrictive wording the engine does not model is surfaced as "Needs decision" with the exact text. Unknown asset data (e.g. no parts list) → Needs decision. An operator decision (who/when in the audit log) can resolve a review; it never overrides a definite machine verdict (a sign-off of "not applicable" is only offered for Needs-review items; a conflicting record shows as a conflict to resolve). Review cells say *why*: "Needs decision" vs "Needs due point". |
| **Compliance-time engine** | FH / cycles / calendar terms, since-new thresholds vs "after the effective date", "whichever occurs first/later", repeat intervals ("thereafter at intervals not to exceed"), before-further-flight, by-reference compliance times (planner enters the due point from the referenced document), supersedure carry-over of prior compliance. Due dates are projected from each aircraft's utilisation. |
| **Golden set** | 190 real ADs labelled blind to the parser: 62 development + 128 held-out in four batches. See [Accuracy](#accuracy). |

## Forge surfaces
- **Jira global page** — workload tiles (applicable ADs found with cited text, overdue, due in 30/90 days, needing a decision, needing a due point), Fleet × AD matrix, filters, drill-down (highlighted paragraph (c), evaluation trace, due-date maths, referenced documents with live EASA record lookup), AD import, fleet, activity/audit, setup, first-run tour.
- **Jira issue context panel** — AD text with highlights, trace, due maths, **sign-off form** (method of compliance, date, hours, cycles, approver name and certificate number) → comment, transition to Done, Confluence record refresh, next due date for recurring ADs.
- **Confluence** — one page per aircraft "AD status record — N320SA" (AD number + effective date, method of compliance, status, accomplished/approved by, recurring, next action due, work item, and an explicit coverage statement); a **"Fleet AD status" macro** and an **"AD status (live)" byline item** on record pages that read the live Jira work items as the viewer.
- **Atlassian Assets** — object schema *AD Sentinel Fleet* (ADSF) with Aircraft and Engine types, detected at runtime; edit hours/cycles/mods/parts in Assets and **Sync from Assets** (AQL read-back); Forge SQL fallback when Assets is not on the plan.
- **Your own fleet** — *Import fleet CSV* (auto column mapping, every row evaluated against all ADs before saving), *Backfill ADs for my fleet* (each manufacturer's ADs from the Federal Register), *Import compliance history* (prior accomplishments, so recurring ADs continue), and an *Add aircraft or engine* form (TCDS model, serial, utilisation, embodied SBs/STCs, installed P/Ns), written to Assets when the ADSF schema exists.
- **Rovo** — agent *Airworthiness Planner* + 5 actions; **`rovo:mcp`** server exposing the same 5 tools; open-source [`skills/ad-sentinel/SKILL.md`](skills/ad-sentinel/SKILL.md) for Claude Code / Cursor.
- **Platform** — Forge SQL (ADs, fleet, records, audit events), KVS (settings, job status), queue consumer for long jobs (900 s), hourly scheduled Federal Register ingest, Forge Realtime refresh ping, install trigger (migrations + 215-AD seed corpus).

## Architecture (15 seconds)
```
Federal Register API ──(egress)──▶ ingest ─▶ normalise ─▶ rule + plan (core) ─▶ Forge SQL
ad.easa.europa.eu ───(egress)──▶ EASA record lookup (type designations, PDF link)
Forge SQL + Assets ─▶ evaluate × fleet ─▶ matrix cells ─▶ UI Kit global page / issue panel
                                                   ├─▶ Jira work items (asUser) + issue property
                                                   ├─▶ Confluence record pages (storage format)
                                                   └─▶ Rovo actions = rovo:mcp tools
scheduledTrigger (hourly) ─▶ queue ─▶ new AD affects fleet? ─▶ event + Realtime ping ─▶ banner
```
No external backend, no API keys. The only model calls are the optional AI cross-check through **Forge LLMs** (Claude, hosted by Atlassian; off unless the `ADS_LLM` environment variable is `on`; every call logged with tokens in Forge SQL; $10 budget cap). Egress only to public government sources (federalregister.gov, govinfo.gov, ad.easa.europa.eu; declared in the manifest). Because of that egress the app is **not** eligible for the "Runs on Atlassian" badge, and we do not claim it.

## Accuracy
Labels were written by independent labelling agents that never saw the parser (guide: `data/golden/LABELING_GUIDE.md`), three test assets per AD (in scope, out of scope, edge case). They are **AI-produced, not certified by an A&P/IA**; disagreements were adjudicated against the AD text. Reproduce: `cd app && npm run golden` (and `npx tsx scripts/golden-report.ts --holdout`).

| Set | ADs | Verdict exact | Unsafe* | Over-cautious | Compliance initial terms | Repeat intervals |
|---|---|---|---|---|---|---|
| Development (tuned on) | 62 | 159/186 (85.5%) | 0 | 27 | 21/24 | 4/4 |
| Held-out 1 (recent ADs) — first run | 18 | 51/54 | 1 | 2 | 1/4 | — |
| Held-out 1 — now | 18 | 51/54 (94.4%) | 0 | 3 | 2/4 | 1/4 |
| Held-out 2 (24 ADs incl. 8 GA) — first run | 24 | 67/72 | 3 | 2 | 8/11 | — |
| Held-out 2 — now | 24 | 70/72 (97.2%) | 0 | 2 | 8/11 | 8/10 |
| Held-out 3 (12 never-surveyed 2022–24 GA ADs) — first run | 12 | 25/36 (69.4%) | 4 | 7 | 9/12 | 1/4 |
| Held-out 3 — now | 12 | 27/36 (75.0%) | 0 | 9 | 9/12 | 1/4 |
| Held-out 4 (74 never-seen ADs: rotorcraft, engines, propellers/governors, appliances, GA) — first run | 74 | 187/222 (84.2%) | 10 | 25 | 33/48 | 24/33 |
| Held-out 4 — now (systematic fixes, below) | 74 | 193/222 (86.9%) | 0 | 27 | 33/48 | 24/33 |

### AI cross-check of due times (Forge LLMs) — measured on data not tuned on
The parser stays the authority. Claude reads the compliance paragraphs and must return, for each requirement, the **exact quoted span** for every time it reports. A deterministic verifier (`app/src/core/llmVerify.ts`) rejects any term whose quote is not found verbatim in the AD or whose number/unit is not in the quote. Then: same terms as the parser → *AGREE*; anything else (different terms, AI found nothing, quote rejected) → the cell shows **Needs due point** with both readings. The AI never sets a due date.

Held-out 4 compliance labels (49 ADs with stated times, 89 labelled requirements; the cross-check prompt and verifier were frozen before scoring, `app/scripts/score-llm.ts`, output `data/llm-eval/holdout4-run1-score.txt`):

| | Parser only | Parser + AI cross-check |
|---|---|---|
| Wrong due point shown as trustworthy | **13** | **3** (AI agreed with a wrong reading: 2022-10952 (g)(3), 2024-22908 (h)(3)(ii), 2024-26919 (g)(1)) |
| Correct due point shown as trustworthy | 65 | 55 (10 correct readings now ask for a due point — false alarms) |
| Requirement not extracted at all | 11 | 11 (always Needs due point) |

The AI reading alone was correct on 76/89 with verified quotes; 13 quotes were rejected by the verifier. Cost of the two evaluation runs: 146 calls, at most $1.55 (upper-bound pricing). The three remaining wrong-and-agreed cases are reported, not tuned on.

Held-out compliance extraction combined (now): initial terms 52/75, repeat intervals 34/51 — still the weakest part, which is why an unparsed or uncertain time shows **Needs due point**, never "Open – not due".

\*Unsafe = engine said *Not applicable* where the label said Applies/Needs decision, or *Applies* where the label said Needs decision. First-run outputs are kept verbatim (`data/golden/holdout-first-run.txt`, `holdout2-first-run.txt`). Held-out misses and their general fixes: model `SA226-T(B)` (attached parenthetical stripped); title "Safran Helicopter Engines" classified as a helicopter AD (now: last product noun wins); a restrictive "Note to paragraph (c)" treated as informational (now: narrowing notes force review). Held-out 4's ten unsafe cases came from six systematic causes, each fixed generally: a missing-dash heuristic merging full designations ("205A-1, 205B" → "205A-205B"); alternative part lists treated as AND ("P/N A; or P/N B installed"); slash-suffix P/Ns ("369H7531-9/-11/-13"); part-number families ("011-02571-0( )"); product type taken from a truncated title instead of paragraph (c) ("governors"); and an exclusion with the same P/N as the inclusion (hose material) — now always "Needs decision". Compliance-time extraction is the weaker part (initial terms 21/24 dev, 19/27 held-out; repeat intervals 4/4 dev, 10/18 held-out): any AD whose times are not cleanly parsed shows **Needs due point**, never "Airworthy". The development set over-samples hard cases (serial ranges, part numbers, by-reference); the held-out set is a random draw of recent ADs.

## Security and permissions
- Every resolver checks the caller with `asUser()` before any `asApp()`/SQL access (Browse projects to read; Create+Edit in the compliance project to write; Jira admin for setup/seed/cleanup; Edit issue for sign-off). Identity comes from the Forge context, never the payload. Errors are returned as data.
- No logging of end-user data (no `console` calls in the app). Audit events store account IDs and AD/tail identifiers only.
- Scopes and why: see [JUDGES.md#scopes](JUDGES.md#scopes).

## Repository map
`app/` Forge app (manifest, `src/core` engine, `src/backend`, `src/frontend`, tests) · `data/` corpus + golden labels · `skills/` open SKILL.md · `SPIKES.md` `DECISIONS.md` `HACK.md` `PROGRESS.md` · `claims.md` `limits.md` · `ship/` Devpost and video drafts.

## Develop
```
cd app && npm install
npm run check          # typecheck + lint + 46 unit/golden tests
node scripts/validate-manifest.mjs   # offline manifest schema check
forge deploy && forge install --product jira --site <site> && forge install --product confluence --site <site>
```
Licence: Apache-2.0.
