#!/usr/bin/env bash
set +x
set -euo pipefail
cd "$(dirname "$0")"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
export SWITCHBOARD_URL=https://switchboard.invalid SWITCHBOARD_RING_TOKEN=canary-ring \
  SWITCHBOARD_MISSION_TOKEN=canary-mission SWITCHBOARD_PERSONA_TOKEN=canary-persona CALLS="$work/calls"
curl() {
  echo called >>"$CALLS"
  [[ $* != *canary* && $* == *"-X $METHOD "* && ${!#} == "$SWITCHBOARD_URL/$ROUTE" && $(cat <&3) == "Authorization: Bearer canary-${ROUTE%%/*}" ]] || return 1
  if [[ $ROUTE == mission ]]; then jq -e '.wait == true' >/dev/null || return 1; fi
  printf '{"skipped":"cooldown"}\n%s' "${CODE:-200}"
}
export -f curl
request() {
  local rc=0 out
  out=$(METHOD=$2 ROUTE=$3 bash request.sh "${@:4}" 2>&1) || rc=$?
  [[ $rc == "$1" && $out != *canary* && $out == *"${EXPECTED:-cooldown}"* ]]
}
request 0 POST ring ring <<<'{"reason":"test"}'
body='{"target":"test","keyword":"word","scenario":"test"}'
request 0 POST mission/rehearse rehearse <<<"$body"
CODE=202 request 0 POST mission dial <<<"$body"
request 0 GET mission/abc score abc
request 0 GET persona/test persona test
request 0 PATCH persona/test patch test <<<'{"first_message":"test"}'
request 0 POST persona/test/rehearse simulate test <<<'{"caller":"test"}'
CODE=429 request 1 POST ring ring <<<'{"reason":"test"}'
CODE=502 EXPECTED='HTTP 502' request 1 POST ring ring <<<'{"reason":"test"}'
EXPECTED='Invalid' request 1 POST ring ring <<<'{}'
EXPECTED='Invalid' request 1 POST mission dial <<<'{"target":"test"}'
EXPECTED='Invalid' request 1 GET persona persona ../ring
SWITCHBOARD_RING_TOKEN='' EXPECTED=unavailable request 1 POST ring ring <<<'{"reason":"test"}'
[[ $(wc -l <"$CALLS") == 9 ]]
