# Homelab

The sites are `folly` and `oldschool`. The latter shares its name with a worker.
Its repository path is `clusters/offsite/` and its Kubernetes context is `offsite`.
Always pass the context explicitly.

## Hard rules

- Work on a branch, never commit to `main`. Ship through a PR. [How changes
  ship](docs/platform/how-changes-ship.md) covers Flux, Atlantis and host rebuilds.
- Change infrastructure through Git. Never author state with `kubectl apply`
  or run `tofu apply` against remote state. A runbook is not permission to
  intervene manually. Only the owner sets `desired_action` or `decommissioning`
  in NetBox. Fleetd acts on those fields.
- Flux owns the kthx engine and prerequisites. Only the engine manages built
  apps, their namespaces, DNS, releases, Argo Applications, Datastores and cloud
  resources. See [ownership boundaries](docs/apps/kthx/security.md).
- Before merging a `.terraform.lock.hcl` change, read an Atlantis plan for
  every affected root. Lockfiles do not trigger autoplan. Use
  `.github/scripts/validation-impact.sh targets` and [request missing
  plans](docs/runbooks/apply-an-opentofu-change.md). Atlantis apply also merges.
  A Talos installer image change reboots the node.
- Leave host builds to CI. NixOS auto-upgrades replace branch deployments
  with `main`. Check the [host upgrade policy](docs/runbooks/deploy-a-nixos-host.md)
  before deploying outside `main`.
- Never expose decrypted secrets in output, logs, commits, docs or PRs. Use
  only the task identity, never the owner's key. See [SOPS](docs/runbooks/manage-sops-secrets.md).
- Keep tickets in `jonpulsifer/factory`, not in this public repo or local files.
  Keep ticket references out of public commits and PRs.

## Single sources of truth

Read network facts, never copy them. [Topology](docs/reference/topology.md)
ConfigMap values are strings.

- Cluster addresses, CIDRs, endpoints and ASNs: `clusters/<site>/config/cluster-topology.json`.
- Anchor, future network and lab hosts: `clusters/folly/config/anchor-topology.json`.
- Folly hardware: `clusters/folly/inventory/nodes.yaml`. Runtime facts and
  lifecycle come from NetBox. See [inventory](docs/reference/inventory.md).

## Commands

Use `mise tasks ls` and `mise run <task>`. Use `tofu`, not `terraform`.
Nix work uses `mise run devshell`. See [runbooks](docs/runbooks/index.md).

- `mise run repo:context <app> --json` lists source, tests, docs and deployments.
- `mise run pr:preflight --json` reports branch state, suggested checks and
  infrastructure targets. Run the [relevant checks](docs/runbooks/test-a-change.md).
- `mise run pr:inspect <number> --json` reports PR status.
- For [Flux](docs/runbooks/apply-a-kubernetes-change.md), check substitutions
  separately from local renders. `mise run flux:diagnose <site> <namespace> <name> --json`
  reports sync status.
- `mise run check:skills` validates `.agents/skills/` and runs offline tests.
  Keep repeatable steps in scripts and error handling in the failing command.
  Reserve skills for decisions that tools and runbooks do not cover.

## Writing rule for these docs

Follow the [style guide](docs/reference/style-guide.md). Describe Git in the
present tense. Name live drift and its blocker. Link relative `.md` pages,
point to sources instead of copying lists, and verify paths and commands.
Run `mise run docs:check` before pushing docs or skill changes.
