---
title: Build and release
description: How first-party code builds, how its images and charts publish and deploy, how Renovate updates dependencies, and which CI checks run on a pull request.
---

First-party code lives in `apps/` (services), `packages/` (shared code and charts) and `images/` (base and tool images). GitHub Actions tests it, publishes its images and charts, and opens the pull requests (PRs) that deploy them.

## Parts

| Part | Job | Where it lives |
| --- | --- | --- |
| Bun workspace | Runs `lint`, `typecheck`, `build` and `test` in each workspace through Turborepo | `package.json`, `turbo.json` |
| Image list | Lists each Dockerfile's image under `build` or `ignore`, and under `deploy` the manifests that pin it | `.github/containers.json` |
| Build entry | An image's watch paths, context, aliases and build options, and the turbo `workspace` of an image built from `turbo prune` | `<dir>/build.json` |
| Image build | Builds each `build` image and pushes `ghcr.io/jonpulsifer/<image>` from `main` | `.github/workflows/containers.yml` |
| Talos images | Builds folly's signed Talos installer, ISO, iPXE and HookOS. See [Kubernetes](kubernetes.md#signed-talos-images). | `.github/workflows/talos-images.yml` |
| Charts | Helm charts that Flux installs | `packages/charts/` |
| Renovate | The dependency-update bot. Its `packageRules` set which updates merge unreviewed and how long each waits. | `.github/renovate.json5` |
| Runners | GitHub-hosted, and the ARC (Actions Runner Controller) pools `infra-folly` and `infra-offsite` for manual dispatches | `clusters/base/apps/arc/` |

## Continuous delivery

### Image selection

On a push to `main`, `containers.yml` normally builds only images whose watch paths change. Keep `queue: max` so a later push cannot cancel a pending build.

For a workspace image, a change only to `package.json`, `bun.lock` or `turbo.json` needs an additional check. `.github/scripts/image-affected.sh` asks `turbo ls --affected` whether that workspace changes. If Turbo cannot answer, the image builds.

### Delivery pull request

The `deliver` job creates `cd/update-digests` from `main`, updates the images in their `deploy` targets and carries over pending digests. It force-pushes the branch and enables automatic merge once checks pass.

Only the merge commit carries `[skip ci]`, so the PR runs its checks. A change to a digest in `clusters/folly/talos/netboot.json` omits the marker so `talos-images` rebuilds the boot images.

### Digest ordering and retries

Delivery skips a digest if it can prove that `main` or the open PR has a newer one.

A per-image `cd/update-<image>-digest` PR stays open until it merges or a newer delivery closes it.

> [!CAUTION]
> A workflow rerun uses the workflow from that run. A run that lacks the delivery job can open a per-image PR with an older digest.

Use `workflow_dispatch` with `images` to republish named images.

The daily run rebuilds images behind `main` and skips unreadable pins. It applies the same workspace check as on push. Both delivery and the daily check ignore digest changes when the filesystem and runtime settings match every pin.

### Build triggers

| Change or request | Result |
| --- | --- |
| PR changes how `containers.yml`'s `build` job builds images | Build every image without publishing. |
| PR changes `.github/containers.json` | Build only images whose `build` entries or `deploy` targets change. |
| `main` changes how the build job builds images | Rebuild every image. |
| `main` changes `.github/containers.json` | Build images whose `build` entries or `deploy` targets change. |
| `main` changes only `detect-containers.sh` or `image-affected.sh` | Build nothing. |
| `workflow_dispatch` with `images` | Republish the named images. |
| Change only under `clusters/` | Do not run `containers.yml`. |

### Helm charts

`.github/workflows/spindrift-charts.yml` publishes `packages/charts/crew/`, `packages/charts/kthx-engine/` and `packages/charts/kthx-app/` to GHCR, and their OCIRepository objects pin a version tag. Flux loads the other charts in `packages/charts/` from the `infra` GitRepository with `reconcileStrategy: Revision`, so it re-renders them on each commit to `main`. Under `clusters/`, Renovate skips first-party images and charts.

## Renovate

Renovate groups stable npm minor and patch updates weekly and Chainguard Node base digests weekly. Majors and 0.x updates get separate PRs. The owner reviews weekly kthx CLI and verifier updates. Keylime image pins change by hand.

Keep Cosign on 2.x. The KMS signer in `.github/workflows/kthx-engine-build.yml` uses `--tlog-upload=false`, which Cosign 3 rejects.

Renovate rebases a PR only when it conflicts with `main`. Terraform and Talos PRs rebase whenever they fall behind, because Atlantis applies the PR's own plan.

## CI checks

`.github/workflows/ci.yml` routes every pull request and push through `scripts/ci-plan.ts`, runs only the affected domain checks via `mise` and native toolchains, and reports one final `ci` gate. `.github/scripts/validation-impact.sh` mirrors the [OpenTofu](opentofu.md) and Nix impact rules for local CLI use.

| Workflow | Checks |
| --- | --- |
| `ci.yml` | Routes changed files through `scripts/ci-plan.ts` to TypeScript (skipping digest-only CD updates), Nix `flake check`, auto-discovered Go modules, Rust differential checks, shell and PowerShell checks, comment ratchet, docs and skills, Kubernetes renders and Prometheus rules, topology contract, OpenTofu roots (including module callers), Python, .NET, PBX and Talos render parity |
| `nix-build.yml` | Post-merge Nix host and image builds pushed to Cachix |

## Rules

- Put each new image on the `build` or `ignore` list, or `containers.yml` fails.
- Give a deployed image `deploy` targets. Keep the GHCR image name and `@sha256` digest together so delivery can match the pin.
- Keep the `CD_APP_ID` variable and `CD_APP_PRIVATE_KEY` secret set, or `GITHUB_TOKEN` opens the digest PR, which runs no checks and never merges.
- Keep the CD App's `<slug>[bot]` login in [`only-me.rego`](opentofu.md#rules), or Atlantis blocks every digest PR.
- Add a `go.mod` under `apps/`, `packages/` or `images/` and `scripts/ci-plan.ts` discovers and tests it automatically in `ci.yml`.
- Bump an OCI chart's `version` and its OCIRepository `ref.tag` together, or the tests in `apps/kthx-engine/test/conformance/` fail.
- Make a new OCI chart public on GHCR after its first push, or its OCIRepository fails to pull.

## Related

- [How changes ship](how-changes-ship.md)
- [Test a change](../runbooks/test-a-change.md)
