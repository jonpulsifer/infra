#!/bin/bash
set -eu
ipv4='[0-9]{1,3}(\.[0-9]{1,3}){3}'
if ! [[ ${FUNNEL_FETCHERS:-} =~ ^$ipv4(,$ipv4)*$ ]]; then
  echo "sensor: FUNNEL_FETCHERS is '${FUNNEL_FETCHERS:-}', not a comma-separated list of IPv4 addresses" >&2
  exit 1
fi
interface=$(/scripts/sensor-interface.sh)
ip link set dev "$interface" up promisc on
suricata-update --no-test --no-reload --disable-conf /scripts/suricata-disable.conf \
  || echo "sensor: suricata-update failed, starting with the rules on disk" >&2
echo "sensor: suricata captures on $interface" >&2
exec suricata -c /etc/suricata/suricata.yaml --af-packet="$interface" \
  --set outputs.0.fast.enabled=no \
  --set outputs.1.eve-log.filename=/dev/stdout \
  --set outputs.1.eve-log.community-id=yes \
  --set stats.interval=60 \
  --set unix-command.enabled=yes \
  --set "vars.address-groups.FUNNEL_FETCHERS=[${FUNNEL_FETCHERS}]" \
  -s /scripts/funnel-tripwires.rules
