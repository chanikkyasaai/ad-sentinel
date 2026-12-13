# What AD Sentinel does NOT do (limits)

- **Not a certified maintenance tracking system.** It is a planning aid; the AD text, referenced documents and a certificated person's sign-off are authoritative. Golden-set labels are AI-produced, not A&P/IA-verified.
- **FAA ADs only** as the primary source (Federal Register). EASA/TCCA/ANAC ADs are used only when an FAA AD references them. ADs not in the Federal Register (pre-1994, some emergency ADs sent by notification) cannot be imported.
- **By-reference applicability is not resolved automatically.** For "as identified in EASA AD …" or a service bulletin, the verdict stays *Needs decision* until the planner records the effectivity decision. The EASA lookup confirms type designations only; serial/modification effectivity inside EASA PDFs is not parsed. Service bulletins (Boeing RBs etc.) are not public and are never fetched.
- **Compliance times stated only in a referenced document** are not extracted; the planner enters the due point. Complex paragraphs (tables, conditional thresholds, "next shop visit") are flagged, not computed. Compliance-time extraction is measurably weaker than applicability (see README Accuracy).
- **Part-level tracking is partial.** Installed parts are matched by P/N (wildcards supported) and optional part serial/manufacture date; there is no life-limited-part or time-since-overhaul tracking. Part hours are approximated by airframe/engine hours.
- **Customer model codes:** only Boeing `7x7-8xx` style customer designations are mapped to TCDS series; other fleets must record the TCDS model designation.
- **Certification category, equipment lists, AMOCs** are not modelled; ADs that depend on them show *Needs decision* or need an operator decision.
- **Supersedure carry-over** copies the last accomplishment forward and flags it; it does not decide whether the new AD's requirements were met by the old action.
- **Utilisation** is a single average per aircraft; projections are estimates.
- **Not eligible for "Runs on Atlassian"** because it fetches public AD texts from federalregister.gov, govinfo.gov and ad.easa.europa.eu.
- **Rovo/MCP answers** depend on the Rovo LLM summarising tool output; facts come from the tools, wording from Rovo.
- The bundled corpus is a snapshot (215 ADs as of 2026-12-13); hourly ingest adds new ADs from the publication date onwards.
- **MCP from external clients is not yet verified live** (needs a site admin to enable third-party AI clients and an OAuth login from the client).
- The Federal Register API can rate-limit (shared Forge egress IPs); the app retries and falls back to govinfo.gov, but imports can still fail during sustained throttling.
