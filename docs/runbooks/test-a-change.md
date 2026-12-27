---
title: Test a change
description: Run the local check for each kind of change before you open a pull request, with the CI workflow that runs the same check.
---

Use this runbook before you open a pull request. It gives the local command for each kind of change and the CI workflow that runs the same check.

> [!NOTE]
> `.github/workflows/ci.yml` routes every pull request through `scripts/ci-plan.ts` and reports a single `ci` gate check.

## Before you start

- On a workstation, run `mise reshim` and `bun install --frozen-lockfile` from the repository root. A Crew worker already has the tools for `mise run ts:ci`.
- For a Nix change, run `mise run devshell`.
- `mise tasks ls` lists every task. If a task exists for a check, use the task.

## Test the change

| You changed | Command | CI job / workflow |
| --- | --- | --- |
| `docs/`, a `.md` file, or `.agents/` | `mise run check:docs` | `ci.yml` (`docs`), `wiki.yml` on `main` |
| `.agents/skills/` | `mise run check:skills` (catalog and offline fixtures) | `ci.yml` (`skills`) |
| `nix/`, `flake.nix`, `flake.lock`, or a topology JSON file | `mise run nix:check` | `ci.yml` (`check`), `nix-build.yml` on `main` |
| `clusters/` or `packages/charts/` | `mise run check:k8s` | `ci.yml` (`k8s`) |
| One directory under `clusters/<site>/` with a `kustomization.yaml` | `kubectl kustomize clusters/<site>/<dir>` | None |
| `clusters/<site>/config/cluster-topology.json` | `mise run check:topology` | `ci.yml` (`topology`) |
| A `.tf`, `.tf.json`, `.tftest.hcl`, or `.terraform.lock.hcl` file | `mise run check:tf`, plus [Apply an OpenTofu change](apply-an-opentofu-change.md) | `ci.yml` (`terraform`) |
| TypeScript in `apps/` or `packages/` | `mise run ts:ci` for the full suite or `mise run ts:check` for typecheck and lint | `ci.yml` (`validate`) |
| A Go module in `apps/`, `packages/`, or `images/` | `mise run check:go -- <dir>` | `ci.yml` (`go`) |
| `apps/fml-pki/` or `terraform/pki/certs/` | `mise run pki:verify` | `ci.yml` (`pki-verify`) |
| `apps/fml-derive-rs/` or `apps/fml-ceremony/` | `mise run check:rust` | `ci.yml` (`rust`) |
| Python under `apps/keylime-policy/`, `apps/radio-folly/`, or `scripts/` | `mise run check:python` | `ci.yml` (`python`) |
| .NET under `apps/lookout/` or `apps/helm/windows/` | `mise run check:dotnet` | `ci.yml` (`dotnet`), `lookout.yml` for MSI |
| A shell or PowerShell script | `mise run check:shell` | `ci.yml` (`shell`) |
| `scripts/ci-plan.ts` or `.github/scripts/validation-impact.sh` | `bun test scripts/ci-plan.test.ts` and `mise run validation-impact:test` | `ci.yml` (`terraform-fmt`) |
| `.github/scripts/cd-*.sh`, `.github/scripts/detect-containers.sh`, `.github/scripts/image-affected.sh`, `.github/containers.json` or `.github/workflows/containers.yml` | `mise run cd-digest:test` | `containers.yml` |

1. List the files that the branch changes.

   ```bash
   git diff --name-only main...HEAD
   ```

   Result: One changed file on each line.

2. Find the Nix check and the OpenTofu directories that CI checks for these files.

   ```bash
   git diff --name-only main...HEAD | .github/scripts/validation-impact.sh targets
   ```

   Result: `nix:flake-check`, one `terraform:<dir>` line for each root or module that the change affects, or no output.

3. For each row of the table that matches a changed file, run its command from the repository root.

   Result: Each command completes without an error. `docs:check` prints `ok` after each check.

4. If you changed `docs/`, search the pages for secret values.

   ```bash
   grep -rn -i -E -e 'BEGIN [A-Z ]*PRIVATE KEY' -e '(password|secret|token) *[:=] *[^ <$]' docs
   ```

   Result: Each line that can hold a secret.

5. Make sure that no line from step 4 holds a secret value.

## Test TypeScript on a worker

Run `mise run ts:ci` from the repository root. It checks Bun against `package.json`, installs from `bun.lock`, then runs lint, typecheck, build and tests. Turbo runs one test package at a time to limit CPU contention. Package test commands and timeouts match CI.

For a focused check after dependency installation, run `mise run ts:test -- ./packages/pi-store-postgres/test/faults.test.ts`.

Both tasks use `scripts/with-test-postgres.sh`. It starts a disposable PostgreSQL 18 server on loopback, overrides all three test database URLs and removes the database on exit. No Docker socket or shared database is necessary. On a workstation, put the PostgreSQL 18 server tools on `PATH` and run as a non-root user.

## If something goes wrong

| Symptom | Cause | Action |
| --- | --- | --- |
| `docs:check` prints `MISSING` and a path. | A page names a repository path that does not exist. | Correct the path in the page. |
| `docs:check` prints `BROKEN`, a file and a wiki reference. | The file points at a page path that the wiki does not serve. The wiki has no redirects. | Point the reference at the current path of the page. |
| `docs:check` prints `past tense in docs`. | A page describes history. | Describe the current state. |
| `mise run ts:ci` reports a Bun version mismatch. | The worker image and checkout disagree. | Check `packageManager` in `package.json`. Use a fresh worker with the matching image. |
| `mise tasks ls` exits with an error. | mise does not trust the configuration of the checkout. | Run `mise trust`. |

## Related

- [Apply an OpenTofu change](apply-an-opentofu-change.md): the OpenTofu checks and the Atlantis apply.
- [Apply a Kubernetes change](apply-a-kubernetes-change.md): the Flux path.
- [Deploy a NixOS host](deploy-a-nixos-host.md): deploy a host after the checks pass.
- [Build and release](../platform/build-and-release.md): CI routing and the workflows.
