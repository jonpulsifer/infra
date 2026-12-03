---
title: Build and release decisions
description: The constraints behind the build, delivery and dependency-update pipeline, each with the file it governs.
---

These are the constraints behind first-party builds, image delivery and Renovate, each with the file it governs.

## Renovate

- Renovate groups the opentofu and d2 pins, the Atlantis image and the mate sandbox image in one PR, so a sandbox on a different d2 does not rewrite every committed SVG. `.github/renovate.json5`
- Renovate batches bumps that touch `bun.lock` or first-party and Chainguard digests into weekly or twice-weekly groups, because each bump rebuilds and redeploys every dependent image. `.github/renovate.json5`
- First-party digests sit in their own groups, so a digest review cannot hold tool bumps back. `.github/renovate.json5`
- Renovate stays on cosign 2.x. Cosign 3 rejects the flag that skips transparency-log upload, the signer is a KMS key with no log, and Kyverno 1.18 reads the 2.x keyed-signature format. `.github/renovate.json5`
- The cnpg-operator datasource offers only operator versions that a cloudnative-pg chart ships, each stamped with its first chart's time, so the release-age gate treats both alike. One PR bumps the chart and the sandbox kubectl-cnpg plugin. `.github/renovate.json5`
- Renovate ignores first-party image digests and chart versions under `clusters/`, because a Renovate digest PR races CD and can deploy an older revision after newer code. The kthx-engine verifier pin outside `clusters/` stays with Renovate and needs review. `.github/renovate.json5`
- A HelmRepository under `clusters/base/platform/` states its namespace, because Renovate ignores the kustomization and pairs the source with its HelmRelease by that namespace. `clusters/base/platform/cloudnative-pg/helm-repository.yaml`

## Continuous delivery

- CD rewrites an image digest by matching the full `ghcr.io` image string with its `sha256` suffix, so each image reference stays one literal in a manifest. `.github/containers.json` `clusters/folly/apps/pbx/switchboard.yaml` `clusters/offsite/apps/elevenlabs/switchboard.yaml` `clusters/offsite/apps/mate/voice-deployment.yaml`
- The mate sandbox image is digest-pinned, because the agent's tool calls run in it with no approval step. `clusters/offsite/apps/mate/voice-deployment.yaml`
- CD pushes without a persisted checkout token. Its merge carries `[skip ci]` and its branch commit does not, so the PR's required checks report. `.github/scripts/cd-digest-step_test.sh`
- A digest PR for the agent image that HookOS pins merges without `[skip ci]`, because `talos-images` must run. `.github/scripts/cd-digest-step_test.sh`
- Delivery PRs open and push with the continuous-delivery App token. A push by `github-actions[bot]` holds every check at `action_required`, and `--auto` never merges it. `.github/workflows/containers.yml`
- CD fingerprints an image by layer `diff_ids` and runtime config and leaves labels out, so two builds of the same files compare equal. When CD cannot prove a pin is newer, it writes the new pin. `.github/scripts/cd-digest-update.sh`
- The daily stale-image pass reports an unreadable pin as unknown and never rebuilds it, because a wrong stale verdict would roll the image every day. A pin whose content matches the newest build counts as current. `.github/scripts/cd-stale-images.sh`
- GHCR cleanup keeps every build younger than the retention window, so a reverted CD pin still resolves, and keeps only the newest few past it. The final step fails the run on any package the action could not clean. `.github/workflows/ghcr-cleanup.yml`
- Artifact Registry is staging for Cloud Run, which cannot pull the GHCR index. Images expire after a day, GHCR and Docker Hub hold every digest, and a redeploy older than a day rebuilds. `terraform/gcp/projects/trusted-builds/artifact-registry.tf`

## Workflow triggers

- A push to `main` builds only what it changed, so a build that never finishes is never retried by a later push. A daily schedule rebuilds each image pinned behind `main`. `.github/workflows/containers.yml`
- Publishing workflows use `queue: max` in place of `cancel-in-progress`, because a cancelled or evicted pending run publishes nothing and a later push does not redo it. The spindrift chart push is never cancelled. `.github/workflows/containers.yml`
- The containers workflow fetches full history for schedule and dispatch and depth 2 for pushes and pull requests, because `turbo ls --affected` diffs from the merge base. The depth is a quoted string, because GitHub expressions treat 0 as false. `.github/workflows/containers.yml`
- Image builds run on GitHub-hosted runners, because a build outgrows the lab runners' disk and hosted runners are free for a public repository. `.github/workflows/containers.yml`
- Only `main` pushes images, and the publishing events are listed so a new trigger cannot push by default. Build caches are scoped per image and ref, so PR caches never reach `main` builds. `.github/workflows/containers.yml`
- The nix workflow runs per commit on push to `main`, so a digest merge right behind a real commit does not cancel the host builds and cachix push that commit owes. `.github/workflows/nix-ci.yaml`
- The typescript validate job runs when detect fails, because a skipped validate satisfies the required check and detect is not required. A separate step fails the run when detect failed. `.github/workflows/typescript.yml`

## Change detection

- The changed-files action leaves a trailing backslash on every path but the last. The scripts strip it so exact path matches and routing patterns still work. `.github/scripts/detect-containers.sh` `.github/scripts/validation-impact.sh`
- A checkout whose root files differ from the head counts as affected, because turbo reads the lockfile and package graph from the working tree. Without a merge base turbo calls everything affected. `.github/scripts/image-affected.sh`
- Turbo reruns the kthx-engine developer pages tests on a kthx source change only when `kthx-engine#test.inputs` in `turbo.json` names that source. `apps/kthx-engine/test/web/developer-pages.test.tsx`

## Runners and test environments

- Jobs that boot a namespace sandbox, such as systemd-repart and the PBX check, set `apparmor_restrict_unprivileged_userns` to 0 on the Ubuntu runner. Without it the build dies writing `uid_map` or the check refuses to boot. `.github/workflows/node-images.yml`
- Releases in this repository are immutable, and a tag name an immutable release used is spent. Each image build is its own release, tagged with the run id, and the class table pins its URL and digest. `.github/workflows/node-images.yml`
- The fleetd Nix check runs without cgo, because vendoring drops the software-TPM simulator's C sources. The Go workflow runs the software-TPM tests with cgo. `apps/fleetd/package.nix`
- The FML differential test against fml-derive-rs skips in the Go workflow, which has no Rust binary. The Rust workflow routes both `apps/fml-ceremony` and `apps/fml-derive-rs`, so a change always compares. `apps/fml-ceremony/derive/differential_test.go`

## Images

- The runner image installs mikefarah's Go yq, the one mise installs for the repo's scripts. Ubuntu's yq package is a Python jq wrapper with different semantics. `images/actions-runner/Dockerfile`
- Tool versions in the Atlantis and mate sandbox images match the root `mise.toml` for OpenTofu and d2. The CNPG client matches the operator chart version and talosctl stays on the clusters' Talos minor. `images/atlantis/Dockerfile`
- The mate image pins turbo at 2.11.2 or later. Turbo 2.10.3 prune drops a nested lockfile entry that pi-ai needs, and the frozen install refuses it. `apps/mate/Dockerfile`
- The tally builder and runner stages share one Python image, so the virtualenv's interpreter links resolve in both. `apps/tally/Dockerfile`
- The tally OCR worker has no egress, so the layout, table and OCR models ship in the image and the Hugging Face client never reaches for the network. `apps/tally/Dockerfile.ocr`

## kthx builds and trusted-builds

- BuildKit looks up Docker Hub credentials under the legacy index URL. An entry under the `docker.io` or `registry-1.docker.io` hostname is never read, and the push fails as access denied. `apps/kthx-engine/src/adapters/build/buildkit.ts`
- Cloud Build expands `$NAME` in step fields and rejects unknown names, so the cloud build route escapes every dollar sign. `apps/kthx-engine/src/adapters/build/cloud-build.ts`
- The Developer Connect connection stays pending until a human authorizes it, and the server fills the installation fields. The service agent's secret admin grant must exist first, or creation fails with `SECRET_CREATE_PERMISSION_MISSING`. `terraform/gcp/projects/trusted-builds/developer-connect.tf`
- The kthx-engine build principal is named by the reusable workflow, so every connected repository's caller of that workflow matches it. `terraform/gcp/projects/trusted-builds/locals.tf`
- GCP never deletes a KMS key ring or key, so a destroy orphans them. The trusted-builds root imports the existing signer into the supply-chain module, and the module takes key names as variables. `terraform/gcp/projects/trusted-builds/supply-chain.tf`
