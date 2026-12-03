---
title: OpenTofu and Atlantis decisions
description: The constraints behind the OpenTofu roots, CI and the Atlantis server, each with the file it governs.
---

These are the constraints behind OpenTofu and Atlantis, each with the file it governs.

## Providers

- Renovate skips unifi provider versions 0.56.0 and 0.56.1. They fail every plan against state from 0.55.0, because they add an identity schema field without a version bump. `.github/renovate.json5`
- The Argo CD provider needs `GRPC_ENFORCE_ALPN_ENABLED=false` in its environment to connect through the local config, because of an upstream gRPC ALPN enforcement bug. `terraform/argo/requirements.tf`

## CI

- Branch protection rejects bot pushes, so OpenTofu formatting is a CI check and not an auto-fix. Authors run `mise run tf:fmt` and `tf:docs` themselves. `.github/workflows/terraform.yml`

## Autoplan

- Atlantis lists each Talos project with the files its root reads outside its directory, because a change to only one of those files matches no autoplan pattern. `atlantis.yaml`
- Listing projects turns directory autodiscovery off, so `autodiscover` is enabled to keep planning every other root. `atlantis.yaml`
- The autoplan list covers `conf` and `hujson` files that `file()` reads, scoped under `terraform/`. Without that entry a policy-only or conf-only edit plans nothing and the PR still goes green. `clusters/offsite/apps/atlantis/helm-release.yaml`
- Atlantis plans every directory that holds a match and fails where no Terraform exists, so the globstar needs two path segments before the file. `clusters/offsite/apps/atlantis/helm-release.yaml`

## Atlantis runtime

- Atlantis uses the OpenTofu binary in its image and does not download one. A download picks the newest release that matches a root's `required_version`, so a new release would change every plan without a commit. `clusters/offsite/apps/atlantis/helm-release.yaml`
- Atlantis runs OpenTofu for every root, because `terraform/pki` needs the OpenTofu `tls` provider fork, which exists only on the OpenTofu registry. The setting is server-wide because the server-side repos config has no per-project distribution. `clusters/offsite/apps/atlantis/helm-release.yaml`
- Atlantis sets `GRPC_ENFORCE_ALPN_ENABLED` to `false` so the Argo CD provider can connect through the ingress. `clusters/offsite/apps/atlantis/helm-release.yaml`
- Atlantis has a 600-second termination grace period. It drains on SIGTERM by finishing the command in flight, and an earlier kill strands the state lock in the GCS bucket. `clusters/offsite/apps/atlantis/helm-release.yaml`
