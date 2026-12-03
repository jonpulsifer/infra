---
title: Talos Linux decisions
description: The constraints behind the Talos roots and the talos-cluster module, each with the file it governs.
---

These are the constraints behind the Talos roots, the `talos-cluster` module and the images that boot the nodes. Each bullet names the file it governs.

## Boot images

- The installer and metal image UKIs fetch the Talos config from the `talos.config` URL on first boot, when no `STATE` exists. Later boots load it from `STATE`, and the ISO carries no URL. `.github/scripts/talos-images-build.sh`
- Each boot image carries one signature, and none verifies against another key's certificate, because PCR 7 records which `db` certificate verified the boot. `sbverify` passes on any one valid signature, so the count is checked. `.github/scripts/talos-netboot-verify.sh`
- The extension list keeps its order, because order is part of the schematic ID that the install media must match. Both clusters use the same list so they share one schematic. `clusters/folly/talos/talos.tf` `clusters/offsite/talos/talos.tf`
- The Image Factory schematic's extension set is part of a node's identity, and an upgrade that drops it drops the extensions. `terraform/modules/talos-cluster/main.tf`

## Upgrades and versions

- Renovate never automerges Talos root pins, because an Atlantis apply reboots nodes or upgrades Kubernetes components. The kubelet bound stays one minor below Talos's supported ceiling until the owner lifts it. `.github/renovate.json5`
- The `talosctl` binary that fleetd renders with matches the Talos root's provider version. It moves with `talos_version` in the folly Talos root, checksums included. `apps/fleetd/talosctl.nix`
- The bootstrap control plane is configured first, and `talos_cluster` bootstraps etcd on it. Joining control planes and workers follow, and image upgrades run in the same order. `terraform/modules/talos-cluster/nodes.tf`
- A single control plane upgrades without a drain, because a drain would evict pods pinned by local-path volumes and the Talos root must not depend on the Kubernetes API. `terraform/modules/talos-cluster/nodes.tf`
- A node's `generation` value re-creates its `talos_machine` without a reboot, and Talos upgrades only when the running version differs from the image's. `clusters/offsite/talos/talos.tf`
- The `talos-cluster` module uses no Kubernetes provider, so the Talos root works while the cluster is down. `terraform/modules/talos-cluster/main.tf`

## Secrets

- The Talos secrets bundle is a 1Password Secure Note that holds `secrets.yaml`. It is read as an ephemeral item so it never reaches plan or state, and it is a note because the provider's ephemeral item exposes no sections or files. `terraform/modules/talos-cluster/main.tf`

## Machine config

- Talos 1.14 patches are multi-document strategic merges where a singleton kind may appear once per patch file, so every `KubeNodeConfig` field for a node lives in that node's own patch. `terraform/modules/talos-cluster/patches.tf`
- Each node sets `auto` off beside its hostname, because the generator emits `auto: stable` and Talos rejects both. `certSANs` stays a v1alpha1 fragment because Talos 1.14 has no document for it. `terraform/modules/talos-cluster/patches.tf`
- Control planes run no kube-proxy and no Talos CoreDNS, since the bootstrap root's kube-dns Service is the resolver. Talos rejects both document kinds on a worker. `terraform/modules/talos-cluster/patches.tf`
- CoreDNS forwards to the router address so no pod resolves through the host DNS proxy. A node with a static address takes its resolvers and search domain from the patch, as a DHCP lease gives them. `terraform/modules/talos-cluster/patches.tf`
- Both clusters raise the user namespace sysctl above the Talos cap of 0, because gVisor and `hostUsers: false` pods need user namespaces. `clusters/folly/talos/patches.tf` `clusters/offsite/talos/patches.tf`
- Offsite sets the kubelet seccomp default explicitly, since unset means false in the Talos document. `clusters/offsite/talos/patches.tf`
- The `KubeAuthenticationConfig` document replaces Talos's anonymous auth flag, so the probe paths are restated in it. Its first `jwt` entry admits the peer cluster's listed accounts. `clusters/folly/talos/patches.tf`
- TPM nodes keep kexec off so every reboot passes systemd-stub and the TPM can unseal. `terraform/modules/talos-cluster/patches.tf`

## Taints

- Talos passes node taints to the kubelet at registration, and `NodeRestriction` refuses later changes. A taint for an already registered node is applied once by hand with `kubectl taint`. `terraform/modules/talos-cluster/patches.tf` `clusters/folly/talos/talos.tf`
- The offsite `hotrod` node is the sandbox node, and its taint keeps every other pod off it. `clusters/offsite/talos/talos.tf`

## Volumes and etcd

- The `ETCD` volume has a fixed size set at first provisioning, so a full `EPHEMERAL` volume cannot take etcd with it. `restore-etcd` wipes only this volume. `clusters/folly/talos/patches.tf` `clusters/offsite/talos/patches.tf`
- The local-path helper creates a claim's directory with `DirectoryOrCreate`, so a node without its `data` volume mounted puts claims on `EPHEMERAL` without an error. Workloads that mount the data volume use hostPath type `Directory` so a missing volume fails the pod. `clusters/base/monitoring/node-storage-rules.yaml`

## Access and networking

- The Talos API access config allows only the `os:etcd:backup` role to ServiceAccounts in the `backups` namespace. Each role or namespace added widens what a pod there can do on the node. `clusters/folly/talos/patches.tf` `clusters/offsite/talos/patches.tf`
- Cilium on Talos does not auto-mount cgroup2 and drops `SYS_MODULE` from the agent capabilities, because Talos mounts cgroup2 itself and refuses kernel module loads from pods. The offsite capability list is the chart default minus `SYS_MODULE` and is compared with the chart at each Cilium bump. `clusters/folly/networking/cilium/helm-release.yaml` `clusters/offsite/networking/cilium/helm-release.yaml`

## CI checks

- The render parity check treats every declared node as active because CI cannot read NetBox. The committed class inputs must be rendered while NetBox holds every declared control plane active. `.github/scripts/talos-render-parity.sh`
