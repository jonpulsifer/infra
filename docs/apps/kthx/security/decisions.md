---
title: Ownership and security decisions
description: The constraints behind kthx security that a maintainer would otherwise break, each with the file it governs.
---

These are the constraints behind [kthx ownership and security](../security.md), each with the file it governs.

## Build routes and secrets

- Registry credentials and build secrets reach a build sealed or through the container environment. They never appear in dispatch inputs, build bodies or the BuildKit program, because the run header and API objects are readable. `apps/kthx-engine/src/adapters/build/buildkit.ts`
- The opened credential goes only to `docker login` on stdin, and only file paths reach step outputs. `.github/workflows/kthx-engine-build.yml`
- The GitHub Actions route carries held secrets only with a seal key. The workflow reads the private key from a file and opens the secrets itself. `apps/kthx-engine/src/adapters/build/github-actions.ts`
- Dispatch opens credentials, build secrets and build args only inside dispatch. It never writes plaintext to the Build row, the attempt log or an event, and it refuses a route that cannot carry a held secret before the claim. `apps/kthx-engine/src/commands/builds/dispatch.ts`
- Build arguments are plain values and never come from a secret store, because they end up in the artifact. `apps/kthx-engine/src/adapters/build/contract.ts`
- A website's config is stored as plain rows and baked into the build, so a website cannot reference a stored secret. Build secrets stay in a separate list, and no builder holds a store credential. `apps/kthx-engine/src/commands/config/build-args.ts`
- The BuildKit program single-quotes destinations and build arguments, because they carry developer-supplied text. Quoting is its shell-injection boundary. `apps/kthx-engine/src/adapters/build/buildkit.ts`
- Builders fetch the staged source bundle and never clone, so the tree they build is the one the source receipt's digest describes. `apps/kthx-engine/src/adapters/build/contract.ts`
- A runner hands back its digest as one base64 marker line in the log. The route compares it with the digest it dispatched, which catches a stale or crossed report and cannot catch a runner that lies. `apps/kthx-engine/src/adapters/build/route.ts`
- A successful build writes a digest onto the Build and nothing else, so a late build moves nothing live. No endpoint lets a builder post back. `apps/kthx-engine/src/commands/builds/dispatch.ts`
- A route's SLSA level follows who can reach the build. Bosun and GitHub Actions routes are L2, and Cloud Build is L3 as a managed ephemeral worker. `apps/kthx-engine/src/adapters/build/bosun.ts`
- Core caps a build's claimed level at the route's declared level, and the builder identity that verification requires comes from the route. `apps/kthx-engine/src/adapters/build/contract.ts`
- The in-cluster build Job runs as a service account whose projected token the registry trusts, so the engine holds no registry credential. `apps/kthx-engine/src/adapters/build/in-cluster.ts`
- Build Jobs run in the `kthx-build` namespace, because a Job carries its credentials as env that anyone with `get` on jobs can read. `clusters/offsite/apps/kthx-engine/build-namespace.yaml`
- The private half of a route's seal key enters Secret Manager out of band with `gcloud`, so it never reaches OpenTofu state. `terraform/gcp/projects/trusted-builds/seal-key.tf`
- The reusable build workflow runs in every connected repository with that repository's permissions. The default manifest leaves its ref null, and connecting a repository is refused until an operator states one. `apps/kthx-engine/src/config/manifest.schema.ts`
- A sha ref freezes the reusable build workflow, and a branch follows its merge gate. `apps/kthx-engine/test/config/manifest.test.ts`
- The repository's own caller uses a local `uses:` so the build runs at the file's commit, and `secrets: inherit` is safe because the callee is in this repo. `.github/workflows/kthx.yml`
- The BuildKit zero-config frontend is a pinned image, so a rebuild of a bundle digest cannot change what built it. `apps/kthx-engine/src/config/manifest.schema.ts`
- The declaration reader runs on the build runner and treats every declared value as data. A newline never reaches `$GITHUB_OUTPUT`, and no substitution executes. `apps/kthx-engine/test/adapters/declaration-arm.test.ts`

## Signing and provenance

- Builds sign with cosign and no transparency log, because cosign 3 refuses `tlog-upload=false` and admission sets `ignoreTlog` to match. `.github/workflows/kthx-engine-build.yml`
- Image verification ignores the transparency log, because no Rekor entry exists for kthx builds. `clusters/base/platform/kthx-engine-policy/verify-images.yaml`
- Cloud runtime admission reads an attestation in the attestor's project, which no registry signature replaces. The GitHub runner also signs the digest in the registry because core cannot push there. `apps/kthx-engine/src/adapters/build/cloud-build.ts`
- The attest step signs the platform manifest an image index resolves to, and its children, never BuildKit's attestation manifest. `apps/kthx-engine/test/harness/attest-step.ts`
- The verifier pins the trusted signer key first and ignores the bundle's embedded public key, so a self-consistent bundle from another signer fails. `apps/kthx-engine-verifier/pkg/verifier/sign.go`
- The engine derives the expected public key from the signer reference, never from the bundle. A verified provenance document must also name the bundle the engine staged. `apps/kthx-engine/test/supply-chain/finalize.test.ts`
- The signature media type in the engine matches the one in the verifier's Go package. Changing one without the other fails every signed bundle. `apps/kthx-engine/test/harness/fakes/supply-chain.ts`
- With a builder public key set, the verifier rejects provenance that is unsigned, re-signed or modified. `apps/kthx-engine-verifier/pkg/verifier/verify.go`
- Legacy builder IDs are aliases of the current ID, and attestations under them stay valid, so an alias is never removed. `apps/kthx-engine-verifier/pkg/verifier/verify.go`
- A build adapter never assesses its own evidence. The expected builder and level ceiling come from the code-defined route profile, and the bundle digest is the only source binding. `apps/kthx-engine/src/supply-chain/verify.ts`
- The engine pins artifacts by digest and never by tag, which closes the race between check and use. `apps/kthx-engine/src/supply-chain/verify.ts`
- The engine signs an artifact only after its provenance verifies and meets the Target's minimum level. `apps/kthx-engine/src/supply-chain/sign.ts`
- The Build Level policy and the image signature are checked at every placement, rollback included, before any intent is written. A signature that does not verify fails closed. `apps/kthx-engine/src/commands/deploys/create.ts`
- Reach and auth bind a rollback because reach is a network boundary. Other exclusions, such as an unhealthy Target, do not block one. `apps/kthx-engine/src/commands/deploys/create.ts`
- The source receipt names its principal by a stable subject and joins provenance on the bundle digest alone. A caller never chooses the principal. `apps/kthx-engine/src/supply-chain/receipt.ts`
- The engine rebuilds the receipt statement field by field before signing, so a new signed field must be added to that function. `apps/kthx-engine/src/supply-chain/receipt.ts`
- A Target counts as verified-deploy only when its policy engine runs in enforce mode, because an audit-only engine passes every deploy. `apps/kthx-engine/src/domain/capabilities.ts`
- Cloud Run policy engine state is AUDIT unless Binary Authorization both blocks and evaluates something. Each Service names the project policy. `apps/kthx-engine/src/adapters/deploy/cloudrun/index.ts`
- An org policy pins Cloud Run to the project's Binary Authorization policy, so a deployer cannot opt a service out. `terraform/modules/kthx-engine-vessel/policy.tf`
- The attestor project's own Binary Authorization agent reads occurrences, so `verifier_agents` lists only vessel agents. `terraform/modules/kthx-engine-supply-chain/attestor.tf`
- The attestor public key id is the KMS key version URI that sign-and-create stamps. Without it the API invents an id and attested artifacts are denied. `terraform/modules/kthx-engine-supply-chain/attestor.tf`
- Attesting needs two grants, the note-side attacher and the project-level occurrences editor. Holding one is the same as holding neither. `terraform/modules/kthx-engine-supply-chain/iam.tf`
- Signers hold `signerVerifier` and `cloudkms.viewer`, because cosign and sign-and-create read the public key and metadata before signing. `terraform/modules/kthx-engine-supply-chain/kms.tf`
- Discovery lists only asymmetric signing KMS keys, because a symmetric key looks valid and fails at the first cosign call. `apps/kthx-engine/src/adapters/cloud-discovery.ts`

## Sign-in and sessions

- WebAuthn challenges are single-use rows, deleted and read back in one statement so racing requests cannot both spend one. A signed cookie cannot prove a challenge is unanswered. `apps/kthx-engine/src/auth/challenge.ts`
- Unknown, spent and expired challenges and sessions fail alike, so a caller cannot tell which guess came closest. `apps/kthx-engine/src/auth/challenge.ts`
- The deployment binds one owner login to the existing User ID. Only a verified proxy admin with that login can act as that User. `apps/kthx-engine/src/auth/owner.ts`
- Every credential change spends a fresh User-bound passkey assertion, because a session alone cannot change how a User signs in. Removal locks the User row. `apps/kthx-engine/src/auth/credential-admin.ts`
- Enrolment spends the challenge, re-checks the token, then writes in one transaction. A new token replaces every passkey and session but keeps the one operator account. `apps/kthx-engine/src/auth/enrol.ts`
- The enrolment token is compared in constant time, because an early exit leaks its prefix through timing. `apps/kthx-engine/src/auth/enrol.ts`
- The engine stores only the SHA-256 of a session or enrolment token, so a leaked database yields no credential. Each spent enrolment token is recorded by hash under a unique index. `apps/kthx-engine/src/db/schema.ts`
- Every session read filters on its kind, so a browser cookie is refused where an agent token is expected, and the reverse. `apps/kthx-engine/src/db/schema.ts`
- The enrolment token comes from the installation Secret and never from the manifest, which operators share. `apps/kthx-engine/src/web/serve.ts`
- The engine verifies WebAuthn without CBOR and does not verify attestation, so the enrolment token is the trust anchor for a first passkey. It stores the public key as the browser parsed it. `apps/kthx-engine/src/auth/webauthn.ts`
- Enrolment accepts ES384, ES256 and RS256, the latter for Windows Hello, and never offers Ed25519. It asks for discoverable credentials so sign-in needs no username. `apps/kthx-engine/test/auth/enrol.test.ts`
- Challenges compare as bytes because base64url padding is not canonical. `apps/kthx-engine/src/auth/webauthn.ts`
- A synced passkey reports a sign count of zero forever, so the clone check applies only when the stored and presented counters count. `apps/kthx-engine/test/auth/webauthn.test.ts`
- A passkey is scoped to a relying-party id, the domain, and the origin is a separate value. Neither derives from the other, so a non-default port still signs in. `apps/kthx-engine/src/auth/types.ts`
- The control-plane hostname is the relying-party id, bound once at boot. An in-cluster-only deployment uses a placeholder hostname that browsers refuse, so nobody can enrol. `apps/kthx-engine/src/config/manifest.schema.ts`
- The session token travels only in an HttpOnly cookie and never in a response body. `apps/kthx-engine/src/auth/routes.ts`
- The session cookie uses the `__Host-` prefix with Secure, `Path=/` and no Domain, because built Apps share the console's registrable domain. `apps/kthx-engine/src/auth/session.ts`
- The session cookie is `SameSite=Lax`, because every command is a POST, which Lax withholds across sites. `apps/kthx-engine/src/auth/session.ts`
- Browser sessions are read only from the Cookie header and agent tokens only from Authorization, so a copied cookie cannot reach `/mcp`. Signing out never revokes an agent token. `apps/kthx-engine/src/auth/session.ts`
- Sign-out deletes the session row and sends an expired cookie, because either half alone leaves a usable credential. `apps/kthx-engine/src/auth/session.ts`
- Last use is recorded only for agent tokens, because a browser session resolves on every UI request. `apps/kthx-engine/test/auth/agent-token.test.ts`
- The last-used address and agent on an agent session are self-reported from the first `X-Forwarded-For` hop, and the engine never authorizes on them. `apps/kthx-engine/src/db/schema.ts`
- The engine stores only a SHA-256 of each MCP agent token, so the value shows once at creation as text, because a copy button can fail in an insecure context. `apps/kthx-engine/test/web/agent-tokens.test.tsx`
- A trusted Gateway identity never creates a User and must match an identity the operator linked. One identity cannot name two users, and a local session wins. `apps/kthx-engine/src/auth/gateway.ts`
- The engine accepts Gateway identity only when the chart attests a default-deny NetworkPolicy that admits the trusted peers. Without it `auth.gateway` is refused and sign-in is passkeys only. `apps/kthx-engine/src/config/manifest.ts`
- The attestation and the control-plane version come from the environment, and no manifest write can set them. `apps/kthx-engine/test/config/manifest.test.ts`
- The engine refuses an agent token that saves the installation manifest, because `auth.gateway` decides who counts as a human. `apps/kthx-engine/src/commands/installation/configure.ts`
- The engine refuses an agent token that connects a Target or probes a cluster, because the probe presents the installation's own credentials to an endpoint in the input. `apps/kthx-engine/src/commands/targets/connect.ts`
- Enrolled humans have full access in the console, whereas agent tokens (`kthx_at_*`) and OIDC agent proxy callers on `/mcp` carry a scoped `role` (`viewer`, `deployer`, or `admin`), optional `allowedApps`, and optional `allowedCommands`. Discovery calls default to `viewer` and fail closed on command dispatch (`apps/kthx-engine/src/auth/session.ts`, `apps/kthx-engine/src/commands/registry.ts`).
- The MCP route accepts scoped agent bearer tokens and Kubernetes ServiceAccount JWTs matching `KTHX_ENGINE_AGENT_SUBJECTS` (never the browser session cookie or console Gateway header), and authenticates before parsing the body (`apps/kthx-engine/src/auth/proxy.ts`, `apps/kthx-engine/src/web/mcp-route.ts`).

## Console and command surface

- The command transport accepts POST only, because a GET would be link-followable, prefetchable and cacheable. `apps/kthx-engine/src/web/dispatch.ts`
- The console proxy refuses cross-origin writes and WebSocket upgrades, because the Tailscale login applies without a browser cookie. `apps/kthx-proxy/internal/console/console.go`
- The HTTP deploy schema omits `commit` and is strict, so a browser cannot stage and place an arbitrary ref. Only the auto-deploy pass names the commit. `apps/kthx-engine/src/commands/apps/deploy.ts`
- Remediation pull requests come from the stored Target row and never from client-supplied Terraform. `apps/kthx-engine/src/commands/targets/remediate.ts`
- The GitHub setup route requires the operator's session and never logs or caches its query. It trusts only the `code=` leg, and `installation_id` only prompts a fresh enumeration. `apps/kthx-engine/src/web/github-setup-route.ts`
- The status page for an unserved App address is public and loads no bundle. It shows only the name and state, and a failed release's reason stays behind a session. `apps/kthx-engine/src/web/status-route.ts`
- A job run name must be one DNS label, because adapters concatenate it unescaped into a logging filter or selector. Every caller validates it first. `apps/kthx-engine/src/web/streams.ts`
- A job run parameter that would shadow delivered config is refused, because an inline override would put the value in a readable Job spec. `apps/kthx-engine/test/commands/job-runs.test.ts`
- The console serves Monaco from its own origin, because a CDN loader would run script with the operator's session. `apps/kthx-engine/test/web/monaco.test.ts`
- Browser calls use same-origin credentials and nothing broader, so the cookie never goes cross-origin. `apps/kthx-engine/src/web/auth-client.ts`
- Each Apps route is confined to its own hosts in code, because the wildcard route sends every App name to the listener and Bun matches by path alone. `apps/kthx-engine/src/web/host-scope.ts`
- A vanity label may not mint a hostname the control plane uses, because a Component's exact-hostname route outranks the control plane's. `apps/kthx-engine/src/commands/components/vanity.ts`
- kthx Functions are written by trusted authors. The preview sandbox stops a runaway loop, not a hostile author. `apps/kthx-engine/src/commands/functions/run.ts`
- Auto-deploy is off by default on an App, because a push then changes what is live with no operator present. `apps/kthx-engine/src/db/schema.ts`
- Every write to the attempt event log names an existing attempt row, so a running app's stdout cannot reach the log. `apps/kthx-engine/src/domain/attempt-log.ts`

## Config and secret stores

- Only build dispatch reads a secret value back from a store, and no command returns it. A store without `open` cannot hold build secrets. `apps/kthx-engine/src/adapters/store/contract.ts`
- The engine never reads a stored config value back, so moving a Component between stores demands its keys again and the console form starts blank. `apps/kthx-engine/src/commands/config/migration.ts`
- A config item is a write-only pointer into the store, a public plain value for build-time config, or a build secret. A build secret is resolved at dispatch only and stays out of the pinned config, so rotating one never mints a Deploy. `apps/kthx-engine/src/db/schema.ts`
- Config writes put each value in the store before writing its row, so every written pin names a version that exists. `apps/kthx-engine/src/commands/config/set.ts`
- A config row with no store version is left out of a Deploy's config, because a floating latest can hand a workload another release's secret. `apps/kthx-engine/test/domain/config-version.test.ts`
- Datastore and config views list named fields and never spread the row, so no connection reference reaches the browser. An external Datastore's reference can hold the credential. `apps/kthx-engine/src/commands/views.ts`
- A registry push credential is keyed on host and stored sealed under the installation keyring, because Docker Hub trusts no federated identity. The engine never returns or logs it. `apps/kthx-engine/src/commands/storage/set-registry-credential.ts`
- Changing the envelope purpose string orphans every stored registry credential. `apps/kthx-engine/src/storage/registry-credentials.ts`
- The Secret Manager store destroys first and re-reads on refusal, because a read-first check races another reaper pass. `apps/kthx-engine/src/adapters/store/gcp-secret-manager.ts`
- Secret Manager ids stay within 255 characters and carry a digest of the full scope, and the store refuses to write an id another scope owns. `apps/kthx-engine/test/adapters/store-implementations.test.ts`
- The 1Password store creates a new item for each version, because Connect cannot address a past version and editing one would turn earlier pins into a floating latest. `apps/kthx-engine/src/adapters/store/onepassword.ts`
- The 1Password store marks its own field with a named section, because Connect adds default fields, one CONCEALED, that belong to no section. `apps/kthx-engine/src/adapters/store/onepassword.ts`
- Connect returns the concealed value on a single-item GET, so the store strips it from `describe` and `versions`. `apps/kthx-engine/test/adapters/store-implementations.test.ts`
- The Vercel store holds config as `sensitive` variables, because functions read literal ones and the API never returns a sensitive value. Reads search the list, since the read-one endpoint returns the decrypted value. `apps/kthx-engine/src/adapters/store/vercel.ts`
- The Vercel store pins CURRENT_ONLY, and a put deletes the old variable and creates a new one, because an upsert keeps the id and a pinned Deploy would get the new value. `apps/kthx-engine/src/adapters/store/vercel.ts`
- The datastore secret store is separate from the config store and scoped to the datastore namespace, so config never reads database credentials. `packages/charts/kthx-app/values.yaml`
- The datastore store's Secret grant is bounded by the `kthx-datastores` namespace and not by `resourceNames`, because Datastore names are chosen at runtime. `clusters/base/platform/kthx-engine-datastore-store/rbac.yaml`

## Datastores and namespaces

- Datastore NetworkPolicies are ingress only, because egress would cut off the CloudNativePG instance manager and DNS. The own-pods rule selects the Datastore's pods, since an empty selector would open every App's Valkey. `apps/kthx-engine/src/adapters/datastore/kubernetes.ts`
- Policies select pods by the operator's `podLabel` convention, so a rename makes them select nothing and traffic stays denied. `apps/kthx-engine/src/adapters/datastore/kubernetes.ts`
- Each Datastore's policy admits its siblings by cluster label, never the namespace. For Valkey it is the only access boundary. `apps/kthx-engine/test/adapters/datastore.test.ts`
- The engine sets a non-root uid, matching fsGroup, hardened containers, persistent storage and a disabled exporter on every Valkey Datastore, because the operator sets none and admission refuses the pod. `apps/kthx-engine/test/adapters/datastore.test.ts`
- The engine names the CloudNativePG app Secret without reading it, because a Secret read grant would cover every Secret in the namespace. Describe returns the operator object unfiltered, since status holds no credential. `apps/kthx-engine/src/adapters/datastore/kubernetes.ts`
- The engine writes no NetworkPolicy for a Datastore in the App namespace, which has no deny floor and gives it a read-and-remove Role. Asking would fail with a 403 and leave the row undestroyable. `apps/kthx-engine/test/adapters/datastore.test.ts`
- The `kthx-datastores` ingress floor is its own object and adds no egress, because the pods need the API server and DNS. Platform rules never admit the namespace's own pods. `clusters/base/platform/kthx-engine-target/networkpolicy.yaml`
- The delivery ClusterRole grants no `secrets`, and its datastore rules stay in a namespaced Role. RBAC cannot scope namespace deletes to runtime App names. `clusters/base/platform/kthx-engine-target/rbac.yaml`
- The adapter puts no tracking annotation on a namespace Argo manages, because a sync with one could delete the namespace and every workload in it. `apps/kthx-engine/src/adapters/deploy/kubernetes/argo-application.ts`
- An App namespace copies its Pod Security labels from the Target's declared namespace, so Flux keeps owning admission policy. The adapter refuses without those labels. `apps/kthx-engine/src/adapters/deploy/kubernetes/index.ts`
- A ref names a placement and never the App's namespace, so the engine deletes only a namespace it made. `apps/kthx-engine/test/adapters/kubernetes.test.ts`
- Each App gets its own namespace, so the chart's same-namespace allow covers only that App. A name that is not one legal DNS label is refused with both names. `apps/kthx-engine/src/domain/target.ts`
- The app chart's ingress is default-deny and admits the workloads' own namespace, so allowed namespaces list each other included component's namespace. A Cilium gateway is admitted by identity. `apps/kthx-engine/src/domain/target-onboarding.ts`
- Auth proxy asks for the Target's authenticated edge, and the chart's default-deny NetworkPolicy blocks any path around it. `apps/kthx-engine/src/domain/desired-state.ts`

## Deploy adapters

- A deploy target's connection never holds a credential. Auth is minted per request and injected when the adapter is built, so no Target or vessel location holds one. `apps/kthx-engine/src/adapters/deploy/contract.ts`
- Cloud APIs are reached with a federated token and never a stored credential, because they refuse the projected cluster token. The engine re-reads the rotating token file on every exchange, and all adapters share one provider. `apps/kthx-engine/test/adapters/federation.test.ts`
- Federation comes only from the deployment's mounted `external_account` credential. A named credential that is missing or is a service account key is an error. `apps/kthx-engine/test/config/federation-credential.test.ts`
- A cloud checklist treats a disabled service on the vessel's own project as absent and every other refusal as undetermined. Token platforms are never absent, so an expired token cannot delete a Target. `apps/kthx-engine/src/adapters/deploy/cloud/checklist.ts`
- A Cloud Run Service is public only when reach is public and auth is none, since an unroutable Component also reports auth none. Public access sets `invokerIamDisabled` because org policy refuses `allUsers`. `apps/kthx-engine/src/adapters/deploy/cloudrun/service.ts`
- A tightening change writes the IAM policy before the Service and an opening change writes it after. `apps/kthx-engine/test/adapters/cloudrun.test.ts`
- The job invoker policy is written on every deploy and bound on the Job, never the project, so a grant never outlives its schedule and one Component's identity cannot fire another's job. `apps/kthx-engine/src/adapters/deploy/cloudrun/scheduler.ts`
- Cloud Scheduler calls `jobs.run` with an OAuth token, because that API checks IAM and not an audience. `apps/kthx-engine/src/adapters/deploy/cloudrun/scheduler.ts`
- Cloudflare Pages Targets are public only, because the site's own edge address bypasses anything placed in front. `apps/kthx-engine/src/domain/capabilities.ts`
- The Pages adapter keeps the account token and the federated registry token apart, so neither is sent to the other's far side. Its errors name the bundle location and never the signed URL. `apps/kthx-engine/src/adapters/deploy/pages/index.ts`
- Static-hosting adapters read the registry with the hosting identity and never pull anonymously, including on the way to a refusal. `apps/kthx-engine/test/adapters/pages.test.ts`
- Vercel and Cloudflare Pages have no inbound OIDC, so the bearer is an installation Secret read per request and never stored per Target. `apps/kthx-engine/src/domain/target.ts`
- The Vercel adapter passes its token to the CLI as `VERCEL_TOKEN` and never in argv. `apps/kthx-engine/src/adapters/deploy/vercel/index.ts`
- The Vercel adapter uses a long-lived operator bearer, because Vercel federates only outward. Its output extraction restores a function symlink only after a realpath check. `apps/kthx-engine/src/adapters/deploy/vercel/index.ts`
- The bundle reader refuses any archive path that leaves the site, because a bundle is untrusted input. `apps/kthx-engine/test/adapters/static.test.ts`
- A Cloud Run service opens to the public through its own invoker-disabled field, never an `allUsers` binding, because domain-restricted sharing refuses it. `apps/kthx-engine/test/functions/cloud-functions.test.ts`
- A job run name narrows a runtime log tail, and a quote or an `OR` would widen the Cloud Logging match. `apps/kthx-engine/src/adapters/deploy/contract.ts`
- The engine probes registry APIs over https with no plaintext fallback, because the answer is written into the installation manifest. `apps/kthx-engine/src/domain/artifact-name.ts`

## GitHub integration

- GitHub caps an App JWT at ten minutes, so the engine uses nine and backdates the issued-at claim a minute. WebCrypto imports only PKCS#8, so the engine converts the PKCS#1 key first. `apps/kthx-engine/src/integrations/github/app-auth.ts`
- A cached installation token is replaced well before it expires, because one that expires mid-request returns a 401 that reads as lost access. `apps/kthx-engine/src/integrations/github/app-auth.ts`
- The first 401 drops the cached token and re-sends once. A second 401 is lost access, and so is a 404, because a repository the App lost answers like one that never existed. `apps/kthx-engine/src/integrations/github/http.ts`
- The App webhook URL is the tunnel URL and never the LAN name, because GitHub must reach it. `apps/kthx-engine/src/integrations/github/app-auth.ts`
- The App setup form carries a state nonce that seals the acting operator and issue time, and the callback checks both. `apps/kthx-engine/src/integrations/github/app-auth.ts`
- Converting a manifest code refuses when an App row exists, and drops the client secret because nothing makes user-to-server calls. `apps/kthx-engine/src/integrations/github/app-auth.ts`
- A missing webhook secret is stored as null and refuses every delivery. The route reads the secret per delivery, and the installation Secret wins over the sealed row. `apps/kthx-engine/src/integrations/github/app-auth.ts`
- The webhook HMAC is checked over the raw request bytes before any JSON parse, in constant time over equal lengths. An unknown event is ignored without an error. `apps/kthx-engine/src/integrations/github/webhook.ts`
- The webhook route authenticates by signature alone, because a delivery carries no session. `apps/kthx-engine/src/web/webhook-route.ts`
- A public App can be installed by strangers, so installations outside the recognized list are filtered before their repositories are read. Absent means no filter. `apps/kthx-engine/src/integrations/github/app.ts`
- The App manifest asks for Administration because bosun shares the App, and leaves out Packages because GHCR refuses App tokens. `apps/kthx-engine/test/integrations/github/app-auth.test.ts`
- The engine core holds only an opaque repository reference. The installation credential stays inside the repository host and is never accepted from the browser. `apps/kthx-engine/src/domain/repository.ts`

## Cloud identities and roles

- The engine's federated pool principal can impersonate one service account, which holds every project role, the source bucket and the signer, so the impersonation URL is required. `clusters/offsite/apps/kthx-engine/helm-release.yaml`
- The federated principal names the offsite cluster, the `kthx-engine` namespace and its service account, so no other installation federates through it. `terraform/gcp/projects/bluenose/iam.tf`
- The controller holds token creator because signing a V4 URL through `signBlob` needs it, and `workloadIdentityUser` grants `getAccessToken` only. `terraform/gcp/projects/bluenose/iam.tf`
- Signed URLs use the federated token and never the impersonated one, and live 15 minutes. A hosted runner needs no cloud credential, and a signed URL is a bearer capability that operators never see. `apps/kthx-engine/src/storage/signed-url.ts`
- A `gs://` bundle becomes a signed URL minted after the claim, and the log records only the object path. `apps/kthx-engine/src/commands/builds/dispatch.ts`
- The controller holds `roles/cloudscheduler.admin` as the narrowest predefined role that manages scheduler jobs. `terraform/gcp/projects/bluenose/iam.tf`
- Functions builds run as the compute default account, so the controller holds `serviceAccountUser` on it. That account holds `roles/cloudbuild.builds.builder` because the org policy strips default roles. `terraform/gcp/projects/bluenose/iam.tf`
- The controller holds no project-scope `roles/run.invoker`. It grants the scheduler identity that role on the one Job it fires. `terraform/gcp/projects/bluenose/iam.tf`
- Each cluster's operator reads the vessel's Secret Manager as a directly federated principal with `secretAccessor` only. `terraform/gcp/projects/bluenose/iam.tf`
- The kthx server federates to its own service account with object access to the depot bucket and no token creator role, so signed URLs are refused. `terraform/gcp/projects/bluenose/iam.tf`
- The controller holds `logging.viewer`, because without it an unauthorized log poll shows an empty timeline and does not fail the build. `terraform/modules/kthx-engine-supply-chain/iam.tf`
- The runtime account reads secrets project-wide, because Cloud Run reads a revision's secret env vars as that account and names them at deploy time. `terraform/modules/kthx-engine-vessel/main.tf`
- The controller uses a custom bucket-lister role, because every predefined role with `storage.buckets.list` also grants object reads. `terraform/modules/kthx-engine-vessel/main.tf`
- The engine holds no DNS zone credential. DNS records are DNSEndpoint objects a controller publishes. `apps/kthx-engine/test/extraction/no-dns-credential.test.ts`
- The Apps zone has no Cloudflare Access application, because the route's ExternalAuth filter enforces proxy auth. `terraform/network/cloudflare/kthx-engine.tf`

## Cluster edge and charts

- The oauth2-proxy ReferenceGrant names each `app-<app>` namespace whose Components use `auth: proxy`, because a grant's `from` takes no wildcard. `clusters/base/apps/oauth2-proxy/kthx-apps-reference-grant.yaml`
- The oauth2-proxy cookie domain is zone-wide, because sign-in sets the CSRF cookie at the App's host and reads it at the callback host. Apps with `auth: none` in that zone receive the session. `clusters/offsite/apps/oauth2-proxy/helm-release-patch.yaml`
- The external auth filter forwards only the cookie header, never a client's `x-forwarded` headers or `X-Auth-Request-Redirect`. `packages/charts/kthx-app/tests/render.test.ts`
- The engine chart's own Gateway and route are disabled, because a second route would be a plaintext door to the console. `clusters/offsite/apps/kthx-engine/helm-release.yaml`
- The ReferenceGrant to the engine is scoped to one Service, because a namespace-wide grant would let any route reach the control plane. `clusters/offsite/apps/kthx-engine/kthx-route-grant.yaml`
- The engine runs under one named ServiceAccount with only projected, audience-scoped credentials. The default API credential is never automounted. `packages/charts/kthx-engine/values.yaml`
- Header authentication works only behind a Gateway that replaces identity headers, and enabling it admits only the listed peers to the web pod. `packages/charts/kthx-engine/values.yaml`

## Quick-site server

- The CLI reads token claims but never trusts them, and the server verifies them. `apps/kthx/cli/adc.ts`
- The server verifies Google ID tokens against Google's JWKS and refetches once, throttled, on an unknown key id. A failed fetch keeps the keys in hand, and a service account token may omit `email_verified`. `apps/kthx/server/identity.ts`
- The server accepts two ID-token audiences, the `kthx.dev` URL for `generateIdToken` and gcloud's OAuth client id for a user's ADC refresh. `clusters/offsite/apps/kthx/helm-release.yaml`
- The identity host differs from the control host and sits outside the zone, or any client could assert any login. The header is read only from listed tailnet proxies, since clients can write it. `apps/kthx/server/caller.ts`
- The caller address is the last `x-forwarded-for` entry on the identity host, because the proxy appends and a client writes the head. Elsewhere the header is ignored. `apps/kthx/test/server/identity.test.ts`
- The server refuses to start with an identity host and no tailnet proxies, since every caller would count as anonymous. Pod and tailnet proxy lists stay separate. `apps/kthx/test/server/identity.test.ts`
- `cf-connecting-ip` is read only from trusted proxies, because the Gateway is reachable around cloudflared. An empty list makes the zone one rate-limit key. `apps/kthx/server/http.ts`
- The Cloudflare tunnel never carries private host names, so a private-host request with `cf-connecting-ip` is refused as misrouted. `apps/kthx/server/index.ts`
- The zone is not on the Public Suffix List, so `SameSite=Lax` does not separate sites. The server checks same-origin on every write and on the `/api/ws` upgrade, because the proxy header makes a login ambient. `apps/kthx/server/index.ts`
- `/api/ai` builds upstream headers from scratch and answers `/models` locally. It does not charge GET requests, because a no-cors GET carries no Origin to guard on. `apps/kthx/server/ai.ts`
- The engine API answers on the control host only, to a token whose issuer, audience and subject match the config. Signing keys reload as a set, and the last good set stays when the issuer serves none. `apps/kthx/server/engine.ts`
- The `/api` answer gives the zone URL the CLI builds site addresses from, because a project file must not decide where a bearer is sent. `apps/kthx/server/index.ts`
- The CLI checks a `kthx.json` name against the server's rule, because a cloned file's name becomes a hostname and an object prefix. `apps/kthx/cli/main.ts`
- Quick-site authorization enforces `site_grants` (`viewer`, `editor`, `admin`) and SHA-256 hashed `kthx_st_*` tokens (`apps/kthx/server/grants.ts`, `apps/kthx/server/site-tokens.ts`). Callers carrying `x-kthx-principal-kind: agent` never receive global admin bypass (`apps/kthx/server/internal-sites.ts`), and `private` visibility assets stay in the private depot prefix behind `kthx-proxy --mode=edge` ACL checks (`apps/kthx-proxy/internal/edge/edge.go`). In legacy bucket-write mode without `KTHX_API_URL`, bucket writers can still overwrite objects directly (`apps/kthx/cli/main.ts`).
- `kthx nuke` sends no credential, and the server opens it only to a login in `KTHX_ADMIN_LOGINS` on the identity host. It answers 404 when that list is empty. `apps/kthx/cli/main.ts`
- `kthx dev` listens on loopback only, because it sends the owner's ID token to the live site. Its target URL comes from the origin and never from the project. `apps/kthx/cli/dev.ts`
- The visitor cookie key and the Postgres password key stay separate, and a missing or short HMAC key fails boot. `apps/kthx/server/env.ts`
- The visitor cookie is signed over site and id with the `__Host-` prefix. A retired key verifies but never signs, so rotating `KTHX_ME_KEY` keeps each visitor id. `apps/kthx/server/me.ts`
- Write limits use visitor, address and site buckets because each alone is bypassable. The owner skips the first two, and a cookieless request skips the visitor bucket. `apps/kthx/server/limits.ts`
- Rate limits key an IPv6 caller by its /64, because a residential customer gets one. `apps/kthx/test/server/limits.test.ts`
- The file store never accepts HTML, SVG, JavaScript or XML, because they would run script as the site. Files serve with `nosniff` and as attachments unless a browser renders without executing. `apps/kthx/server/files.ts`
- The files API accepts images, audio, video, PDF, JSON and text only. `packages/kthx/sdk.js`
- The control host serves only JSON, the CLI tarball, an empty 204 and one escaped not-here page, because the console shares its origin. `apps/kthx/test/server/control-types.test.ts`
- The MCP tools check collection, id and etag arguments before they become path text or a header. A dropped `If-Match` would turn compare-and-set into a blind write. `apps/kthx/server/mcp.ts`
- The underscore surface has no login, so anyone on a site's origin reads and writes its keys. `packages/kthx/underscore.ts`
- Each site has its own Postgres database and LOGIN role, and the role password derives from `KTHX_PG_KEY` and is never stored. `apps/kthx/server/pg.ts`
- The control role inherits each site role without SET, so `DROP DATABASE FORCE` can end site sessions while the control role never acts as the site. `apps/kthx/server/pg.ts`
- CONNECT and TEMP are revoked from PUBLIC and CONNECT is granted to the site role, because a template does not copy database ACLs. Group membership marks a site role, never its name. `apps/kthx/test/server/db.test.ts`
- Postgres system names such as `postgres` and `template0` are reserved as site names. `apps/kthx/test/server/sites.test.ts`
- The database enables superuser access as break-glass for when the control role locks itself out of a site database. `packages/charts/kthx/templates/database.yaml`
- The pod does not automount a ServiceAccount token, and the process never calls the Kubernetes API. `packages/charts/kthx/templates/server.yaml`
- The NetworkPolicy omits a clause for a missing proxy, because it would admit a pod label anyone may set. Peers put the namespace and pod selector in one entry, since two entries are an OR. `packages/charts/kthx/tests/render.test.ts`
- The chart keeps the console off internet-facing hosts, because a ReferenceGrant trusts every route in the namespace. `packages/charts/kthx/tests/render.test.ts`
- The tailnet Ingress never enables Tailscale Funnel, which would publish the host with no identity headers. `packages/charts/kthx/tests/render.test.ts`
- The public directory shows a site's owner, an email address, only to that owner. `apps/kthx/server/sites.ts`
- The release-archive carry-over runs as a person, because no service account can read the source archives and write the depot. `scripts/kthx-carry-over.sh`

## Source bundles and detection

- Detection reads declared dependencies only and never evaluates foreign build config such as `next.config.js`, so repository code does not run at connect time. `apps/kthx-engine/src/domain/detection/declared.ts`
- Detection scope checks are string-only. The disk-backed source tree also resolves real paths inside the root, because an unpacked archive is untrusted and `Bun.file` follows symlinks. `apps/kthx-engine/src/domain/detection/scope.ts`
- Staging hashes one owned copy of the bytes and stores that copy. A depot never replaces bytes at a digest, and the receipt is signed after the depot accepts them. `apps/kthx-engine/src/domain/source-bundle.ts`
- The upload route converts or refuses the archive before staging, so the digest covers the converted bytes. `apps/kthx-engine/src/web/upload.ts`
- The source depot bucket comes from the installation manifest and never from a request. `apps/kthx-engine/src/storage/archives.ts`
- Archive handling sums a ZIP's declared sizes before inflating and rejects a path with a `..` segment, so one app cannot write into another's site. `packages/archive/archive-format.ts`
