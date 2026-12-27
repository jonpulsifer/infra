#!/usr/bin/env bash
set +x
set -euo pipefail

fail() {
  echo "$1" >&2; exit 1
}
method=POST
limit=120
case "${1:-}" in
  ring)
    route=ring
    token=${SWITCHBOARD_RING_TOKEN:-}
    ;;
  rehearse | dial | score)
    token=${SWITCHBOARD_MISSION_TOKEN:-}
    case $1 in
      rehearse) route=mission/rehearse ;;
      dial)
        route=mission
        limit=480
        ;;
      score)
        route=mission/${2:-}
        method=GET
        ;;
    esac
    ;;
  persona | patch | simulate)
    token=${SWITCHBOARD_PERSONA_TOKEN:-}
    route=persona/${2:-}
    case $1 in
      persona) method=GET ;;
      patch) method=PATCH ;;
      simulate) route+=/rehearse ;;
    esac
    ;;
  *) fail 'usage: request.sh ring|rehearse|dial|score ID|persona NAME|patch NAME|simulate NAME' ;;
esac
case $1 in
  score | persona | patch | simulate) [[ $# == 2 && $2 =~ ^[A-Za-z0-9_-]+$ ]] || fail 'Invalid or missing ID.' ;;
  *) [[ $# == 1 ]] || fail 'Unexpected argument.' ;;
esac
[[ ${SWITCHBOARD_URL:-} =~ ^https?://[a-zA-Z0-9.:-]+/?$ && -n $token && $token != *[[:space:]]* ]] || fail 'Switchboard unavailable for this action.'
args=()
body=
if [[ $method != GET ]]; then
  body=$(jq -cse --arg action "$1" '
    select(length == 1) | .[0] | select(type == "object" and length > 0) |
    if $action == "ring" then select(.reason | strings | test("\\S"))
    elif $action == "dial" or $action == "rehearse" then
      select([.target,.keyword,.scenario] | all(type == "string" and test("\\S"))) | .wait = true
    else . end' 2>/dev/null) || fail 'Invalid Switchboard request.'
  args=(-H 'Content-Type: application/json' --data-binary @-)
fi
response=$(curl -q -s --max-time "$limit" -X "$method" -H @/dev/fd/3 "${args[@]}" \
  -w '\n%{http_code}' "${SWITCHBOARD_URL%/}/$route" 3< <(printf 'Authorization: Bearer %s\n' "$token") <<<"$body") \
  || fail 'Switchboard transport failure. Outcome unknown; do not retry.'
status=${response##*$'\n'}
result=${response%$'\n'*}
case $status in
  200 | 202) printf '%s\n' "$result" ;;
  429)
    jq -c '{skipped}' <<<"$result"; exit 1
    ;;
  *) fail "Switchboard HTTP $status; do not retry." ;;
esac
