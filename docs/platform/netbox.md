---
title: NetBox
description: NetBox on capsule records the lab's inventory and node lifecycle for the owner and fleetd.
---

NetBox is the lab's asset and lifecycle record: each machine, its place, its cabling and its status. It runs on [capsule](../hosts/capsule.md) from the NixOS `services.netbox` module, outside both clusters. The owner edits it in the UI.

## Parts

Every part runs on capsule.

| Part | Job |
| --- | --- |
| `netbox` | The UI and REST API, on gunicorn at `[::1]:8001` |
| `netbox-rq` | Background jobs |
| PostgreSQL 17 | The `netbox` database, on its Unix socket |
| Redis `netbox` | Cache and job queue, on its Unix socket |
| nginx | Serves `/static/` and proxies gunicorn on port 8080 on loopback and the Anchor network |
| `netbox-serve` | Tailscale serve: TLS on capsule's tailnet address, proxied to nginx |
| `netbox-backup` | Nightly database dump and media archive to Garage, 03:15 Halifax |

## Use it

Open `https://capsule.<tailnet>`, which the [tailnet grants](network/remote-access.md#grants) open to the owner. Sign in as `admin` with the password in the 1Password item `netbox-folly`. Scripts use the write-enabled `admin` token `netbox/api-token` in `nix/secrets/capsule.sops.yaml`, also `api-token` in that item.

fleetd on spore and Atlantis on Old School use HTTP on port 8080 at capsule's Anchor address. Capsule admits the other anchors and Old School's node, VIP and pod ranges.

To add a node, add its entry to `clusters/folly/inventory/nodes.yaml` in a pull request; Atlantis applies it as a `planned` device. [Provision a node](../runbooks/provision-a-node.md) has the steps.

## Data

`terraform/netbox/folly` applies the inventory to NetBox.

| Source | Declares |
| --- | --- |
| `clusters/folly/inventory/nodes.yaml` | Each node's device, address, cable and custom fields |
| `lab-inventory.json` in the root | Other physical hosts and network equipment at folly and oldschool; confirmed rack associations and stack order |
| `sites.tf` | The racks |
| `networks.tf` | VLANs and missing prefixes, read from UniFi catalogs and topology files |
| `rack-components.json` | Rack elevations, including shelves, panels and power units |

`devices.tf` creates a node once, then patches only the fields git declares. A full update can overwrite fleetd's verdicts.

Every device update triggers `fleet-controller-device-update`, including fleetd's own writes. The signed webhook asks fleetd to reconcile. Without the secret the owner sets in NetBox, fleetd relies on polling.

The anchors, folly site and node switch retain their seed records. Devices carry the tag `managed-by: git-seed`. Unverified cabling stays unset.

oldschool is the remote site whose cluster is `offsite`. [Hardware inventory](../reference/inventory.md) explains the nodes file and drift check.

## Users and tokens

The owner mints v2 tokens for the two API-only users in the UI. OpenTofu manages the users but no tokens.

| User | Token lives in | Permissions |
| --- | --- | --- |
| `terraform` | The 1Password item `netbox-folly-terraform`, which Atlantis reads | View, add, change and delete on the types `terraform/netbox/folly` manages, including `users.user` and `users.objectpermission`; management of sites, racks, roles, platforms, manufacturers, interfaces, MAC addresses, VLANs and prefixes for the lab inventory |
| `fleetd` | `fleetd/netbox-token` in spore's SOPS file | View, change and add on only what `apps/fleetd` calls: view `dcim.device`, `dcim.interface`, `dcim.macaddress`, `extras.journalentry` and `core.objectchange`; change `dcim.device` and `dcim.interface`; add `dcim.interface`, `dcim.macaddress` and `extras.journalentry`. No delete, no superuser, no staff |

The `terraform` user can grant itself any permission. Its separate identity matters for the changelog. fleetd accepts an approved EK binding only if `homelab.fleetd.bindingAuthor` (`terraform`) made the latest change to it.

With an `admin` token, Terraform writes as `admin` and planned machines wait. See [Switch a NetBox token to its own user](../runbooks/switch-a-netbox-token.md).

## Backups

`netbox-backup` streams `pg_dump --format=custom` and a tarball of `/var/lib/netbox/media` to `netbox/<UTC time>/` in folly's [Garage cluster](backups.md#garage-cluster), and deletes objects older than 30 days. On success it writes `lab_backup_last_success_timestamp_seconds{source="netbox"}`. The `netbox` bucket has no off-site copy.

To restore, stop `netbox.service`, run `pg_restore --clean --if-exists -d netbox` as `netbox`, and unpack the tarball into `/var/lib/netbox`.

## Rules

- Back up NetBox before changing `services.netbox.package`. The first start runs migrations, and NetBox has no downgrade.
- Keep PostgreSQL's pinned major version. A new major version needs a dump and restore.
- Keep the bootstrap VLAN out of NetBox. The owner uses Tailscale serve.
- Keep `netbox/secret-key` and `netbox/api-token-pepper`. A new pepper invalidates every API token, and a new secret key ends every session.
- Keep `ALLOWED_HOSTS` limited to capsule's tailnet name and Anchor address.
- Keep `CHANGELOG_RETENTION` at 0. Removing the binding change from the changelog invalidates its approval.

## Operate

| Alert | Meaning |
| --- | --- |
| `CapsuleNetboxDown` | NetBox, its worker, PostgreSQL, Redis or the Tailscale serve unit is not active |
| `HostBackupStale` with `source="netbox"` | No backup has succeeded for a day and two hours |

## Where it lives

- `nix/services/netbox.nix`: NetBox, nginx, Tailscale serve, the superuser bootstrap and the backup
- `terraform/netbox/folly`: the nodes, the custom fields and the webhook
- `nix/secrets/capsule.sops.yaml`: `netbox/` and `garage/keys/netbox/`
- `nix/services/garage.nix`: the `netbox` bucket and key, which spore's SOPS file holds for the bootstrap
- `clusters/folly/monitoring/capsule.yaml`: the alerts

## Related

- [Backups](backups.md)
- [Secrets](secrets.md)
- [Hardware inventory](../reference/inventory.md)
- [Switch a NetBox token to its own user](../runbooks/switch-a-netbox-token.md)
