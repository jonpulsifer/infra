---
title: Secrets decisions
description: The constraints behind how secrets are encrypted, stored and delivered to hosts and workloads.
---

These are the constraints behind the lab's secrets, each with the file it governs.

## SOPS and host keys

- The bosun secrets file is shared by all bosun hosts and holds bosun's GitHub App key. Every other host secret file is scoped to its own SSH-host-derived age recipient. `.sops.yaml`
- A host decrypts SOPS files with its own SSH host key and not the shared cluster age key, so a compromised host exposes only the secrets its own file seals. Each host file holds only what that host loads. `nix/system/sops.nix`
- The full Talos secrets bundle holds the cluster's CA keys, so spore's sops file carries it only while fleetd serves control planes. A bundle sealed while nothing loads it widens what a spore compromise exposes. `nix/services/fleetd.nix`

## External Secrets stores

- Each ClusterSecretStore has its own Flux Kustomization, because a ClusterSecretStore cannot dry-run in the apply that installs its CRD. The store's audience names the cluster, from the topology. `clusters/base/flux-system/gcp-secret-manager.yaml`
- The `gcp-secret-manager` store requests tokens with the workload identity provider as audience, because Google checks the token's `aud` against the provider and refuses the API server default. `clusters/base/platform/gcp-secret-manager/cluster-secret-store.yaml`
- ClusterSecretStore ServiceAccounts are declared apart from the chart's own, because bindings name them and the chart may rename its own. No pod runs as them, and external-secrets requests tokens for the store. `clusters/base/platform/gcp-secret-manager/service-account.yaml`
- The datastore store names the API server as `kubernetes.default.svc`, because the bare `kubernetes.default` default is not a SAN on these API servers. `clusters/base/platform/kthx-engine-datastore-store/cluster-secret-store.yaml`

## Refresh and rotation

- ExternalSecrets refresh hourly. A `refreshInterval` of 0 fetches once, so a credential rotated in the vault never reaches the pod. `clusters/offsite/apps/mate/external-secret.yaml`
- The owner creates the tally 1Password item by hand. The ExternalSecret reads every field, so missing optional fields render empty, and rotating the keyring adds a version before it retires the old one. `clusters/folly/apps/tally/external-secret.yaml`

## 1Password items

- 1Password Connect adds the category template fields ahead of the caller's, and one is concealed. The kthx engine therefore does not read the first labelled or first concealed field as its own value. `apps/kthx-engine/test/harness/fakes/onepassword-connect.ts`
- A GitHub App key is stored in a custom field as `base64 -w0`, because 1Password Connect returns a Password item's `password` with no value and a concealed field holds one line. `clusters/offsite/apps/mate/external-secret.yaml`
- The 1Password escrow item for a Tailscale OAuth client uses a write-only password, so state holds no second copy of the key. `terraform/network/tailscale/oauth_clients.tf`

## Keeping secrets out of charts and logs

- kthx keys arrive through `envFromSecret` from an ExternalSecret and not through chart values. Chart values are public, and a key the chart generates rotates on every upgrade. `packages/charts/kthx/values.yaml`
- Prowler requires `envFromSecret` because `DJANGO_SECRETS_ENCRYPTION_KEY` is the only key to the stored cloud credentials, and a chart-generated key rotates on every upgrade. `packages/charts/prowler/values.yaml`
- Tronbyt keeps the database password out of `DB_DSN` because the server logs `DB_DSN` at startup. pgx reads the password from `PGPASSWORD`. `clusters/folly/apps/tronbyt/deployment.yaml`

## Hardware keys

- OpenBao's HSM seal reads its PIN from `BAO_HSM_PIN`, and the config file is in the Nix store, so systemd hands the PIN to a start shim as a credential. `nix/services/openbao.nix`
- The YubiKey scripts store the PIN, PUK and management key in 1Password and the host's SOPS file before the card changes. A failure after that point loses no secret. `scripts/yubikey.sh`
