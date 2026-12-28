---
title: Inspect the UniFi network
description: Read the live state of a UniFi console with the read-only unifi.sh helper, and compare it with terraform/network/unifi/.
---

The [Crew](../apps/mate.md) Wi-Fi report checks Folly through the UniFi Network API. The local helper also reads Old School. Change the network through [OpenTofu](apply-an-opentofu-change.md).

## Check Folly from Crew

1. In Agent Sandbox, give the read-only Folly Login item the website `https://unifi.fml.pulsifer.ca/`. Copy its item ID, not a share link. The Connect identity must have access to this vault alone.
2. In the owner's private Personal chat with the vault grant, use the ID in place of `<id>`.

   ```bash
   OP_UNIFI_ITEM='<id>' mise run unifi -- summary
   ```

   Result: JSON with controller, health, WLANs, devices, radio statistics and a client count. `devices` selects access points and uplinks. The report excludes client identifiers. Each turn uses one snapshot and one item ID.
3. For a vault error, check `mate-onepassword` sync and the item ID and website. For an HTTPS error, check Old School's `folly_console` DNS record, Site Magic and the console certificate. Keep TLS verification on.

Crew reads the mounted Connect token on demand. It checks `/v1/vaults` before the item lookup, queries only Folly and requests logout. The worker receives no session or vault credential. Use a fresh worker after a helper upgrade.

## Before local use

- Run `mise install 1password-cli jq`. It installs `op`, the 1Password CLI, and `jq`.
- The owner can use a signed-in `op` CLI. Automation uses the [task credentials](../platform/secrets.md#task-credentials) for the target vault.
- For `bgp` and `ssh`, you need `sshpass`, or `nix-shell` to fetch it.
- Run the commands from the repository root.

`<udm>` is the first host address in `FUTURE_CIDR` in `clusters/folly/config/anchor-topology.json`.

## Read the Folly console

1. Use the default vault or set `OP_VAULT` to its name or ID.

2. If `unifi.fml.pulsifer.ca` does not resolve, set the console address.

   ```bash
   export UNIFI_HOST=https://<udm> UNIFI_SSH_HOST=<udm>
   ```

3. Read the summary.

   ```bash
   .agents/skills/unifi-network/unifi.sh summary
   ```

   Result: The sections `controller`, `health`, `networks (VLANs)`, `wlans` and `devices`, then the count of active clients.

4. If `health` shows `lan` as `error` or `wlan` as `warning`, list the devices that are not connected.

   ```bash
   .agents/skills/unifi-network/unifi.sh raw /s/default/stat/device | jq -r '.data[] | select(.state != 1) | [.state, .model, .name] | @tsv'
   ```

   Result: The state, model and name of each device that is not connected. State `0` is disconnected.

5. Find a client by name, IP address, MAC address or SSID.

   ```bash
   .agents/skills/unifi-network/unifi.sh find <term>
   ```

   Result: The active clients and the configured clients that match.

6. For the other commands, read the help.

   ```bash
   .agents/skills/unifi-network/unifi.sh help
   ```

   Result: `unifi.sh — read-only UniFi homelab discovery`, then one line for each command.

## Read BGP on the folly gateway

`routes` shows only static routes. The gateway runs BGP in FRR, the routing daemon of the gateway. The helper reads it with `vtysh` over SSH.

> [!CAUTION]
> `bgp` and `ssh` run as `root` on the gateway. Run only commands that read state.

1. Read the BGP summary.

   ```bash
   .agents/skills/unifi-network/unifi.sh bgp
   ```

   Result: `IPv4 Unicast Summary:`, then one line for each peer. The peers are the Folly Kubernetes nodes and the Old School gateway.

2. Read the routes that BGP learned.

   ```bash
   .agents/skills/unifi-network/unifi.sh ssh "vtysh -c 'show ip route bgp'"
   ```

   Result: The route table. Each route that BGP learned starts with `B`.

## Read the Old School console

The helper keeps one login session in `${TMPDIR:-/tmp}` for all consoles.

1. Delete the login session.

   ```bash
   rm -f "${TMPDIR:-/tmp}/.unifi-cookies-$(id -u)" "${TMPDIR:-/tmp}/.unifi-csrf-$(id -u)"
   ```

2. Set the 1Password item and the address of the Old School console. `<item>` is the `uuid` of `ephemeral.onepassword_item.unifi` in `terraform/network/unifi/offsite/versions.tf`.

   ```bash
   export OP_UNIFI_ITEM=<item>
   export UNIFI_HOST=$(op item get "$OP_UNIFI_ITEM" --vault homelab --format json | jq -r '.urls[0].href')
   ```

3. Read the summary.

   ```bash
   .agents/skills/unifi-network/unifi.sh summary
   ```

   Result: In the `controller` section, `Device` is `UCGMAX`.

4. When you are done, do step 1 again. Then unset `OP_UNIFI_ITEM` and `UNIFI_HOST`.

## Compare with git

1. Find the declared state in `terraform/network/unifi/folly/` or `terraform/network/unifi/offsite/`.
2. If the live state differs from the declared state, change `terraform/network/unifi/`. Do not change the console by hand.
3. Apply the change, as [Apply an OpenTofu change](apply-an-opentofu-change.md) describes.

## If something goes wrong

| Symptom | Cause | Action |
| --- | --- | --- |
| `summary` prints `## controller` and stops. | The console name does not resolve. | Do step 2 of [Read the folly console](#read-the-folly-console). |
| `bgp` or `ssh` prints nothing. | The SSH host name does not resolve. | Set `UNIFI_SSH_HOST=<udm>`. |
| The helper prints `error: could not read UniFi username from op`. | The identity, vault, item or field may be unavailable. | Read the diagnostic and ask the owner to check the vault, item and field. |
| The helper prints `error: login failed (no CSRF token returned)`. | The console refused the login. | Make sure that `UNIFI_HOST` and `OP_UNIFI_ITEM` name the same console. |
| `sysinfo` or `summary` shows `Controller : null`. | The login session belongs to another console. | Do step 1 of [Read the Old School console](#read-the-old-school-console). |
| `integ` prints `error: UNIFI_API_KEY not set`. | `integ` reads the Integration API, which needs an API key. | Set `UNIFI_API_KEY`. |

## Related

- [Network](../platform/network.md): the sites, gateways and networks.
- [Routing and firewall](../platform/network/routing-and-firewall.md): the BGP sessions.
- [Apply an OpenTofu change](apply-an-opentofu-change.md): change the network through Atlantis.
