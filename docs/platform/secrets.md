---
title: Secrets
description: Where secrets are stored, what decrypts them, and how they reach hosts and workloads.
---

Hosts and workloads get secrets from SOPS files in git, the `homelab` 1Password vault and GCP Secret Manager.

## Parts

| Part | Job | Where it runs |
| --- | --- | --- |
| SOPS | Encrypts the values in `*.sops.yaml` files | Your machine |
| Flux | Decrypts `clusters/**/*.sops.yaml` when it applies them | Each cluster |
| sops-nix | Decrypts `nix/secrets/<host>.sops.yaml` at activation | NixOS hosts |
| 1Password | Holds long-lived secrets and recovery copies | The `homelab` vault |
| External Secrets Operator (ESO) | Copies values from a store into Kubernetes Secrets | Each cluster |
| [OpenBao](#openbao) | The lab's online CA and secrets server, sealed by a YubiKey | forge |
| OpenBao on folly | A secrets server with no consumers, unsealed by GCP KMS | folly |

## Keys and recipients

SOPS encrypts with age, a file-encryption tool. An age recipient is a public key that SOPS encrypts a file to, and the matching private key decrypts the file.

- Every SOPS file lists the operator key, the owner's age key. Its private half is in `~/.config/age/keys.txt` and the 1Password item `sops homelab age key`.
- Flux reads the operator key from the Secret `sops-age` in `flux-system`. Git does not declare that Secret.
- `nix/system/sops.nix` decrypts with the host’s SSH key. `ssh-to-age` derives the host recipient from its public key. Encrypt only what that host needs.
- Keep `fleetd/bundle` out of spore’s SOPS file unless `homelab.fleetd.controlPlanes` is on. The bundle contains the cluster CA keys.
- `nix/secrets/bosun.sops.yaml` has oldschool, a Talos node, as its host recipient. No host configuration reads it.
- In `clusters/`, SOPS encrypts only `data` and `stringData`.

## Task credentials

The owner provisions the task identity and handles key recovery. A task can encrypt a new SOPS file with public recipients from `.sops.yaml`. To edit an existing file or change recipients, it needs a matching private identity. Without one, ask the owner to perform that step. Never retrieve the operator key or borrow a cluster Secret.

Run `.agents/skills/credential-readiness/check.sh` after an automation lookup fails. It checks metadata for `homelab` by default or one explicit `OP_VAULT` (Connect probe: ID only; CLI: name or ID). Connect uses `OP_CONNECT_HOST` and `OP_CONNECT_TOKEN`; a standalone service account uses `OP_SERVICE_ACCOUNT_TOKEN`. Use only the identity the owner supplies. A Connect response of 403 or 404 means the endpoint answers but the vault is not visible or does not exist. Ask the owner to verify the target and scope, not to add another token. An item-only grant can work without metadata access. Success proves neither item access nor SOPS decryption.

## Stores

Each ClusterSecretStore has a separate Flux Kustomization. Flux cannot dry-run the store until the ESO custom resource definition exists.

| Store | Reads from | Authenticates with |
| --- | --- | --- |
| `onepassword-connect` | The `homelab` vault, through 1Password Connect | A Connect token from a SOPS file |
| `gcp-secret-manager` | kthx App config in Secret Manager in `bluenose` | [Workload identity](pki.md#workload-identity) |
| `kthx-datastores` | The credentials of kthx Datastores | A ServiceAccount that reads Secrets in `kthx-datastores` |

## OpenBao

OpenBao on [forge](../hosts/forge.md) holds the FML root, its subordinate CAs and runtime secrets. See [PKI](pki.md). The UI and API at `https://forge.lolwtf.ca:8200` use a Let’s Encrypt certificate. Raft stores the data in `/var/lib/openbao`.

OpenBao unseals locally through `pkcs11` with the RSA key in YubiKey slot 9d. systemd supplies the PIN as a credential for `BAO_HSM_PIN`. Keep it out of the configuration in the Nix store.

`scripts/openbao-yubikey.sh` imports the key from `openbao-unseal-key` in 1Password. The recovery keys are in `openbao-forge`. See [Initialize OpenBao](../runbooks/initialize-openbao.md).

After unseal and once a day, `openbao-config.service` applies the PKI, roles, policies and Kubernetes authentication from git. `scripts/openbao-config-token.sh` creates the token for `openbao/config-token` in forge’s SOPS file. See [Configure OpenBao's PKI](../runbooks/configure-openbao-pki.md).

The root and issuing CA keys stay in OpenBao. [Restore OpenBao](../runbooks/restore-openbao.md) requires both the nightly Raft snapshot in Garage’s `openbao` bucket and the escrowed unseal key.

The API is open to the Anchor network, folly's nodes and pods, and the tailnet. Prometheus on folly scrapes `/v1/sys/metrics` with no token, and `clusters/folly/monitoring/forge.yaml` alerts when the unit is down or the server is sealed.

## Rules

- Keep a recovery copy of each host secret in a `homelab` item titled `<host> <thing>`. If the operator key and the host key are lost, SOPS cannot decrypt the file.
- Set `refreshInterval: 1h` on ExternalSecrets. A value of `0` fetches once and misses rotations in the vault.
- Give kthx and Prowler stable keys through `envFromSecret`, outside public chart values. Replacing Prowler’s encryption key makes stored cloud credentials unreadable.
- Before changing a YubiKey, escrow the new PIN, PUK and management key in 1Password and host SOPS as `scripts/yubikey.sh` does.
- Declare no secret from a new host file before the file lists the host recipient, or the deploy fails.
- Replace the operator key in `.sops.yaml`, every SOPS file, both `sops-age` Secrets and 1Password, or Flux cannot decrypt.

## Where it lives

- `.sops.yaml`: the recipients for each path
- `nix/secrets/`: the host SOPS files
- `clusters/base/platform/`: ESO, 1Password Connect and the stores
- `nix/services/openbao.nix`, `nix/services/yubikey-piv.nix` and `scripts/openbao-yubikey.sh`: OpenBao on forge and its unseal key
- `nix/services/openbao-config.nix`, `nix/services/openbao/`, `scripts/openbao-config-token.sh` and `scripts/openbao-approle-secret.sh`: the PKI and the AppRoles inside it, the token that puts them there, and a service's secret ID

## Related

- [Manage SOPS secrets](../runbooks/manage-sops-secrets.md)
- [Initialize OpenBao](../runbooks/initialize-openbao.md)
- [PKI](pki.md)
