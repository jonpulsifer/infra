---
title: Verify a Crew delivery
description: Record a supervised change in Personal chat and check its outcome across threads and workflow runs.
---

The installation owner uses a delivery record to check what reaches each target and what remains unverified. GitHub holds the plan. Crew keeps the evidence in PostgreSQL. A record grants no authority and starts no work.

## Before you start

Sign in directly as the owner with Crew superadmin access. Use a private Personal chat with no other members. In Connections & channels, check that Personal chat can read the issue repository and has Contribute on the checkout. Both repositories must remain accessible for lookup.

Use short lowercase labels for people, targets, checks and results. Keep issue text, logs, credentials and private references out of public work and delegation. Keep the chat private. Recall omits conversations that use a delivery tool.

## Record a change

1. In the implementation thread, ask Crew to start a delivery record. Give the source repository and issue number, checkout PR, full head SHA, implementer and independent reviewer. Name the required Actions workflow filenames and each target, check and expected observation. For example, check `health` on `staging` and expect `ready`.
2. Ask Crew to record each check result with its Actions run ID, run number and attempt. A pass requires a successful `pull_request` run for that PR, workflow and head. Manual runs do not count. Check the jobs for skips and cache hits separately. A new revision needs a new plan and fresh checks.
3. Record any approval with its scope, target, approver and time. Confirm permission separately before acting. Record the merge commit when GitHub reports the PR as merged. Crew checks the PR head and merge commit against GitHub.
4. Record the commit running at each target and the image digest when available. For a different commit, Crew checks GitHub ancestry from the merge. An old or unrelated revision leaves verification pending. If ancestry is unavailable, record the rollout again when GitHub responds. A descendant alone does not prove the behavior still works.

Supply a [workflow run](run-crew-workflows.md) reference when available. Crew can link a node, evidence key and digest without copying the evidence payload. The run must belong to the owner.

## Follow a revision

1. In the private chat that recorded the revision, ask Crew to follow it. Name the post-merge push workflow, such as `containers.yml`, to watch a build too.
2. Open Inspector → Delivery → Outstanding work. Select a source issue to see the next check, who acts and the evidence. Refresh the list on demand.
3. Check the private banner in the planning chat. It stays out of shared history. Record check results, the merge and the running release separately. The follow-up reads the checkout PR and Actions runs. It waits for recorded rollout and review evidence. It cannot inspect a cluster, grant approval, start a turn, merge, deploy or verify a release.
4. Ask Crew to cancel the follow-up to stop checks. Stop ends a turn or wake separately. A new revision needs a new follow-up.

Crew checks due work each minute. After seven checks over about 92 minutes, it stops polling and shows the outstanding action or stall. Four consecutive read errors stop retries. New evidence prompts another check, including a recorded rollback after verification.

If access changes, check both grants and resume in the private planning chat. Deleting the chat removes its follow-up but keeps the evidence. For an uncertain `kthx_crewFollowDelivery` result, look up the version and `follow.control` before retrying.

## Verify independently

1. Start a separate private Personal chat. Ask for the record by source repository and issue number. Check each target directly after rollout. Record the reviewer, release, check, observation, result and time. Match the rollout event version, commit and digest. Keep each thread in one role for the life of the record. Review threads can only record verification. Thread separation does not authenticate a second human.
2. Open Inspector → Delivery. Enter the source repository, a `#` and the issue number. Choose Look up. Review outstanding checks and the person responsible. Look up again for the latest results.
3. Record `unknown` for an unavailable check or `fail` for a regression. Either blocks verification. If a rollback occurs, record it for that target. Record a fresh rollout and repeat the target checks after recovery.

## If an update fails

Ask Crew to read the current version before retrying. Reuse the same request key and inputs for an uncertain write. Updates use the current version and observation time in UTC with milliseconds, in chronological order. The [Crew](../apps/mate.md) tools are `kthx_crewGetDelivery` and `kthx_crewRecordDelivery`. Neither changes GitHub or a deployment.
