# Devpost draft (fill [TBD] after first install; check every number against claims.md)

**Name:** AD Sentinel
**Tagline (≤60):** Airworthiness directives, checked against every tail, in Jira  (55 chars)
**Category:** Apps for Specialized Industries · **Bonus:** Best Atlassian MCP

## Inspiration
A Director of Maintenance at a small charter operator owns one question every week: *does any new Airworthiness Directive apply to any of my aircraft, engines or parts, and when is it due?* The answer lives in Federal Register text that says things like "Model 737-600, -700, -800 … as identified in Boeing Alert Requirements Bulletin …" or "S/N 001 through 434 and S/N 442". Get it wrong and an aircraft flies unairworthy; the record-keeping duty is in 14 CFR 91.417(a)(2)(v). In 2026 so far the Federal Register has published 332 FAA rule documents titled "Airworthiness Directives" (C1). Most small shops still use spreadsheets.

## What it does
- Reads the official AD text (Federal Register API; 215 ADs bundled, hourly ingest, import any AD by number).
- Decides **Applies / Not applicable / Needs decision** for each aircraft and installed engine — models, serial ranges, installed part numbers, modifications/STCs, dates, model carve-outs, and by-reference applicability (EASA, Transport Canada, ANAC, service bulletins) — and shows the exact sentence it used plus an evaluation trace. Anything it cannot model is surfaced, never dropped.
- Projects due dates from hours, cycles and calendar ("whichever occurs first/later", repeats, supersedure carry-over).
- Fleet × AD matrix → Jira compliance work item → sign-off with method of compliance and certificate number → Confluence AD status record per aircraft.
- Fleet in **Atlassian Assets** when available (Forge SQL fallback); bring your own fleet by CSV (auto-mapped, evaluated before saving), backfill each manufacturer's ADs, import existing compliance history.
- **Rovo agent "Airworthiness Planner"** and a **rovo:mcp** server with five tools, plus an open SKILL.md so Claude Code/Cursor users can ask "what's due in the next 30 days on N22SA?".

## How we built it
Forge (UI Kit global page + issue context panel, Forge SQL, KVS, queue consumer, scheduled trigger, Realtime, install trigger), Assets REST, Jira and Confluence REST, Rovo agent/actions, rovo:mcp. The engine is a pure TypeScript library (`app/src/core`) shared by resolvers, Rovo actions and MCP tools, with 49 automated tests including a golden set of 190 real ADs (62 development + 128 held-out in four batches) labelled blind to the parser. An optional AI cross-check through Forge LLMs must quote the exact span for every due time; a deterministic verifier checks the quote, and any disagreement becomes "Needs due point". On held-out data it cut wrong due points shown as trustworthy from 13 to 3 of 89.

## Challenges
Federal Register text is hard-wrapped: "-700C" becomes "- \n700C"; tables lose leading dashes ("-C2C,\nE1"); "(C-26A)" is a marketing name but "SA226-T(B)" is a model. Suffix expansion must replace ("737-600, -700") or append ("O-235, -A") depending on shape. Half of recent ADs define applicability by reference to a document we cannot read — the honest answer is "Needs decision: confirm effectivity in EASA AD 2026-0142", with a one-click record of the planner's decision.

## Accomplishments
Zero unsafe verdicts on all golden sets today (C3, C4) — the engine prefers "Needs decision" to a wrong "Not applicable". First runs are published as-is: held-out 1 was 51/54 with 1 unsafe, held-out 2 was 67/72 with 3 unsafe, held-out 3 (older GA ADs) was 25/36 with 4 unsafe; each miss became a general fix and a regression test.

## What we learned
Deterministic first, AI second: Rovo explains, the engine decides. The trace is the product.

## What's next
EASA PDF effectivity parsing; life-limited parts; AMOC tracking; full pre-1994 AD history; Marketplace listing.

## Built with
atlassian-forge, forge-sql, forge-ui-kit, jira, confluence, atlassian-assets, rovo, rovo-mcp, typescript, federal-register-api, vitest

## Technical requirement explanation
Runs entirely on Forge (no external backend). Modules: jira:globalPage, jira:issueContext, macro (Confluence "Fleet AD status"), confluence:contentBylineItem, trigger, scheduledTrigger, consumer, sql, action ×5, rovo:agent, rovo:mcp. Egress only to three public government sources: www.federalregister.gov, www.govinfo.gov (same GPO text, used when the Federal Register rate-limits) and ad.easa.europa.eu.

## Bonus write-up: Best Atlassian MCP
AD Sentinel's `rovo:mcp` server exposes five tools backed by the same deterministic engine as the app: `fleet-ad-status`, `due-soon`, `check-ad-applicability` (reads the Federal Register live if the AD is not imported, read-only), `explain-ad` and `create-compliance-work-item`. The tools return structured verdicts with traces, not prose, so an external agent cannot "hallucinate applicability": our open SKILL.md (Apache-2.0, `skills/ad-sentinel/SKILL.md`) instructs clients to report verdicts verbatim, treat "Needs decision" as a human decision with the cited document, and only create work items on request. Tools run with the calling user's own Atlassian permissions (checked with asUser before any app-level access). Demo: Claude Code asks "what's due in the next 30 days on N22SA?" and "does AD 2026-25-07 affect us?" against the live site [TBD video timestamp].
