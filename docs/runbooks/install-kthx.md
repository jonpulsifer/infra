---
title: Install kthx
description: Install the kthx engine on the Old School cluster, from the OpenTofu roots to household sign-in.
---

Use this runbook to install the kthx engine on the Old School cluster, or to rebuild it. The engine is the `web` and `reconciler` processes of `apps/kthx-engine/` and their database. [kthx](../apps/kthx.md#use-it) lists the live addresses.

## Before you start

- Get Atlantis access ([Apply an OpenTofu change](apply-an-opentofu-change.md)), the operator age key ([Manage SOPS secrets](manage-sops-secrets.md)), and Old School access ([Get cluster admin access](get-cluster-admin-access.md)).
- Use the household admin login named by `KTHX_ENGINE_OWNER_LOGIN` in `clusters/offsite/apps/kthx-engine/helm-release.yaml`. Passkeys are scoped to `hostname` (`crew.kthx.dev`).
- `<public-hostname>` is the `KTHX_ENGINE_PUBLIC_HOSTNAME` value in `helm-release.yaml`. The Cloudflare tunnel forwards the GitHub webhook and `/mcp` to it.
- For another namespace, change `spindrift` in `namespace.yaml` and on each line that this command prints:

  ```bash
  git grep -n -e 'spindrift:spindrift' -e 'namespace: spindrift$' -e 'spindrift\.spindrift\.svc'
  ```

  Then change the `spindrift` subject in the `KubeAuthenticationConfig` of `clusters/folly/talos/patches.tf` and `clusters/offsite/talos/patches.tf`, which Atlantis applies.

## Declare the installation

`clusters/offsite/apps/kthx-engine/` is the installation, and `packages/charts/kthx-engine/values.yaml` describes its values. A Target is where kthx deploys built apps.

1. In `helm-release.yaml`, set `hostname` to `crew.kthx.dev`, `ingress.enabled` to `true`, and declare the concise `installation` block (clusters, GCP region/artifacts project, Cloudflare/Vercel connectors, DNS zone reach policy, build routes, and target order).

   The chart renders `.Values.installation` into a read-only ConfigMap mounted at `/etc/kthx/installation.yaml` and sets `KTHX_ENGINE_INSTALLATION_PATH`. Stakater Reloader restarts the pods when the ConfigMap changes.

   The `kthx-apps` Gateway routes `crew.kthx.dev` directly to `kthx-engine-web`. `kthx-engine` proxies `/api/mate/*`, `/talk`, and `/api/kthx-sites/*` in-process.

2. Make sure each Kubernetes Target cluster declares an Apps Gateway and binds the Target ClusterRoles.

   Old School declares both in `gateway.yaml` and `target-rbac.yaml`, and Folly in `clusters/folly/apps/kthx-engine-target/`.

## Write the installation Secret

`secret.sops.yaml` is the Secret `kthx-engine-env`. The engine reads each key below under its `KTHX_ENGINE_` name only, and `secret.sops.yaml` keys each value that way.

| Key | Value |
| --- | --- |
| `KTHX_ENGINE_CREDENTIAL_KEYRING` | Encrypts stored credentials |
| `KTHX_ENGINE_GITHUB_APP_ID`, `KTHX_ENGINE_GITHUB_APP_PRIVATE_KEY`, `KTHX_ENGINE_GITHUB_WEBHOOK_SECRET` | Optional. Adopts a GitHub App |
| `KTHX_ENGINE_VERCEL_TOKEN`, `KTHX_ENGINE_CLOUDFLARE_TOKEN` | Optional. Vercel and Cloudflare Pages tokens |

> [!WARNING]
> The chart keeps the CNPG Cluster `spindrift-db` after an uninstall. A new keyring cannot open the credentials in it.

1. Find out if the database exists.

   ```bash
   kubectl --context offsite -n spindrift get cluster.postgresql.cnpg.io spindrift-db
   ```

   Result: `NotFound` for a new installation.

> [!WARNING]
> Step 2 prints a secret. Do not run it through an agent or in a logged terminal.

2. If the database does not exist, make a keyring.

   ```bash
   bun -e "const k=require('crypto').randomBytes(32).toString('base64url');console.log(JSON.stringify({active:'k1',keys:{k1:k}}))"
   ```

   If it exists, keep the keyring. To rotate it, add a new `active` key and keep the others.

   Result: A JSON line with `active` and `keys`.

3. Open the Secret in your editor.

   ```bash
   SOPS_AGE_KEY_FILE=~/.config/age/keys.txt sops clusters/offsite/apps/kthx-engine/secret.sops.yaml
   ```

4. Set each key under `stringData`. Save the file and close the editor.

   Result: sops encrypts the file again.

5. Open a pull request with these changes.

## Apply the OpenTofu roots

The roots `terraform/gcp/projects/bluenose/` and `terraform/gcp/projects/trusted-builds/` need resources from each other. Apply them in three phases.

1. Comment `atlantis plan -d terraform/gcp/projects/trusted-builds` on the pull request.

   Result: Atlantis comments the plan.

> [!CAUTION]
> On a new installation, the first trusted-builds apply fails with HTTP 400, because bluenose has no `kthx-engine-controller` service account yet.

2. Comment `atlantis apply -d terraform/gcp/projects/trusted-builds`.

   Result: The controller grants fail. The apply creates the attestor and imports the KMS keys.

3. Do steps 1 and 2 for `terraform/gcp/projects/bluenose`.

   Result: The apply creates `kthx-engine-controller`.

4. Do steps 1 and 2 for `terraform/gcp/projects/trusted-builds` again.

   Result: Atlantis merges the pull request.

## Make sure the installation runs

1. Make sure the installation is ready.

   ```bash
   flux --context offsite get sources oci -n spindrift
   flux --context offsite get helmreleases -n spindrift
   kubectl --context offsite -n spindrift get cluster.postgresql.cnpg.io spindrift-db
   kubectl --context offsite -n spindrift get deploy,job
   ```

   Result: `READY` is `True`, the Cluster is healthy, the `spindrift-migrate-*` Job is `Complete`, and then both Deployments are `1/1`.

## Verify discovered connectors

The reconciler inspects Kubernetes clusters, GCP, Cloudflare, and Vercel continuously using the credentials mounted in the pod. No onboarding wizard or manual JSON restore step is required.

1. Open `https://crew.kthx.dev/settings/targets` to inspect each discovered Target, its health, and its prerequisites checklist.
2. Open `https://crew.kthx.dev/settings/build` to inspect source buckets, artifact registries, and build routes (including Bosun pool health).

## Claim the console

The console is reachable only on the private LAN/Tailscale address (`crew.kthx.dev`), and `cf-connecting-ip` requests are refused. The first visitor to claim an unclaimed installation (or one whose owner has no passkey for the current hostname) becomes the owner.

1. Open `https://crew.kthx.dev/`.
2. Select "Claim & create passkey" and register a passkey in the browser.
3. Household members join later from an admin-issued invite link.

To add or remove passkeys, open `/auth/passkeys` and sign in. Verify with an existing passkey. Add a replacement before removing the last one.

To reset owner access after losing every owner passkey, run:

```bash
kubectl --context offsite -n kthx-engine exec deploy/kthx-engine-web -- bun run src/auth/reset-owner.ts
```

This clears the owner's passkeys and browser sessions while keeping household member accounts and agent tokens intact, then reopens the claim button on `https://crew.kthx.dev/`.

## Connect GitHub and Targets

1. If Repositories shows "Create the App on GitHub", select it. Create the App on GitHub.
2. If you adopt an App, select "Active" under Webhook in its GitHub settings.

   Use `https://hooks.kthx.dev/github` and `KTHX_ENGINE_GITHUB_WEBHOOK_SECRET`.

> [!CAUTION]
> A private GitHub App installs only on its owner account. A public App cannot become private while another account has it installed.

3. If a repository belongs to another account, select "Make public" in the App's Advanced settings.
4. Select "Install on GitHub". Connect each repository in **Settings → Repositories** and each Target in **Settings → Deployment targets**.

## If something goes wrong

| Symptom | Cause | Action |
| --- | --- | --- |
| A credential fails with "cannot be opened by this keyring". | The keyring lost its key. | Restore that key. |
| You lose every owner passkey. | No enrolled passkey matches the current console hostname. | Run `kubectl --context offsite -n kthx-engine exec deploy/kthx-engine-web -- bun run src/auth/reset-owner.ts`, reload `https://crew.kthx.dev/`, and select "Claim & create passkey". |

## Related

- [Built apps](../apps/kthx/built-apps.md)
- [Ownership and security](../apps/kthx/security.md)
- [Operate Postgres](operate-postgres.md)
- [Connect an agent to kthx](connect-an-agent-to-kthx.md)
