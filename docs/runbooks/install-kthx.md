---
title: Install kthx
description: Install the kthx engine on the Old School cluster, from the OpenTofu roots to household sign-in.
---

Use this runbook to install the kthx engine on the Old School cluster, or to rebuild it. The engine is the `web` and `reconciler` processes of `apps/kthx-engine/` and their database. [kthx](../apps/kthx.md#use-it) lists the live addresses.

## Before you start

- Get Atlantis access ([Apply an OpenTofu change](apply-an-opentofu-change.md)), the operator age key ([Manage SOPS secrets](manage-sops-secrets.md)), and Old School access ([Get cluster admin access](get-cluster-admin-access.md)).
- Use the household admin login named by `KTHX_ENGINE_OWNER_LOGIN` in `clusters/offsite/apps/kthx-engine/helm-release.yaml`. The fallback passkey uses kthx's `control.host` in `clusters/offsite/apps/kthx/helm-release.yaml`.
- `<public-hostname>` is the `KTHX_ENGINE_PUBLIC_HOSTNAME` value in `helm-release.yaml`. The Cloudflare tunnel forwards the GitHub webhook and `/mcp` to it.
- For another namespace, change `spindrift` in `namespace.yaml` and on each line that this command prints:

  ```bash
  git grep -n -e 'spindrift:spindrift' -e 'namespace: spindrift$' -e 'spindrift\.spindrift\.svc'
  ```

  Then change the `spindrift` subject in the `KubeAuthenticationConfig` of `clusters/folly/talos/patches.tf` and `clusters/offsite/talos/patches.tf`, which Atlantis applies.

## Declare the installation

`clusters/offsite/apps/kthx-engine/` is the installation, and `packages/charts/kthx-engine/values.yaml` describes its values. A Target is where kthx deploys built apps.

1. In `helm-release.yaml`, set `hostname` to `<hostname>` and `ingress.enabled` to `false`.

   kthx's `kthx-control` route is the console's edge. `control.console` in `clusters/offsite/apps/kthx/helm-release.yaml` names this Service, and `kthx-route-grant.yaml` admits the route.

2. Make sure each Kubernetes Target cluster declares an Apps Gateway and binds the Target ClusterRoles.

   Old School declares both in `gateway.yaml` and `target-rbac.yaml`, and Folly in `clusters/folly/apps/kthx-engine-target/`.

## Write the installation Secret

`secret.sops.yaml` is the Secret `kthx-engine-env`. The engine reads each key below under its `KTHX_ENGINE_` name only, and `secret.sops.yaml` keys each value that way.

| Key | Value |
| --- | --- |
| `KTHX_ENGINE_ENROLMENT_TOKEN` | Claims the installation |
| `KTHX_ENGINE_CREDENTIAL_KEYRING` | Encrypts stored credentials |
| `KTHX_ENGINE_GITHUB_APP_ID`, `KTHX_ENGINE_GITHUB_APP_PRIVATE_KEY`, `KTHX_ENGINE_GITHUB_WEBHOOK_SECRET` | Optional. Adopts a GitHub App |
| `KTHX_ENGINE_VERCEL_TOKEN`, `KTHX_ENGINE_CLOUDFLARE_TOKEN` | Optional. Vercel and Cloudflare Pages tokens |

> [!WARNING]
> A copied enrolment token lets its holder claim the installation. Make a new token for each installation.

> [!WARNING]
> The chart keeps the CNPG Cluster `spindrift-db` after an uninstall. A new keyring cannot open the credentials in it.

1. Find out if the database exists.

   ```bash
   kubectl --context offsite -n spindrift get cluster.postgresql.cnpg.io spindrift-db
   ```

   Result: `NotFound` for a new installation.

> [!WARNING]
> Steps 2 and 3 print secrets. Do not run them through an agent or in a logged terminal.

2. If the database does not exist, make a keyring.

   ```bash
   bun -e "const k=require('crypto').randomBytes(32).toString('base64url');console.log(JSON.stringify({active:'k1',keys:{k1:k}}))"
   ```

   If it exists, keep the keyring. To rotate it, add a new `active` key and keep the others.

   Result: A JSON line with `active` and `keys`.

3. Make an enrolment token.

   ```bash
   bun -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
   ```

   Result: A 43-character base64url string.

4. Open the Secret in your editor.

   ```bash
   SOPS_AGE_KEY_FILE=~/.config/age/keys.txt sops clusters/offsite/apps/kthx-engine/secret.sops.yaml
   ```

5. Set each key under `stringData`. Save the file and close the editor.

   Result: sops encrypts the file again.

6. Open a pull request with these changes.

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

## Configure the console

1. Open the household console from [kthx](../apps/kthx.md#use-it) and sign in to Tailscale as the installation owner.

   Result: The onboarding wizard opens if the installation needs configuration.

2. If you have a file from "Download this installation" in Settings, select "Restore from a file".
3. Complete the wizard.

   For "Where artifacts are published", use `registry` from the `supply_chain_manifest_block` output in the last trusted-builds apply comment.

4. Select "Configure this installation".

   Result: The page shows "This installation is configured."

## Set up a fallback passkey

Use this if you need browser access without Tailscale. An existing passkey still works.

1. Open the fallback console from [kthx](../apps/kthx.md#use-it).
2. Select "Set up a fallback passkey" and enter `KTHX_ENGINE_ENROLMENT_TOKEN`.
3. Select "Enrol a passkey" and register it in the browser.

To add or remove passkeys, open `/#/auth/passkeys` on the fallback console and sign in. Verify with an existing passkey. Add a replacement before removing the last one.

> [!NOTE]
> The enrolment token works once. Recovery with a new token replaces every passkey and ends every session.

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
| You lose the fallback passkey. | The browser has no credential for the fallback address. | Use the household console. To replace the passkey, rotate the enrolment token in `secret.sops.yaml` and merge. Select "Use a passkey instead", then "Recover with a rotated token". |

## Related

- [Built apps](../apps/kthx/built-apps.md)
- [Ownership and security](../apps/kthx/security.md)
- [Operate Postgres](operate-postgres.md)
- [Connect an agent to kthx](connect-an-agent-to-kthx.md)
