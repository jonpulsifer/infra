#!/usr/bin/env bash
set -euo pipefail

status=0
for site in folly offsite; do
  for resource in kustomizations.kustomize.toolkit.fluxcd.io helmreleases.helm.toolkit.fluxcd.io deployments.apps; do
    if result=$(kubectl --context "$site" --request-timeout=30s get "$resource" -A -o json 2>/dev/null | jq -ce --arg site "$site" --arg resource "$resource" '
      def check:
        select(.metadata.deletionTimestamp == null) |
        if $resource == "deployments.apps" then
          select(.spec.paused != true and (.spec.replicas // 1) > 0) |
          select(.status.observedGeneration == .metadata.generation) |
          .status.conditions[]? | select(.type == "Progressing" and .reason == "ProgressDeadlineExceeded")
        else
          select(.spec.suspend != true) | .metadata.generation as $gen |
          .status.conditions[]? | select(.type == "Ready" and .observedGeneration == $gen)
        end |
        select(.status == "False" and (now - (.lastTransitionTime | fromdateiso8601)) >= 900);
      if (.items | type) != "array" then error("invalid list") else
        {site:$site,resource:$resource,count:(.items|length),findings:[.items[] |
          .metadata as $m | check |
          {key:([$site,$resource,$m.namespace,$m.name,.type]|join("/")),reason,since:.lastTransitionTime}]}
      end'); then
      printf '%s\n' "$result"
    else
      printf '{"site":"%s","resource":"%s","error":"collection failed"}\n' "$site" "$resource"
      status=1
    fi
  done
done
exit "$status"
