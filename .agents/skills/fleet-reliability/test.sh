#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

kubectl() {
  [[ $1 == --context && ($2 == folly || $2 == offsite) && $3 == --request-timeout=30s && $4 == get && $6 == -A && $7 == -o && $8 == json ]] || return 2
  if [[ $2 == offsite && $5 == helmreleases.* ]]; then
    case $MODE in
      fail)
        echo 'raw-response' >&2; return 1
        ;;
      empty)
        echo '{"items":[]}'; return
        ;;
      invalid)
        echo 'raw-response'; return
        ;;
    esac
  fi
  jq -nc --arg resource "$5" --arg mode "$MODE" '
    {metadata:{generation:2,namespace:"ns",name:"test"},spec:{},status:{observedGeneration:2,conditions:[{
      type:(if $resource == "deployments.apps" then "Progressing" else "Ready" end),message:"raw-response",
      observedGeneration:2,status:"False",reason:"ProgressDeadlineExceeded",lastTransitionTime:"2020-01-01T00:00:00Z"}]}} |
    if $mode == "clear" then {items:[(.status.conditions=[])]}
    elif $mode == "many" then {items:[.,.,(.metadata.name="older" | .status.conditions[0].lastTransitionTime="2019-01-01T00:00:00Z")]}
    else {items:[.,(.metadata.generation=3),(.spec={paused:true,suspend:true}),(.metadata.deletionTimestamp="now"),
      (.status.conditions[0].status="True"),(.status.conditions[0].lastTransitionTime=(now|todateiso8601))]} end'
}
export -f kubectl
rc=0
out=$(MODE=fail bash audit.sh) || rc=$?
[[ $rc == 1 && $out != *raw-response* ]]
jq -es 'length == 6 and .[4].error != null and .[5].resource == "deployments.apps" and
  ([.[] | select(.count == 6 and (.findings|length) == 1)]|length) == 5' <<<"$out" >/dev/null
for fixture in fail empty invalid; do
  rc=0
  out=$(MODE=$fixture bash audit.sh --report 2>&1) || rc=$?
  [[ $rc == 1 && $out == *'partial (5/6'* && $out != *raw-response* && $out == *'offsite deployments: 1 of 6'* ]]
done
out=$(MODE=clear bash audit.sh --report)
[[ $out == *'complete (6/6'* && $out == *'No matching failures'* ]]
out=$(MODE=many bash audit.sh --report)
[[ $(grep -c '^2019-' <<<"$out") == 5 && $out == *'7 more findings.'* && $out != *raw-response* ]]
