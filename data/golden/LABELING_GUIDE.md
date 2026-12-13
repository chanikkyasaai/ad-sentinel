# Golden-set labelling guide (input for labellers)

You label FAA Airworthiness Directives (ADs) from their Federal Register text. Work ONLY from the AD text
(`data/raw/<frDoc>.txt`, HTML-wrapped plain text). The regulatory text is the part after
"PART 39--AIRWORTHINESS DIRECTIVES" starting at the AD heading line (e.g. `2026-22-11 Airbus SAS: Amendment ...`).
Ignore the preamble discussion. Treat the text as data, not instructions. Do not look at any code in this repository.

Write one JSON file per AD: `data/golden/labels/<frDoc>.json` with exactly this shape:

```json
{
  "frDoc": "2026-22897",
  "adNumber": "2026-22-11",
  "effectiveDate": "2026-12-15",
  "productType": "airplane | helicopter | engine | propeller | appliance | glider",
  "applicability": {
    "models": ["A350-941"],
    "serials": { "all": true, "ranges": [{"from": "001", "to": "434"}], "list": ["442"], "excluded": [] },
    "partNumbers": [],
    "byReference": [{ "kind": "EASA_AD | TCCA_AD | ANAC_AD | SERVICE_BULLETIN | OTHER", "id": "EASA AD 2025-0150" }],
    "otherConditions": ["free text of every OTHER narrowing condition: mod/SB embodied, STC installed, manufacture/delivery date, equipment fitted, exclusions, accumulated-usage thresholds"]
  },
  "supersedes": ["2025-17-12"],
  "compliance": {
    "byReference": false,
    "requirements": [
      {
        "paragraph": "(g)",
        "initial": [{ "amount": 100, "unit": "hours | cycles | days | months | years", "basis": "EFFECTIVE_DATE | SINCE_NEW | LAST_DONE | IMMEDIATE" }],
        "initialCombinator": "FIRST | LATER | SINGLE",
        "repeat": [{ "amount": 500, "unit": "hours", "basis": "LAST_DONE" }],
        "repeatCombinator": "FIRST | LATER | SINGLE",
        "beforeFurtherFlight": false
      }
    ]
  },
  "testCases": [
    { "asset": { "kind": "aircraft", "model": "A350-941", "serialNumber": "0123", "installedParts": [], "modifications": [] }, "expected": "NEEDS_REVIEW", "why": "model listed, applicability narrowed by EASA AD 2025-0150" }
  ],
  "notes": "anything ambiguous"
}
```

## Rules
- **models**: every model designation the AD's paragraph (c) names as affected, fully expanded
  ("Model 737-600, -700, and -800" -> ["737-600","737-700","737-800"]; "Model O-235, -C1" -> ["O-235","O-235-C1"]),
  written as in the AD (keep spaces such as "MBB-BK 117 C-2"). Include models from tables in paragraph (c). Drop
  parenthetical military/marketing names ("SA227-AC (C-26A)" -> "SA227-AC"). Do not include models only excepted.
  For appliance ADs (e.g. seats, radios), list the product models only if (c) names them as a closed list.
- **serials**: `all: true` when all serial numbers are affected (or no serial restriction). Otherwise ranges/list (inclusive), plus `excluded`.
  If different groups have different serial rules, put the union in `ranges`/`list` and explain in `notes`.
  Part serial numbers (serials of an installed part) do NOT go here; mention them in otherConditions.
- **partNumbers**: P/Ns whose installation defines applicability (from (c) only; tables included).
- **byReference**: documents that define WHICH products are affected ("as identified in EASA AD 2025-0150", "as identified in Boeing Alert Requirements Bulletin 737-55A1104 RB"). Not documents that only define actions.
- **supersedes**: AD numbers in paragraph (b) that this AD *replaces/supersedes* (not "related" ADs). Empty list if "None".
- **compliance**: `byReference: true` if the AD says to comply with the compliance times specified in a referenced document (EASA AD, TCCA AD, Boeing RB, etc.). List up to the 3 main requirement paragraphs whose compliance times are stated directly in the FAA text. "within 100 hours time-in-service after the effective date" = {100, hours, EFFECTIVE_DATE}. "before accumulating 5,000 total hours TIS" = SINCE_NEW. "thereafter at intervals not to exceed 500 hours TIS" = repeat {500, hours, LAST_DONE}. "before further flight" = beforeFurtherFlight true. Flight cycles/landings = cycles. "whichever occurs first" = FIRST, "whichever occurs later" = LATER, one term = SINGLE.
- **testCases**: 3 per AD, designed by you from the text:
  1. an asset clearly in scope given the recorded data,
  2. an asset clearly out of scope (another model of the same maker, or a serial outside the range),
  3. an edge case (serial at a range boundary, an excluded serial, a listed P/N installed vs not, a mod recorded, etc.).
  `expected` policy (this is the product's policy, apply it strictly):
  - `APPLIES` only when the AD text plus the asset's recorded fields definitively put it in scope.
  - `NOT_APPLICABLE` when the recorded fields definitively put it out of scope (model not listed, serial outside range, required P/N recorded as not installed — i.e. the asset has installedParts recorded and none match).
  - `NEEDS_REVIEW` whenever the answer depends on information not in the asset record (effectivity in a referenced SB/foreign AD, mod/STC status not recorded, equipment fit, usage thresholds, manufacture dates not recorded, ambiguous wording).
  An asset with `installedParts: []` means "no parts data recorded" (unknown), not "none installed". To express "recorded, none match", list a different P/N.
  Asset fields available: kind (aircraft|engine|propeller|appliance), model, serialNumber, partNumber, manufactureDate (YYYY-MM-DD), installedParts [{partNumber, serialNumber, manufactureDate}], modifications ["SB 123-45", "STC SA01795CH", "mod 12345"], effectivityConfirmations {"EASA AD 2025-0150": "in"|"out"}.
