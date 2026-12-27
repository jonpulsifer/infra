---
name: onboard-repo
requires: [bash, grant:github]
resources: []
description: Import an authorized repository with its history and rewire its consumers in this monorepo.
---

# Import a repository

1. Verify that the source and its full history may be published here. Check the source revision, an unused destination under `apps/`, `packages/` or `images/`, and a clean feature branch. Stop if history needs filtering.
2. Find consumers with `git grep -F '<owner>/<repo>'`. Fetch the reviewed revision without tags, verify its SHA, then use `git subtree add --prefix=<destination> <verified-sha>` without `--squash`.
3. Rewire imports, workflows, Nix inputs and image builds. Nested workflows do not run. Classify Dockerfiles in `.github/containers.json` per `docs/platform/build-and-release.md`.
4. Check remaining references, run `mise run pr:preflight --json` and the suggested checks. Use a merge commit for the PR to keep the imported history. Leave the source repository alone.
