---
title: Topology
description: The two JSON files that hold the lab's network facts, the format rule they follow, and the Flux, Nix and OpenTofu code that reads them.
---

Two JSON files are the single source of truth for the lab's network facts: addresses, subnets, API server endpoints and BGP ASNs. Flux, Nix and OpenTofu read each fact from these files, so one change reaches every layer. Name the key and the file on a page or in code, and do not copy the value. [Network](../platform/network.md) says what the networks are.

## Files

| File | Holds | Keys |
| --- | --- | --- |
| `clusters/<site>/config/cluster-topology.json` | One cluster: its node, pod, service and load-balancer ranges, API server, gateway router and BGP ASNs. On Old School it also holds the address of each node | `CLUSTER_NAME`, `API_SERVER_*`, `ROUTER_IP`, `*_CIDR`, `LB_RANGE`, `CLUSTER_DNS`, `BGP_*_ASN`, on Folly `K8S_DHCP_CIDR`, the Kubernetes network's DHCP pool inside `K8S_NODE_CIDR`, and on Old School `NODE_ADDRESSES` |
| `clusters/folly/config/anchor-topology.json` | The folly lab: the Anchor network, `future` and bootstrap ranges, the bootstrap VLAN ID, and the addresses of lab hosts and Windows desktops | `ANCHOR_CIDR`, `FUTURE_CIDR`, `BOOTSTRAP_CIDR`, `BOOTSTRAP_VLAN`, `<HOST>_IP`, `SPORE_BOOTSTRAP_IP` |

Print the keys and values of a file with `jq .data <file>`.

## Format

Each file is a Kubernetes ConfigMap in the `flux-system` namespace.
It uses JSON, which is also valid YAML. Flux applies it without conversion.

The `data` field is a flat map. Both keys and values must be strings because Flux substitution accepts only strings.
Readers parse the values into the types they need:

| Type | Encoding | Example key |
| --- | --- | --- |
| List | Comma-separated string | `CLUSTER_DNS` |
| Number | Quoted string | `API_SERVER_PORT` |
| Map | JSON object inside a string | Old School's `NODE_ADDRESSES`, which maps host names to addresses |

## Readers

| Reader | How it reads the files | Where |
| --- | --- | --- |
| Flux | The `config` Flux Kustomization applies each file as a ConfigMap. Other Flux Kustomizations replace `${KEY}` in their manifests with values from it, through `postBuild.substituteFrom`. | `clusters/<site>/config/kustomization.yaml` and `clusters/<site>/flux-system/` |
| Nix | `builtins.fromJSON` at evaluation | `nix/lib/networks.nix` for folly, and `nix/lib/anchor.nix` for the Anchor network |
| OpenTofu | The `cluster-topology` module returns the `data` of one file, selected by its `site` and `config_map` inputs | `terraform/modules/cluster-topology/` |

On folly, only the `monitoring` and `storage` Flux Kustomizations substitute from `anchor-topology`. To find the OpenTofu roots that read a file, run `git grep -l modules/cluster-topology -- terraform clusters`.

`terraform/network/tailscale/fleet.tf.json` follows the same pattern for naming facts: the tailnet name and the public DNS zone. The Tailscale root loads it as `local.fleet`, and `nix/lib/fleet.nix` reads it.

## Checks

| Check | What it enforces | Where it runs |
| --- | --- | --- |
| Topology contract | Each `cluster-topology.json` is the `flux-system/cluster-topology` ConfigMap, has flat string data and every required key, holds valid addresses, CIDRs, port and ASNs, and does not overlap the other cluster. Old School's `NODE_ADDRESSES` is a JSON object of hostname to address, each address is in `K8S_NODE_CIDR` and belongs to one node, and `API_SERVER_IP` is a node's address. Folly's file must not set `NODE_ADDRESSES`, and must set `K8S_DHCP_CIDR` inside `K8S_NODE_CIDR`, clear of `ROUTER_IP` and `API_SERVER_IP`. | `.github/workflows/ci.yml` (`topology`), with the conftest policy `.github/policy/cluster-topology.rego` |
| Anchor address preconditions | Each lab host address in `anchor-topology.json` matches its reservation in `terraform/network/unifi/folly/clients.yaml` | The plan of `terraform/network/unifi/folly` |
| Node addresses outside DHCP | On Folly no [hardware inventory](inventory.md) address is in `K8S_DHCP_CIDR`, and a node with a static address in the Talos module is in `K8S_NODE_CIDR` and outside `K8S_DHCP_CIDR`. On Old School each node has a MAC under `k8s` in `terraform/network/unifi/offsite/clients.yaml`, reserved at its `NODE_ADDRESSES` value. | The plans of `terraform/network/unifi/<site>` and `clusters/folly/talos` |
| Node addresses | A folly node's address is in `K8S_NODE_CIDR`, is shared with no other node, and `API_SERVER_IP` is a node's address | The plan of `terraform/netbox/folly` |
| Nix evaluation | Every host still evaluates with the new values | `.github/workflows/ci.yml` (`check`), on a change to any topology file |

The topology contract does not check `anchor-topology.json`.

## Rules

- Keep every `data` value a string. Kubernetes rejects a ConfigMap with any other value, and Flux substitutes only strings.
- A change to a topology file gets no Atlantis autoplan, because `ATLANTIS_AUTOPLAN_FILE_LIST` matches no `.json` file. Plan and apply each root that reads the file, as [OpenTofu and Atlantis](../platform/opentofu.md#rules) describes.
- Change a lab host address in `anchor-topology.json` and `clients.yaml` in the same pull request, or the precondition fails the plan.
- A Folly node's address is in `clusters/folly/inventory/nodes.yaml`; the Talos root manages the declared nodes NetBox holds `active` or `failed`. An Old School node's address is in `NODE_ADDRESSES` only, and its MAC is in `terraform/network/unifi/offsite/clients.yaml`. A Folly node's DNS record and static address follow its address, and an Old School node's DNS record and reservation. The roots that read it are `terraform/network/unifi/<site>`, `terraform/network/cloudflare` for Old School, `clusters/<site>/talos`, and `terraform/netbox/folly` for Folly.
- Some files hold a literal copy of a topology value: the FRR files, whose Old School `neighbor` lines are the `NODE_ADDRESSES` values, `terraform/network/tailscale/policy/` and the addresses pinned in app manifests. Change them in the same pull request, as the [Network rules](../platform/network.md#rules) describe.
- Folly's `cluster-topology.json` carries no `NODE_ADDRESSES`, because Folly's node addresses come from the NetBox export. Old School has no NetBox, so its file carries them. `.github/policy/cluster-topology.rego`
- Put a setting that is not a network fact, such as a time zone or a DNS zone for Apps, in `cluster-settings`: `clusters/base/cluster-settings.yaml`, patched by `clusters/<site>/config/cluster-settings.yaml`.
- `CATHY_IP` and `PBX_SIP_VIP` are addresses in folly's `cluster-settings`, for the [PBX](../apps/pbx.md). `CATHY_IP` is the office phone on Management, which neither topology file covers, and the folly `apps` Flux Kustomization does not substitute from `anchor-topology`. `terraform/network/unifi/folly/voip.tf` checks `CATHY_IP` against `clients.yaml`.

## Related

- [Hardware inventory](inventory.md)
- [Network](../platform/network.md)
- [Kubernetes](../platform/kubernetes.md)
- [NixOS](../platform/nixos.md)
- [OpenTofu and Atlantis](../platform/opentofu.md)
