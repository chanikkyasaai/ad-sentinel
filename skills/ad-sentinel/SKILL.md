---
name: ad-sentinel
description: Answer airworthiness-directive (FAA AD) compliance questions about a fleet tracked in AD Sentinel for Jira — what is due, whether a new AD applies to an aircraft or engine, and why — using the AD Sentinel MCP tools. Use when the user asks about ADs, airworthiness directives, AD compliance, due lists, or a tail number's AD status.
license: Apache-2.0
---

# AD Sentinel skill

AD Sentinel is an Atlassian Forge app that evaluates FAA Airworthiness Directives against a fleet (aircraft and installed engines) with a deterministic engine and keeps compliance work items in Jira. Its `rovo:mcp` server exposes five tools. This skill tells an MCP client (Claude Code, Cursor, any MCP-compatible agent) how to use them safely.

## Connect

1. A site or org admin enables the app for third-party AI clients: Atlassian Administration → Apps → Sites → *your site* → Connected apps → AD Sentinel → allow MCP clients.
2. Add the remote MCP server `https://mcp.atlassian.com/forge/<APP_ID>` to your client (`<APP_ID>` = `8b4f1530-ffa4-4a80-b7cb-da50a445271f` for the judging build; step-by-step: ship/mcp-setup.md). Complete the OAuth consent, pick the site.
3. Tools run with **your** Atlassian permissions on that site (Browse projects is required; creating work items needs Create/Edit in the compliance project).

## Tools

| Tool | Use it for | Inputs |
|---|---|---|
| `fleet-ad-status` | Overall or per-tail status, open items | `tail` (optional, e.g. `N481SA`) |
| `due-soon` | Overdue + due within N days, with projected dates | `days` (default 30), `tail` (optional) |
| `check-ad-applicability` | Does AD X affect the fleet / a tail? Verdict + trace per item | `adNumber` (`YYYY-NN-NN`), `tail` (optional) |
| `explain-ad` | Structured summary of an AD: holder, models, serials, conditions, referenced documents, compliance times, supersedure | `adNumber` |
| `create-compliance-work-item` | Create the Jira work item for an applicable AD on a tail (write) | `adNumber`, `tail` |

## Rules (follow strictly)

- **Never decide applicability yourself.** Use `check-ad-applicability`. Report its verdict word for word: `APPLIES`, `NOT_APPLICABLE`, `NEEDS_DECISION`.
- `NEEDS_DECISION` means the answer depends on something the engine cannot see (for example applicability "as identified in EASA AD 2026-0142" or a service bulletin, an equipment fit, a modification status). Say exactly what must be checked and cite the document the tool returned. Do not round it to "applies" or "does not apply".
- Statuses: `OVERDUE` → `DUE_SOON` → `NEEDS_DECISION` (a human must decide applicability) → `NEEDS_DUE_POINT` (applies; due point from a referenced document) → `OPEN_NOT_DUE` → `COMPLIED`. List in that order.
- Do not invent AD numbers, dates, hours, cycles or serial numbers. If a tool returns `error`, show it.
- Only call `create-compliance-work-item` when the user explicitly asks to create work items; confirm the AD number and tail first and report the returned issue keys.
- Remind the user once per session: the AD text, referenced documents and a certificated person's sign-off are authoritative; AD Sentinel is a planning aid.

## Recipes

**"What's due in the next 30 days on N22SA?"**
1. `due-soon` with `days: 30`, `tail: "N22SA"`.
2. Present a table: AD, status, due date, reason. Mention `needsReview` count if non-zero.

**"Does today's new AD affect us?"**
1. `check-ad-applicability` with the AD number (the tool reads the Federal Register if the AD is not yet imported).
2. Group results by verdict. For each `NEEDS_REVIEW`, name the referenced document from the trace.
3. Offer `explain-ad` for compliance times; offer to create work items for `APPLIES` items.

**"Why does AD 2024-24-11 apply to N22SA?"**
1. `check-ad-applicability` (`adNumber`, `tail`). Quote the trace lines (model match, serial check, installed P/N, decisions).
2. `explain-ad` for the compliance times (e.g. whichever-later initial inspection and the 110-hour repeat).

## Example (Claude Code, illustrative output from the sample fleet)

```text
> What ADs are overdue or due in the next 30 days across the fleet?
[calls due-soon {"days":30}]
| Tail | AD | Status | Due | Why |
| N408SA | 2026-14-10 | OVERDUE | 2026-09-25 | (g): due 2026-09-25 |
| N22SA | 2024-24-11 | DUE_SOON | … | repeat inspection 110 h after last done |
3 more items need a human applicability decision (no due date yet).
```
