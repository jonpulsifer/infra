#!/usr/bin/env bash
set +x
set -eu
cd "$(dirname "$0")"
unset OP_CONNECT_HOST OP_CONNECT_TOKEN UNIFI_HOST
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
  [[ " $* " == *" ${UNIFI_HOST:-https://fml.pulsifer.ca}/"* ]] || return 1
  [[ ! " $* " =~ [[:space:]]-([a-zA-Z]*k|-insecure) ]] || return 1
  [[ $* != *canary* && $(cat) == *canary* ]] || return 1
  if [[ $* == *api/auth/login* ]]; then
    local prev="" jar=""
    for arg in "$@"; do
      if [[ $prev == -c ]]; then
        jar="$arg"; break
      fi
      prev="$arg"
    done
    touch "${jar:-$TMPDIR/.unifi-cookies-$(id -u)}"
    printf 'x-csrf-token: canary\r\n'
  elif [[ $* == *stat/sta* ]]; then
    echo '{"data":[{"hostname":"fixture","mac":"private-mac","ip":"private-ip"}]}'
  elif [[ $* == *stat/report/5minutes.user* ]]; then
    echo '{"data":[{"time":1704110400000,"tx_retries":1,"wifi_tx_attempts":4}]}'
  else
    echo '{"data":[]}'
  fi
}
grpcurl() {
  echo '{"dishGetHistory":{"eventLog":{"events":[{"startTimestampNs":"1704110400000000000","durationNs":"5000000000","reason":"EVENT_REASON_PACKET_LOSS","severity":"EVENT_SEVERITY_CAUTION"}]}}}'
}
column() { cat; }
export -f op timeout curl grpcurl column
request() {
  bash unifi.sh raw /test >/dev/null
}
request
request
[[ $(cat "$work/calls") == $'item\nitem' ]]
rm "$work"/.unifi-cookies-*
unset OP_SERVICE_ACCOUNT_TOKEN
UNIFI_HOST=https://nest.pulsifer.ca request
[[ $(cat "$work/calls") == $'item\nitem\nitem\nitem' ]]
rm "$work"/.unifi-cookies-*
if result=$(OP_SERVICE_ACCOUNT_TOKEN=canary DENY=1 request 2>&1); then exit 1; fi
[[ $result == *'cannot verify vault metadata'* && $result != *canary* ]]
OP_SERVICE_ACCOUNT_TOKEN=canary NET_DAY=2024-01-01 LAB_TZ=UTC bash net-health.sh site fixture "$work/site" >/dev/null
[[ -s $work/site/index.html ]]
report=$(cat "$work/site/data.js")
[[ $report != *canary* && $report != *private-* && $report != *fixture* ]]
report=${report#window.NETDATA = }
jq -e '.wifi[0].retry == 25 and .wifi[0].sig == null and .wifi[0].sat == null and
  .dishEvents[0].dur == 5 and .dishEvents[0].t == "12:00" and .health == {}' <<<"${report%;}" >/dev/null
