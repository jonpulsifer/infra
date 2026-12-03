---
title: Bosun decisions
description: The constraints behind Bosun's runner pool, microVM launch, kthx build route and NixOS unit, each with the file it governs.
---

These are the constraints behind Bosun, each with the file it governs.

## GitHub runners

- The GitHub App installation needs Administration write on the runner repository to mint JIT runner configs. Installation tokens are narrowed to that one permission. `apps/bosun/config.go`
- Bosun addresses each runner by id and does not list runners, because GitHub's list keeps unconsumed JIT registrations as ghosts. The test fake has no list endpoint. `apps/bosun/github.go`
- Bosun mints each JIT runner config just before boot and does not stockpile them. The config expires about an hour after minting, not after the guest first connects. `apps/bosun/pool.go`
- On a runner's first online reading, Bosun deletes the jitconfig file host-side and virtiofs passes the delete through. Job code in the guest never sees a live credential. `apps/bosun/pool.go`
- The skiff runner reads its JIT config from the environment, not the `--jitconfig` flag, because a flag shows the credential in every guest process listing. `nix/images/hull-nixos.nix`

## Pool and drain

- GitHub refuses to delete a busy runner, so drain deregisters each idle skiff before it kills it. A successful delete proves no job can be assigned to that skiff. `apps/bosun/pool.go`
- Bosun judges a skiff by GitHub's view of its runner, because a hung guest still answers VMM ping. The lifetime budget is the only reaper of a busy skiff and runs from its first busy reading. A failed read never counts as idle. `apps/bosun/pool.go`
- Bosun checks the draining flag under the pool lock, so each spawn either precedes drain's first scuttle pass or is refused. A skiff that boots mid-stop is retired, and the booting counter keeps drain waiting. `apps/bosun/pool.go`
- The guest's `poweroff -f` exits the VMM with status 0, so Bosun reads the VMM's exit as job completion. A non-zero exit with no reason set is a VMM that died unasked, in practice the cgroup OOM killer. `apps/bosun/pool.go`
- A skiff powers off after its runner exits, which ends the VMM with status 0. The launcher reads that exit as the completion signal. `nix/images/hull-nixos.nix`

## MicroVM launch

- Child processes get files for output, not pipes, because virtiofsd's forked worker inherits stdio and outlives it. A pipe would block Wait forever. `apps/bosun/launcher.go`
- Every VMM socket path stays under the 107-byte limit of a Unix socket path. A longer path truncates silently and the VMM never starts. `apps/bosun/vmm.go`
- A skiff's runner diagnostics go under the log directory, not the runtime directory. The runtime directory is tmpfs that retire empties, and the diagnostics must outlive the skiff. `apps/bosun/vmm.go`
- The read-only credential share and the writable diagnostics share attach first, because the guest expects both tags. The workspace disk attaches after every hull disk so the hull's disk indices hold. `apps/bosun/vmm.go`
- Every hull disk has an explicit raw image type. Cloud Hypervisor disables sector-zero writes on a disk whose type it auto-detects, which breaks the guest's mkfs. `apps/bosun/vmm.go`
- The workspace disk is allocated with fallocate and is never sparse. A sparse file moves memory overcommit onto the host filesystem, and a full host should fail a spawn. `apps/bosun/vmm.go`
- virtiofsd runs in the namespace sandbox because the chroot sandbox needs root. passt runs in the foreground and one-off so Kill reaches it and it exits when the VMM disconnects. `apps/bosun/vmm.go`
- The NixOS hull registers its own closure in the guest's Nix database at boot, because an unprivileged virtiofsd cannot read the host's database. Nix substitutes any path outside that closure. `nix/images/hull-nixos.nix`

## NixOS unit and network

- The drain timeout must be positive, because the daemon reads 0 as unset and drains for the default while systemd's stop timeout drops to 60 seconds. That ends in a SIGKILL mid-drain. `apps/bosun/module.nix`
- The unit restarts always because Bosun exits 0 on SIGTERM, which on-failure reads as done. Its kill mode is mixed, so SIGTERM reaches only the daemon and drain lets VMMs finish. The stop timeout kills the cgroup. `apps/bosun/module.nix`
- The runtime directory is preserved on stop. The start-up sweep reads per-skiff state there to deregister runners killed with the cgroup, and removing it would leak them. `apps/bosun/module.nix`
- Skiffs inherit the unit's IP filter, so job code reaches the internet and nothing on the LAN, link-local metadata services or the tailnet. The single-address allows for the cache and BuildKit beat the broader private-range deny. `apps/bosun/module.nix`
- The cache and BuildKit services bind a single-address dummy interface, which is the only egress exception, and publish nothing off-host. They start after that interface exists, because binding earlier fails the unit. `apps/bosun/module.nix`
- Bosun writes metrics to a node-exporter textfile and serves no port. Skiffs inherit Bosun's IP deny filter, so a port Prometheus could reach would expose the pod network to job code. The file's mtime is the heartbeat. `apps/bosun/metrics.go`

## kthx build claims

- A refused build claim mid-stop posts no result, so the lease expires and another host takes the request. A failed post would close the request for good. `apps/bosun/kthx_engine.go`
- The build claimant is the claim's fencing token, and Bosun sends it as a query parameter on heartbeats and results. The result body schema is strict and a heartbeat has no body. `apps/bosun/kthx_engine.go`
- The kthx engine cancels a build by refusing its heartbeat. Bosun then kills the build skiff and posts no result, since the engine would refuse it. `apps/bosun/kthx_engine.go`

## kthx engine build route

- The build route is an outbox that Bosun long-polls to claim rows, because the engine cannot reach Bosun. Only the build outbox module reads or writes it. The settings page health line is the only sign that a host is attached. `apps/kthx-engine/src/db/schema.ts`
- A heartbeat or completion must match the lease holder, but a call with no claimant, or an empty one, is still served, because Bosun hosts and the engine image ship independently. A claimant that is present must match. `apps/kthx-engine/src/storage/build-outbox.ts`
- The outbox writes a result whose lease expired if no other host has claimed the row since. A real result beats a rerun. `apps/kthx-engine/src/storage/build-outbox.ts`
- A shared bearer secret, read at boot from the installation Secret, authenticates each host. With no secret configured every call is refused. A result's log is capped so one build cannot fill the outbox table. `apps/kthx-engine/src/web/bosun-route.ts`
- The routes parse the request id from the URL path, because Bun fills route params only for requests its router matched and tests call the handlers directly. `apps/kthx-engine/src/web/bosun-route.ts`
- The engine host's tunnel exposes only the Bosun outbox path, authenticated by a bearer secret. Other paths reach the control plane through the wildcard, which serves only its machine routes. `terraform/network/cloudflare/kthx-engine.tf`
