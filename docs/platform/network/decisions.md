---
title: Network decisions
description: The constraints behind the UniFi network code, the lab time server and the helper scripts, each with the file it governs.
---

These are the constraints behind the UniFi network configuration, the lab time server and the UniFi helper script, each with the file it governs.

## Reaching the console and the gateway

- The UDM gateway accepts SSH only with keyboard-interactive password auth, so the helper logs in through `sshpass` with that method enabled. `.agents/skills/unifi-network/unifi.sh`
- The Starlink dish event log stamps events in epoch nanoseconds, and its outages array uses another timebase, so the report reads outage times from the event log. `.agents/skills/net-health/net-health.sh`

## Time and DNS

- With NTS enabled, chrony selects only sources that answer NTS-KE on tcp/4460, so an NTP server without NTS is silently unselectable. `nix/services/ntp-server.nix`
- DHCP clients receive the anchors' DNS VIPs, never the address of a single Pi. `terraform/network/unifi/folly/lolwtf.ca.tf`

## Switch ports

- Switch ports leave the MAC auth profile before 802.1X turns off switch-wide, because that setting depends on the switch. `terraform/network/unifi/folly/bootstrap.tf`
- The controller stores a port with every tagged VLAN blocked as native/block_all, a node port as forward native, and a mirror port as forward native with mirror mode stopping forwarding. `terraform/network/unifi/folly/bootstrap.tf`
- Switch ports name a Terraform port profile, so a machine moves with one port number and the console shows each port's role. The mirror port does not, because a profile holds no mirror source. `terraform/network/unifi/folly/bootstrap.tf`
- Mirror port blocks declare only a few attributes, because the provider leaves the rest unknown after apply. `terraform/network/unifi/folly/bootstrap.tf`

## Client reservations

- UniFi client reservations sit inside the DHCP pool, and the controller excludes reserved addresses from it. `terraform/network/unifi/folly/voip.tf`
- A reservation on the Management network omits `network_id`, because the controller rejects an override there. `terraform/network/unifi/folly/voip.tf`

## Wireless

- A change to `clients.yaml` alone does not autoplan, so request a plan with `atlantis plan` on the folly UniFi directory before merging. `terraform/network/unifi/folly/aps.tf`
- A minimum RSSI floor drops idle IoT clients such as the Tempest hub. The provider omits a false boolean, so turn a floor off by setting -90. `terraform/network/unifi/folly/aps.tf`
- Offsite WLANs set `bandsteering_mode` to off, because Network 10 ignores the field and a known value prevents computed drift. `terraform/network/unifi/offsite/wlans.tf`
