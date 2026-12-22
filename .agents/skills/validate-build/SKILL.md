---
name: validate-build
requires: [bash]
description: >-
  Check that a change validates before you commit: Nix evaluation and host
  builds, Kubernetes renders, OpenTofu validation, TypeScript, shell, and the
  wiki. Use after editing nix/, clusters/, terraform/, apps/, packages/ or
  docs/, and before opening a PR.
metadata:
  runbook: docs/runbooks/test-a-change.md
  wiki: https://docs.kthx.dev/runbooks/test-a-change/
---

# Validate a build

Use `mise run pr:preflight --json` for suggested tasks and targets. Run the
applicable rows in `docs/runbooks/test-a-change.md`. Report what ran and what
did not. Check the actual CI jobs: path filters can skip a workflow and Turbo
can replay a cache hit.

- `nix flake check` evaluates hosts. Leave host builds to CI.
- `mise run k8s:render-apps` renders both clusters and local charts, not remote
  charts or Flux substitutions. See `docs/runbooks/apply-a-kubernetes-change.md`.
