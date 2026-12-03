---
title: Built apps
description: A kthx built app is a repository or archive that kthx builds into a signed artifact and deploys to Targets on the clusters, GCP, Vercel or Cloudflare.
status: live
---

A built app is an App that [kthx](../kthx.md) builds from a GitHub repository or an uploaded archive, signs, and deploys. The owner and agents manage them in the console and over MCP.

## Concepts

| Noun | Meaning |
| --- | --- |
| App | A source and the Components deployed from it |
| Component | A `service`, `website` or `job` in an App |
| Vessel | A cluster, GCP project, Vercel team or Cloudflare account, created by OpenTofu |
| Target | One runtime on a Vessel, where a Component runs |
| Build | One run of a build route. Its Artifact is an image digest or a file tree. |
| Deploy | An Artifact and config applied to a Target |
| Datastore | A Postgres or Valkey instance for Apps |
| Function | A JavaScript `fetch` handler on Workers or Cloud Run, with no Build or Deploy |

![Supply chain: Source, Build, Artifact, Deploy](../../assets/supply-chain.svg)

## Targets

![Vessels and their Targets](../../assets/spindrift-vessels.svg)

| Target | Vessel | A Deploy creates |
| --- | --- | --- |
| `kubernetes` | folly or offsite | A `spindrift-app` HelmRelease or an Argo CD Application that installs into `app-<app>` |
| `cloudrun` | bluenose | A Cloud Run service or job |
| `static` | bluenose | A Firebase Hosting release |
| `vercel` | Vercel team | A prebuilt deployment |
| `cloudflare-pages` | Cloudflare account | A Pages deployment |

A Target's console page lists each missing prerequisite and the OpenTofu code that adds it, which kthx can open as a pull request. Disconnecting a Target stops deploys to it and leaves its workloads running.

Deleting an App deletes its namespace. Removing a `static` Component spends its Firebase Hosting site id, so a redeploy needs a new App or Component name.

## Builds

A file in each scope of a repository states the scope's kind and build, and it wins over detection. kthx reads `kthx.yaml`, or `spindrift.yaml` when a scope has none. Connecting a repository writes `kthx.yaml` into a scope that has neither. `apps/kthx-engine/src/domain/detection/kthx-file.ts` holds the schema.

A Build uses the first route, in Settings rank order, whose SLSA (Supply-chain Levels for Software Artifacts) build level meets the Target's minimum, 2 by default. An App can pin one route.

| Route | Level | Runs on |
| --- | --- | --- |
| `github-actions` | 2 | `.github/workflows/kthx-engine-build.yml` |
| `cloud-build` | 3 | Cloud Build |
| `in-cluster` | 1 | A Job in `spindrift-build` on offsite. The route's `nodeSelector` and `tolerations` put it on [hotrod](../../hosts/hotrod.md), the sandbox node. |
| `bosun` | 2 | [Bosun](../bosun.md), which is parked |

## Addresses and config

A Component's `reach` is `none`, `private` or `public`. [Ingress and DNS](../../platform/network/ingress-and-dns.md) covers the records and zones. `auth: proxy` adds oauth2-proxy, which admits only the owner's GitHub login.

Each Component has its own names. Its canonical name is `<app>-<component>.<zone>`. A website or an exposed service can add a vanity name: one label, or `@` for the zone apex. A Component can pin a zone that serves its reach, or take the first zone that does. kthx refuses a pin that does not serve the reach, and a reach change that the pinned zone does not serve.

One name belongs to one Component in the installation. An edit that takes a name another Component holds is refused, and the refusal names the holder. A Deploy that publishes such a name is rejected unless its Component is the older one. Two Apps of one name with a Component of one name mint one canonical name, so only the older Component deploys.

A name a Component holds shows a status page until the Component serves it. kthx writes a record on a zone apex once, and cannot change or delete it.

When the engine has the `KTHX_ENGINE_KTHX_*` variables, a name a Component mints in the quick sites' zone is reserved in kthx for its App first: when the Component's vanity name or zone is set, and before each Deploy. A name a quick site or another App holds refuses the edit or rejects the Deploy.

Only deleting the App releases names in kthx: those its placed Components still mint, and none while a retained workload serves them. A name the App reserved through an earlier edit or a deleted Component stays reserved.

`apps/kthx-engine/src/commands/apps/kthx-names.ts` holds the kthx rule, and `apps/kthx-engine/src/commands/apps/names.ts` holds the rule of one name per Component.

kthx writes config values to Secret Manager in bluenose, and each Target reads them from there ([Secrets](../../platform/secrets.md)).

Function env values are write-only, but Cloud Run shows them to bluenose readers. Workers Functions need the Cloudflare token scopes in `terraform/network/cloudflare/kthx-engine.tf`.

## Reference

- Decisions: [Built apps decisions](built-apps/decisions.md)
