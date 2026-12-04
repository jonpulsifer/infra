---
title: fleetd lifecycle decisions
description: The constraints behind fleetd's run scheduling, config delivery, bootstrap tokens and disk actions.
---

These are the constraints behind the [fleetd lifecycle](../lifecycle.md), each with the file it governs.

## Admission

- fleetd starts a provision run only after the render's gates pass, so no run wipes a disk the install cannot follow. `apps/fleetd/fleet/admit.go`
- fleetd never provisions a control plane node on its own, because the install hands it the cluster's CA keys. The owner sets `desired_action` by hand. `apps/fleetd/fleet/admit.go`
- fleetd refuses to admit a device whose NetBox declaration lacks a field Terraform owns. It names the gap in the journal and writes nothing. The owner fixes it by applying `terraform/netbox/folly`. `apps/fleetd/fleet/admit.go`
- fleetd trusts only switch-port facts that the session's AK signed, and only for a NetBox switch found by its chassis ID. It journals a node off its expected port and never cables it. `apps/fleetd/fleet/admit.go`
- fleetd never provisions or wipes the control plane that the Talos root bootstraps etcd on, because a reinstall destroys etcd. `apps/fleetd/fleet/objects.go`
- A provision installs only a device that attests, since its intake pass gives the machine the code its first boot uses to fetch its config. `apps/fleetd/fleet/objects.go`
- An attest run leaves an active node active, because `planned` takes it out of the Talos root, which applies no config to a node until it is active. A provision or wipe moves the device to `planned` until its node fetches its config. `apps/fleetd/fleet/objects.go`

## Attempts and Workflows

- A fleet-boot run never resumes in a new boot. An attempt that started in an earlier boot fails, and the recovery is a new request. `apps/fleetd/fleet/attempts.go`
- When fleetd cannot parse its attempts record, it moves the file aside whole for the owner and starts with an empty store, because an unreadable record would stop every run. `apps/fleetd/fleet/attempts.go`
- A Workflow is named for its action, node and start time in unix seconds, so each run is unique and a rerun never reads an old Rufio job. `apps/fleetd/fleet/objects.go`
- Tinkerbell's controller checks a Workflow's global timeout only when it reconciles, so fleetd annotates a Workflow past its deadline to make the controller set `TIMEOUT`. `apps/fleetd/fleet/reconcile.go`
- A Workflow cut off before it has a deadline is deleted only while unchanged, because the next netboot would otherwise resume it and wipe the disk. `apps/fleetd/fleet/reconcile.go`
- fleetd adopts a running Workflow and never doubles it, because a second netboot Workflow would power-cycle the node mid-wipe. `apps/fleetd/fleet/reconcile.go`
- fleetd deletes a device's finished Workflows before a create, since Tinkerbell's server may answer the agent with the first finished one it finds. `apps/fleetd/fleet/reconcile.go`
- The Workflow is the request's record, so a run whose NetBox write failed is adopted and recorded again, not run twice. `apps/fleetd/fleet/reconcile.go`
- NetBox 4.5 takes no precondition on a PATCH, so fleetd reads the device again just before it records a run and clears `desired_action` only while it still holds the request the pass read. `apps/fleetd/fleet/reconcile.go`

## Retirement

- fleetd keeps a retired node's record but serves nothing from it, whatever NetBox later says. A device planned again with a binding attests into a fresh record. `apps/fleetd/attest/retire_sim_test.go`
- fleetd restarts a retirement that failed at its BMC job after a wait that doubles with each attempt, so a BMC that stays broken costs one Rufio Job per wait. `apps/fleetd/fleet/reconcile.go`
- fleetd deletes a running Workflow to supersede or cancel a retirement only once the BMC reports the machine off, because a deleted run's current action goes on, writes the disk and leaves the agent stuck. `apps/fleetd/fleet/reconcile.go`
- fleetd deletes that run only while it is as a fresh read shows it, since a report may land while the machine powers off. `apps/fleetd/fleet/reconcile.go`
- A retirement erases with the strongest method that works. A method passes only when canary blocks written beforehand read differently afterward, because a discard only advises the device. `apps/fleetd/fleetboot/erase.go`

## Quarantine

- The owner lifts a quarantine by clearing the device's `attest_verdict` in NetBox. That returns the node's key blobs but not its identity, which stays withdrawn until a check proves the LAK, the LDevID key and the boot policy. `apps/fleetd/attest/server.go`

## Config delivery

- fleetd's boot listener burns a node's config only after the node acknowledges every byte. It resets the connection when an answer fails or goes unacknowledged, so only an acknowledged retry delivers it. `apps/fleetd/fleet/acked.go`
- Only HTTP/1 is confirmed for acknowledged delivery, since HTTP/2 shares one connection among streams. `apps/fleetd/fleet/acked.go`
- fleetd serves a config whole on GET only. Its NetBox release runs after the handler, so a slow NetBox never holds the fetch. `apps/fleetd/fleet/install.go`
- The config endpoint is unauthenticated, so fleetd allows each machine one NetBox lookup per ten minutes and all machines one per second. A flood of guessed UUIDs reaches NetBox at a bounded rate. `apps/fleetd/fleet/install.go`
- A control-plane config carries the cluster's CA keys, so fleetd gives it its own, shorter wait time, `ControlPlaneTTL`, in place of the general config TTL. `apps/fleetd/fleet/install.go`
- The fleetd Talos renderer times out after 20 seconds so it finishes before the verifier gives up on the install at 30 seconds. `apps/fleetd/fleet/config.go`

## Bootstrap tokens and CSRs

- On folly the controller manager approves no kubelet bootstrap request, because `node-client-approval.yaml` swaps the approval binding's subjects for a placeholder group with no members. `apps/fleetd/fleet/joincsr.go`
- fleetd approves a CSR only when the bootstrap token minted for a node asks for that same node. `apps/fleetd/fleet/joincsr.go`
- fleetd deletes a node's bootstrap token only on the first pass at least a minute after it approves the CSR and the certificate is issued, because the kubelet reads the issued certificate through the token within seconds of the signature. `apps/fleetd/fleet/joincsr.go`
- The cluster's admission policy caps any token at eight hours from creation, so the config TTL plus the four-hour grace must fit in that. `apps/fleetd/fleet/jointoken.go`
- fleetd replaces a node's bootstrap token by deleting and recreating its Secret, because the account's admission policy admits no update, so each node has one live token. `apps/fleetd/fleet/jointoken.go`
- A ledger in fleetd's tmpfs config directory keeps each token's ID, creation time and expiry, because the account cannot read a Secret back. It survives a restart. `apps/fleetd/fleet/jointoken.go`
- fleetd marks a bootstrap token spent on a CSR before it approves that CSR, so a token approves at most one request. `apps/fleetd/fleet/jointoken.go`

## Cluster access on folly

- RBAC cannot narrow a Secret create by type or name, so the `fleet-controller-join-tokens` admission policy admits only fleetd's bootstrap tokens. Each token must expire within eight hours, above fleetd's four-hour TTL cap. `clusters/folly/tinkerbell-access/fleet-controller-cordon.yaml`
- The fleetd account may only cordon a node, never change labels, owner references or finalizers, and may delete only a node it cordoned that is not a control plane. An owner reference to a missing object would otherwise let garbage collection delete a node. `clusters/folly/tinkerbell-access/fleet-controller-cordon.yaml`
- The `fleet-controller-csr-approval` policy limits fleetd to approving pending kubelet client requests from bootstrap tokens. CEL cannot read the request subject, so fleetd checks that the CSR names the node the token names. `clusters/folly/tinkerbell-access/fleet-controller-cordon.yaml`
- fleetd on spore authenticates to folly with a non-expiring service-account token Secret. spore runs outside the cluster, so it cannot mount a bound token. `clusters/folly/tinkerbell-access/fleet-controller-cordon.yaml`

## Disk and boot entries

- An install disk is accepted only when its kernel name reports the declared serial, no other disk reports it, and it is neither removable nor on USB. `apps/fleetd/fleetboot/disk.go`
- `next-boot` keeps the one fleet OS boot entry on the install's EFI system partition and deletes the other fleet OS entries. Entries no fleet OS made stay. `apps/fleetd/fleetboot/efi.go`
- An install's wipe step first proves the firmware stores EFI variables, because `next-boot` writes them after the disk is written. The Talos installer leaves `efivarfs` read-only, so `next-boot` remounts it writable. `apps/fleetd/fleetboot/wipe.go`
- A wipe counts as done only when `blkid` exits 2, which means it found nothing. Any other result, including a `blkid` that cannot run, proves nothing and fails the step. `apps/fleetd/fleetboot/wipe.go`
