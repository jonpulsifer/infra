#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"

mapfile -t OVERLAYS < <(
  grep -rl 'kustomize.toolkit.fluxcd.io' clusters/ --include='*.yaml' \
    | xargs -r yq eval-all 'select(.kind == "Kustomization") | .spec.path' \
    | sed 's|^\./||' \
    | grep -v '^null$' \
    | sort -u \
    | while read -r path; do [[ -d $path ]] && printf '%s\n' "$path"; done
)

if ((${#OVERLAYS[@]} == 0)); then
  printf 'derived no overlays; the Kustomization declarations or yq broke.\n' >&2
  exit 1
fi

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

covered="$WORK/covered"
: >"$covered"

failures=0

field() {
  yq eval-all "select(documentIndex == $2) | $3" "$1"
}

template_releases() {
  local rendered="$1" overlay="$2"
  local idx ns name chart source release target values
  local list="$WORK/releases-${overlay//\//_}.tsv"

  yq eval-all '
    select(.kind == "HelmRelease")
    | [[ documentIndex,
         (.metadata.namespace // "default"),
         .metadata.name,
         (.spec.chart.spec.chart // "-"),
         (.spec.chart.spec.sourceRef.kind // .spec.chartRef.kind // "unknown source") ]]
    | @tsv
  ' "$rendered" >"$list"

  while IFS=$'\t' read -r idx ns name chart source; do
    [ -n "${idx:-}" ] || continue

    if [ "$chart" = "-" ]; then
      printf '  skipped %s/%s — chartRef (%s), chart not in this repo\n' \
        "$ns" "$name" "$source"
      continue
    fi

    if [ ! -f "$chart/Chart.yaml" ]; then
      printf '  skipped %s/%s — chart %q from %s, not in this repo\n' \
        "$ns" "$name" "$chart" "$source"
      continue
    fi

    release="$(field "$rendered" "$idx" '.spec.releaseName // .metadata.name')"
    target="$(field "$rendered" "$idx" '.spec.targetNamespace // .metadata.namespace // "default"')"
    values="$WORK/values-$ns-$name.yaml"
    field "$rendered" "$idx" '.spec.values // {}' >"$values"

    printf '%s/%s\n' "$ns" "$name" >>"$covered"

    if helm template "$release" "$chart" \
      --namespace "$target" \
      --values "$values" \
      </dev/null >/dev/null 2>"$WORK/helm.err"; then
      printf '  templated %s/%s with %s (values from %s)\n' \
        "$ns" "$name" "$chart" "$overlay"
    else
      printf '  FAILED %s/%s with %s (values from %s)\n' \
        "$ns" "$name" "$chart" "$overlay"
      sed 's/^/    /' "$WORK/helm.err"
      failures=$((failures + 1))
    fi
  done <"$list"
}

cookie_checks=0
cookie_scope_contract() {
  local rendered="$1" overlay="$2"
  local ns name url domain host rest

  while IFS=$'\t' read -r ns name url domain; do
    [ -n "${ns:-}" ] || continue
    cookie_checks=$((cookie_checks + 1))

    host="${url#*://}"
    host="${host%%/*}"
    rest="${host%"$domain"}"

    if [ -z "$domain" ] || [ "$rest" = "$host" ] || [ -z "$rest" ]; then
      printf '  FAILED %s/%s (%s): cookie-domain "%s" does not cover the redirect-url host "%s"\n' \
        "$ns" "$name" "$overlay" "$domain" "$host"
      failures=$((failures + 1))
    else
      printf '  cookie scope %s/%s: "%s" covers "%s"\n' "$ns" "$name" "$domain" "$host"
    fi
  done < <(yq eval-all '
    select(.kind == "HelmRelease")
    | select(.spec.values.extraArgs | type == "!!map")
    | select(.spec.values.extraArgs."redirect-url" // "" | length > 0)
    | [[ (.metadata.namespace // "default"),
         .metadata.name,
         .spec.values.extraArgs."redirect-url",
         (.spec.values.extraArgs."cookie-domain" // "") ]]
    | @tsv
  ' "$rendered")
}

authz_checks=0
authz_redirect_contract() {
  local rendered="$1" overlay="$2"
  local conf="$WORK/authz-${overlay//\//_}.conf" target

  yq eval-all '
    select(.kind == "HelmRelease")
    | .spec.values.extraObjects[]?
    | select(.kind == "ConfigMap")
    | .data."nginx.conf"
  ' "$rendered" >"$conf" 2>/dev/null || true

  grep -q '[^[:space:]]' "$conf" || return 0
  authz_checks=$((authz_checks + 1))

  target="$(sed -n \
    's/^[[:space:]]*proxy_set_header[[:space:]]\{1,\}X-Auth-Request-Redirect[[:space:]]\{1,\}\(.*\);[[:space:]]*$/\1/p' \
    "$conf")"

  # shellcheck disable=SC2016  # `$http_host` is nginx's variable, not the shell's
  case "$target" in
    'https://$http_host'*)
      printf '  authz redirect %s: "%s"\n' "$overlay" "$target"
      ;;
    *)
      printf '  FAILED %s: the ext_authz shim sets X-Auth-Request-Redirect to "%s",\n' \
        "$overlay" "$target"
      printf '    not an absolute origin composed from the request host\n'
      failures=$((failures + 1))
      ;;
  esac
}

render_overlay() {
  local overlay="$1" out="$2" copy
  if [[ -f $overlay/kustomization.yaml || -f $overlay/kustomization.yml ]]; then
    kubectl kustomize "$overlay" >"$out"
    return
  fi
  copy="$WORK/gen-${overlay//\//_}"
  mkdir -p "$copy"
  cp -R "$overlay"/. "$copy"/
  {
    printf 'apiVersion: kustomize.config.k8s.io/v1beta1\nkind: Kustomization\nresources:\n'
    (cd "$copy" && find . -type f \( -name '*.yaml' -o -name '*.yml' \) \
      ! -name kustomization.yaml ! -name kustomization.yml \
      | sed 's|^\./||' | sort | sed 's|^|  - |')
  } >"$copy/kustomization.yaml"
  kubectl kustomize "$copy" >"$out"
}

for overlay in "${OVERLAYS[@]}"; do
  rendered="$WORK/${overlay//\//_}.yaml"
  render_overlay "$overlay" "$rendered"
  if [[ -n "${EXPORT_MONITORING_DIR:-}" && "$overlay" == clusters/*/monitoring ]]; then
    mkdir -p "$EXPORT_MONITORING_DIR"
    cp "$rendered" "$EXPORT_MONITORING_DIR/$(basename "$(dirname "$overlay")").rendered"
  fi
  printf 'rendered %s\n' "$overlay"
  template_releases "$rendered" "$overlay"
  cookie_scope_contract "$rendered" "$overlay"
  authz_redirect_contract "$rendered" "$overlay"
done

if [ "$authz_checks" -eq 0 ]; then
  printf '\nNo rendered HelmRelease carries an extraObjects ConfigMap with an\n'
  printf 'nginx.conf, so the ext_authz redirect contract checked nothing. Either\n'
  printf 'the shim moved or an overlay is missing from OVERLAYS in %s.\n' "${BASH_SOURCE[0]}"
  failures=$((failures + 1))
fi

if [ "$cookie_checks" -eq 0 ]; then
  printf '\nNo rendered HelmRelease declares extraArgs.redirect-url, so the cookie\n'
  printf 'scope contract checked nothing. Either the key moved or an overlay is\n'
  printf 'missing from OVERLAYS in %s.\n' "${BASH_SOURCE[0]}"
  failures=$((failures + 1))
fi

declared="$WORK/declared"
: >"$declared"
while IFS= read -r file; do
  yq eval-all '
    select(.kind == "HelmRelease")
    | select(.spec.chart.spec.chart // "" | test("^packages/charts/"))
    | (.metadata.namespace // "default") + "/" + .metadata.name
  ' "$file" 2>/dev/null >>"$declared" || true
done < <(grep -rl --include='*.yaml' 'packages/charts/' clusters/ || true)

uncovered="$(comm -23 <(sort -u "$declared") <(sort -u "$covered") || true)"
if [ -n "$uncovered" ]; then
  printf '\nHelmReleases naming an in-repo chart that no rendered overlay reached:\n'
  printf '%s\n' "$uncovered" | sed 's/^/  /'
  printf 'Add the overlay that carries them to OVERLAYS in %s.\n' "${BASH_SOURCE[0]}"
  failures=$((failures + 1))
fi

if [ "$failures" -gt 0 ]; then
  printf '\n%d chart render check(s) failed\n' "$failures" >&2
  exit 1
fi
