# Claims ledger (prove-it)
Every number or capability stated in README, Devpost text, video or SKILL.md, with the command or file that proves it. Re-run all before submission; fail on mismatch.

| # | Claim | Proof | Last verified |
|---|---|---|---|
| <a id="c1"></a>C1 | 332 FAA rule documents titled "Airworthiness Directives" published 2026-01-01..2026-12-13 | `curl "https://www.federalregister.gov/api/v1/documents.json?conditions[agencies][]=federal-aviation-administration&conditions[type][]=RULE&conditions[term]=%22Airworthiness+Directives%22&conditions[publication_date][gte]=2026-01-01&conditions[publication_date][lte]=2026-12-13&per_page=1"` → `count` (includes corrections/removals; say "rule documents", not "ADs") | 2026-12-13 |
| C2 | 215 real FAA ADs bundled | `python3 -c "import json;print(len(json.load(open('app/src/seed/ads.json'))))"` | 2026-12-13 |
| C3 | Golden dev set 62 ADs, verdict exact 159/186, 0 unsafe, 27 over-cautious, model-list exact 57/62, refs 16/19, supersedure 62/62, compliance initial terms 21/24 | `cd app && npx tsx scripts/golden-report.ts` | 2026-12-13 |
| C4 | Held-out 18 ADs: first run 51/54 with 1 unsafe; now 51/54, 0 unsafe; compliance 2/4. Held-out 2 (24 ADs): first run 67/72, 3 unsafe, compliance 8/11; now 70/72, 0 unsafe | `data/golden/holdout-first-run.txt`, `holdout2-first-run.txt`; `golden-report.ts --holdout` / `--holdout2` | 2026-12-13 |
| C5 | Labels written blind to the parser by labelling agents; AI-produced, not A&P/IA-certified | DECISIONS.md D8; agent briefs forbid reading app/ | 2026-12-13 |
| C6 | 49 automated tests pass (typecheck + lint clean) | `cd app && npm run check` | 2026-12-13 |
| C7 | `forge lint` clean; deployed to development | `forge lint`, `forge deploy -e development` | 2026-12-13 |
| C8 | 14 CFR 91.417(a)(2)(v) wording quoted | SPIKES.md (e) eCFR versioner 2026-12-01 | 2026-12-13 |
| C9 | EASA AD pages are public and parsed (holder, type designations, dates, PDF link) | `test/backend.test.ts` fixture EASA AD 2024-0001; live fetch in app | 2026-12-13 (live: EASA lookup button not yet clicked in the browser) |
| C10 | Assets schema creation on sites with Assets; SQL fallback otherwise | live: ADSF schema with 30 objects on the demo site; fallback observed live when schema create failed | 2026-12-13 |
| C11 | Works on a One Atlassian demo site | live click-through of JUDGES.md (development build, installed by CLI). Share-link install on a second, clean site: UNVERIFIED | 2026-12-13 |
| C12 | Rovo agent + 5 actions, rovo:mcp with 5 tools | Rovo agent verified live (due-soon). MCP from an external client: UNVERIFIED (needs admin enablement + OAuth) | 2026-12-13 |
| C13 | Matrix evaluation of the whole corpus × fleet < 5 s locally | `test/backend.test.ts` | 2026-12-13 |
| C14 | Never logs end-user data | `grep -rn "console\." app/src` → none; ESLint `no-console: error` | 2026-12-13 |
| C16 | Records/decisions never override a definite machine verdict | `test/core.test.ts` 'records never silently override the engine'; panel offers N/A only for Needs review; `signOff` rejects N/A on Applies | 2026-12-13 |
| C17 | Workload tiles (applicable found, overdue, due 30/90, needs decision, needs due point) computed by `workloadSummary` | `test/core.test.ts` 'workload summary'; live numbers UNVERIFIED until the next browser check | 2026-12-13 |
| C18 | Confluence macro + byline read live Jira work items as the viewer | `confluenceResolver.liveStatus` (asUser JQL); live UNVERIFIED | 2026-12-13 |
| C19 | Repeat-interval extraction: dev 4/4; held-out combined 10/18; held-out 3 first run 25/36 verdicts with 4 unsafe (verbatim file), now 28/36, 0 unsafe | `golden-report.ts` 'Repeat intervals exact' | 2026-12-13 |
| C20 | AD 2026-25-07 "published 2026-12-14" | Federal Register API `publication_date` for FR doc 2026-25320 (the API lists documents ahead of their scheduled publication date) | 2026-12-13 |
| C21 | Sample fleet created at install (removable) | install job calls `loadSampleFleet` when no fleet exists and sample data was never removed | code; live UNVERIFIED on a fresh install |
| C22 | Held-out 4 (74 ADs): first run 187/222 with 10 unsafe (verbatim file), now 193/222, 0 unsafe | `data/golden/holdout4-first-run.txt`; `golden-report.ts --holdout4` | 2026-12-14 |
| C23 | A clean Jira Free site with the production build: install-time sample fleet in Assets, project creation, matrix, live import, cell → work item, panel sign-off, scoped cleanup all passed; Confluence steps not run (Confluence not provisioned on that site) | ship/shots/40*-41*, PROGRESS.md | 2026-12-14 |
| C24 | AI cross-check (Forge LLMs, quoted spans verified deterministically) cuts wrong due points shown as trustworthy on held-out 4 from 13 to 3 of 89 requirements; 10 false alarms; AI alone 76/89; ≤$1.55 for 146 calls | `app/scripts/score-llm.ts data/llm-eval/holdout4-run1.jsonl` → `data/llm-eval/holdout4-run1-score.txt` | 2026-12-14 |
| C15 | Not eligible for "Runs on Atlassian" (egress) — we do not claim it | SPIKES.md (d) | 2026-12-13 |

Banned in all copy: revolutionize, seamless, leverage, cutting-edge, game-changer; "100% accurate"; "certified"; "Runs on Atlassian".
