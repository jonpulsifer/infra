---
title: Tinkerbell decisions
description: The constraints behind the Tinkerbell provisioning stack on spore, each with the file it governs.
---

These are the legacy constraints behind the [Tinkerbell](../tinkerbell.md) provisioning stack, each with the file it governs.

## Hardware and Workflow objects

- A run that wipes needs the serial its install disk reports, because the Template wipes and installs only that disk. fleetd passes the serial in the Workflow, since the Hardware CRD prunes any disk field but the kernel name. `apps/fleetd/fleet/objects.go`
- fleetd sets `allowPXE` and `allowWorkflow` before the Workflow exists, because the interfaces list is atomic and Tinkerbell's own toggle would race the apply. `apps/fleetd/fleet/objects.go`
- The iPXE script frees every image before the UKI chain, because iPXE otherwise claims the initrd device and systemd-stub fails to register the UKI's initrd. `apps/fleetd/fleet/objects.go`
- The Rufio Machine for an AMT device uses plain HTTP digest auth on port 16992, because AMT's TLS offers only RSA key exchange, which Go refuses. `apps/fleetd/fleet/objects.go`

## Netboot offers

- While `allowPXE` is off, Smee offers a per-MAC `netboot-not-allowed` file, and fleetd links it to the signed iPXE, so firmware that takes the offer still boots signed iPXE. `apps/fleetd/fleet/tftplinks.go`
- Some firmware prefers Smee's proxy DHCP offer over UniFi's. With `allowPXE` off, Smee names the `netboot-not-allowed` path, which fleetd links for each MAC NetBox holds. `nix/services/fleetd.nix`
- When Smee has no script for a MAC, the iPXE falls back to its own menu. `nix/services/tinkerbell.nix`
- Smee's TFTP listener is off, because it collides with dnsmasq's TFTP on spore and stops Smee answering at all. `nix/services/tinkerbell.nix`
- Smee's built-in iPXE binaries are unsigned, so its HTTP binary serving is off and Secure Boot nodes boot only the signed iPXE that dnsmasq serves. `nix/services/tinkerbell.nix`

## HookOS and the agent

- The HookOS UKI carries a signed command line that pins the agent image by digest and sets no `worker_id`, so the signature covers the agent binary. `nix/images/hookos-folly.nix`
- Under Secure Boot the UKI stub ignores iPXE's arguments, so each Hardware script would pass the same line without the signed one. `nix/images/hookos-folly.nix`
- The tink-agent entry script sets the agent ID to the MAC of the default-route NIC and attests before the agent waits for work, because attestation is the intake. `images/tink-agent-autoid/entry.sh`
- The Tink server presents the enrollment name's public certificate, and the signed command line sets `tinkerbell_tls=true`, so a host on the Kubernetes network cannot hand the agent actions. `nix/services/tinkerbell.nix`

## Templates and images

- The `provision` Template pulls the installer image in `wipe-disk` and refuses to wipe when the pull fails, because HookOS's image cache is RAM. A run that resumes at install in a new boot fails and needs a new provision. `clusters/folly/tinkerbell/template.yaml`
- The reprovision tools image carries GNU tar, because a cloud image tarball stores its disk as a GNU sparse member that busybox tar rejects. `images/tink-reprovision-tools/Dockerfile`

## Access boundaries

- Flux on folly writes only the Template and BMC Secret kinds in Tinkerbell's namespace and reads the rest, because a Template decides what HookOS runs as root. A folly compromise reaches that far and no further. `nix/services/tinkerbell.nix`
- The admin client certificate is in `system:masters`, which bypasses RBAC, so only Tinkerbell's own services on spore hold its key. `scripts/tinkerbell-certs.sh`

## Certificates and secrets

- Tinkerbell's embedded apiserver uses an RSA service-account key, because with a P-256 key it never finishes its TLS handshakes. `scripts/tinkerbell-certs.sh`
- 1Password holds the only copy of the CA key, so the script writes the item and reads it back before it stores anything else. spore's SOPS file receives every file except the CA key. `scripts/tinkerbell-certs.sh`

## Test harness

- Under Secure Boot the HookOS stub ignores the local command line and uses its signed one, which posts to the lab's intake and dials spore's Tinkerbell. The harness enrolls Secure Boot keys after the install, never before. `scripts/tink-vm/tink-vm.sh`
- Every copy of the Ubuntu cloud image has the same disk and partition GUIDs, filesystem UUIDs and labels, so a second such disk makes the boot chain pick either. The install gives each a new random identity and repoints GRUB, fstab and the firmware entry. `scripts/tink-vm/ubuntu-installer/install-ubuntu`
- The Ubuntu image's ext4 has `metadata_csum` without `metadata_csum_seed`, so a new UUID rewrites every checksum. `tune2fs` does that only on a freshly checked filesystem, so the install runs `e2fsck` first. `scripts/tink-vm/ubuntu-installer/install-ubuntu`
