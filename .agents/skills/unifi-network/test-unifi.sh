#!/usr/bin/env bash
set +x
set -eu
cd "$(dirname "$0")"
unset OP_CONNECT_HOST OP_CONNECT_TOKEN MATE_HANDS_SOCKET UNIFI_HOST UNIFI_SITE UNIFI_SSH_HOST OP_UNIFI_ITEM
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
request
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

export MATE_HANDS_SOCKET="$work/broker"
if message=$(bash net-health.sh help 2>&1); then exit 1; fi
[[ $message == *'mise run unifi -- summary'* ]]
mate-hands() {
  [[ $* == 'cred unifi' && $OP_UNIFI_ITEM == aaaaaaaaaaaaaaaaaaaaaaaaaa ]] || return 1
  echo broker >>"$TMPDIR/calls"
  [[ -z ${DENY:-} ]] || return 1
  echo '{"controller":{"model":"UDMPRO"},"devices":[{"state":1}]}'
}
export -f mate-hands
: >"$work/calls"
if bash unifi.sh summary >/dev/null 2>&1; then exit 1; fi
export OP_UNIFI_ITEM=aaaaaaaaaaaaaaaaaaaaaaaaaa
for verb in raw ssh bgp integ; do
  if bash unifi.sh "$verb" /test >/dev/null 2>&1; then exit 1; fi
done
if UNIFI_HOST=https://other.invalid bash unifi.sh summary >/dev/null 2>&1; then exit 1; fi
if UNIFI_SITE=other bash unifi.sh summary >/dev/null 2>&1; then exit 1; fi
if DENY=1 bash unifi.sh summary >/dev/null 2>&1; then exit 1; fi
bash unifi.sh summary | jq -e '.controller.model == "UDMPRO"' >/dev/null
bash unifi.sh devices | jq -e '.[0].state == 1' >/dev/null
[[ $(cat "$work/calls") == $'broker\nbroker\nbroker' ]]
