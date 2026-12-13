#!/usr/bin/env bash
# Re-runs the reproducible claims in ../claims.md. Fails on any mismatch.
set -euo pipefail
cd "$(dirname "$0")/.."
fail() { echo "CLAIM MISMATCH: $1"; exit 1; }
n=$(node -e "console.log(require('./src/seed/ads.json').length)"); [ "$n" = "215" ] || fail "C2 bundled ADs = $n"
dev=$(npx tsx scripts/golden-report.ts | grep '^Verdicts'); echo "$dev"
echo "$dev" | grep -q "159/186" || fail "C3 dev verdicts"
echo "$dev" | grep -q "unsafe misses: 0" || fail "C3 dev unsafe"
hold=$(npx tsx scripts/golden-report.ts --holdout | grep '^Verdicts'); echo "$hold"
h2=$(npx tsx scripts/golden-report.ts --holdout2 | grep '^Verdicts'); echo "$h2"
echo "$h2" | grep -q "70/72" || fail "C4b holdout2 verdicts"
echo "$h2" | grep -q "unsafe misses: 0" || fail "C4b holdout2 unsafe"
h3=$(npx tsx scripts/golden-report.ts --holdout3 | grep '^Verdicts'); echo "$h3"
echo "$h3" | grep -q "28/36" || fail "C4c holdout3 verdicts"
echo "$h3" | grep -q "unsafe misses: 0" || fail "C4c holdout3 unsafe"
comp=$(npx tsx scripts/golden-report.ts | grep '^Compliance'); echo "$comp"; echo "$comp" | grep -q "21/24" || fail "C3 compliance"
echo "$hold" | grep -q "51/54" || fail "C4 holdout verdicts"
echo "$hold" | grep -q "unsafe misses: 0" || fail "C4 holdout unsafe"
npm run -s check >/dev/null || fail "C6 check"
tests=$(npx vitest run 2>&1 | grep -E '^\s+Tests' ); echo "$tests"; echo "$tests" | grep -q "46 passed" || fail "C6 test count"
node scripts/validate-manifest.mjs 2>/dev/null | grep -q valid || fail "C7 manifest"
! grep -rn "console\." src >/dev/null || fail "C14 console usage"
echo "All reproducible claims verified."
