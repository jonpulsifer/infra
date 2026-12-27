#!/usr/bin/env bash
set -euo pipefail

collect() {
  local status=0 site resource result
  for site in folly offsite; do
    for resource in kustomizations.kustomize.toolkit.fluxcd.io helmreleases.helm.toolkit.fluxcd.io deployments.apps; do
      if result=$(kubectl --context "$site" --request-timeout=30s get "$resource" -A -o json 2>/dev/null | jq -cse --arg site "$site" --arg resource "$resource" '
        def check:
          select(.metadata.deletionTimestamp == null and (.metadata.generation | type) == "number") |
          if $resource == "deployments.apps" then
            select(.spec.paused != true and (.spec.replicas // 1) > 0) |
            select(.status.observedGeneration == .metadata.generation) |
            .status.conditions[]? | select(.type == "Progressing" and .reason == "ProgressDeadlineExceeded")
          else
            select(.spec.suspend != true) | .metadata.generation as $gen |
            .status.conditions[]? | select(.type == "Ready" and .observedGeneration == $gen)
          end |
          select(.status == "False" and (now - (.lastTransitionTime | fromdateiso8601)) >= 900);
        if length != 1 or (.[0].items | type) != "array" then error("invalid list") else .[0] end |
        {site:$site,resource:$resource,count:(.items|length),findings:([.items[] |
          .metadata as $m | check |
          {key:([$site,$resource,$m.namespace,$m.name,.type]|join("/")),reason,since:.lastTransitionTime}]
          | sort_by(.since) | unique_by(.key))}' 2>/dev/null); then
        printf '%s\n' "$result"
      else
        printf '{"site":"%s","resource":"%s","error":"collection failed"}\n' "$site" "$resource"
        status=1
      fi
    done
  done
  return "$status"
}

case "$#:${1:-}" in
  0:) collect ;;
  1:--report)
    collect | jq -sr '
      map(select(.count > 0)) as $covered |
      ($covered | length != 6) as $partial |
      ([$covered[].findings[]] | sort_by(.since, .key)) as $oldest |
      "Coverage: \(if $partial then "partial" else "complete" end) (\($covered|length)/6 inventories)",
      (.[] | "\(.site) \(.resource|split(".")[0]): " +
        (if .error then .error elif .count == 0 then "empty inventory"
         else "\(.findings|length) of \(.count) matching" end)),
      (if ($oldest|length) == 0 then "No matching failures in collected resources."
       else "Oldest failures (condition false for at least 15 minutes):",
         ($oldest[:5][] | [.since, .key, (.reason // "unknown")] | @tsv),
         (if ($oldest|length) > 5 then "\(($oldest|length)-5) more findings." else empty end),
         (if any($oldest[]; .key | endswith("/Ready")) then "Ready: check Flux sources and dependencies." else empty end),
         (if any($oldest[]; .key | endswith("/Progressing")) then "Progressing: compare available and desired replicas." else empty end)
       end),
      (if $partial then "" | halt_error(1) else empty end)'
    ;;
  *)
    echo 'usage: audit.sh [--report]' >&2; exit 2
    ;;
esac
