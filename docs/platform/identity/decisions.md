---
title: Identity decisions
description: The constraints behind SPIRE, tsidp, oauth2-proxy and workload identity that a maintainer would otherwise break.
---

These are the constraints behind identity on folly and offsite, each with the file it governs.

## oauth2-proxy sign-in

- The oauth2-proxy cookie domain covers the redirect-url host, so the cookie crosses between sign-in, callback and app. `.github/scripts/render-cluster-apps.sh`
- Each cluster names its own oauth2-proxy item in `cluster-settings`, because a GitHub OAuth App has one callback host and each cluster has its own apex. `clusters/base/apps/oauth2-proxy/external-secret.yaml`
- oauth2-proxy requests the `read:org` scope. The `github-user` provider lists the caller's organisations, GitHub refuses that without the scope, and the callback returns 500. `clusters/base/apps/oauth2-proxy/helm-release.yaml`
- oauth2-proxy leaves `reverse-proxy` unset, because it trusts X-Forwarded headers from every caller. The gateway hop has no stable source IP, and trusting the pod CIDR trusts every pod. `clusters/base/apps/oauth2-proxy/helm-release.yaml`
- The `whitelist-domain` is the only gate on the `rd` parameter, so a caller can return to any host in the zone. `clusters/base/apps/oauth2-proxy/helm-release.yaml`
- An nginx shim sets X-Auth-Request-Redirect from Host, because ExternalAuth sends no origin and sign-in would return to oauth2.*. Only checks go to the authz Service, since the origin injected on `/oauth2/start` points at the proxy. `clusters/base/apps/oauth2-proxy/helm-release.yaml`
- The oauth2-proxy route matches every path, because a browser can land there on an App's path and Envoy would answer 404. The proxy's only upstream is `static://200`. `clusters/folly/apps/oauth2-proxy/httproute.yaml`

## SPIRE OIDC discovery

- The discovery documents always name https URLs, because Cloudflare terminates TLS. The issuer matches the server's `jwt_issuer` and the `fml-pool` provider's `issuer_uri`. `clusters/folly/apps/spire-oidc/config.yaml`
- The provider runs two replicas on different TPM nodes, so one node's agent going down leaves the issuer up for GCP's workload pool and the tailnet federation. `clusters/folly/apps/spire-oidc/deployment.yaml`
- The provider is ready once it holds a key set and has no liveness probe, because a restart cannot bring back an unreachable agent. `clusters/folly/apps/spire-oidc/deployment.yaml`

## SPIRE test jobs

- The test Jobs are suspended while no node carries `lolwtf.ca/tpm=true` with an attested agent. A pod that no node can schedule keeps the Job active and raises `KubeJobNotCompleted`. `clusters/folly/apps/spire-test/clients.yaml`
- The uploader ServiceAccount name is part of its SPIFFE ID, which Terraform grants object create on the test bucket, so renaming it breaks the grant. `clusters/folly/apps/spire-test/job.yaml`
- The upload uses a JSON API call, not `gcloud storage cp`. The `objectCreator` role has no object read, and `gcloud storage cp` reads the destination first. `clusters/folly/apps/spire-test/job.yaml`

## SPIRE agent and bundle

- The `spire-bundle-writer` token is a non-expiring ServiceAccount token Secret, because spore runs outside the cluster and cannot mount a bound token. `clusters/folly/apps/spire/bundle-writer.yaml`
- The SPIFFE CSI driver shares the socket path through the host, because a directory inside one pod goes stale on restart. `clusters/folly/apps/spire/csi-driver.yaml`
- The agent mounts only `/dev/tpmrm0`, the resource-managed TPM node, so it cannot bypass the kernel's resource manager. `clusters/folly/apps/spire/daemonset.yaml`
- The k8s workload attestor uses fine-grained kubelet authorization, so the `/pods` path needs only `nodes/pods` and the agent never holds `nodes/proxy`. `clusters/folly/apps/spire/rbac.yaml`
- The agent keeps the `tpm_devid` attestor's data in its own directory. An SVID issued under the EK attestor then never stands in for the LDevID's, and a rollback finds the EK agent's state intact. `images/spire-agent-tpm/devid-init/main.go`

## SPIRE server

- The `tpm_devid` attestor treats every certificate in its file as a trust anchor, so the file takes only the first certificate of each DevID chain. The agent sends no EK intermediates, so a manufacturer's issuing CA sits beside its root. `nix/services/spire-server.nix`
- The fleet entries sync keeps its state directory root-only, so fleetd cannot write the withdrawal override. `nix/services/spire-server.nix`

## tsidp and Funnel

- The tsidp tripwire counts refusals from the journal at info level, because debug logging adds the authorize redirect whose URL holds the code. A refusal that says the request is not allowed or not available over Funnel is the one mark of a Funnel request. `nix/services/tsidp-tripwires.nix`
- tsidp's auth key is non-ephemeral and preauthorized, so the node keeps its identity. A new key value restarts nothing, since a restart drops the refresh tokens tsidp holds in memory and signs everyone out. `nix/services/tsidp.nix`
- A Tailscale Ingress receives identity headers only on requests that stay on the tailnet. A Funnel request carries none, so an identity-aware Ingress does not enable Funnel. `clusters/offsite/apps/identity-spike/ingress.yaml`
- kube-login passes at most one extra parameter to kubelogin, because kubelogin hashes its token-cache key with gob and two or more map entries make the key random, so most calls miss the cache. Google needs `prompt=consent` to issue a refresh token on every sign-in, and the API server enforces the hosted domain. `scripts/kube-login.sh`

## Cluster signing keys and API servers

- folly keeps its imported service-account signing key, so the JWKS published under its OIDC issuer stays valid. GCP workload identity and offsite's trust in folly depend on it. `clusters/folly/talos/patches.tf`
- offsite keeps its service-account signing key across a rebuild, so its published JWKS stays valid. GCP workload identity, the kthx engine's token to kthx and folly's trust in offsite depend on it. `clusters/offsite/talos/patches.tf`
- The API servers of both clusters fetch tsidp's discovery document and keys through Funnel, because they have no tailnet. tsidp sends no `email_verified` claim, and the claim rule reads it only because an email user name requires it. `clusters/folly/talos/patches.tf`
- The offsite API servers reach tsidp the same way, with the same claim rule. `clusters/offsite/talos/patches.tf`
- The Talos authentication configuration file replaces the anonymous flag, so the probe paths are restated in it. Its first jwt entry admits the peer cluster's listed accounts, and the rest are the identity providers people sign in at. `clusters/offsite/talos/patches.tf`

## GCP workload identity

- Each workload identity provider admits every service account or SPIFFE ID in its trust domain, so each grant names one cluster-prefixed subject. A grant never applies pool-wide or on namespace or service account attributes alone. `terraform/gcp/projects/homelab-ng/workload-identity.tf`
- Listed repositories federate from any workflow. Other repositories of the allowed owners federate only inside the kthx-engine build workflow on main. Grants use the repository ID, which survives a rename. `terraform/gcp/projects/homelab-ng/workload-identity.tf`
- The Vercel and SPIRE providers leave `allowed_audiences` unset, because the issuer sets `aud` to the provider's full resource name, the GCP default, and setting the field replaces it and rejects the token. `terraform/gcp/projects/homelab-ng/workload-identity.tf`
- Cluster service account tokens use the separate `fml` pool to keep them apart from CI principal sets. Mapped subjects carry the cluster name so identically named service accounts stay distinct. `terraform/gcp/projects/homelab-ng/workload-identity.tf`
- The SPIRE provider's subject is the SPIFFE ID, which names a namespace and service account and no cluster, so one grant covers a workload on either cluster. No cluster subject starts with `spiffe://`. `terraform/gcp/projects/homelab-ng/workload-identity.tf`
- The `fml-oidc` hostname is every cluster's service-account token issuer, and GCP workload identity pins it. Renaming it needs a full issuer migration. `terraform/network/cloudflare/oidc.tf`
- The Google Workspace provider uses domain-wide delegation to act as an admin user, because POSIX account changes need an admin. `terraform/google-workspace/versions.tf`
