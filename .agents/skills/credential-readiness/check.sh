#!/usr/bin/env bash
set +x
set -eu

fail() {
  echo "$1" >&2
  exit 1
}

vault=${OP_VAULT:-ib23znjeikv74p37f6mbfk7uya}
command -v op >/dev/null || fail 'Missing op CLI.'
if [[ -n ${OP_CONNECT_HOST:-} || -n ${OP_CONNECT_TOKEN:-} ]]; then
  [[ -n ${OP_CONNECT_HOST:-} && -n ${OP_CONNECT_TOKEN:-} ]] || fail 'Incomplete Connect configuration.'
  [[ -z ${OP_SERVICE_ACCOUNT_TOKEN:-} ]] || fail 'Mixed identities: ask the owner to provision one mode.'
  [[ $OP_CONNECT_HOST =~ ^https?://[a-zA-Z0-9._:-]+/?$ && $OP_CONNECT_TOKEN != *[[:space:]]* ]] || fail 'Invalid Connect configuration.'
  [[ $vault =~ ^[a-z2-7]{26}$ ]] || fail 'Connect metadata check needs a vault ID; item lookup accepts names.'
  command -v curl >/dev/null || fail 'Missing curl.'
  status=$(printf 'Authorization: Bearer %s\n' "$OP_CONNECT_TOKEN" \
    | curl -q -s --max-time 10 -H @- -o /dev/null -w '%{http_code}' "${OP_CONNECT_HOST%/}/v1/vaults/$vault" 2>/dev/null) || fail 'Connect unreachable or transport failure.'
  case $status in
    200) echo 'Connect: vault metadata accessible.' ;;
    401) fail 'Connect reachable: authentication rejected.' ;;
    403 | 404) fail 'Connect reachable: vault inaccessible or absent. Owner: verify vault ID and scope.' ;;
    *) fail 'Unexpected Connect response; vault access unknown.' ;;
  esac
elif [[ -n ${OP_SERVICE_ACCOUNT_TOKEN:-} ]]; then
  timeout 15 op vault get --format json -- "$vault" </dev/null >/dev/null 2>&1 || fail 'Service account: cannot verify vault metadata. Check connectivity, identity and scope.'
  echo 'Service account: vault metadata accessible.'
else
  fail 'No automation identity. Ask the owner to check provisioning.'
fi
