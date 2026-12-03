#!/bin/bash
set -eu
interface=$(/scripts/sensor-interface.sh)
echo 1 >"/proc/sys/net/ipv6/conf/$interface/disable_ipv6"
echo 0 >"/proc/sys/net/ipv6/conf/$interface/accept_ra"
ip -4 addr flush dev "$interface"
ip link set dev "$interface" arp off up promisc on
echo "sensor: $interface is up, promiscuous, with no address" >&2
