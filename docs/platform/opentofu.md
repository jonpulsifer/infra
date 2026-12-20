---
title: OpenTofu and Atlantis
description: The OpenTofu roots that declare the network, cloud accounts, identity and cluster bootstrap, and the Atlantis server that plans and applies them from pull requests.
---

OpenTofu (`tofu`) declares the network, [cloud accounts](cloud.md), [PKI](pki.md) and cluster bootstrap. Atlantis on Old School plans and applies each root, a directory with its own state, from a pull request (PR).

## Parts

| Part | Job | Where it lives |
| --- | --- | --- |
| Root | Has a `backend "gcs"` block | Under `terraform/`, `clusters/<site>/bootstrap/`, and `clusters/<site>/talos/` for a cluster on Talos Linux |
| Module | Shared code that roots call | `terraform/modules/`, and a `modules/` directory in some roots |
| State | One object for each root in the `homelab-ng` bucket | The `prefix` in the root's `backend` block, which often differs from the root's path |
| Atlantis | Plans, applies and merges PRs | `clusters/offsite/apps/atlantis/` |
| CI | Runs `tofu validate` and `tofu test` in each directory with a changed `.tf` or `.tftest.hcl` file, and `tofu fmt -check` | `.github/workflows/terraform.yml` |

## Atlantis

`ATLANTIS_AUTOPLAN_FILE_LIST` covers Terraform files and, under `terraform/`, `.conf` and `.hujson` files. Atlantis also plans callers of changed modules. Keep `autodiscover` enabled in `atlantis.yaml` so explicit projects do not suppress discovery of other roots.

`plan-hook.sh` checks the PR author or plan requester against `only-me.rego`. A plan runs PR code with Atlantis’s credentials, including `cluster-admin` on both clusters.

`atlantis apply` applies the plans and merges the PR. `apply-hook.sh` checks apply and import requests against `appliers.rego`. It admits the owner and [Crew](../apps/mate.md) (`jonpulsifer[bot]`). Both hooks run conftest from the policy mount, outside PR control.

The daily drift check authenticates with `ATLANTIS_API_SECRET` and plans outside a PR without applying. It bypasses the user check. Slack keeps the report when the pod restarts.

Keep the 600-second termination grace period. Killing Atlantis mid-command can leave the GCS state lock in place.

## Rules

- Apply before you merge. A merge without an apply changes nothing, and the next plan shows the change as pending.
- List external inputs in the root `atlantis.yaml`, as the Talos projects do. A change to an unlisted input such as `flux-values.yaml` can pass CI without a plan.
- For a lockfile or input change, check every affected root for an Atlantis plan. Request missing plans with `atlantis plan -d <root>` and review them before `atlantis apply`.
- Add every GitHub identity that opens PRs to `atlantis_users` in `only-me.rego`. `atlantis/plan` is a required check on every PR, so a PR from an unlisted GitHub identity is blocked.
- Read network facts through `terraform/modules/cluster-topology`, which reads the [topology files](../reference/topology.md).
- A plan of a `clusters/<site>/talos/` root touches no node. An apply that changes the installer image reboots the nodes, the control plane first, and one that changes `kubernetes_version` upgrades the Kubernetes components, so read the plan before you comment `atlantis apply`.

## Where it lives

- `clusters/offsite/apps/atlantis/helm-release.yaml`: the autoplan list and repo config
- `clusters/offsite/apps/atlantis/drift-detection-cronjob.yaml`: the daily drift-detection trigger
- `atlantis.yaml`: explicit projects and the files that trigger their plans. Atlantis ignores `clusters/<site>/bootstrap/atlantis.yaml`.
- `clusters/offsite/apps/atlantis/policies/only-me.rego`: `atlantis_users`, who can plan
- `clusters/offsite/apps/atlantis/policies/appliers.rego`: `atlantis_appliers`, who can apply and import
- `clusters/base/atlantis-bootstrap-rbac.yaml`: the `cluster-admin` binding
- `terraform/modules/talos-cluster/`: the Talos Linux machine configuration of one cluster, which a `clusters/<site>/talos/` root calls. Its README has the inputs.
- `mise.toml`: the `tf:*` tasks. No CI job checks the README tables that `tf:docs` writes.

## Related

- [Apply an OpenTofu change](../runbooks/apply-an-opentofu-change.md)
- [How changes ship](how-changes-ship.md)
- [Cloud accounts](cloud.md)
