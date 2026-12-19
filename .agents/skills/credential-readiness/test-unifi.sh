#!/usr/bin/env bash
set +x
set -eu
cd "$(dirname "$0")"
unset OP_CONNECT_HOST OP_CONNECT_TOKEN
export OP_VAULT="Test Vault" OP_SERVICE_ACCOUNT_TOKEN=canary
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
export TMPDIR="$work"
op() {
  echo item >>"$TMPDIR/calls"
  [[ $1 == item && $5 == "$OP_VAULT" && -z ${DENY:-} ]] || return 1
  echo canary
}
timeout() {
  echo metadata >>"$TMPDIR/calls"
  return 1
}
curl() {
  [[ $* != *canary* && $(cat) == *canary* ]] || return 1
  if [[ $* == *api/auth/login* ]]; then
    touch "$TMPDIR/.unifi-cookies-$(id -u)"
    printf 'x-csrf-token: canary\r\n'
  else
    echo '{}'
  fi
}
export -f op timeout curl
request() {
  bash ../unifi-network/unifi.sh raw /test >/dev/null
}
request
request
[[ $(cat "$work/calls") == $'item\nitem' ]]
rm "$work"/.unifi-cookies-*
unset OP_SERVICE_ACCOUNT_TOKEN
request
[[ $(cat "$work/calls") == $'item\nitem\nitem\nitem' ]]
rm "$work"/.unifi-cookies-*
if result=$(OP_SERVICE_ACCOUNT_TOKEN=canary DENY=1 request 2>&1); then exit 1; fi
[[ $result == *'cannot verify vault metadata'* && $result != *canary* ]]
