---
title: Quick sites decisions
description: The constraints behind kthx quick sites and the Cloudflare Pages adapter, each with the file it governs.
---

These are the constraints behind kthx quick sites and the engine's Cloudflare Pages deploy target, each with the file it governs.

## Site lifecycle

- A kthx site exists while its `.kthx` marker does.
- A deploy uploads non-HTML files first, then HTML, then the marker. It writes the marker against the generation it read and re-checks that generation before deleting, so a racing deploy fails loudly. `apps/kthx/server/bucket.ts`
- The engine holds each label an App mints under the site zone before an edit stores a name or a Deploy routes one. An App never takes a site's name, and a site never takes an App's. `apps/kthx-engine/src/commands/apps/kthx-names.ts`
- Static hosting site ids are global and cannot be reused after deletion, so tearing down an App with a static site spends its name for good. `apps/kthx-engine/src/commands/apps/delete.ts`

## Serving the bucket

- The gcsfuse sidecar runs privileged for `/dev/fuse` and shares its mount with nginx through Bidirectional propagation, so the namespace enforces privileged. `clusters/offsite/apps/kthx-sites/deployment.yaml`
- A deletion without an unmount on stop leaves the mount, and the kubelet retries teardown forever. `clusters/offsite/apps/kthx-sites/deployment.yaml`
- The sidecar unmounts its bucket on SIGTERM, because a mount left on the node's emptyDir path wedges the kubelet's volume teardown. `images/gcsfuse/entrypoint.sh`
- The edge proxy serves health checks at `/healthz` while the mount and backend answer. `clusters/offsite/apps/kthx-sites/deployment.yaml`
- The kthx server trusts `CF-Connecting-IP` from trusted proxies only, while the edge proxy enforces visibility and household handoff tokens. The gateway's load balancer address is reachable from the LAN, so the control host stays off the gateway. The chart's NetworkPolicy admits the tailnet proxy and the namespace's own pods. `apps/kthx-proxy/internal/edge/edge.go`

## Bucket access and cost

- kthx holds objectAdmin on its bucket without `storage.buckets.get`, so no code may preflight the bucket. `clusters/offsite/apps/kthx/helm-release.yaml`
- The depot expires noncurrent versions bucket-wide. Site quotas meter live objects only, and any anonymous visitor can overwrite their own files without limit. `terraform/gcp/projects/bluenose/storage.tf`

## The kthx.dev zone

- The registrar NS records and the DS record are set by hand from the `name_servers` and `ds_record` outputs, because OpenTofu cannot write them. `terraform/network/cloudflare/kthx.dev.tf`
- The zone sets `always_online` to off and `browser_cache_ttl` to 0 so sites cache on origin headers. `terraform/network/cloudflare/kthx.dev.tf`
- Cache rules apply last-match-wins per setting, so the bypass for `/api` and the `/kthx/` path comes last and exempts the SDK. `terraform/network/cloudflare/kthx.dev.tf`

## Cloudflare API behavior

- The Pages projects endpoint refuses `page` and `per_page` parameters despite documenting them, so the engine reads the default page. `apps/kthx-engine/src/adapters/cloudflare.ts`
- A Cloudflare API 200 can carry `success: false`. The adapter reads refusals from the envelope and treats one as the Target being unreachable. `apps/kthx-engine/src/adapters/deploy/pages/assets.ts`
- A domain that failed validation leaves the envelope's errors empty. Cloudflare puts the reason for a failed certificate issuance in the domain's data blocks. `apps/kthx-engine/src/adapters/deploy/pages/index.ts`

## Pages asset upload

- The asset upload uses undocumented vendor calls, which stay in one file. `apps/kthx-engine/src/adapters/deploy/pages/assets.ts`
- The store dedupes on a BLAKE3 hash of the base64 text plus the bare extension, so any other formula re-uploads every file. `apps/kthx-engine/src/adapters/deploy/pages/assets.ts`
- The asset store accepts the minted upload token and rejects the account credential with a 401 that does not say why. `apps/kthx-engine/src/adapters/deploy/pages/assets.ts`
- A hash check chunk answered with no list counts as all files missing, because skipping a file the store lacks would publish a broken site. `apps/kthx-engine/src/adapters/deploy/pages/assets.ts`

## Pages deploys and domains

- The adapter takes its account token from the environment because the platform federates no identity. `apps/kthx-engine/src/adapters/deploy/pages/index.ts`
- A deployment takes no labels, so the digest and Deploy ride its commit message, and a deployment made elsewhere shows as drift. `apps/kthx-engine/src/adapters/deploy/pages/index.ts`
- Only a project's production branch serves the canonical name, and any other branch makes a preview. A new project is created with the production branch, and an existing project keeps its own. `apps/kthx-engine/src/adapters/deploy/pages/index.ts`
- Every create is a new production deployment, so a re-run adopts the deployment its Deploy already made unless it failed. A refused list read does not block a deploy. `apps/kthx-engine/src/adapters/deploy/pages/index.ts`
- Production answers on the project's subdomain while a deployment's own address changes every release, so the DNS record targets the project and never one deployment. `apps/kthx-engine/src/adapters/deploy/pages/index.ts`
- A domain attach that answers 200 does not serve yet. A first attach stays initializing until the certificate issues, and the deploy does not wait. Any status other than active, initializing or pending is a refusal. `apps/kthx-engine/src/adapters/deploy/pages/index.ts`
- The adapter trusts a read-back over a write's status after a project delete, a 409 create race, or a duplicate domain refusal with an undocumented status. `apps/kthx-engine/src/adapters/deploy/pages/index.ts`
- The engine treats the domain states blocked and error as terminal. `apps/kthx-engine/test/harness/fakes/cloudflare-pages-api.ts`
