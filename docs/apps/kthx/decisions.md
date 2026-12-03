---
title: kthx decisions
description: The constraints behind the kthx quick-site server, the kthx engine and their charts, each tied to the file it governs.
---

These are the constraints behind [kthx](../kthx.md), each with the file it governs. Read the matching bullet before you change that file.

## Engine runtime

- The runtime image holds production dependencies only, and the web server imports no HTML client, which would pull in the bundler and Tailwind. A route test enforces it. `apps/kthx-engine/Dockerfile`
- The chart runs uid 65532 on a read-only root filesystem, so the image copies its files world-readable. `apps/kthx-engine/Dockerfile`
- The production entry serves the built client directory and refuses to boot when the bundle is missing, because an image built without the build step would pass the probe and serve nothing. `apps/kthx-engine/src/web/server.ts`
- The process exits itself after flushing telemetry on SIGTERM, because a listener replaces the default exit and the server holds the event loop open. `apps/kthx-engine/src/telemetry/index.ts`
- Each metrics instrument is re-created when the global provider changes, because the OpenTelemetry metrics API has no proxy provider and an early instrument stays a no-op. `apps/kthx-engine/src/telemetry/index.ts`
- The OTLP log copy is best-effort. A failure goes to stderr and not back through the logger, which could loop. `apps/kthx-engine/src/telemetry/index.ts`
- Liveness answers ok while the database is down, so the kubelet does not restart a process that would reconnect. Readiness fails in that state and removes the pod from rotation. `apps/kthx-engine/src/web/routes.ts`
- Request instrumentation passes the server argument through and returns undefined once Bun takes a WebSocket upgrade. Losing either breaks every stream. `apps/kthx-engine/src/web/serve.ts`
- The control plane hostname is the passkey relying-party id and is read once at start, so changing it needs a restart. `apps/kthx-engine/src/web/serve.ts`
- Route scoping by `Host` happens in the served route table, because Bun's router matches by path alone. `apps/kthx-engine/test/web/host-scope.test.ts`
- Attempt-event stream pumps wake in process because Bun's SQL client has no session-level LISTEN. The 750ms poll converges without the wake-up, and NOTIFY is lost when no listener is connected. `apps/kthx-engine/src/db/notify.ts`

## Deploy adapters

- Adapter verbs are one shot. Core owns reconciliation, polls when it chooses, and reports drift between the serving and desired digest without correcting it. `apps/kthx-engine/src/adapters/deploy/contract.ts`
- Adapters report a failure reason and never a blame, and core derives blame from one table so adapters cannot disagree. Apply does not throw, because a thrown error has no reason. `apps/kthx-engine/src/adapters/deploy/contract.ts`
- Apply is idempotent, because a crash, lease reclaim or rollout re-runs it from the top. One desired state leaves one placement, and a sibling per apply would be another production deployment. `apps/kthx-engine/test/conformance/adapter-suite.ts`
- Apply streams only the attempt-scoped log. A running app's stdout is unbounded, so a separate tail reads it. `apps/kthx-engine/src/adapters/deploy/contract.ts`
- Core derives the `verifiedDeploy` and `offlineDeploy` discovery fields, and an adapter does not report them. `apps/kthx-engine/test/conformance/adapter-suite.ts`
- An adapter restarts a workload by changing its pod or revision template annotation, because each platform rolls a workload only when that template changes. `apps/kthx-engine/test/conformance/adapter-suite.ts`
- A secret store put returns a new reference each time, because an unchanged one would change what a pinned Deploy delivers. A current-only store cannot describe the old reference, so `placeIntent` refuses a Deploy pinned to it. `apps/kthx-engine/test/conformance/adapter-suite.ts`
- Every deploy adapter, build route and store is enrolled in the conformance suites in one test file, and an unenrolled one fails the suite. `apps/kthx-engine/test/conformance/adapter-suite.ts`
- The static adapter uses the project-scoped API path, because the flat site path returns 404 whether or not the site exists. `apps/kthx-engine/src/adapters/deploy/static/index.ts`
- A static site id is never released after deletion, so that App and Component pair cannot have a site again. A 409 on create followed by a 404 read-back marks the id as spent. `apps/kthx-engine/src/adapters/deploy/static/index.ts`
- Static sites report no DNS address, because custom domains need an A record and TXT verification, which a CNAME cannot express. `apps/kthx-engine/src/adapters/deploy/static/index.ts`
- The Vercel adapter runs the CLI by its resolved script path and sets HOME to scratch space, because the image has no bunx shim and the CLI exits 0 without deploying a read-only HOME. `apps/kthx-engine/src/adapters/deploy/vercel/index.ts`
- A Vercel create makes a new production deployment, so a re-run adopts the deployment its Deploy already made unless that one failed. `apps/kthx-engine/src/adapters/deploy/vercel/index.ts`
- The Vercel adapter observes what production serves now, because a dashboard promote or rollback moves production without telling the engine. `apps/kthx-engine/src/adapters/deploy/vercel/index.ts`
- The adapter finds its deployment with the meta- filter parameters the CLI sends, which the REST reference omits. `apps/kthx-engine/src/adapters/deploy/vercel/index.ts`
- File uploads skip framework auto-detection and null the framework, build and install settings, so nothing waits for confirmation and nothing builds. The settings persist on the project. `apps/kthx-engine/src/adapters/deploy/vercel/index.ts`
- The adapter reads a project domain before attaching it, because Vercel answers 400 both for an attached domain and for one it refuses. `apps/kthx-engine/src/adapters/deploy/vercel/index.ts`
- Every Vercel Target lists the Vercel secret store whatever the manifest selects, because functions read the project's environment and the platform resolves no secret references. `apps/kthx-engine/src/adapters/deploy/vercel/index.ts`
- A deployment in CANCELED or BLOCKED maps to REJECTED and not a build failure, because someone stopped it or account policy refused it. `apps/kthx-engine/src/adapters/deploy/vercel/index.ts`
- A `vercel-output` artifact deploys through the Vercel CLI, which has no HTTP API. The Vercel API answers 403 when a secret key already exists. `apps/kthx-engine/test/conformance/adapters.test.ts`
- The Vercel secret store names an item by the variable the runtime reads, so it keeps one version of each key and cannot open an older one. `apps/kthx-engine/test/harness/fakes/store-adapter.ts`
- The Cloudflare Pages project listing is read without pagination options, because the live endpoint refuses page and per_page though it documents them. `apps/kthx-engine/test/adapters/cloudflare.test.ts`
- Cloud Run patches an existing Cloud Scheduler job in place, because Scheduler has no create-or-update, and deletes the schedule before applying a new template. A Target with no identity is refused, because Scheduler accepts the job and fails every tick. `apps/kthx-engine/test/adapters/cloudrun.test.ts`
- Clearing a schedule does not fail a plain Cloud Run Job, because Scheduler serves fewer regions than Cloud Run and project IAM lags. The tolerance reads the ErrorInfo reason, and destroy raises what apply tolerates. `apps/kthx-engine/test/adapters/cloudrun.test.ts`
- A missing schedule reads as null only when the API proves absence, because one 404 answers both a deleted job and none declared. A Service reports no cadence. `apps/kthx-engine/test/adapters/cloudrun.test.ts`
- A Cloud Run inspection treats a refusal as no evidence of absence, because cloud APIs answer 404 for projects an identity cannot see. `apps/kthx-engine/test/adapters/cloudrun.test.ts`
- A first Cloud Run deploy can read a 404 right after the PATCH, because the Operation creates the Service behind it. An absent Service reads as still applying. `apps/kthx-engine/test/adapters/cloudrun.test.ts`
- The adapter leaves the service account out when a Target names none and sets Binary Authorization to the default policy, or the runtime refuses the apply. A Job nests its template twice and does not retry. `apps/kthx-engine/test/adapters/cloudrun.test.ts`
- A Job runs only when `jobs.run` asks, with run parameters as a per-execution override. The executions list has no ordering, so the adapter reads past the limit and sorts. `apps/kthx-engine/test/adapters/cloudrun.test.ts`
- A Cloud Run vessel's Datastore capability follows its network, because both engines sit behind PSC endpoints in that network. `apps/kthx-engine/test/adapters/cloudrun.test.ts`
- A Component command or args list is never empty, because Cloud Run reads an empty command as no command and drops the image's own entrypoint. `apps/kthx-engine/src/commands/components/command.ts`
- A HelmRelease has zero retries and remediation that rolls back a failed upgrade or uninstalls a failed install, so a failed release does not serve after its verdict. The 240s timeout fits the ten-minute deadline. `apps/kthx-engine/test/adapters/kubernetes.test.ts`
- An OCI chart reaches Flux as a `chartRef`, because Flux refuses `chart` beside `chartRef`. It reaches Argo as the registry in `repoURL` and the chart name in `chart`, without `oci://`, because Argo refuses `path` beside `chart`. `apps/kthx-engine/test/adapters/kubernetes.test.ts`
- Pod Security labels copy from the Target's declared namespace onto each App namespace, and creation without them is refused. On Argo the Namespace uses managed metadata with no tracking annotation, so a sync cannot delete it. `apps/kthx-engine/test/adapters/kubernetes.test.ts`
- The engine reads the workload's Deployment condition as well as the HelmRelease, because a HelmRelease never reconciles after install and its Ready=True outlives crash-looping pods. `apps/kthx-engine/test/adapters/kubernetes.test.ts`
- Chart-contract skew comes from the contract annotation on rendered pods, because Helm ignores unknown values. A refused pod read fails the check and does not pass it as an empty list. `apps/kthx-engine/test/adapters/kubernetes.test.ts`
- A failure verdict carries the raw pod and event payload, because cluster events expire in about an hour. A 404 from an apply or a Job call is a platform fault, because it means a missing namespace or an unserved API. `apps/kthx-engine/test/adapters/kubernetes.test.ts`
- A restart is a server-side apply of the engine's own fields under the resourceVersion it read, so a concurrent deploy fails with 409 and is not reverted. `apps/kthx-engine/test/adapters/kubernetes.test.ts`
- A secret reference to a Datastore names the CloudNativePG `uri` key of its `-app` Secret. Across namespaces the chart mirrors it with an ExternalSecret, because a `secretKeyRef` cannot cross a namespace. `apps/kthx-engine/test/adapters/values.test.ts`
- A Valkey connection string uses the `redis://` scheme, because no mainstream client parses `valkey://`. `apps/kthx-engine/test/adapters/datastore.test.ts`
- A CloudNativePG backup schedule is added only through `protect`, once the cluster is Ready and an ObjectStore exists, because the first backup fails against a bootstrapping instance. `apps/kthx-engine/test/adapters/datastore.test.ts`
- When the Valkey operator reports Updating while pod admission refuses its pods, the detail shows the refusal event and the phase stays WAITING, because a fixed manifest brings the pod up. `apps/kthx-engine/test/adapters/datastore.test.ts`
- Two sources that claim one name with different record types fail a zone-wide sync, so the route stays out of the route source. A controller without the crd source deletes the existing record under sync policy. `apps/kthx-engine/test/conformance/reach-publication.test.ts`

## Commands and placement

- Deleting a Component removes its rows in order and not by cascade, because Postgres enforces the restrict links on deploy builds and desired rows within one cascade. `apps/kthx-engine/src/commands/components/delete.ts`
- The engine destroys a workload before it deletes placement or Datastore rows, so a refused or crashed teardown leaves the rows and can retry. `apps/kthx-engine/src/commands/components/delete.ts`
- Placing a Component commits the new placement last, so a refusal keeps the old placement. The old desired row keeps serving until the Component is unplaced. `apps/kthx-engine/src/commands/components/place.ts`
- Setting reach requires both reach and auth with no defaults, because an omitted auth would silently re-assert the proxy filter. `apps/kthx-engine/src/commands/components/reach.ts`
- A change of reach or pinned zone is refused when the pinned zone does not serve the reach, because zone selection would fall through and mint names in a zone nobody chose. `apps/kthx-engine/src/commands/components/zone.ts`
- A canonical hostname is one label under its zone and leads with the App name, because a wildcard certificate covers one depth. Cloud Run and static Targets name their own workloads. `apps/kthx-engine/test/domain/naming.test.ts`
- Deploy intents serialize on a lock on the desired row, inserted first so a concurrent first deploy waits. The App lock is a plain read under it, because `FOR SHARE` would deadlock two rollbacks. `apps/kthx-engine/src/commands/deploys/create.ts`
- A Deploy captures its desired document at intent time, so a rollback places what that Deploy recorded and not what rows say today. A Deploy row is not edited. `apps/kthx-engine/src/commands/deploys/create.ts`
- Placement admits an artifact by membership in the Target's accept list and not by equality with a fresh build, because Vercel prefers `vercel-output` and still serves plain files. `apps/kthx-engine/src/commands/deploys/create.ts`
- A rollback replays schedule, command, args and config. Reach, auth, expose and datastores stay current, because their own acts decide exposure and attachment. `apps/kthx-engine/src/domain/desired-state.ts`
- A Datastore on a cluster vessel is reachable only from that vessel, so the engine refuses a Deploy elsewhere. The pod would sit in CreateContainerConfigError and the Deploy would report a timeout. `apps/kthx-engine/src/commands/deploys/create.ts`
- Each Datastore engine fixes its variable name, `DATABASE_URL` for Postgres and `REDIS_URL` for Valkey, so a second of one engine on an App is refused. The attachment pins no version, because the operator rotates the credential. `apps/kthx-engine/src/domain/desired-state.ts`
- Config reaping keeps the newest store versions so a rollback inside the window resolves. A deploy refuses when a pinned version is gone, and a store outage is an error and not a reaped version. `apps/kthx-engine/src/commands/config/set.ts`
- A completed creation draft is a receipt, so replaying it returns the existing App and ignores later source or Target changes. The draft stages immutable storage first, so a retry is harmless. `apps/kthx-engine/src/commands/creation-drafts/lifecycle.ts`
- Datastore creation inserts the row before provisioning, because the far-side object takes the Datastore's name and only the unique key on vessel and name refuses a duplicate. `apps/kthx-engine/src/commands/datastores/create.ts`
- Each Datastore gets a new id and archives under its own prefix, so a re-created Datastore of the same name does not meet the old write-ahead log. `apps/kthx-engine/src/commands/datastores/create.ts`
- A failed Deploy keeps its diagnosis and raw debug payload on the Deploy row, because cluster events and cloud logs expire. It does not change the App's recorded exposure, because the previous release still serves. `apps/kthx-engine/src/domain/diagnosis.ts`
- Deploy re-checks only the reach and auth exclusions, so a rollback to an unhealthy Target works. `apps/kthx-engine/src/domain/placement.ts`
- Digests are lowercase hex, because they are compared for equality end to end and a case variant would name the same bytes yet compare unequal. `apps/kthx-engine/src/domain/digest.ts`
- Each attempt event is its own insert, and reads order by event id, so id order is commit order and two events in one millisecond keep their order. `apps/kthx-engine/src/domain/attempt-log.ts`

## Manifest and database

- A declared manifest write overrides Target connection and reach, and a boot write keeps operator edits to existing Targets. Only stated facts are written, so an unstated address never wipes what the connect screen set. `apps/kthx-engine/src/config/manifest-store.ts`
- Upgrade steps run in a fixed order, innermost first, and several read keys an earlier step removes. A current or unrecognized document passes through so validation reports what arrived. `apps/kthx-engine/src/config/manifest-upgrade.ts`
- The control-plane and home vessel pointers are not foreign keys, so `disconnectTarget` guards the vessels they name. `apps/kthx-engine/src/config/manifest.schema.ts`
- An absent served-host, registry or reach list means unstated, and an empty list means stated and empty. Null reach in storage takes the adapter's default. `apps/kthx-engine/src/config/manifest.schema.ts`
- Every manifest value that names the installation has no default. A vendor API endpoint defaults in its adapter, and the installer chart renders the rest. `apps/kthx-engine/src/config/manifest.schema.ts`
- The engine stores the authored manifest and joins deployment facts such as the federation credential on every read, so an edit never bakes in a pod's environment. `apps/kthx-engine/src/db/schema.ts`
- The stored manifest is validated against a strict schema at boot. A key dropped from the schema must migrate out of stored documents, or every process fails to start. `apps/kthx-engine/test/db/manifest-legacy-keys.test.ts`
- The stored manifest fixtures are a frozen numbered corpus, and every snapshot must boot. A schema change that rejects the newest copies it to the next number and adds an upgrade step. `apps/kthx-engine/test/config/manifest-upgrade.test.ts`
- The upgrade nulls the chart's placeholder build workflow reference, because connecting a repository writes that value into caller workflows and it names a repository the project does not own. `apps/kthx-engine/test/fixtures/stored-manifests/05-chart-placeholder-build-workflow.yaml`
- A DNS zone serving both reaches is one manifest entry, so flipping a reach re-points records under a stable hostname. Split-horizon zones are two entries, because changing their reach renames the host. `apps/kthx-engine/test/config/manifest-upgrade.test.ts`
- Documents use a custom jsonb column type, because Drizzle's jsonb stringifies and Bun binds a string as a JSON string, which stores a scalar. Tests read the stored shape in SQL. `apps/kthx-engine/src/db/schema.ts`
- CHECK constraints build from SQL literals through `sql.raw`, because Postgres refuses a bound parameter in CHECK DDL. `apps/kthx-engine/src/db/schema.ts`
- A Function's target is a text column with a CHECK over the known targets, because a Postgres enum value cannot be dropped. `apps/kthx-engine/src/db/schema.ts`
- A config item's pinned store version has its own column, because the config version hashes it and a store's item name could contain any delimiter. `apps/kthx-engine/src/db/schema.ts`
- Unique constraints on repository name, vessel name and vessel-adapter pair make a reconnect re-adopt the existing row. Two rows would race over one authoritative commit or split a vessel's surfaces. `apps/kthx-engine/src/db/schema.ts`
- The engine stores discovered and asserted Target capabilities and recomputes derived ones on read, because a stored derivation goes stale unnoticed. A vessel's health is derived from its prerequisite rows. `apps/kthx-engine/src/db/schema.ts`
- Migrations in `db/migrations/` are hand-written to match `schema.ts`, and no table or type is named service, unit or deployment. `apps/kthx-engine/src/db/schema.ts`
- The engine source names no installation and holds no cloud project id. Installation-specific values live in the manifest, and fixtures use invented names on reserved documentation domains. `apps/kthx-engine/test/extraction/no-literals.test.ts`

## Targets and remediation

- A probe does not delete an existing Target, because the Target may carry placements. A refused read proves no absence, so the Target registers as unhealthy and the gap shows as an unmet checklist row. `apps/kthx-engine/test/commands/targets.test.ts`
- A vessel the installation is built on cannot be disconnected, because neither installation pointer is a foreign key. `apps/kthx-engine/test/commands/targets.test.ts`
- An operator's correction to a declared Target survives every boot, and the divergence report names dotted paths only, so a credential in a future connection field never reaches a log. `apps/kthx-engine/test/commands/targets.test.ts`
- The Target refresh does not write status or act on the surface probe, because both are operator acts and a disconnect must not undo itself when the cluster returns. `apps/kthx-engine/src/reconciler/target-loop.ts`
- A refused read gets different checklist wording from an absence, because a 403 establishes nothing. A key of the wrong purpose is rejected as a signer. `apps/kthx-engine/test/reconciler/vessel-loop.test.ts`
- An empty checklist with an inspection time means assessed and asked nothing, which differs from never assessed. Remediation text is composed on read and the stored row holds none. `apps/kthx-engine/test/reconciler/vessel-loop.test.ts`
- A SERVICE_DISABLED refusal can name a different project than the one probed, because GCP checks the token's consumer project. `apps/kthx-engine/src/domain/capabilities.ts`
- A Kubernetes Target needs an operator assertion to count as public, because no API reports a tunnel. A Cloud Run Target with no runtime service account cannot fire scheduled jobs, because Scheduler authenticates as that identity. `apps/kthx-engine/src/domain/capabilities.ts`
- Remediation Terraform is composed at read time and not applied, emitting observed facts as literals with no `depends_on`. A stanza lists the address and value a root would contain, so a `for_each` root is detected. `apps/kthx-engine/src/domain/remediation.ts`
- A remediation appends to a declared root and refuses a file that already declares the resource or the same fact under another label. It does not create a root, because a new root would guess its backend, provider and version pin. `apps/kthx-engine/test/commands/prerequisite-remediation.test.ts`
- Each remediation pull request has its own branch named for the vessel, surface and prerequisite, because a shared branch would force-push over the first change. `apps/kthx-engine/src/integrations/github/remediation-pr.ts`
- A generated remediation also names the legacy resource address, because an OpenTofu root that merged an older stanza owns the fact under that label. `apps/kthx-engine/test/domain/remediation.test.ts`
- The vessel root keeps its service list in `services.tf` and its controller roles in `iam.tf`, because remediation stanzas append to those files and dedupe by grepping for the quoted string. `terraform/gcp/projects/bluenose/services.tf`
- Only backups in the kthx depot expire by age. Release archives stay until the server's sweep deletes those that no release row references by digest. `terraform/gcp/projects/bluenose/storage.tf`

## Repositories, builds and sources

- A repository row keys on the host's own spelling of its full name, because GitHub ignores case and follows renames and the unique index does neither. `apps/kthx-engine/src/commands/repositories/connect.ts`
- The poll follows a rename and updates the stored name and each App's source URL, because the host keeps answering the old name while deliveries arrive under the new one. `apps/kthx-engine/test/reconciler/repo-loop.test.ts`
- Staged sources list from the Builds dispatched from them. The `source_bundles` table is a cache index allowed to be wrong, so listing does not read it. `apps/kthx-engine/src/commands/sources/list.ts`
- A registry push credential keys on the host and not the namespace, because a builder's Docker config cannot scope a credential to a namespace. `apps/kthx-engine/src/commands/storage/set-registry-credential.ts`
- A source bucket name is validated before probing, because Cloud Storage answers a malformed name with the same 404 as a bucket someone else owns. `apps/kthx-engine/src/commands/storage/use-bucket.ts`
- The registry probe answers a Bearer challenge by minting a token from the challenge realm, because Docker Hub answers only Bearer. The token endpoint may return `token` or `access_token`. `apps/kthx-engine/src/storage/registry.ts`
- The source depot expires objects under an ephemeral prefix with a bucket lifecycle rule. Re-staging rewrites the object and resets its age, and a cache hit does not. `apps/kthx-engine/src/storage/archives.ts`
- Staged gzip archives are rewritten to a canonical framing, because the host may wrap one commit at different levels or mtimes and the staged bytes are digested. `apps/kthx-engine/test/storage/archive-format.test.ts`
- Uploads normalize to tar.gz and a bad container is refused before a build is spent. Magic numbers identify archives, so zip and gzip pass and a plain tar does not. `apps/kthx-engine/test/storage/archive-format.test.ts`
- The bundle cache returns a hit only after the depot confirms the object, and every other outcome is a miss, so a cold cache cannot fail a deploy. `apps/kthx-engine/test/storage/bundle-cache.test.ts`
- An uploaded archive of finished output records as a succeeded build with no route consulted, because running one would produce a second digest over the same bytes. `apps/kthx-engine/src/web/client/diagrams/supply-chain.d2`
- A Build deploys on success only when it carries `deployOnSuccess`, set by a push and not by a Rebuild press, because the `autoDeploy` opt-in can change before the verdict. Only the pass that ran the build creates the deploy. `apps/kthx-engine/src/reconciler/build-loop.ts`
- The build loop binds each Build to the Component's placed Target, because a moved Component keeps its old desired row until what serves there is retired. `apps/kthx-engine/test/reconciler/build-loop.test.ts`
- Auto-deploy returns a refusal or fault per Component and does not throw, because an adopted commit is never dispatched again and a throw would strand later Components. `apps/kthx-engine/src/reconciler/auto-deploy.ts`
- Auto-deploy reads the repository's current commit before each Component and skips a pass whose commit is not the governing one, because deploying an overtaken commit is a rollback. `apps/kthx-engine/src/reconciler/auto-deploy.ts`
- The repository loop rejects a commit when any App scope declaration is invalid, so the previous commit keeps governing and the next pass retries. `apps/kthx-engine/src/reconciler/repo-loop.ts`
- When a repository loses access, the loop freezes its row and leaves every Deploy intact. Frozen repositories are still polled, and only a pass that reads the repository clears the freeze. `apps/kthx-engine/src/reconciler/repo-loop.ts`
- A pass that adopts a commit must dispatch it, because a crash between leaves the commit adopted and never deployed. A compare-and-swap on the authoritative commit keeps the webhook and the poll from both adopting it. `apps/kthx-engine/src/reconciler/repo-loop.ts`
- The loop adopts only from the default branch. A push delivery that arrives before the ref API shows it waits once and re-reads once, and a second miss waits for the next poll. `apps/kthx-engine/src/reconciler/repo-loop.ts`
- Job logs request a JSON Accept header though the body is plain text, because GitHub refuses other values. A 422 reads as a missing ref, and a 301 for a renamed repository is followed. `apps/kthx-engine/test/harness/fakes/github-api.ts`
- An empty first Cloud Logging page that carries a page token is a search that ran out of time and not a log that caught up, so reading continues with the token. `apps/kthx-engine/test/harness/fakes/cloud-build-api.ts`

## Reconcilers

- The deploy loop claims a Deploy under a lease that stops renewing at a fixed cap and fences every write on the attempt id, so a reclaimed attempt cannot overwrite the new holder's verdict. `apps/kthx-engine/src/reconciler/deploy-loop.ts`
- A Deploy places what its intent pinned and does not re-read the Component. The hostname comes from the Component's row, so a rollback does not take back a bookmarked name. `apps/kthx-engine/src/reconciler/deploy-loop.ts`
- The deploy loop refuses a hostname another Component holds, and the older Component keeps the name. The check covers canonical names and rows written past the vanity edits. `apps/kthx-engine/src/reconciler/deploy-loop.ts`
- The deploy loop reports drift and does not correct it, because re-converging is a Deploy somebody presses and a manual change may be deliberate. `apps/kthx-engine/src/reconciler/deploy-loop.ts`
- The deploy and target loops poll and do not watch the cluster, because a watch across a WAN tunnel can stop delivering without an error. `apps/kthx-engine/src/reconciler/deploy-loop.ts`
- The loop does not observe a release a newer intent superseded, because that release stays LIVE in its row and would report drift on every pass. `apps/kthx-engine/test/reconciler/deploy-loop.test.ts`
- external-dns cannot write its ownership marker at a zone apex, so only the create lands there. The deploy log says an apex is published once and not re-pointed. `apps/kthx-engine/test/reconciler/deploy-loop.test.ts`
- Core never guesses a failure reason, because an image that stopped pulling is not the developer's fault. A failed deploy leaves recorded reach and auth unchanged. `apps/kthx-engine/test/reconciler/deploy-loop.test.ts`
- Loops read the manifest and adapters through getters over the latest refresh, because adapters bake in manifest values such as the supply chain signer and a captured copy goes stale. `apps/kthx-engine/src/reconciler/process.ts`
- The datastore loop re-applies each attached Datastore's network exception hourly and converges it in the loop and not in the attach commands, because deleting an App clears its link with no command and a policy deleted by hand returns. `apps/kthx-engine/src/reconciler/datastore-loop.ts`
- A Datastore deleted out of band is marked FAILED and not re-provisioned. `apps/kthx-engine/src/reconciler/datastore-loop.ts`
- The datastore loop writes `connection_ref` only when the far side reports one, because null over a pinned reference drops the app's `DATABASE_URL` behind a green rollout. `apps/kthx-engine/test/reconciler/datastore-loop.test.ts`
- The `permittedNamespace` column records what the cluster last received, so a failed write retries on the next pass. The status poll still runs, so a refusing Target cannot hold a Datastore in PENDING. `apps/kthx-engine/test/reconciler/datastore-loop.test.ts`

## Functions

- Cloud Run function environment variables are plain, so anyone who can read the project reads them. They are sent even when empty, or a PATCH under the update mask keeps a removed variable. `apps/kthx-engine/src/functions/cloud-functions.ts`
- Cloud Run functions go public through the Service's `invokerIamDisabled` setting, because org policy can forbid an `allUsers` binding. `apps/kthx-engine/src/functions/cloud-functions.ts`
- A function name is short enough that the `fn-` prefix plus the name fits the 63-byte limit on Workers script names, Cloud Run service ids and DNS labels. `apps/kthx-engine/src/functions/contract.ts`
- Environment values are write-only from the browser, so a screen knows only the keys. `apps/kthx-engine/src/functions/contract.ts`
- A preview is not a sandbox. The worker isolates time and not privilege, so the handler has the engine process's privileges and only an enrolled operator can run one. `apps/kthx-engine/src/functions/preview.ts`
- Workers functions use a custom domain and not a route, so the platform owns the record and certificate. A new custom domain throws until its certificate issues, so any HTTP response counts as ready. `apps/kthx-engine/src/functions/readiness.ts`
- The Cloud Run shim package sets `type: module` because authors write ESM, and names the framework by interpolation so the import scanner does not read it as an undeclared dependency. `apps/kthx-engine/src/functions/shim.ts`
- The Workers compatibility date is pinned, because a date that moved with the clock would change a deployed function's behaviour on a redeploy nobody asked for. `apps/kthx-engine/src/functions/workers.ts`
- Workers secrets outlive an upload that omits them, so removed ones are deleted by name after the upload. On removal the custom domain goes first, because one that outlives its script serves a 404. `apps/kthx-engine/src/functions/workers.ts`
- The console warns after a first Workers deploy until the Function reports live, because a new custom domain answers at once but its certificate takes minutes. `apps/kthx-engine/src/web/views/functions/editor.tsx`

## Console and MCP

- The console shows the product when the installation read fails or hangs and shows onboarding only on a clear unconfigured answer, because onboarding replaces the app. `apps/kthx-engine/src/web/app.tsx`
- Auth and command route names live in import-free leaf modules, so the browser bundle does not reach the database schema or the command layer. The bundle also excludes the command registry and stream transport and stays under a size ceiling that counts source maps. `apps/kthx-engine/src/web/auth-path.ts`
- Auth and command routes are unversioned and sit under an internal prefix, because they are not a public API and a `/v1` prefix would invite outside callers. `apps/kthx-engine/src/web/auth-path.ts`
- Some command modules, such as installation discovery and manifest reads, import into the browser bundle, so they take no server-only imports. `apps/kthx-engine/src/commands/installation/discover.ts`
- The console shares its host with kthx, and the Gateway sends the `api` and `cli` first path segments to kthx, so a console route under either is never reached. `apps/kthx-engine/test/web/routes.test.ts`
- The MCP endpoint reports a suffixed server name, because plain kthx is the name each site's own MCP answers with and clients may pin it. `apps/kthx-engine/src/web/brand.ts`
- MCP tools declare an object input schema, because MCP requires one and Zod renders a discriminated union as a bare `oneOf`. A refusal or unknown tool returns as a tool result so the model can read it. `apps/kthx-engine/src/web/mcp-route.ts`
- Every bundle file serves as immutable except `index.html`, which revalidates, because the bundler content-hashes every other name and Monaco's path carries its version. `apps/kthx-engine/src/web/bundle.ts`
- Monaco loads once per tab from the console's own origin under a vendor prefix outside the paths kthx owns, because its JavaScript defaults are global. The loader base is an absolute URL with the origin, because workers start from `blob:` URLs. `apps/kthx-engine/src/web/monaco-path.ts`
- Computed style returns a custom property's `light-dark()` value unresolved, so the Monaco theme picks one half with a regex and sends any other colour through a canvas to hex. `apps/kthx-engine/src/web/client/monaco.ts`
- Each theme colour is declared once as `light-dark()` and the theme blocks set only `color-scheme`. Every text colour clears 4.5:1 in both themes. `apps/kthx-engine/src/web/client/styles.css`
- The raw brand pink is decorative and text on the accent uses a separate token, because the pink fails contrast as text. Status dot colours are held to 3:1 and are not text colours. `apps/kthx-engine/src/web/client/styles.css`
- The build log terminal keeps its dark ground in both themes, because a log is a verbatim transcript. Fonts are self-hosted so the console trusts no third-party CDN. `apps/kthx-engine/src/web/client/styles.css`
- The reduced-motion reset is unlayered so it beats Tailwind utilities, and the view-transition rule is separate because one unrecognised selector invalidates the list. `apps/kthx-engine/src/web/client/styles.css`
- The class merger is configured with the custom text sizes, because plain tailwind-merge drops a size when a text colour follows it. `apps/kthx-engine/src/web/ui/utils.ts`
- The manifest form carries through any key the schema does not render, so an older UI cannot drop a key a newer server requires. `apps/kthx-engine/src/web/forms/document.ts`
- Collapsed array entries stay mounted, because Radix unmounts closed content and that would remove their fields from find-in-page and static renders. `apps/kthx-engine/src/web/forms/render.tsx`
- The router uses the URL hash, because the server has one HTML entry and no per-screen routes. `apps/kthx-engine/src/web/router.ts`
- The stream client resets its retry backoff only on output messages, because the server closes after other kinds. It checks the session after repeated drops, because a failed handshake exposes no status and hides the 401. `apps/kthx-engine/src/web/stream-client.ts`
- Archive upload uses `XMLHttpRequest`, because `fetch` has no cross-browser upload progress event. Only `.zip`, `.tar.gz` and `.tgz` are accepted. `apps/kthx-engine/src/web/views/apps/new/index.tsx`
- The console coalesces a burst of draft edits into one save and does not overlap saves, because the draft is revision-guarded and an overlapping save is refused as stale. `apps/kthx-engine/test/web/draft-writes.test.ts`
- The creation screen does not re-apply a detection proposal when a draft is reopened, because that would revert what the operator decided. The route table decides which screens remount. `apps/kthx-engine/test/web/creation-detection.test.tsx`
- App names are not unique, so each list row keys, links and deletes by id. `apps/kthx-engine/test/web/app-list-identity.test.tsx`
- The move form reads the keys to supply from the structured supply issues and not the refusal sentence. `apps/kthx-engine/test/web/component-move.test.ts`
- The step rail names the view transition on the current setup step only, because two elements with one transition name abort the transition. `apps/kthx-engine/src/web/views/auth/step-rail.tsx`
- The wordmark uses DM Mono at weights 400 and 500, because 600 would be a synthesized bold. `apps/kthx-engine/test/web/brand.test.tsx`
- The GitHub App manifest flow reads the stored manifest, so onboarding defers it until the installation document is written. The confirmation page needs a person's click, and the redirect reaches the setup route, which seals the key. `apps/kthx-engine/src/web/views/auth/onboarding.tsx`
- A bare-domain DNS record is published once and not re-pointed, and the deploy loop writes it and not the console. `apps/kthx-engine/src/web/views/apps/workspace.tsx`
- One connect act rewrites the connection and Vessel row, so an edit sends back the facts the boundary already states. A re-run is idempotent by name and probes every surface again. `apps/kthx-engine/src/web/views/targets/connect.tsx`
- At boot a stored Target row wins over the manifest, but a Settings save sends the full manifest and can revert diverging paths. Boundaries the mounted manifest declares reconcile at every boot and show read-only. `apps/kthx-engine/src/web/views/targets/list.tsx`

## Quick-site server

- The `/api/ai` route forwards only chat completions and models, because other endpoints report no usage and cannot be metered. It clamps both `max_tokens` spellings, refuses `n` above 1 and requests `include_usage`. `apps/kthx/server/ai.ts`
- The daily AI budget is spent in one Postgres statement, so concurrent calls cannot both take the last request and a restart does not reset it. `apps/kthx/server/ai.ts`
- An AI request refunds only for deployment faults such as 401, 403, 5xx or an unreachable upstream, so a bad body cannot loop for free. The route answers 502 and does not relay a 5xx. `apps/kthx/server/ai.ts`
- AI waits stay under Cloudflare's 100 s origin timeout. The build route allows a longer first-byte wait for thinking models and sends a frame each second, because a browser abandons a silent fetch. `apps/kthx/server/ai.ts`
- The server sends a stable `x-opencode-session` header, a hash of the site name or login, because OpenCode's Go base answers `400 MissingSessionID` without it and a page-chosen value could file calls under another site. `apps/kthx/server/ai.ts`
- The embeddings endpoint is not forwarded, because neither upstream base serves it. `apps/kthx/test/server/ai.test.ts`
- The build route always streams, because unstreamed models on its upstream send nothing before a 420 s timeout. It sends one user turn with the instruction before the HTML, because some models refuse a replayed assistant turn. `apps/kthx/server/build.ts`
- Build limits are per-login daily rate limits, because the AI plan is flat-rate. A token cap backs up the request cap for a model that reasons away its ceiling. `apps/kthx/server/build.ts`
- Build publishes over single-page sites only, because publishing one file over a site with assets deletes its images. It refuses to refine a live page larger than the answer cap. `apps/kthx/server/build.ts`
- Names held for built apps are not given out from the sites bucket. `apps/kthx/server/build.ts`
- The landing page cuts the builder markup and script from doors that cannot use it, because hiding them with a selector still ships both to every anonymous visitor. `apps/kthx/test/server/build.test.ts`
- The depot uses the pod's workload identity and no signed URLs, because a V4 signature needs `iam.serviceAccounts.signBlob`. It reads the credential on each call because the kubelet rewrites the projected volume. `apps/kthx/server/depot.ts`
- JSON binds through `text` before `jsonb`, because Bun sends a bound JS string as a JSON string. Equality queries pair GIN containment with an exact comparison, because containment matches `1` inside `[1,2]`. `apps/kthx/server/documents.ts`
- The server answers the SDK and public file bytes before anything that sets a cookie, because a cookie defeats the edge cache. `apps/kthx/server/index.ts`
- The server reads `errno` for the Postgres SQLSTATE, because Bun puts it there and `code` is the same for every server error. `apps/kthx/server/pg.ts`
- Site connections set a short statement timeout that outlasts any query the API builds, and an idle-in-transaction timeout so a vanished client cannot hold one of a pool's two connections. `apps/kthx/server/pg.ts`
- Bootstrap closes its template connection before returning, because a database clone fails while any session is on the source database. `apps/kthx/server/pg.ts`
- Pg repair reads the sites row first, so a handler that read a row before a delete cannot re-create the deleted site. `apps/kthx/server/pg.ts`
- The quota meter treats a missing database as nothing spent and fails on any other error, so it does not fail open. Byte counts cache briefly, so a stale count lets a write overshoot slightly. `apps/kthx/server/pg.ts`
- `Pg.sweep` drops only names a claim could have made and only roles in the group role, so cluster names such as `streaming_replica` survive. `apps/kthx/server/pg.ts`
- Site delete erases files before the row, because the row delete cascades away the rows naming the objects, and deletes the row before the database drop so the sweep cleans up after a later failure. The sweep erases a row only after it has seen its marker, from a complete listing. `apps/kthx/server/sites.ts`
- A name-standing answer is fast and advisory. The claim is the marker write, which settles races. `apps/kthx/server/sites.ts`
- The SDK exposes `ai.baseURL` as an absolute URL, because the OpenAI SDK throws on a relative one at request time, and pings its socket every 30 seconds because Cloudflare cuts an idle socket at 100 seconds. `apps/kthx/test/server/sdk.test.ts`
- A store writes with a precondition check and the write as one atomic step, so two racing writers cannot both win. `packages/kthx/underscore.ts`

## Quick-site CLI and image

- The image is world-readable because the chart runs it as a non-root uid on a read-only root, and only `/tmp` is writable. `apps/kthx/Dockerfile`
- The image packs the CLI tarball beside the server, and a shared `version.json` keeps `x-kthx-build` and the installed CLI in agreement. Otherwise the update check reports an upgrade forever. `apps/kthx/Dockerfile`
- The CLI is bundled into one dependency-free file, because `bun pm pack` rewrites `workspace:*` to `0.0.0`, which no registry has. Its build id is a content hash because the pruned build tree has no `.git`. `apps/kthx/pack.ts`
- A workload credential impersonates a service account whose email is the site owner, and `roles/iam.workloadIdentityUser` lets the federated token mint the ID token. `apps/kthx/cli/adc.ts`
- `kthx dev` renames the visitor cookie and strips `Secure`, because a browser drops `__Host-` and `Secure` cookies over `http://localhost`. It forwards only that cookie upstream, since cookies ignore ports. `apps/kthx/cli/dev.ts`
- `kthx dev` attaches proxy handlers before the upgrade and buffers frames both ways, because Bun hands over the tab's socket before the site answers. `apps/kthx/cli/dev.ts`
- `kthx dev` serves the path, then `<path>/index.html`, then the site's `404.html` with a 404, and caches nothing because the working directory changes under it. `apps/kthx/cli/dev.ts`
- The CLI decides what is a file with `stat`, because Glob's `onlyFiles` skips symlinks. A dangling link is an error and not a smaller site. `apps/kthx/cli/files.ts`
- `kthx rm` deletes a site's bucket folder with the marker last, which frees the name. The server drops the site's database and files when it sees the marker gone. `apps/kthx/cli/main.ts`
- The CLI writes terminal escape codes from one file, leaves stderr unpainted and keeps its colour ramp at mid luminance so output reads on dark and light terminals. `apps/kthx/cli/paint.ts`
- `kthx upgrade` reads its current build id before the install, which overwrites `version.json`, and downloads into a private 0700 temp directory because the shared one is world-writable. `apps/kthx/cli/upgrade.ts`

## Charts and cluster

- The engine trusts one CA file holding both clusters' root pins, because `NODE_EXTRA_CA_CERTS` names a single path, no apiserver sends intermediates and Node does no partial-chain verification. A configured ConfigMap replaces the default. `clusters/offsite/apps/kthx-engine/ca-bundle.yaml`
- Both engine processes roll when their projected CA bundle changes, because Node reads the variable once at start. `packages/charts/kthx-engine/tests/render.test.ts`
- The App edge has its own Gateway and pinned load balancer address so App traffic cannot crowd `cluster-gateway`, and every private App's A record names that address. `clusters/offsite/apps/kthx-engine/gateway.yaml`
- Flux owns the engine as a platform workload and not as one of its own Apps, which avoids a deploy layer that deploys itself. Its HelmRelease declares no installation manifest, since vessels, Targets, zones and build routes live in the database. `clusters/offsite/apps/kthx-engine/helm-release.yaml`
- The engine reserves the quick-site control host, its zone apex and its own spindrift label, so no App may take them. The check covers every declared zone. `clusters/offsite/apps/kthx-engine/helm-release.yaml`
- The engine Deployment keeps `RollingUpdate` with `maxSurge` 0, because switching a live Deployment to `Recreate` fails when server-side apply cannot prune the defaulted fields and the HelmRelease stalls. `packages/charts/kthx-engine/templates/deployment.yaml`
- The engine has a readiness probe and no liveness probe, because a liveness failure would restart the process during a Postgres outage. `/readyz` runs a query through the app's pool. `packages/charts/kthx-engine/templates/deployment.yaml`
- The migration Job retries without limit until the database is reachable, because the migration is idempotent and a spent backoff fails the release for good. `packages/charts/kthx-engine/templates/migration.yaml`
- The kthx database carries a Helm keep policy, so an uninstall does not delete every site's data. The nightly dump is the only other copy. `packages/charts/kthx/templates/database.yaml`
- The control role gets `CREATEDB` and `CREATEROLE` once at bootstrap and not through CNPG managed roles, because reconciling the role strips the `ADMIN OPTION` on site roles that site delete needs. `packages/charts/kthx/templates/database.yaml`
- The dump pod omits the chart's standard labels, because they match the Service selector and the pod would join as a Ready endpoint that serves nothing. The Job uses `restartPolicy: Never`, because `OnFailure` deletes the retried pod once `backoffLimit` is spent and no log survives. `packages/charts/kthx/templates/database.yaml`
- The dump runs `pg_dumpall` with `--no-role-passwords` so a non-superuser can dump, because site role passwords derive from `KTHX_PG_KEY`. It runs with no database or exclusion flags, because exclusions make the Job succeed while dumping no site. `packages/charts/kthx/templates/database.yaml`
- The dump sets `PGPASSWORD` from the app Secret, because `pg_dumpall` does not pass the URI password to its child processes. The dump image keeps the server's Postgres major, or `pg_dumpall` refuses the server. `packages/charts/kthx/templates/database.yaml`
- The dump uploader runs `gcloud auth login` with the ADC credential file, because gcloud ignores `GOOGLE_APPLICATION_CREDENTIALS`. It needs `storage.buckets.get`, so a 403 is fixed by granting `roles/storage.legacyBucketReader` on the bucket. `packages/charts/kthx/templates/database.yaml`
- The public route names no listener, because Cloudflare terminates TLS and the tunnel reaches only the HTTP listener. The zone route matches the apex host only, because a wildcard would split site hosts between two routes. `packages/charts/kthx/templates/httproute.yaml`
- The chart refuses to render any configuration the server refuses to boot with, such as an issuer without audience, subject and control host, or a build model outside the model list. `packages/charts/kthx/templates/server.yaml`
- The AI passthrough uses the vendor's subscription base, which refuses a call without an `x-opencode-session` header. The two vendor bases have different model catalogues, so a model from one is a 4xx on the other. `packages/charts/kthx/values.yaml`
- The default AI model answers without spending tokens on reasoning at the 4096-token ceiling, because `minimax-m3` writes its reasoning into content as a think block. `packages/charts/kthx/values.yaml`
