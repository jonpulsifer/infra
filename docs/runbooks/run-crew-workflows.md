---
title: Run Crew workflows
description: Publish typed workflows, schedule shadow reports and inspect decisions in the Crew console.
---

A Crew superadmin opens `/mate/workflows` in the kthx console. Member view has no access. Each person sees their own schedules, runs and decisions. Definitions are shared.

## Run a workflow

1. Open the handler list and choose a starter. The server builds the YAML from `apps/mate/src/workflow-dispatch.ts`. Give the workflow a name and a positive version number. Each edge names a route and either another node with a matching input contract or `null` to finish.
2. Validate and publish. A version pins the graph and its handoff schemas. To change it, load the YAML and increment the version. Publication grants no permissions.
3. Choose Set up run. Supply JSON that matches the entry schema. For a text counter, try `{"text":"count these words"}`. Run the version and refresh its history. The result has three words.
4. For a human step, supply a response that matches the signal schema. A workflow resumes from its durable cursor after a restart. Inspect the trace for step order, retries, latency, tokens and cost in USD. Missing usage is unknown, and estimates carry a label.

An agent step requires the full version digest in the server setting `MATE_WORKFLOW_AGENT_DIGESTS`. The comma-separated list defaults to empty. Review the graph and shared workflow memory before granting access through Git. Restart Crew to change approvals. An attempt checks approval again before the model call. The model receives typed input and up to 4,000 characters of workflow memory by definition name. Versions share this memory. The model has no tools, user memory, repository credentials or GitHub actions.

## Schedule a run

Choose a daily UTC time and a target. A generic schedule pins a version and its input. A dependency schedule names a package and an exact proposed release. Each occurrence reads fresh evidence from a single default-branch commit. A missed interval yields at most one catch-up run. Pause or delete the schedule to stop future launches. Loss of superadmin access revokes the schedule. Check its status for retry and revocation reasons.

The optional `MATE_DEPENDENCY_TRIAL` setting seeds daily shadow reports for the deployment owner. Each trial ID starts once. The first slot runs immediately and the schedule expires after seven daily slots. A restart does not undo a pause or deletion. If the target ceases to be an applicable upgrade, the schedule stops.

## Review dependency evidence

Open a report and compare its source commit, manifest and lockfile evidence with the proposed update. The registry and advisory requests use only public names in `apps/mate/src/automation-console-source-public.ts`. An incomplete scan differs from a scan with no matching advisory. An absent registry origin, uncertain install hook or license outside the allowlist requires human review. Acknowledgment records receipt only.

For a security review, supply the report digest, finding and rationale. Clearance cannot override a hard block. Eligible candidates wait 72 hours before the necessity check. The optional `.github/dependency-preflight.json` decision must match the package, releases and both file digests. A keep decision records why the dependency stays despite a subtraction or standard-library alternative.

Attest a PR before the Janitor step starts. Establish its origin independently. Check the source, head SHA and expected checks with their GitHub App IDs. Crew verifies the pinned dependency change, repository identity and checks with read-only credentials. Janitor reports recommendations. It cannot update a branch, rerun a check or merge a PR.

## Compare workflow executions

Open **Analytics → Workflows** to compare your workflow versions and see daily UTC trends for runs that start in the selected window. The report caps the cohort at the latest 500 runs and flags truncation. Select an execution for its audit timeline, attempts, and human waits. Analytics is read-only and does not include inputs, outputs, evidence, or reviewer identities.

A completion means the ledger reaches a terminal edge, not that the workflow achieves its business goal. The completed share is completions divided by terminal runs and excludes open runs. Step p90 uses finished attempts; failed attempts exclude unfinished work, retries count attempts after the first, and scheduled backoff is not actual idle time. Cost coverage counts priced attempts against all attempts. Provider-reported spend and estimates stay separate; a mixed attempt belongs to the estimated category. Cost per completion divides each observed spend total, including failed or open work, by the completed runs in the same cohort. It excludes unpriced work. Subscription API equivalents use catalog rates per request and do not count as bills or savings. Model attribution requires a recorded usage response; older records may have no model identity.

Human wait starts when the ledger enters a human step and ends at the signal. The report shows pending waits separately. A signal is not necessarily an approval, and the ledger does not record a generic rejection outcome.
