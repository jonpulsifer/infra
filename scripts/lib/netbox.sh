#!/usr/bin/env bash

: "${NETBOX_URL:=https://capsule.pirate-musical.ts.net}"
NETBOX_URL="${NETBOX_URL%/}"

nb_init() {
  if [[ -z "${NETBOX_TOKEN:-}" && -z "${NETBOX_TOKEN_FILE:-}" ]]; then
    if ! command -v op >/dev/null; then
      echo "set NETBOX_TOKEN or NETBOX_TOKEN_FILE, or install and sign in to op" >&2
      return 1
    fi
    NETBOX_TOKEN="$(op read "op://homelab/netbox-folly/api-token")"
    export NETBOX_TOKEN
  fi
}

nb_token() {
  if [[ -n "${NETBOX_TOKEN:-}" ]]; then
    printf '%s' "$NETBOX_TOKEN"
  else
    tr -d '\n' <"$NETBOX_TOKEN_FILE"
  fi
}

nb() {
  local method="$1" path="$2" body="${3:-}" token out
  token="$(nb_token)"
  local -a args=(--silent --show-error --fail-with-body --max-time 60 -X "$method"
    -H "Accept: application/json" -H "Content-Type: application/json")
  if [[ -n "${NETBOX_HOST:-}" ]]; then
    args+=(-H "Host: $NETBOX_HOST")
  fi
  if [[ -n "$body" ]]; then
    args+=(--data-binary @-)
  fi
  if ! out="$(curl "${args[@]}" -K <(printf 'header = "Authorization: Bearer %s"\n' "$token") \
    "$NETBOX_URL/api/${path#/}" <<<"$body")"; then
    echo "NetBox $method /api/${path#/} failed: $out" >&2
    return 1
  fi
  printf '%s\n' "$out"
}

nb_list() {
  local path="$1" sep="?" offset=0 page all='[]'
  [[ "$path" == *\?* ]] && sep="&"
  while :; do
    page="$(nb GET "$path${sep}limit=1000&offset=$offset")"
    all="$(jq -c --argjson page "$page" '. + $page.results' <<<"$all")"
    offset="$(jq 'length' <<<"$all")"
    [[ "$offset" -lt "$(jq '.count' <<<"$page")" ]] || break
  done
  printf '%s\n' "$all"
}
