---
title: Provision a node
description: Declare a folly machine in the nodes file, plug it into its node port, and let it attest and install as a Talos worker or a joining control plane.
---

Use this runbook to install a new folly node. Its entry in the nodes file becomes a [NetBox](../platform/netbox.md) device, the machine attests from HookOS on every boot, and [fleetd](../apps/fleetd.md) admits the device its serial names and provisions it.

> [!WARNING]
> This procedure changes live state by hand. It is an exception to the GitOps rule because NetBox holds each machine's lifecycle.

## Before you start

- A new machine is ready, as [Prepare a machine](prepare-a-machine.md) describes.
- You can sign in to NetBox at `https://capsule.<tailnet>`.
- You have the serial of the machine's install disk, from the disk's label or a receiving scan.
- You are a tailnet login in `ATTEST_APPROVERS`, and you can read the console.
- `<node>` is the host name and `<serial>` the SMBIOS serial. An `<addr>` is a free address in `K8S_NODE_CIDR` of `clusters/folly/config/cluster-topology.json`.

## Declare the node

1. On a branch, add the machine under `nodes` in `clusters/folly/inventory/nodes.yaml`.

   Include these fields:

   - Host name, model, SMBIOS serial and Talos class.
   - Switch port, address and BMC type.
   - Install disk serial as `disk_serial`.
   - Optionally, an approved EK binding as `approved_ek_rsa2048` and `approved_ek_eccp256`. [Approve a machine's EKs](#approve-a-machines-eks) says when to add one.

   If the model is new, add it under `models`.
   [Hardware inventory](../reference/inventory.md#nodes-file) defines each key.

2. Open a pull request and comment `atlantis plan -d terraform/netbox/folly`, then `atlantis plan -d terraform/network/unifi/folly`.

   Result: the plans create the device, its address and its cable, the node's DNS record, and its switch port's name. They fail on an unknown model or class, an address, port, serial, disk serial or approved EK another node holds, or an approved EK hash that is not 64 lowercase hex characters.

3. Comment `atlantis apply`.

   Result: a `planned` device with the serial, class, address, `install_disk_serial`, `approved_ek_hash` and `approved_ek_hash_ecc` when the entry binds EKs, and a cable to the switch port, and no MAC.

## Plug a machine in

1. [Declare the node](#declare-the-node), with the machine's serial in its entry.
2. Connect the machine to its node port and power it on. Every node port carries the Kubernetes network: each declared node's `switch_port`, and `free_node_ports` in `terraform/network/unifi/folly/bootstrap.tf`. The machine stays on this port.

   Result: HookOS boots, and the console shows `attest: PASSED`. The device holds the machine's MAC, its `attested_*` fields and `attest_verdict` `attested`. If it shows `pending-approval` instead, the machine sent an EK that has no maker certificate, or no entry names its serial; [approve its EKs](#approve-a-machines-eks) or declare the node.

   > [!NOTE]
   > A provision wipes the disk only once fleetd issues the install code, so a run whose render fails leaves the disk as it is. A disk that holds another operating system stops each boot at `Selected boot image did not authenticate` until a key press. Set the device's `desired_action` to `wipe`, which needs no install code, and power-cycle the machine. The next boot finds no system on the disk and netboots on its own.

3. Watch the device's NetBox journal, and [the run](#watch-the-run).

   Result: `started Workflow provision-<node>-<unix seconds>`, with the note that the machine attested from HookOS. HookOS takes the run, and the installed Talos boots with its address set statically.

4. Make sure that AMT answers at the node's address, as [Prepare a machine](prepare-a-machine.md#check-amts-address) says, so fleetd reaches it for every later run.
5. Once NetBox holds the node `active`, open a pull request, comment `atlantis plan -d clusters/folly/talos`, then `atlantis apply`.

   Result: the Talos root manages the node, since it reads each node's status from NetBox.

6. [Deploy spore](deploy-a-nixos-host.md) from `main`, for the SPIRE alias.
7. Make sure that the node is Ready, that `talosctl --nodes <addr> get securitystate` shows `secureBoot: true`, and that its [SPIRE agent](add-a-tpm-node-to-spire.md#make-sure-the-agent-serves-svids) attests by LDevID.

## Provision a control plane

A control plane installs the same way and joins the running cluster. The cluster's first control plane, at `API_SERVER_IP`, never installs this way, because the Talos root bootstraps etcd on it.

1. Make sure that `nix/hosts/spore.nix` sets `homelab.fleetd.controlPlanes = true` and that spore runs it from `main`. Otherwise the run wipes the disk and installs nothing, and spore holds no bundle with the cluster's CA keys.
2. [Declare the node](#declare-the-node) with the class `controlplane`.
3. Follow [Plug a machine in](#plug-a-machine-in), with these control-plane requirements.

   An admitted control plane waits in HookOS after attestation. fleetd does not provision it automatically.

   - Set `desired_action` to `provision` in NetBox.
   - In the pull request of step 5, run `mise run render-class-inputs` and commit the result.

   Result: fleetd starts the run. Rufio power-cycles the machine so its next attestation receives the install code.
   The rendered API server SANs include the node. The spore deploy at step 6 supplies the next control plane's class inputs.

4. After the `clusters/folly/talos` apply, make sure that the node is an etcd member:

   ```sh
   talosctl --nodes <addr> etcd members
   ```

   Result: every control plane is listed, and none is a learner.

> [!WARNING]
> The Talos root upgrades every control plane in `talos_machine.joining` in parallel, beside the workers. With two joining control planes, one Talos upgrade can take two of three etcd members down at once and lose quorum. Before a second joining control plane exists, serialise their upgrades, for example with `-parallelism=1` on the `clusters/folly/talos` apply, or with one resource per joining control plane.

## Watch the run

1. Watch fleetd on spore and the machine console.

   ```bash
   ssh spore.lolwtf.ca sudo journalctl -fu fleetd
   ```

   Result: the attempt reaches `SUCCESS`.

2. Watch the console and NetBox.

   Result: `attest: PASSED`, `install code written`, `wipe: <disk> reports the serial <disk serial>`, `install: installed Talos to <disk>`, and at the node's first boot, `active`.

## Approve a machine's EKs

A binding is optional. fleetd admits a `planned` device whose entry has no binding when every EK it sends carries a maker certificate that chains to fleetd's trusted EK roots: the entry that declares the serial authorizes the machine. A device whose entry has a binding passes only when its TPM proves every approved EK.

Add a binding to pin a machine to its TPM, or to admit a TPM whose EK has no maker certificate. Without one, such a device waits, and the console shows `attest: FAILED` with `pending-approval`. So does a serial no entry names.

A binding needs independent evidence: a receiving scan of the machine's TPM, or a supplier's authenticated record that ties the chassis serial to its EK hashes. A platform certificate counts only when its validated contents tie the two. A serial that SMBIOS or Redfish reports does not.

> [!CAUTION]
> A waiting claim proves nothing, because another machine can send one with this serial. Compare it with your evidence; never approve it alone.

1. Print the lines for the waiting claim:

   ```bash
   mise run attest:approve <serial>
   ```

   Result: the claim, then `approved_ek_rsa2048: <hash>` and `approved_ek_eccp256: <hash>` for the node's entry. The task approves nothing.

2. Compare each hash with your evidence. If one differs, stop: another TPM claims the serial.
3. On a branch, add the lines to the node's entry, open a pull request, and comment `atlantis plan -d terraform/netbox/folly`, then `atlantis apply`.

   Result: the device's `approved_ek_hash` and `approved_ek_hash_ecc` hold the hashes.

4. Power-cycle the machine, so that HookOS attests again.

   Result: `attest: PASSED`.

A replaced TPM, as after a board swap, needs the same change: a binding, the EKs fleetd proved earlier, or an `ek_hash` pin in NetBox refuses the new TPM until the entry names its EKs.

## If something goes wrong

Spore uses [fleet-boot](../platform/nixos/fleet-boot.md) and native BMC control. For current attempts use the fleetd journal and boot console. References to Tinkerbell Workflows, Rufio and HookOS actions below apply only to legacy records.

| Symptom | Cause | Action |
| --- | --- | --- |
| The journal says `on port N, expected M` | A switch port the device does not expect | Move the machine, or correct `switch_port` in the nodes file, and power-cycle it |
| The `Workflow`'s Rufio job fails to power the machine | AMT does not answer at the node's address | Replug the machine so AMT takes its Kea reservation, as [Prepare a machine](prepare-a-machine.md#check-amts-address) says, or power the machine on by hand |
| The firmware gets no DHCP offer on a node port | Kea on spore is down, the gateway does not relay the Kubernetes network to it, or the gateway drops Kea's reply before its relay sees it | Check `kea-dhcp4-server` on spore and `SporeKeaDown`, then `dhcp_relay` in `terraform/network/unifi/folly/k8s.tf`. Kea's `pkt4-offer-sent` rising with `pkt4-request-received` at zero is the dropped reply: in the UniFi console, the `Allow Boot DHCP Replies to Gateway` policy must sit above `Block Bootstrap to Gateway` |
| The journal says the device `lacks` a field | `terraform/netbox/folly` has not applied the node's entry | Comment `atlantis plan -d terraform/netbox/folly` and apply it |
| The console says `attest: try 5 failed` | fleetd did not answer | Read `journalctl -u fleetd` on spore |
| The console says `attest: FAILED` and the agent starts at once | fleetd refused the machine | Read the `attest.verdict` audit line in `journalctl -u fleetd` |
| `attest: FAILED` with `ek-hash-mismatch` or `ek-missing` | The TPM is not the one the entry approves | Read the refused EK hash in the `attest.verdict` audit line in `journalctl -u fleetd`, and compare it with your evidence. Nothing was written |
| `attest: FAILED` with `ek-binding-unauthored` | NetBox's changelog does not show Terraform's user writing the binding: another user edited it, the changelog lost the record, or `bindingAuthor` is unset on spore | Read the device's journal. Restore the binding from git: remove the lines, apply, add them back and apply, so that Terraform writes it again |
| `desired_action` stays set | fleetd is down, or the device lacks a MAC, `install_disk` or `install_disk_serial` | Read the device's journal. A journal that says the run waits for `install_disk_serial` needs `disk_serial` in the node's entry and an apply of `terraform/netbox/folly` |
| `wipe: no disk reports the serial`, or `<disk> is <name>, but the disk that reports <serial> is <other>` | The disk at `install_disk` is not the declared disk: the slots swapped, the disk is missing or replaced, or a USB disk took its name. Nothing was wiped or installed | Read the machine's disks. Fix the hardware, or correct `disk` or `disk_serial` in the nodes file and apply it, then set `desired_action` again |
| `wipe: <disk> is removable`, `is on USB`, or `more than one disk reports the serial` | The declared serial names a removable or USB disk, or two disks report it. Nothing was wiped | Remove the extra disk, or correct `disk_serial` |
| `wipe: no install disk serial is declared` | The Workflow carries no `install_disk_serial` | Make sure that spore runs fleetd from `main` and the device holds `install_disk_serial`, then set `desired_action` again |
| The journal says `recorded no attested switch port` or `attested no switch port` | The switch sent no LLDP frame within 35 seconds of the attestation | Check that the switch sends LLDP, then power-cycle the machine |
| `wipe: this boot did not pass attestation` or `no install code` | The boot's attestation got no pass or no code, so nothing was wiped | Read the `attest.install` audit line in `journalctl -u fleetd`, then set `desired_action` again |
| The journal says a Workflow `never reported its first action within its global timeout` | The run stops before wipe-disk reports: a power loss, a machine that never reaches HookOS, or an agent that dies. Tinkerbell sets such a run no deadline, so fleetd deletes the Workflow, and no later boot resumes it. The disk may be partly wiped or may still hold the old install | Set `desired_action` to `provision`. A device without a BMC that still waits in HookOS needs a power cycle by hand |
| `install: this run resumed in a new boot after wipe-disk; nothing installed; set desired_action to provision`, and the run is `FAILED` | The power failed or the machine reset during `install`, and the run resumed at `install` in the next HookOS boot. That boot did not wipe the disk, which holds a partial install, and its image cache lacks the installer. Nothing is installed | Set `desired_action` to `provision`. The new run wipes the disk and installs |
| `install: failed to perform disk operations: disk <install_disk> is not empty, skipping install`, then `install: the installer failed; the lines above are its last output`, and the run is `FAILED` | The agent restarted after the installer started writing, and the same boot ran the install action again. Nothing is wiped | Set `desired_action` to `provision`. The new run wipes the disk and installs |
| The journal says a Workflow `ended FAILED` or `ended TIMEOUT` and names an action | A provision or wipe ended without success. The Workflow's own message says only `action completed`; the reason is the action's output | Run `journalctl -t hookos HOOKOS_HOST=<address>` on spore, with the address the journal line gives, and read the action's last lines. Fix the cause, then set `desired_action` to `provision`. A retirement that ended this way is a `danger` line: the disk may not be wiped, so the node may still hold its data and its identity, and the device stays `decommissioning` |
| `wipe: the installer image <image> cannot be pulled (<reason>); nothing wiped`, and the run is `FAILED` at `wipe-disk` | The registry did not answer, or the class's `installer_image` names an image it does not hold. wipe-disk pulls the installer before it wipes, so the disk is unchanged | Check that the registry answers and that the class's `installer_image` names an image it holds, then set `desired_action` to `provision` |
| The run is `FAILED` at `wipe-disk`, and the agent's log says `error executing action All attempts fail: #1: docker:` | The tools image could not be pulled, so no script ran and the disk is unchanged. The error is only in the agent's log | Check that the registry holds the tools image, then set `desired_action` to `provision` |
| The node is `active`, and the journal says its Workflow `passed its global timeout` while `install`, `next-boot` or `reboot` was current | The run's last reports are lost, as to a power loss after the install. The disk holds the whole install, and the node boots it under the run's code | Nothing: the node has its config |
| The node polls its config URL and gets 503 | fleetd serves a config only while NetBox shows the device `planned`, and NetBox does not answer | Make NetBox answer at `https://capsule.<tailnet>`. The node fetches its config on its next try, inside `FLEET_CONFIG_TTL` |
| After a power loss before its first config fetch, the node polls its config URL and gets 404 | The config waits unread for `FLEET_CONFIG_TTL` and then expires | Set `desired_action` to `provision`. Inside that window the node fetches its config on its own |
| `FleetInstallConfigMissing` fires, and the journal says `the node asked for its Talos config, and fleetd holds none for it` | spore rebooted after the render, which drops every config that waits, or the config passed its TTL. When the journal says `fleetd served the config of <run>`, fleetd served it, NetBox has not taken the release, and the node did not keep it. The run finished, so the node boots its install and asks in vain, and the device stays `planned` | Set `desired_action` to `provision`. The new run renders a new code and config. The alert clears 30 minutes after the node stops asking |
| `FleetInstallConfigRefetched` fires, and the journal says `the node asked again for the Talos config fleetd served it`. The device may be `active` with a `success` line for the fetch | The node's kernel acknowledged the whole config, and the node lost it before Talos wrote it to STATE, as to a power loss or a reset in that second. Its code is spent, and fleetd serves no config twice, so the node asks in vain | Set `desired_action` to `provision`. The new run wipes the disk and installs under a new code. The disk holds no STATE, so nothing is lost. The alert clears 30 minutes after the node stops asking |
| The journal says `the peer did not acknowledge all of it` | A fetch's answer did not reach the node whole before the connection closed or the write deadline passed, as when the network or the power fails mid-answer. The config stays | Nothing, unless the node is not fetching it: the node's next fetch gets it whole, inside `FLEET_CONFIG_TTL`. A peer that is not the node held the code; read the address in the line |
| `FleetNodeBootedHookOSAfterInstall` fires, and the journal says `the node booted HookOS and attested after Workflow` | The run succeeded, but the firmware netbooted again instead of the installed disk, as with PXE first in the boot order. The config stays unread | Fix the node's boot order so the disk comes before PXE, then set `desired_action` to `provision`. The journal line comes once per run |
| The `attest.install` or `fleet.render` audit line says `create <node>'s bootstrap token` | fleetd could not create the node's bootstrap token in folly: folly's API does not answer, or it refuses the token in `fleetd/folly-cordon-token` of `nix/secrets/spore.sops.yaml`. No code was answered, so nothing was wiped | Read the error in the line. Once folly's API answers, power-cycle the machine so that HookOS attests again |
| The node boots its install and fetches its config, but no `Node` registers, and `talosctl --nodes <addr> logs kubelet` says `Unauthorized` | The config's bootstrap token expired before the kubelet's first certificate request: it lives for `FLEET_CONFIG_TTL` plus four hours from the render | Set `desired_action` to `provision` |
| The audit line says `no provision` | A last run the owner has not repeated, a control plane, or auto-provision is off | Set `desired_action` to `provision` |
| `EnrollmentNameNotServed` fires | fleetd is down, or its certificate lapsed | Read `journalctl -u fleetd` and the ACME units on spore |

## Related

- [Prepare a machine](prepare-a-machine.md)
- [Reprovision a node](reprovision-a-node.md)
- [Retire a node](retire-a-node.md)
