# AD Sentinel — Privacy policy

Effective 13 December 2026. AD Sentinel is an Atlassian Forge app built as an entry to Atlassian Codegeist 2026. Contact: chanikyac01@gmail.com.

## What the app stores
All data stays inside **Atlassian Forge storage for your site** (Forge SQL and Forge key-value store), hosted by Atlassian. AD Sentinel has no servers or databases of its own.

| Data | Why | Where |
|---|---|---|
| FAA Airworthiness Directive texts and the app's analysis of them | to evaluate applicability and compliance times | Forge SQL |
| Fleet data you enter, import or sync (registrations, makes, models, serial numbers, part numbers, utilisation, modifications) | to evaluate ADs against your aircraft and components | Forge SQL (and Atlassian Assets on your site, if you use it) |
| Compliance records: method of compliance, dates, hours, cycles, **the approver's name and certificate number as typed**, and the Atlassian account ID of the person who entered the sign-off | the AD status record required by 14 CFR 91.417 | Forge SQL; the sign-off is also posted as a comment on the Jira work item |
| Audit events (imports, decisions, sign-offs) with the **Atlassian account ID** of the actor | traceability | Forge SQL |
| Settings and per-user "getting started" state (keyed by Atlassian account ID) | app configuration | Forge key-value store |

Personal data, in Atlassian's terms: Atlassian account IDs; names and certificate numbers that users type into sign-offs. The app does not collect email addresses, phone numbers, IP addresses or analytics, and writes no end-user data to logs.

## What the app sends outside Atlassian
Only requests for **public AD documents**, containing only AD or Federal Register document numbers, to:
- www.federalregister.gov (Federal Register API and AD full text),
- www.govinfo.gov (the same official text, used when the Federal Register is busy),
- ad.easa.europa.eu (public EASA AD records referenced by FAA ADs).
No customer or personal data is sent. The app does not use external AI services; the optional AI cross-check uses Atlassian's Forge LLM service inside the Atlassian platform and sends it only public AD text.

## Jira, Confluence and Rovo
Work items, comments and Confluence pages that the app creates are ordinary content on your site, governed by your site's permissions and Atlassian's terms. The Rovo agent and MCP tools run with the calling user's own permissions.

## Retention and deletion
- **Setup → Remove sample data** deletes the sample fleet and the work items and pages linked to it.
- **Setup → Remove everything** deletes all AD Sentinel app data (Forge SQL tables and key-value entries) on your site. Jira work items and Confluence pages are kept, because they are your maintenance records.
- **Uninstalling** the app: Atlassian deletes the app's Forge storage for that site according to Atlassian's Forge data retention policy. Content created in Jira and Confluence remains until you delete it.

## Your rights
Atlassian account data is managed by Atlassian. To ask about data held by the app on your site, contact the address above or use Remove everything; a site administrator can uninstall the app at any time.
