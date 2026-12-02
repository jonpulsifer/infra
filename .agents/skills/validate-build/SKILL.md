---
name: validate-build
description: >-
  Check that a change validates before you commit: Nix evaluation and host
  builds, Kubernetes renders, OpenTofu validation, TypeScript, shell, and the
  wiki. Use after editing nix/, clusters/, terraform/, apps/, packages/ or
  docs/, and before opening a PR.
metadata:
  runbook: docs/runbooks/test-a-change.md
  wiki: https://wiki.lolwtf.ca/runbooks/test-a-change/
---

# Validate a build

The procedure is `docs/runbooks/test-a-change.md`. Its table maps each kind of
change to the local command and the CI workflow that runs it. These notes cover
what an agent needs beyond it.

## Notes

- Run only the rows your change touches. `mise tasks ls` lists every task, and
  a task encodes the right binary: `tofu`, never `terraform`.
- A PR whose checks are all green can have run nothing. Each workflow starts
  only for the paths in its filter. Read which jobs ran before you call a
  change tested.
- `nix flake check` evaluates every host and builds nothing. `nix-ci.yaml`
  builds only after a merge to `main`. Do not build a host closure in WSL or
  in a sandbox.
- `mise run k8s:render-apps` renders both clusters. It also runs
  `helm template` on each in-repo chart that a rendered HelmRelease names, with
  that release's values. Run it for a chart change too. It names and skips a
  chart from a `HelmRepository` or an `OCIRepository`.
- No `mise` render task runs Flux's `postBuild` substitution. The
  `kubernetes-gitops` skill names the command that does.
- `mise run docs:check` also resolves every `docs/…md` path and wiki URL named
  in a skill or an alert rule. Run it after you rename a page.
- In a fresh checkout, run `bun install --frozen-lockfile` from the root
  before TypeScript checks if workspace dependencies are absent and registry
  access is allowed. `mise run check` covers shell scripts, not TypeScript.
- When a mate profile changes its model, check `apps/mate/test/mate-support.ts`.
  Startup resolves every profile model, including in the faux integration rigs.
  Their providers share one scripted reply sequence. Run the affected integration
  tests with a disposable Postgres server through `MATE_TEST_DATABASE_URL`;
  use CI for those tests if no test server is available locally.
- A rerun of a TypeScript job can replay Turbo's cached output, so a green
  rerun proves nothing new.
- Report the checks that ran and the checks you skipped.
