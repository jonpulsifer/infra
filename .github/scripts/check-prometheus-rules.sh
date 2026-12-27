#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

for overlay in clusters/folly/monitoring clusters/offsite/monitoring; do
  site="$(basename "$(dirname "$overlay")")"
  mkdir -p "$WORK/$site"
  rendered="$WORK/$site.rendered"
  if [[ -n "${RENDERED_MONITORING_DIR:-}" && -f "$RENDERED_MONITORING_DIR/$site.rendered" ]]; then
    cp "$RENDERED_MONITORING_DIR/$site.rendered" "$rendered"
  else
    kubectl kustomize "$overlay" >"$rendered"
  fi
  while IFS= read -r name; do
    [ -n "$name" ] || continue
    yq eval-all "select(.kind == \"PrometheusRule\" and .metadata.name == \"$name\") | {\"groups\": .spec.groups}" \
      "$rendered" >"$WORK/$site/$name.yaml"
  done < <(yq eval-all '[select(.kind == "PrometheusRule") | .metadata.name] | .[]' "$rendered")
  rm -f "$rendered"
done

if [ -z "$(find "$WORK" -name '*.yaml' -print -quit)" ]; then
  printf 'No PrometheusRule rendered from either monitoring overlay.\n' >&2
  exit 1
fi

promtool check rules "$WORK"/*/*.yaml

for dir in "$WORK"/*/; do
  site="$(basename "$dir")"
  cp clusters/base/monitoring/*_test.yaml "$dir"
  for test_file in clusters/"$site"/monitoring/*_test.yaml; do
    if [ -e "$test_file" ]; then cp "$test_file" "$dir"; fi
  done
  (cd "$dir" && promtool test rules ./*_test.yaml)
done
