# Demo video script (target 4:40, hard limit < 5:00) — record only after the app is installed and the numbers in JUDGES.md are filled

Voice: own voice or TTS. No music with copyright; no third-party logos except Atlassian product UI. 1080p, −14 LUFS. Captions on.

| # | t | Shot (screen) | Narration (draft) | Click path / zoom |
|---|---|---|---|---|
| 1 | 0:00–0:12 | Federal Register search "Airworthiness Directives" | "This year the FAA has published 332 Airworthiness Directive rule documents. Each one has to be checked against every aircraft — and every engine and part." | zoom result count |
| 2 | 0:12–0:30 | Jira → Apps → AD Sentinel: tiles + matrix | "AD Sentinel does that check inside Jira. Twelve aircraft, 215 real ADs: red is overdue, yellow due soon, purple needs a human decision." | hover N408SA overdue |
| 3 | 0:30–1:15 | AD tab → type today's AD number → result list | "Type any AD number. AD Sentinel reads the official text and evaluates the whole fleet in seconds." | type, Import, show affected |
| 4 | 1:15–1:50 | Cell modal: Applicability highlighted, Trace | "Every verdict shows the sentence it used and each check: model, serial range, installed part numbers." | zoom highlighted span, trace rows |
| 5 | 1:50–2:20 | A320 cell: Referenced documents → Read EASA record → in effectivity | "When the FAA AD defers to an EASA AD, we say so. We read the public EASA record, the planner records the decision — with who and when." | click Read EASA record, In effectivity |
| 6 | 2:20–2:55 | Create work item → issue → panel → sign-off | "One click creates the compliance work item with its due date. The mechanic signs off with method of compliance and certificate number; the next recurring due date is computed." | fill form, Record sign-off |
| 7 | 2:55–3:15 | Confluence page "AD status record — N22SA" | "And the aircraft's AD status record is regenerated — in the shape of 14 CFR 91.417." | scroll table |
| 8 | 3:15–3:55 | **Title card "Best Atlassian MCP"** → Claude Code terminal with SKILL.md; then Rovo chat | "The same engine is an MCP server. From Claude Code: what's due in the next 30 days on N22SA? Does today's AD affect us? Verdicts come from the tools, verbatim." | show tool calls |
| 8b | 3:55–4:05 | Fleet → Import fleet CSV → example rows → Preview | "Bring your own fleet: paste an export, columns map themselves, and every row is checked against all ADs before you save." | preview impact line |
| 9 | 4:05–4:15 | README accuracy table / terminal `npm run golden` | "We test against 116 real ADs labelled blind to the parser. First runs on unseen ADs are published as they were, misses included; today there are zero unsafe verdicts." | |
| 10 | 4:15–4:30 | Architecture diagram | "Forge SQL, Assets, queues, scheduled ingest, Realtime, Rovo and MCP. No external backend." | |
| 11 | 4:30–4:40 | Matrix | "AD Sentinel: for the Director of Maintenance of a charter operator, a flight school or an MRO." | end card |

QC: frame contact sheet; no tokens, emails or account IDs on screen; no loading spinners longer than 1 s (cut); numbers match claims.md.
