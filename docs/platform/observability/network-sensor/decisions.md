---
title: Network sensor decisions
description: The constraints behind the network sensor, each with the file it governs.
---

These are the constraints behind the [network sensor](../network-sensor.md), each with the file it governs.

## Placement and privileges

- The sensor namespace runs at the privileged Pod Security level, because the capture pods share the node's network namespace and open raw sockets. `clusters/folly/apps/sensor/namespace.yaml`
- The sensor pods run only on shale, whose USB NIC is cabled to the switch's mirror port. `clusters/folly/apps/sensor/suricata.yaml`
- Sensor containers add NET_ADMIN and NET_RAW for promiscuous mode and packet sockets. Suricata adds SYS_NICE for thread priorities and DAC_OVERRIDE to read the image's 0600 config owned by the suricata user. `clusters/folly/apps/sensor/suricata.yaml`
- The rules-update container needs more than 512Mi, because suricata-update holds the full ET Open set in memory while it merges. `clusters/folly/apps/sensor/suricata.yaml`

## Capture

- Zeek runs with `-C` to ignore checksums, because a mirror port carries frames whose checksums the sender offloaded. `clusters/folly/apps/sensor/scripts/zeek-run.sh`

## Alert tuning

- Suricata drops each ET Open signature whose match is normal on this network, such as STUN, Tailscale DERP, DoH, SSDP and Steam traffic. `clusters/folly/apps/sensor/scripts/suricata-disable.conf`
- The Funnel tripwire rules and scripts leave out the hosts that fetch tsidp's keys through Funnel, and tsidp's own host, so those hosts raise no alert. `clusters/folly/apps/sensor/suricata.yaml`
- The sensor scripts check `FUNNEL_FETCHERS` as an IPv4 list and exit on a bad value, because Suricata drops a rule whose address group does not parse and Zeek skips an address that does not parse. `clusters/folly/apps/sensor/scripts/suricata-run.sh`
