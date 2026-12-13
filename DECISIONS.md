# Decisions

D1 (2026-12-13) **Deterministic core is a pure TypeScript library** in `app/src/core` (no Forge imports), used by resolvers, Rovo actions, MCP tools and unit tests unchanged.

D2 (2026-12-13) **EASA by-reference**: fetch the public EASA AD detail page (ad.easa.europa.eu/ad/<n>) at evaluation time and use its Type Designation list to confirm the model is in scope and to link the AD PDF. Serial/mod-level applicability inside the EASA PDF is NOT parsed (PDF parsing in Forge is a stretch goal). Verdict for by-reference ADs where the model matches stays **Needs review** with the citation, until the operator records an effectivity decision (in/out) on the asset — that decision is stored with user + timestamp and shown in the trace. TCCA/ANAC/Boeing RB references: same "Needs review + citation" path (no fetch).

D3 (2026-12-13) **Safety policy**: any restrictive phrase in (c) the parser does not model -> `unparsed` -> Needs review for model-matching assets. Unknown asset data for a condition -> Needs review (unless the AD itself says "if cannot be determined, this AD is applicable" -> Applies). Never silently Not applicable.

D4 (2026-12-13) **Fleet store**: Assets when available (detected at runtime), else Forge SQL. Forge SQL also holds ADs, verdicts, compliance records (relational matrix queries). KVS for settings.

D5 (2026-12-13) **Egress** to www.federalregister.gov and ad.easa.europa.eu is declared; consequently we do not claim "Runs on Atlassian". A bundled seed corpus keeps the app usable when the API is down.

D6 (2026-12-13) **No Forge LLM** (billing + not needed). Rovo agent does language; all facts come from deterministic actions.

D7 (2026-12-13, revised) **app.rovo** metadata ADDED (tag adsent): `forge lint` with a registered app accepts it and warned without it; only the bundled offline schema rejects it (so `scripts/validate-manifest.mjs` now reports that field — use `forge lint`).

D8 (2026-12-13) **Golden-set labels** are produced by blind labelling agents that never see parser code/output, then disagreements adjudicated against the AD text. Labels are AI-produced and adjudicated, not certified by an A&P/IA; README says so.

D9 (2026-12-13) The development demo site is shared: all our data namespaced "ADS" (Jira project key ADS, Confluence space ADS, Assets schema "AD Sentinel Fleet (ADS)").

D10 (2026-12-13) Federal Register rate-limits shared Forge egress IPs (429 seen live): retry with backoff, then fetch the identical GPO text from www.govinfo.gov (declared egress).
D11 (2026-12-13) Engine version stored in settings; install/upgrade job re-analyses stored ADs when the engine changes.
D12 (2026-12-13) CSV import validates and evaluates rows against every AD before saving (preview), max 300 rows per import.
