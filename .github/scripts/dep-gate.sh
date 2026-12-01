#!/usr/bin/env bash
# Dependency advisory gate for ci.yml: dep-gate.sh pip|npm|osv
# Run from the repo root. If BASE_DIR names a checkout of the PR base, the gate
# fails only on advisories that the PR adds. An advisory that is already on the
# base is a warning: security-audit.yml fixes main on its own. Without BASE_DIR
# (push, tag, dispatch) every advisory fails, so a vulnerable image never ships.
# A MAL- (malicious package) finding always fails.
set -euo pipefail
tool=${1:?usage: dep-gate.sh pip|npm|osv}
base=${BASE_DIR:-}
tmp=$(mktemp -d)

# Each keys_* prints one "<package> <advisory id>" line per finding under root $1.

# Unfixable-advisory allowlist: add `--ignore-vuln <ID>` here, each with a rationale
# comment. Never allowlist a fixable advisory: bump it instead.
PIP_AUDIT_IGNORE=()

keys_pip() {
  local req="$tmp/req-$RANDOM.txt" json="$tmp/pip-$RANDOM.json"
  (cd "$1/backend" && uv export --format requirements-txt --no-emit-project --no-hashes -q -o "$req")
  # pip-audit exits 1 on a finding; a missing report is the real error.
  (cd backend && uv run pip-audit -r "$req" -f json -o "$json" "${PIP_AUDIT_IGNORE[@]}" >/dev/null 2>&1) || true
  [ -s "$json" ] || { echo "::error::pip-audit produced no report for $1"; exit 1; }
  jq -r '.dependencies[] | .name as $n | .vulns[] | "\($n) \(.id)"' "$json"
}

# High and critical only: moderate/low npm advisories are mostly dev-only build tooling.
keys_npm() {
  local json="$tmp/npm-$RANDOM.json"
  (cd "$1/frontend" && npm audit --package-lock-only --json >"$json" 2>/dev/null) || true
  jq -e '.metadata.vulnerabilities' "$json" >/dev/null || { echo "::error::npm audit produced no report for $1"; exit 1; }
  jq -r '.vulnerabilities[] | .name as $n | .via[] | objects
    | select(.severity == "high" or .severity == "critical")
    | "\($n) \(.url | sub(".*/"; ""))"' "$json"
}

# The osv-scanner action writes the SARIF; ruleId is the advisory id, and the
# message starts "Package '<name>@<version>'".
keys_osv() {
  local sarif="$1/osv.sarif"
  jq -e '.runs' "$sarif" >/dev/null 2>&1 || { echo "::error::osv-scanner produced no SARIF at $sarif"; exit 1; }
  jq -r '.runs[].results[]
    | "\((.message.text | capture("Package .(?<p>.+)@[^@]+. is") | .p) // "unknown") \(.ruleId)"' "$sarif"
}

"keys_$tool" . | sort -u >"$tmp/head"
if [ -n "$base" ]; then
  "keys_$tool" "$base" | sort -u >"$tmp/base"
else
  : >"$tmp/base"
fi

comm -12 "$tmp/head" "$tmp/base" | while read -r pkg id; do
  echo "::warning title=$tool: already on the base branch::$pkg $id (the daily security-audit PR fixes main)"
done
fail=$( { comm -23 "$tmp/head" "$tmp/base"; grep ' MAL-' "$tmp/head" || true; } | sort -u)
if [ -n "$fail" ]; then
  while read -r pkg id; do echo "::error title=$tool advisory::$pkg $id"; done <<<"$fail"
  [ -n "$base" ] && echo "This change adds the advisories above (or a MAL- package)."
  exit 1
fi
echo "$tool: no new advisories."
