---
title: fleetd lifecycle
description: How fleetd schedules installation, disk actions and retirement.
---

fleetd reads the owner's requests from NetBox and runs one action per device at a time.

## Requests

| `desired_action` | Result |
| --- | --- |
| `provision` | Attest, wipe the system disk and install if the class has an enabled renderer. |
| `attest` | Check identity and boot evidence without taking an `active` node out of service in NetBox. |
| `wipe` | Clear disk signatures and partition tables. The data can survive. |

Provision and wipe move the device to `planned`. fleetd refuses both on the control plane that bootstraps etcd.

> [!WARNING]
> Without a renderer, `provision` can wipe the disk without installing anything. Check [control-plane installation](../../runbooks/provision-a-node.md#provision-a-control-plane) before requesting it.

## BMC mode

Spore uses `native` mode. fleetd asks the baseboard management controller (BMC) to power off, waits for confirmation, selects one network boot and powers on. In `rufio` mode Tinkerbell manages these steps.

If power stays on for ten minutes, the native netboot fails. Check the NetBox journal and fix the BMC before requesting another run.

## Class policy

`clusters/folly/fleet/classes.json` selects the operating system, boot policy and image by class. Keep `installer_image` alongside a Talos metal image. [fleet-boot](../../platform/nixos/fleet-boot.md#talos) needs the metal image and Tinkerbell needs the installer.

## Disk protection

Provision, wipe and retirement require `install_disk_serial`. Only the declared disk may report that serial. fleet-boot refuses removable and USB disks.

## Retirement

[Back up and drain](../../runbooks/retire-a-node.md#back-up-and-drain) before setting `decommissioning`. Retire one worker at a time.

1. The run erases the disk and powers off. fleetd waits for BMC confirmation where available. Without a BMC it trusts the agent's report.
2. fleetd cordons and drains the node. After ten minutes it proceeds despite a blocking PodDisruptionBudget.
3. fleetd deletes the Node, kubelet certificate requests and bootstrap token, then sets `offline`.

A Kubernetes API outage leaves the device `decommissioning`. fleetd retries each pass. Retirement netboot failures retry after five minutes, doubling to four hours.

## Concurrent requests

A duplicate request clears. A different action waits. Retirement can interrupt a run after confirmed power-off.

Changing status or deleting a Workflow cannot stop a disk write. Without power-off, even a cancelled retirement can erase the disk.

## Executors

Match `homelab.fleetd.executor` in `nix/hosts/spore.nix` to `menu_default` in `clusters/folly/talos/netboot.json`:

- `boot` on spore uses `fleetboot` or `alpine`. A run needs an attested session. A reboot interrupts a started run. Request a new one after checking the disk.
- `tinkerbell` uses `hookos` and a Workflow.

## Configuration access

Only a `planned` device can fetch its configuration. A NetBox outage returns HTTP 503 for retry.

## Related

- [fleetd overview](../fleetd.md)
- [Provision](../../runbooks/provision-a-node.md), [reprovision](../../runbooks/reprovision-a-node.md) or [retire a node](../../runbooks/retire-a-node.md)
