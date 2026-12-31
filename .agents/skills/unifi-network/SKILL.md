---
name: unifi-network
requires: [bash, grant:vault]
resources: [unifi.sh, check-vault.sh, net-health.sh, site/index.html]
description: Inspect UniFi clients, VLANs and BGP or compare Folly's Starlink, WAN and Wi-Fi history.
---

# Inspect the network

From the repo root use the tasks below. In a scoped workspace run `unifi.sh` and `net-health.sh` from `.mate-skills/unifi-network/`. Use only the task identity and keep raw responses and client identifiers private.

- `mise run unifi -- summary`, then `devices` or `find <term>`. Check devices before calling a warning an outage. `unifi.sh` defaults to Folly (`https://fml.pulsifer.ca`); to inspect Old School set `UNIFI_HOST=https://nest.pulsifer.ca` and `OP_UNIFI_ITEM` to its Login item in Agent Sandbox vault `ib23znjeikv74p37f6mbfk7uya`. `bgp` and `ssh` run as root: only use authorized read commands. For consoles see `docs/runbooks/inspect-the-unifi-network.md`.
- `mise run net:health -- summary` compares Starlink drops and WAN loss. `client <term>` adds hourly Wi-Fi statistics. Compare retries and satisfaction at the reported time. `NET_DAY=yesterday` selects the prior Atlantic day; gateway availability is a rolling 24 hours.
- `mise run net:health -- site <client> <dir>` writes a local report. Do not publish without explicit approval of its contents and audience.
