#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
export TRACE=$work/contexts
kubectl() {
  [[ $1 == --context ]] || exit 1
  echo "$2" >>"$TRACE"
  if [[ $4 == --raw ]]; then
    echo '[{"labels":{"alertname":"Generic"},"receivers":[]},{"labels":{"alertname":"oldschool"},"receivers":[]}]'
  else
    echo '{"items":[]}'
  fi
}
export -f kubectl
for site in oldschool offsite folly oldschool-dev; do
  : >"$TRACE"
  bash scripts/backup-coverage.sh "$site" >/dev/null
  expected=$site
  if [[ $site == oldschool ]]; then expected=offsite; fi
  [[ $(sort -u "$TRACE") == "$expected" ]]
done
bash scripts/alerts.sh oldschool >"$work/alerts"
grep -q '^offsite .*Generic' "$work/alerts"
grep -q '^folly .*oldschool' "$work/alerts"
if grep -q '^folly .*Generic' "$work/alerts"; then exit 1; fi

# The second argument stops validation before the Asterisk toolchain starts.
if bash .github/scripts/pbx-check.sh oldschool missing-overlay >"$work/pbx" 2>&1; then exit 1; fi
grep -q 'no PBX overlay at clusters/missing-overlay/apps/pbx' "$work/pbx"
