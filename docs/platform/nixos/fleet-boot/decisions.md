---
title: fleet-boot decisions
description: The constraints behind the fleet-boot RAM image and its Alpine variant, each with the file it governs.
---

These are the constraints behind fleet-boot, each with the file it governs. Read the file before you change the behavior a bullet describes.

## Clock

- fleet-boot refuses an SNTP answer that would set the clock before its build date, so a forged answer cannot turn the clock back to where a revoked certificate validates. `apps/fleetd/cmd/fleet-boot/host.go`
- fleet-boot accepts only an SNTP answer that echoes the random transmit timestamp of its request. `apps/fleetd/cmd/fleet-boot/host.go`

## Early boot

- fleet-boot checks for an existing tmpfs before it mounts its RAM directory, because Linux stacks a second tmpfs on the first instead of refusing it. `apps/fleetd/cmd/fleet-boot/host.go`
- fleet-boot dials the lab's syslog receiver on each log line and retries after a pause until a dial succeeds, because the first lines come before DHCP gives the machine a route. `apps/fleetd/cmd/fleet-boot/host.go`

## Attestation

- fleet-boot tries the firmware's boot NIC MAC first and then each NIC that holds a default route, because every Ethernet link takes a DHCP lease. `apps/fleetd/cmd/fleet-boot/main.go`
- fleet-boot tries the next MAC on a 400 refusal, stops on a 403 verdict and retries outages. `apps/fleetd/cmd/fleet-boot/main.go`

## Alpine image

- The Alpine image carries the real wipefs, sgdisk, blkid, blkdiscard, efibootmgr, nvme and zstd binaries, because busybox's applets of those names are missing or take other flags. `images/fleet-boot-alpine/Dockerfile`
- The real binaries install before busybox's links, which leave an existing file alone. `images/fleet-boot-alpine/Dockerfile`
