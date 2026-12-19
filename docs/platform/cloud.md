---
title: Cloud accounts
description: The Google Cloud projects, Cloudflare zones and Google Workspace domain that OpenTofu declares, and what each one is for.
---

The lab has three cloud accounts: a Google Cloud organization, a Cloudflare account and a Google Workspace domain. kthx, public DNS and cluster workload identity depend on them. [OpenTofu](opentofu.md) declares all three, and Atlantis applies them from pull requests.

## Google Cloud

The organization root declares folders, projects, budgets, policies, custom roles and IAM. The Google providers of most roots impersonate the `terraform` service account in `homelab-ng`.

| Project | What it is for |
| --- | --- |
| `homelab-ng` | OpenTofu state, Firestore, [oldboy](../hosts/oldboy.md), KMS unseal key for [OpenBao](secrets.md#openbao) on folly, Prowler identity, [Crew](../apps/mate.md) backups, [SPIRE](identity.md) test bucket and workload identity pools |
| `bluenose` | [kthx](../apps/kthx.md) storage, identities and Secret Manager. It is the default Vessel for [Apps](../apps/kthx/built-apps.md). |
| `trusted-builds` | The supply chain of kthx Apps. It has the signing key, the Binary Authorization attestor, a staging registry and the Developer Connect link to GitHub. |
| `lolcorp` | Holds the org policies a Google Workspace BigQuery export needs. Nothing runs in it. |
| `wishin-app` | Holds the Firebase resources declared in `terraform/gcp/projects/wishin-app/`. The wishin.app site's data is in Neon Postgres. |
| `jonpulsifer` | The owner's `jonpulsifer` bucket and a `dotfiles` Cloud Source repository. |

NixOS instances in `terraform/gcp/projects/homelab-ng/compute.tf` boot with Secure Boot off. The cloud firmware does not trust the NixOS bootloader.

## Cloudflare

The Cloudflare root declares the zones, the Cloudflare Tunnels that [Ingress and DNS](network/ingress-and-dns.md) describes, and the Pages projects of `docs.kthx.dev` and `oidc.lolwtf.ca`.

| Zone | What it is for |
| --- | --- |
| `lolwtf.ca` | Lab hosts, cluster services and API servers, the wiki redirect, and the cluster OIDC documents |
| `lolwtf.dev` | The default zone for App names (`KTHX_ENGINE_DOMAIN`) |
| `kthx.dev` | [kthx](../apps/kthx.md) at the apex, [the wiki](../apps/wiki.md) at `docs.kthx.dev`, and quick sites at `<name>.kthx.dev` |
| `clankerbanker.ca` | [clankerbanker](../apps/clankerbanker.md) |
| `embarrassing.ca` | App names |
| `pulsifer.ca` | [pulsifer.ca](../apps/pulsifer-ca.md) on GitHub Pages, and mail on Google Workspace |
| `wishin.app` | wishin.app on Vercel, and App names |

## Google Workspace

The Workspace root declares the `pulsifer.ca` domain, its alias `pulsifer.dev`, the owner's user, a `terraform` user and an `agent` user. Its `cloud@pulsifer.ca` group holds Owner and the organization admin roles in Google Cloud. The group's members include the `agent` user and the `terraform` service account.

## Rules

- Create a project in `terraform/gcp/organization/projects.tf`, or it has no folder, billing account or deletion lien. Then give it a root.
- The organization blocks new service account keys. For Kubernetes federation, project a token for the workload identity provider. GCP rejects the default API server audience.
- Keep a new App zone in step with the external-dns and cert-manager lists in [Ingress and DNS](network/ingress-and-dns.md), or its names do not resolve.

## Where it lives

- `terraform/gcp/organization/`: the organization
- `terraform/gcp/projects/<project>/`: the project roots
- `terraform/network/cloudflare/`: the Cloudflare account
- `terraform/google-workspace/`: Google Workspace

## Related

- [OpenTofu and Atlantis](opentofu.md)
- [PKI](pki.md)
