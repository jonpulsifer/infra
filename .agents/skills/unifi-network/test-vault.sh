#!/usr/bin/env bash
set +x
set -eu
cd "$(dirname "$0")"
unset OP_CONNECT_HOST OP_CONNECT_TOKEN OP_SERVICE_ACCOUNT_TOKEN OP_VAULT
op() { return 1; }
timeout() {
  [[ $* == '15 op vault get --format json -- '* && $* != *canary* ]] || return 1
  echo canary >&2
}
curl() {
  [[ $* != *canary* && $* == *'/v1/vaults/'* && $(cat) == 'Authorization: Bearer canary' ]] || return 1
  echo canary >&2
  echo "$STATUS"
  [[ $STATUS != offline ]]
}
export -f op timeout curl
expect() {
  local result code=0
  result=$(bash check-vault.sh 2>&1) || code=$?
  [[ $code == "$1" && $result == *"$2"* && $result != *canary* ]] || exit 1
}
expect 1 'No automation'
export OP_CONNECT_HOST=https://example.invalid
expect 1 Incomplete
export OP_CONNECT_TOKEN=canary
STATUS=offline expect 1 unreachable
STATUS=401 expect 1 authentication
STATUS=403 expect 1 inaccessible
STATUS=404 expect 1 inaccessible
STATUS=500 expect 1 unknown
STATUS=200 expect 0 accessible
export OP_SERVICE_ACCOUNT_TOKEN=canary
expect 1 Mixed
unset OP_CONNECT_HOST OP_CONNECT_TOKEN
expect 0 'Service account: vault metadata accessible'

export OP_VAULT='Test Vault'
expect 0 'Service account: vault metadata accessible'
bash test-unifi.sh
