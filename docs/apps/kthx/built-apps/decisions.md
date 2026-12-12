---
title: Built apps decisions
description: Constraints behind kthx built apps that a maintainer would otherwise break, each with the file it governs.
---

These are the constraints behind kthx built apps, each with the file it governs. [Built apps](../built-apps.md) describes the behavior.

## Build routes

- The build workflow makes railpack's plan check its own start command, because a Go library-root module builds to a non-executable file and exits 0. `.github/workflows/kthx-engine-build.yml`
- A build runner prints its report as one base64 line behind a plain-text marker, so log processing cannot alter it. The last valid report wins. `apps/kthx-engine/src/adapters/build/report.ts`
- The engine verifies the report's statement field, and a test checks the statement's builder id. `.github/workflows/kthx-engine-build.yml`
- The Dockerfile context probe is POSIX sh only and appears verbatim in the hosted build workflow. A test checks the match, and the engine's detection mirrors it. `apps/kthx-engine/src/adapters/build/buildkit.ts`
- The zero-config build copies the railpack plan generator out of the pinned frontend image, so the plan and the frontend come from one release. `apps/kthx-engine/src/adapters/build/buildkit.ts`
- A build records an artifact and deploys nothing, so a rollback needs no rebuild. Core signs the digest a route reports. `apps/kthx-engine/src/adapters/build/contract.ts`
- Core names each remote build by its dispatch id, because cancel runs in another process and finds the build from the Build row alone. `apps/kthx-engine/src/adapters/build/contract.ts`
- The GitHub Actions route tells developer failures from platform ones by the workflow step named Build and push, so the constant must match the workflow. `apps/kthx-engine/src/adapters/build/github-actions.ts`
- A route never blames the developer for a platform fault. A cancelled, expired or timed-out build reports TIMEOUT, a failed platform step reports ARTIFACT_UNAVAILABLE, and a green run with no report is an internal failure. `apps/kthx-engine/src/adapters/build/github-actions.ts`
- The hosted route dispatches the caller workflow in the connected repository, because that repository cannot see the reusable workflow. A dispatch names a branch, so the version pin lives in the caller. `apps/kthx-engine/test/adapters/build-routes.test.ts`
- The hosted route asks GitHub for the run log as JSON. The endpoint redirects to a text blob, and a text Accept header gets a 415. `apps/kthx-engine/test/adapters/build-routes.test.ts`
- A workflow dispatch returns no run id, so the engine finds its run by a correlation the caller stamps into the run name. Step states are readable during a run, but log text only at the end. `apps/kthx-engine/src/integrations/github/app.ts`
- The CI caller passes one opaque spec input, so a new build parameter never touches the caller. The caller grants permissions, because a called workflow can only narrow the token. `apps/kthx-engine/src/integrations/github/config-pr.ts`
- The caller workflow holds no stored credential, uses federated cloud identity, and grants packages write itself. `apps/kthx-engine/test/integrations/github/config-pr.test.ts`
- In-cluster build Jobs never retry, because core owns retries and a retry would push a second artifact. They carry an active deadline, run at Pod Security baseline, and keep layer cache in the registry. `apps/kthx-engine/src/adapters/build/in-cluster.ts`
- The in-cluster route reads a Job's Failed condition before its failed count, because the controller deletes the pod it ends. Cancel deletes with background propagation so the pod stops building. `apps/kthx-engine/src/adapters/build/in-cluster.ts`
- The in-cluster route generates the railpack plan with the release that reads it, because the plan format is versioned with railpack. The frontend takes a JSON plan, so a syntax stub fails the build. `apps/kthx-engine/test/adapters/build-routes.test.ts`
- The BuildKit program passes attestations to buildctl as frontend options, because `--attest` is a buildx flag. Exporter name lists carry buildctl CSV quotes. `apps/kthx-engine/test/adapters/build-routes.test.ts`
- The cloud route attests the image index and each platform child manifest, because attestation binds one artifact URL and Cloud Run resolves the index to its child before admission. `apps/kthx-engine/test/adapters/build-routes.test.ts`
- The cloud route starts a fresh log search on every poll, because a page token continues one search and not a live log. `apps/kthx-engine/test/adapters/build-routes.test.ts`
- The cloud route appends its minted credential to the variable the program reads, because the program's `mktemp` config hides earlier ones. It escapes every dollar as `$$`, because the build service refuses unknown substitutions. `apps/kthx-engine/test/adapters/registry-auth-delivery.test.ts`
- The zero-config arm writes the railpack build command as a string and the config path relative to the app source. BuildKit argv-splits the object form, so a single quote is refused. `apps/kthx-engine/test/adapters/declaration-arm.test.ts`
- The files arm writes a `FROM scratch` plus `COPY . /` Dockerfile on every path, because the static OCI reader expects one gzipped tar layer. `apps/kthx-engine/test/adapters/files-artifact-arm.test.ts`
- The platform builder step records each symlink in a manifest for the deploy adapter to recreate, because the bundle admits regular files only. Dereferencing would ship a function twice, and dropping a link would lose its route. `apps/kthx-engine/test/adapters/files-artifact-arm.test.ts`
- A build route publishes to a registry that every Target of the App's Components can pull from. Otherwise the Build is green and the Deploy fails. `apps/kthx-engine/src/commands/apps/build-route.ts`
- A stale base image on a built app is reported and never rebuilt automatically. `apps/kthx-engine/src/adapters/build/contract.ts`

## Build dispatch and claims

- The engine caps concurrent builds at three for each App, so one push loop cannot take every runner. `apps/kthx-engine/src/commands/builds/dispatch.ts`
- A Build is keyed on component, commit and artifact shape, not on a Target. Same-shape Targets with different website build args share one artifact. `apps/kthx-engine/src/commands/builds/dispatch.ts`
- A build dispatch id is a fencing token, and every write after the claim matches on it. A superseded attempt or a revived expired claim writes nothing. `apps/kthx-engine/src/commands/builds/dispatch.ts`
- A build attempt that lost its claim reports failed, never ok, because the build pass auto-deploys on success. `apps/kthx-engine/src/commands/builds/dispatch.ts`
- The engine refuses to re-arm a running Build whose lease is live, because that would revoke the claim without stopping the generator. An expired lease resets to pending. `apps/kthx-engine/test/commands/deploys.test.ts`
- The build pass drops dispatch refusals, so dispatch writes each one to the attempt log once per distinct sentence. `apps/kthx-engine/test/commands/build-dispatch-refusal.test.ts`
- Whether a Build deploys on success is recorded when the Build is requested, because the App's auto-deploy setting can change before the verdict. `apps/kthx-engine/src/db/schema.ts`
- A Build records its own bundle subpath, because two uploads to one App can wrap their top-level directory differently. `apps/kthx-engine/src/db/schema.ts`
- Build ids are bigserial because rollback compares them as a total order. `apps/kthx-engine/src/db/schema.ts`
- Adopting a sibling's build copies its Build row under the adopter, so every admission gate runs again on the copied evidence. A source at one build level does not satisfy a Target with a higher policy. `apps/kthx-engine/test/commands/build-adopt.test.ts`

## Artifacts and registries

- A build always pushes at least one destination and one tag, because an untagged image falls to the first retention pass. `apps/kthx-engine/src/adapters/build/contract.ts`
- The engine pushes an immutable digest-derived tag beside `latest`. Retention counts tags, so `latest` alone leaves a rollback depth of one. `apps/kthx-engine/src/commands/builds/dispatch.ts`
- The immutable tag derives from the bundle digest with the colon replaced, because a tag cannot contain a colon. `apps/kthx-engine/src/domain/artifact-name.ts`
- Docker Hub allows two path levels, so the App and Component names join with a hyphen there and with a slash elsewhere. A name no registry accepts is refused when declared. `apps/kthx-engine/src/domain/artifact-name.ts`
- The installation's registry is a namespace, and registries reject a bare namespace as a name. The engine builds each destination as the namespace followed by the app and component names. `apps/kthx-engine/test/commands/build-destination.test.ts`
- The engine pushes only to registries the route can authenticate to, because buildctl exports every reference at once and one 401 fails the push. `apps/kthx-engine/src/domain/artifact-name.ts`
- Docker Hub credentials sit in the Docker config under the legacy index URL, the only key BuildKit reads. Under either hostname the push fails with `push access denied`. `apps/kthx-engine/test/adapters/registry-auth-delivery.test.ts`
- The engine probes Docker Hub through `registry-1.docker.io`, because `docker.io` does not serve the distribution API. `apps/kthx-engine/test/domain/artifact-registry.test.ts`
- The engine holds no push identity for a registry, so a 401 from the version endpoint counts as reachable. A Target with no reachable registries list pulls from the first declared registry. `apps/kthx-engine/test/commands/artifact-registries.test.ts`
- Registry credentials come only from stored rows, because GHCR accepts only classic personal access tokens and an Actions run's own token, never a GitHub App token. `apps/kthx-engine/src/adapters/registry.ts`
- The files artifact pull picks the image manifest out of an index, because provenance attestations add an attestation manifest and an unknown platform entry. `apps/kthx-engine/src/adapters/deploy/static/oci.ts`
- Bytes that never arrive are the platform's fault. Bytes that arrive but are not a files artifact are the build's fault and report BUILD_FAILED. `apps/kthx-engine/src/adapters/deploy/static/bundle.ts`

- Repository commits stage into the same durable depot as uploads, because a hosted runner cannot fetch a bundle from the engine pod's disk. `apps/kthx-engine/src/adapters/registry.ts`
- Fetched commit archives are reframed into a canonical gzip before the digest is taken, because the host's gzip wrapper differs between fetches of one commit. `apps/kthx-engine/src/adapters/registry.ts`
- The source-bundle table is a commit-to-bundle hint only. The bucket expires ephemeral bundles, so the cache checks every hit and the stager restages a missing one. `apps/kthx-engine/src/db/schema.ts`
- A rerun inherits a durable source bundle but stages an ephemeral one again, because a copied stale upload handle fails at fetch. `apps/kthx-engine/test/commands/rerun-bundle-staging.test.ts`
- Staging refuses submodules, LFS and any commit that differs from the one requested, because one immutable bundle cannot reproduce them. The engine resolves the sha first. `apps/kthx-engine/src/domain/source-bundle.ts`
- A repository and an archive share one pipeline, and an archive's bundle digest stands in for its commit, so re-uploading the same bytes reuses the Build. An uploaded image is refused. `apps/kthx-engine/src/domain/source.ts`
- The engine stages an uploaded archive byte for byte, because a re-pack changes the digest. The build hull checks digest and size with `sha256sum` before it extracts. `apps/kthx-engine/test/web/upload.test.ts`

## Detection and framework slugs

- A Dockerfile changes how kthx builds code and never what kind of Component it is. `apps/kthx-engine/src/domain/detection/ladder.ts`
- Once a scope has a kthx file, malformed or unknown input stops reconciliation. `apps/kthx-engine/src/domain/detection/kthx-file.ts`
- Each framework preset names its Vercel framework slug, because `vercel build` does no detection and serves an SSR app's sources without it. An unsuffixed slug names an old major version. `apps/kthx-engine/src/domain/detection/declared.ts`
- Preset order lets a specific framework win over Vite, and a wrong slug builds the project as Other. `apps/kthx-engine/test/domain/detection.test.ts`
- A Vercel SSR build with no framework named is refused at dispatch, because the platform would build the scope as plain files and serve its sources on a green Build. `apps/kthx-engine/src/commands/builds/dispatch.ts`
- The Vercel adapter sets framework, build command and install command to null on a project, so the platform serves the upload and builds nothing. `apps/kthx-engine/test/adapters/vercel.test.ts`
- A website builds as vercel-output where the Target accepts it, because that format runs functions and keeps SSR, ISR and API routes. `apps/kthx-engine/src/domain/placement.ts`
- The GitHub source tree is pinned to a commit, so the proposal shown and the kthx file in the configuration PR describe one revision. `apps/kthx-engine/src/domain/detection/tree.ts`

## Datastores

- A Datastore connection is a `secret://` reference, or `redis://` for Valkey, because Redis clients reject a `valkey://` scheme. `apps/kthx-engine/src/adapters/datastore/contract.ts`
- A Datastore lives in the datastore namespace and never names an App, so it outlives detachment. A ref naming another namespace stays there, because CloudNativePG cannot move a PVC. `apps/kthx-engine/src/adapters/datastore/kubernetes.ts`
- A Datastore outlives its Apps. Deleting an App only detaches its Datastores, and removing a vessel or disconnecting a repository never deletes Datastores, Targets or Apps. `apps/kthx-engine/src/db/schema.ts`
- Datastore names are limited to 50 characters because both operators suffix them for child objects. A longer name is refused, never truncated. `apps/kthx-engine/src/adapters/datastore/kubernetes.ts`
- A Datastore row is written PENDING before provisioning, and a unique name per vessel is a database constraint, so a collision fails before anything exists. `apps/kthx-engine/src/db/schema.ts`
- An operator whose pods admission refuses still reports itself working, so a refusal event outranks its status line in a Datastore's detail. The phase stays unchanged. `apps/kthx-engine/src/adapters/datastore/kubernetes.ts`
- Datastore destroy removes the policy and backup schedule only inside the datastore namespace, because nothing garbage-collects them and the Role elsewhere returns a 403 that makes the row undeletable. `apps/kthx-engine/src/adapters/datastore/kubernetes.ts`
- Protect re-applies the full Cluster with the size from the live object, because omitting a field this field manager owns releases it and the operator drops it. `apps/kthx-engine/src/adapters/datastore/kubernetes.ts`
- Postgres Datastores set no storageClass, so the cluster default decides and the engine holds no installation fact. `apps/kthx-engine/src/adapters/datastore/kubernetes.ts`
- Valkey Datastores set persistence because the operator default is ephemeral. They run a restricted pod security context with user 999, and the exporter is off because its image rejects that uid. `apps/kthx-engine/src/adapters/datastore/kubernetes.ts`
- Postgres status reads the Ready condition, because `status.phase` is prose the operator may reword. A Valkey Degraded state is terminal because core never times out a Datastore. `apps/kthx-engine/src/adapters/datastore/kubernetes.ts`
- The engine records a Datastore's admitted namespace as text and rewrites the admit after an interval, because a deleted policy leaves both stored columns agreeing. `apps/kthx-engine/src/db/schema.ts`
- Datastore values reach the App chart keyed by shape, so the chart never learns engines. A reference that is not `secret://` is an address and never a credential. `apps/kthx-engine/src/adapters/deploy/kubernetes/values.ts`
- A release that attaches a Datastore from another Vessel is refused, because a secretKeyRef cannot cross namespaces. A Secret in another namespace goes through the chart's ExternalSecret. `apps/kthx-engine/test/commands/deploys.test.ts`
- The variable each Datastore engine is read through is fixed and never a config entry. The operator owns credential rotation. `apps/kthx-engine/test/commands/deploys.test.ts`
- The engine adds the barman-cloud plugin and a ScheduledBackup to a Postgres Datastore only when the backup namespace holds one ObjectStore. A second store stops new Datastores archiving. `clusters/base/platform/kthx-engine-target/backup/object-store.yaml`

## Deploy state and locking

- Each Component and Target pair has one desired-state row, and `SELECT ... FOR UPDATE` on it makes concurrent deploys an atomic check-and-set. `apps/kthx-engine/src/db/schema.ts`
- Deploy intents and cancels read the desired row with a locking read, so concurrent intents serialize and a cancel reports the attempt a competing claim committed. `apps/kthx-engine/test/commands/deploy-cancel.test.ts`
- Every write that settles a Deploy matches the attempt id that holds its claim, because a lease can be reclaimed mid-apply. `apps/kthx-engine/src/db/schema.ts`
- A Component records its placed Target in its own column, because any intent on a retired pair makes the newest desired row the wrong answer. `apps/kthx-engine/src/db/schema.ts`
- The engine skips a deploy of a commit already desired on a pair, because re-applying an identical artifact on Vercel creates another production deployment. `apps/kthx-engine/src/commands/apps/deploy.ts`
- A release the pair does not desire reads superseded wherever it is shown, and a Build reads the state of its release rather than a phase of its own. A Build with no release is Built and never moving. `apps/kthx-engine/src/commands/builds/get-detail.ts`
- Editing a Component's entrypoint, schedule or reach writes the row and applies nothing until the next Deploy. `apps/kthx-engine/test/commands/component-reach.test.ts`
- A rollback replays a release's entrypoint and schedule, which say how the artifact runs. It takes reach and auth from the Component as it is now, so it never republishes what an operator withdrew. `apps/kthx-engine/test/commands/component-command.test.ts`
- Unlocking an App resumes the held push, except after a rollback, because the branch still points at the newer commit. `apps/kthx-engine/test/commands/app-lock.test.ts`
- The engine tears workloads down before it deletes rows, so a crash leaves a retryable delete. It tears down a failed Deploy's resource too, and keeps an App-scoped container another App shares by name. `apps/kthx-engine/src/commands/apps/delete.ts`
- A workload name is stable across redeploys, because a different name is a second workload. Past the length limit the tail is a digest of the full name, and DNS publish and withdraw compute the same handle. `apps/kthx-engine/src/domain/workload-name.ts`
- The engine restarts a workload by stamping the request time on its template, because only a template change rolls the platform. Each restart needs a new value. `apps/kthx-engine/src/adapters/deploy/contract.ts`
- A job run's env is appended after the template's variables in every container, so a duplicated name resolves to the last entry. Adapters report names and never values. `apps/kthx-engine/src/adapters/deploy/contract.ts`
- Probing a cluster before it becomes a Target degrades each unreadable field to empty, because partial RBAC is normal. Only an unanswered address is fatal. `apps/kthx-engine/src/adapters/deploy/contract.ts`

## Kubernetes adapter

- The adapter writes with server-side apply and forces conflicts, so fields another manager sets survive. The field manager name is the same in every installation. `apps/kthx-engine/src/adapters/deploy/kubernetes/api.ts`
- A create call that answers 404 created nothing, so the adapter treats it as a fault. `apps/kthx-engine/src/adapters/deploy/kubernetes/api.ts`
- The adapter deletes a batch Job with explicit propagation, because the API default orphans its pods. `apps/kthx-engine/src/adapters/deploy/kubernetes/api.ts`
- Argo takes an OCI registry in its repoURL without the scheme, and refuses a source that sets both chart and path. The adapter sets chart for OCI references and path otherwise. `apps/kthx-engine/src/adapters/deploy/kubernetes/argo-application.ts`
- A Flux HelmRelease sets chart or chartRef, never both, and `chart.spec.sourceRef` cannot name an OCIRepository, so OCI references use chartRef. `apps/kthx-engine/src/adapters/deploy/kubernetes/flux-helmrelease.ts`
- A Flux chartRef names only the object, so the adapter checks that the OCIRepository url matches the declared chart. `apps/kthx-engine/src/adapters/deploy/kubernetes/index.ts`
- The adapter sets Flux retries to 0 because core owns reconciliation. The last failure is still remediated, so a failed release never serves after its verdict. `apps/kthx-engine/src/adapters/deploy/kubernetes/flux-helmrelease.ts`
- Each Helm action timeout is two fifths of the deadline, so a failed action and its remediation both end inside it. `apps/kthx-engine/src/adapters/deploy/kubernetes/index.ts`
- A HelmRelease whose observed generation lags stays at APPLYING, because Flux's stale Ready would show a broken re-deploy green. `apps/kthx-engine/src/adapters/deploy/kubernetes/flux-helmrelease.ts`
- Flux's Ready judges the last reconcile and not a later crash, so the adapter fails a ready service whose Deployment reports Available False. Only an explicit False counts. `apps/kthx-engine/src/adapters/deploy/kubernetes/index.ts`
- A ready HelmRelease says Helm applied the routes, not that a gateway accepted them, so a route with ResolvedRefs false holds the release at WAITING. A Target that may not list routes is not judged on them. `apps/kthx-engine/src/adapters/deploy/kubernetes/http-route.ts`
- The adapter polls for a bounded window and never watches, because a watch across a WAN tunnel can die while still looking connected. `apps/kthx-engine/src/adapters/deploy/kubernetes/index.ts`
- A failed status read says nothing about the release, so only the deadline ends a run of failed reads. `apps/kthx-engine/src/adapters/deploy/kubernetes/index.ts`
- A pending release's pods are read every ten seconds, because Flux remediates before it reports failure and the pods may be gone. A later empty read never replaces an earlier one that saw the cause. `apps/kthx-engine/src/adapters/deploy/kubernetes/index.ts`
- The failure read covers one Deploy's pods, events and ExternalSecrets, so another rollout's crash is never this one's cause. A list that throws reads as empty. `apps/kthx-engine/src/adapters/deploy/kubernetes/index.ts`
- The diagnosis checks undelivered ExternalSecrets before any pod symptom, and names REJECTED for a release with no pods only after the delivery object reports failure. At a deadline with no evidence the verdict stays TIMEOUT. `apps/kthx-engine/src/adapters/deploy/kubernetes/diagnose.ts`
- The raw diagnosis of a failed deploy stays in the verdict's debug field, because cluster pods and events expire in about an hour. `apps/kthx-engine/src/adapters/deploy/kubernetes/diagnose.ts`
- The adapter reads a 4xx as the cluster refusing the object, except 401, 403 and 404, which mean the platform's credential or a missing namespace or group. `apps/kthx-engine/src/adapters/deploy/kubernetes/index.ts`
- A job run's name is limited to 57 characters, since its pod adds six and the result must fit a 63-character DNS label. `apps/kthx-engine/src/adapters/deploy/kubernetes/index.ts`
- The adapter refuses an illegal App and Target name combination instead of truncating it, because the operator cannot find a truncated namespace. `apps/kthx-engine/src/adapters/deploy/kubernetes/index.ts`
- A manual run Job is owned by its CronJob so the history limit prunes it, and sets no blockOwnerDeletion because that needs finalizer rights. A run is named by the second it is requested, so a double press makes one run. `apps/kthx-engine/src/adapters/deploy/kubernetes/index.ts`
- A restart re-applies with the resourceVersion it read, so a deploy landing in between gets a 409 and the old digest is never re-applied. `apps/kthx-engine/src/adapters/deploy/kubernetes/index.ts`
- The adapter reads a job's placed name from the delivery object's values, because the chart's fullname truncates differently from the engine's workload name. `apps/kthx-engine/src/adapters/deploy/kubernetes/index.ts`
- A gateway address is never a hostname, because the platform's private address becomes a DNS A record. `apps/kthx-engine/src/adapters/deploy/kubernetes/index.ts`
- `VALUES_CONTRACT` must match the value contract the App chart's `Chart.yaml` declares. Helm ignores unknown values silently, so a mismatch fails the Target's prerequisites. `apps/kthx-engine/src/adapters/deploy/kubernetes/values.ts`
- In the chart's shared values the engine's value wins and merging goes one level deep, so a key such as resources is never half one side's. `apps/kthx-engine/src/adapters/deploy/kubernetes/values.ts`
- The engine refuses an operator value in the app class or in a key the chart has no class for. `apps/kthx-engine/src/adapters/deploy/kubernetes/values.ts`
- Secret environment values pin a remote version and never latest, so a config change is a new Deploy. `apps/kthx-engine/src/adapters/deploy/kubernetes/values.ts`

## Cloud Run adapter

- The adapter takes images only and never a source archive the runtime would build. `apps/kthx-engine/src/adapters/deploy/cloudrun/index.ts`
- The engine reads a deploy's phase from the resource's terminal condition, never from the API accepting the apply. `apps/kthx-engine/src/adapters/deploy/cloudrun/status.ts`
- Container command and args are omitted when unset, never empty, because Cloud Run reads an empty command as an override that runs nothing. The Kubernetes chart skips an empty list the same way. `apps/kthx-engine/src/adapters/deploy/cloudrun/service.ts`
- Cloud Run labels use the product prefix because a label key may hold no dot or slash. The Deploy id sits on the revision template, so changing it rolls a revision. `apps/kthx-engine/src/adapters/deploy/cloudrun/service.ts`
- Cloud Run has no restart verb, so restart writes only a stamp under an updateMask and a job is refused. `apps/kthx-engine/src/adapters/deploy/cloudrun/index.ts`
- Capability discovery declares amd64 and no GPU, because no call reports them and a wrong guess places a workload where it cannot run. `apps/kthx-engine/src/adapters/deploy/cloudrun/index.ts`
- Jobs set maxRetries to 0 because the runtime defaults to 3, and zero matches the chart's backoffLimit. `apps/kthx-engine/src/adapters/deploy/cloudrun/job.ts`
- Job log entries use the `cloud_run_job` resource type and a `job_name` key, so a revision filter never matches them. `apps/kthx-engine/src/adapters/deploy/cloudrun/index.ts`
- Log resume uses a cursor of timestamp and insertId, because a page token expires and names a place in one query. `apps/kthx-engine/src/adapters/deploy/cloudrun/logs.ts`
- Schedules run in UTC, matching the chart's CronJob, so a cron expression means the same hour on both backends. `apps/kthx-engine/src/adapters/deploy/cloudrun/scheduler.ts`
- A job schedule is refused when the Target names no service account, because Cloud Scheduler authenticates its call and would fail every tick while the Component reads LIVE. `apps/kthx-engine/src/adapters/deploy/cloudrun/index.ts`
- Deploys order their writes so nothing fires under stale state. An old schedule goes before the Job write, the invoker policy tightens before rollout, a new schedule goes last, and destroy removes the schedule first. `apps/kthx-engine/src/adapters/deploy/cloudrun/index.ts`
- Cloud Scheduler has no upsert, so the adapter patches with an explicit updateMask and creates on a 404. Some APIs replace everything when the mask is absent. `apps/kthx-engine/src/adapters/deploy/cloudrun/index.ts`
- Schedule observation returns null only on proof of absence, a 404 or SERVICE_DISABLED, because null makes core report a stopped schedule. Not knowing is undefined. `apps/kthx-engine/src/adapters/deploy/cloudrun/index.ts`
- The engine sorts job executions itself, because the list call documents no order. It polls through early 404s on a first deploy, because the resource appears behind its Operation. `apps/kthx-engine/test/harness/fakes/cloudrun-api.ts`
- A function update always sends the environment variables field, because under an update mask an absent field leaves a removed variable on the Service. `apps/kthx-engine/test/functions/cloud-functions.test.ts`
- A Cloud Run Target turns on the project's admission policy only when a policy endpoint is set. Without a service account the revision runs as the default compute account, which the controller cannot act as. `apps/kthx-engine/src/domain/target.ts`
- Cloud multipart requests go through a separate form call, because the Request object must write the multipart Content-Type with its boundary. `apps/kthx-engine/src/adapters/deploy/cloud/http.ts`

## Static, Vercel and Pages adapters

- A static hosting site id is global and stays reserved after deletion. The adapter calls a name spent only when the read-back answers 404 after a 409 on create, and a failed read-back says nothing. `apps/kthx-engine/test/adapters/static.test.ts`
- The app delete review warns that the site address is spent before the operator confirms. `apps/kthx-engine/test/commands/delete-app.test.ts`
- The Vercel deploy and store adapters derive the same project name, or config is written to a project nothing deploys to. Vercel caps the name at 100 characters, so only length is enforced. `apps/kthx-engine/src/domain/vercel-project.ts`
- The Vercel adapter recreates a deployment's symlinks with their targets verbatim, because the platform counts a linked function as the one it points at. `apps/kthx-engine/test/adapters/vercel.test.ts`
- The edge static-hosting adapter keys each asset with the platform's published formula, BLAKE3 over the base64 contents plus the extension without its dot, in hex, cut to 32 characters. `apps/kthx-engine/test/adapters/pages.test.ts`
- A static site's URL is the project subdomain, because a deployment's own URL changes every release. The vanity record is a proxied CNAME to that subdomain, since Cloudflare flattens an apex CNAME. `apps/kthx-engine/test/adapters/pages.test.ts`
- The adapter reads a custom domain back instead of trusting a status code, because the duplicate-domain refusal is undocumented. `apps/kthx-engine/test/adapters/pages.test.ts`
- Firebase Hosting reserves the id of a deleted site forever, so a later create answers 409 and the read-back finds nothing. The engine treats that id as taken. `apps/kthx-engine/test/harness/fakes/hosting-api.ts`

## GitHub integration

- GitHub answers a renamed repository under its old name with a silent redirect, so the engine detects a rename only by comparing the returned full name. `apps/kthx-engine/src/domain/repository.ts`
- The engine keys a repository row on the full name GitHub answers with, because the row's unique key is case-sensitive and blind to renames. `apps/kthx-engine/test/commands/repositories.test.ts`
- GitHub answers a missing repository and one outside the installation's selection identically, so the not-found message names both causes. `apps/kthx-engine/test/commands/repositories.test.ts`
- A spent GitHub quota reports RATE_LIMITED, apart from ACCESS_LOST and NOT_FOUND. A 403 with the remaining-quota header at zero is a spent quota. `apps/kthx-engine/src/integrations/github/http.ts`
- The GitHub client pins the API version so a default change cannot alter a response it parses. `apps/kthx-engine/src/integrations/github/http.ts`
- Connecting a repository with nothing the engine can build is refused and writes no row, because the repo loop would reconcile a scopeless row forever. `apps/kthx-engine/test/commands/repositories.test.ts`
- A missing pull request reads as closed instead of failing, because it is as unmergeable as one closed by hand. `apps/kthx-engine/src/domain/repository.ts`
- The configuration pull request is written through Git's object model as one transaction, so a partial configuration never exists. `apps/kthx-engine/src/domain/repository.ts`
- Branch updates are forced because the engine writes only branches it owns. An update to a missing branch answers 422, and the branch is then created. `apps/kthx-engine/src/integrations/github/app.ts`
- When GitHub refuses a second pull request for the same head, the engine reuses the open one and rewrites its title and body. A failed lookup throws instead of reading as none open, which would open a duplicate. `apps/kthx-engine/src/integrations/github/app.ts`
- A truncated tree listing throws, because detection on part of a tree answers wrongly. Only blobs are listed, since a submodule's content is in another repository. `apps/kthx-engine/src/integrations/github/app.ts`

## Targets, vessels and names

- A vessel's kind does not decide which Targets exist. The connect probe's answer does. `apps/kthx-engine/src/domain/vessel.ts`
- A refused or unreachable read, such as a 403 or missing federation, establishes nothing and registers the Target unhealthy. Only an established absence withholds the Target. `apps/kthx-engine/src/domain/vessel.ts`
- Function hostnames use the first declared zone the Cloudflare account carries. An unread listing falls back to the first declared zone, so a failed probe never blocks a deploy. `apps/kthx-engine/src/domain/vessel.ts`
- The connect screen prefills from a healthy Target of the same adapter and never carries a value that names one instance, such as an API server, project or gateway address. `apps/kthx-engine/src/domain/target-onboarding.ts`
- Orphaning and faults on a disconnected Target are timestamps beside the phase, not phases. `apps/kthx-engine/src/domain/target.ts`
- The app namespace pattern is a default, not a required field, because requiring it invalidates every stored manifest and re-seeds the installation. `apps/kthx-engine/src/domain/target.ts`
- A Cloud Run Target fires schedules through Cloud Scheduler, which authenticates its `jobs.run` call, so a Target with no runtime identity cannot fire a schedule. `apps/kthx-engine/test/domain/capabilities.test.ts`
- A build route name is the installation's own word, so the platform behind it comes from the manifest's route table. The engine never hard-codes a platform for a route. `apps/kthx-engine/test/commands/workspace-deploy-details.test.ts`
- The engine accepts an external-dns controller only when its annotation prefix is one the engine writes under. The fqdn-template flag stays inert only while combine-fqdn-annotation is absent. `apps/kthx-engine/test/harness/external-dns-installation.ts`

## Cluster, chart and cloud

- Flux owns the `kthx-apps` Gateway, because the App chart renders only routes and no release could then remove it. Its address is pinned and free inside the load-balancer range, since private Apps' A records point at that literal. `clusters/folly/apps/kthx-engine-target/gateway.yaml`
- The Gateway admits routes by namespace label and holds one wildcard listener per zone, because no release could own a per-App listener or certificate. Each App's DNSEndpoint decides which Gateway a name reaches. `clusters/folly/apps/kthx-engine-target/gateway.yaml`
- A wildcard certificate binds one label, so kthx App names are flat, such as `plainboi-web`, never `web.plainboi`. `clusters/offsite/apps/kthx-engine/gateway.yaml`
- An apex App or the apex quick-site host rides the http-gateway listener or the kthx chart's own route, because a wildcard never matches the apex and the edge terminates its TLS. `clusters/offsite/apps/kthx-engine/gateway.yaml`
- The engine reconciler's memory limit follows the vercel CLI, which uploads a prebuilt artifact of about 100MB. A 512Mi limit OOM-kills it mid-deploy and abandons the attempt in APPLYING. `clusters/offsite/apps/kthx-engine/helm-release.yaml`
- The kthx-app chart carries a values-contract annotation that the engine reads when a Target is pinned. `packages/charts/kthx-app/Chart.yaml`
- The kthx-app chart renders no Datastore, Gateway, certificate or Namespace, because the engine owns them. A release-scoped datastore dies with the release, and a release-scoped gateway takes every other app's routes with it. `packages/charts/kthx-app/tests/render.test.ts`
- The chart renders a NetworkPolicy and no PodDisruptionBudget, because a minAvailable of 1 at one replica blocks the node drain of every auto-upgrade reboot. `packages/charts/kthx-app/tests/render.test.ts`
- A routed component admits the gateway through a CiliumNetworkPolicy on the ingress entity. Cilium's host-networked gateway Envoy carries that identity, no namespace selector matches it, and without the policy the listener answers 503. `packages/charts/kthx-app/tests/render.test.ts`
- A kthx route carries a controller annotation other than dns-controller, so external-dns skips it and only the engine's DNSEndpoint publishes the record. `packages/charts/kthx-app/tests/render.test.ts`
- The ExternalSecret refreshes every minute so it resyncs when a deploy changes pinned references. A zero interval leaves the Secret without newly added config keys. `packages/charts/kthx-app/templates/externalsecret.yaml`
- The ExternalSecret that mirrors a datastore credential polls hourly, because the datastore operator rotates the credential without a deploy. `packages/charts/kthx-app/values.yaml`
- The bluenose vessel enables the Cloud Build and Cloud KMS APIs although builds and keys live in trusted-builds, because GCP bills and checks the consumer project of the controller's federated token. `terraform/gcp/projects/bluenose/services.tf`

- The demo pair deploys as a service, because a website gets no REDIS_URL and a valkey Datastore gives both Components the same one. `apps/kthx-engine-demo/pair/server.js`
- The demo detects Firebase App Hosting before Cloud Run, because it runs on Cloud Run and also sets the K_ variables. The railpack copy keeps the same order. `apps/kthx-engine-demo/serve.ts`
- The demo prints only platform-set variables on a safe list and lists every other variable by name alone, so a secret wired to the app never reaches the page. `apps/kthx-engine-demo/serve.ts`
