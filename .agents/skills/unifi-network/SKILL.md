---
name: unifi-network
requires: [bash, grant:vault]
resources: [unifi.sh, check-vault.sh, net-health.sh, site/index.html]
description: Inspect UniFi clients, VLANs and BGP or compare Folly's Starlink, WAN and Wi-Fi history.
---

# Inspect the network

Keep raw responses and client identifiers private. Use only the task identity.

## Crew

With `MATE_HANDS_SOCKET`, use the Folly report in the owner's private Personal chat. Set `OP_UNIFI_ITEM` to the ID of the owner's designated read-only login in Agent Sandbox, never the infrastructure item. Ask for the item ID if missing, never the login or a share link. Run `mise run unifi -- summary`. `sysinfo`, `health`, `wlans` and `devices` select sections of the same report for this turn. Check device state before calling a warning an outage.

Crew checks the vault scope and reads the item. Do not try local credentials, a different vault, arbitrary requests or SSH if the report fails. See `docs/runbooks/inspect-the-unifi-network.md`.

## Local console

Outside Crew, from the repo root:

- `mise run unifi -- summary`, then `devices` or `find <term>`. Check devices before calling a warning an outage. `bgp` and `ssh` run as root: only use authorized read commands. For consoles and session cleanup see `docs/runbooks/inspect-the-unifi-network.md`.
- `mise run net:health -- summary` compares Starlink drops and WAN loss. `client <term>` adds hourly Wi-Fi statistics. Compare retries and satisfaction at the reported time. `NET_DAY=yesterday` selects the prior Atlantic day; gateway availability is a rolling 24 hours.
- `mise run net:health -- site <client> <dir>` writes a local report. Do not publish without explicit approval of its contents and audience.
