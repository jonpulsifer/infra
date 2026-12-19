---
title: Talos boot
description: How spore serves signed boot files to folly nodes on the Kubernetes network.
---

[spore](../../hosts/spore.md) serves signed boot files and [fleetd](../../apps/fleetd.md) enrollment at `SPORE_BOOTSTRAP_IP`. Folly nodes reach this address through the gateway.

## Parts

| Service | Job |
| --- | --- |
| dnsmasq | Serves signed iPXE over TFTP without DHCP |
| nginx | Serves boot images under `/talos/folly/` over HTTP |
| fleetd | Authorizes attempts and serves `/attest/`, `/talos/config` and `/seed` at `https://enroll.lolwtf.ca` |
| rsyslog | Receives [HookOS logs](tinkerbell.md#logs-and-pxe-state) on UDP 514 |

## Boot path

The gateway relays DHCP to [Kea](kea.md). Firmware fetches iPXE from spore. The default menu entry loads [fleet-boot](fleet-boot.md#boot), which attests before acting.

## Netboot images

iPXE loads signed unified kernel images (UKIs) or the enrollment ISO.

### Menu

`menu_default` in `clusters/folly/talos/netboot.json` selects the entry after 10 seconds.

| Entry | Action |
| --- | --- |
| `fleetboot` (default) | Run NixOS [fleet-boot](fleet-boot.md) |
| `alpine` | Run [Alpine fleet-boot](fleet-boot.md#alpine-image) |
| `hookos` | Boot HookOS without a Tinkerbell executor |
| `enroll` | Boot the ISO with `sanboot` |
| `exit` | Return to firmware, as on load failure |

### Secure Boot enrollment

On HP firmware, disable Secure Boot before clearing keys. In Setup Mode, select “Enroll Secure Boot Keys: auto” on the ISO. Only virtual machines enroll automatically. Enable Secure Boot after enrollment or HP restores factory keys.

On the 800 G2, BIOS 2.37 refuses enrollment. Version 2.63 accepts it.

### iPXE constraints

`sanboot` needs an absolute URL. Run `imgfree` before chaining a UKI or systemd-stub cannot register its initrd. Without Secure Boot, iPXE arguments override the signed command line.

### HookOS image

The signed command line pins the agent by digest and omits the worker ID. The agent identifies the default-route interface by MAC and attempts attestation.

## The mirror

Hourly, `talos-boot-mirror` selects the newest `talos-folly/<talos_version>-<run id>` release. Missing ISO, iPXE or HookOS files and verification failures leave `current` and `prev` unchanged.

Require one [signature](../pki.md#talos-secure-boot-keys) per EFI image. `sbverify` alone accepts one valid signature among several.

## Alerts

| Alert | Check on spore |
| --- | --- |
| `BootFilesNotServed` | dnsmasq and HTTP access to HookOS |
| `EnrollmentNameNotServed` | `/healthz` with public TLS trust |
| `BootMirrorStale` | No mirror success for six hours |

## Rules

- Tag the bootstrap VLAN only on spore. Keep its source routing table for strict reverse-path checks.
- Direct VLAN traffic bypasses UniFi. Restrict `networking.firewall.interfaces.bootstrap` to boot services. Use built-in `ACCEPT` and `DROP` targets so firewall reloads can replace NixOS chains.
- Keep `tftp-single-port` on UDP 69. Gateway reply rules reject other source ports.

## Where it lives

- `nix/services/talos-boot.nix`: networking, files and mirror
- `nix/images/ipxe-folly.nix`: menu
- `clusters/folly/monitoring/fleetd-rules.yaml`: alerts

## Related

- [Tinkerbell](tinkerbell.md)
- [fleet-boot](fleet-boot.md)
- [fleetd](../../apps/fleetd.md)
- [Netboot](netboot.md)
- [Lab DNS and time](../network/ingress-and-dns.md#lab-dns-and-time)
- [Provision a node](../../runbooks/provision-a-node.md)
- [Topology](../../reference/topology.md)
