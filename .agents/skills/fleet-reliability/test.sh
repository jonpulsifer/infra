#!/usr/bin/env bash
set -euo pipefail

kubectl() {
  [[ $1 == --context && $4 == get && $6 == -A && $7 == -o && $8 == json ]] || return 2
  if [[ $2 == offsite && $5 == helmreleases.* ]]; then return 1; fi
  jq -nc --arg resource "$5" '
    {metadata:{generation:2,namespace:"ns",name:"test"},spec:{},status:{observedGeneration:2,conditions:[{
      type:(if $resource == "deployments.apps" then "Progressing" else "Ready" end),
      observedGeneration:2,status:"False",reason:"ProgressDeadlineExceeded",lastTransitionTime:"2020-01-01T00:00:00Z"}]}} |
    {items:[.,(.metadata.generation=3),(.spec={paused:true,suspend:true}),(.metadata.deletionTimestamp="now"),
      (.status.conditions[0].status="True"),(.status.conditions[0].lastTransitionTime=(now|todateiso8601))]}'
}
export -f kubectl
rc=0
out=$(bash "$(dirname "$0")/audit.sh") || rc=$?
[[ $rc == 1 ]]
jq -es 'length == 6 and .[4].error != null and .[5].resource == "deployments.apps" and
  ([.[] | select(.count == 6 and (.findings|length) == 1)]|length) == 5' <<<"$out"
