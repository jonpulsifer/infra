# Kube-agents workload diagnosis notes (inert reference)

These notes are **not installed skills**, commands to run automatically, or operational configuration. They are a small, adapted, read-only checklist for a human investigating Kubernetes workload reliability. Verify cluster context, access permissions, and freshness before using any example read. Never include Secret values or sensitive log contents in reports; do not change cluster resources from this reference.

## Provenance and scope

Adapted from `gke-labs/kube-agents` at commit `f2dd4e97c135135eebc395bab5ef97ae5b2a6ffc` (local clone `/tmp/kube-agents-upstream`). Source paths at that revision:

- `agents/cluster/skills/workload-triage-scan/SKILL.md` (triage priorities, transient-state handling, controller gaps)
- `agents/cluster/skills/pod-crashloop-oom/SKILL.md` (restart evidence)
- `agents/cluster/skills/pod-pending-scheduling/SKILL.md` (scheduler evidence)
- `agents/cluster/skills/pod-container-creating/SKILL.md` (startup evidence)

The original triage skill depends on a Python scanner, other linked skills, a reporting reference tied to a kanban workflow, and cluster-specific rules. None of those are vendored or invoked here. This adaptation intentionally excludes GKE-specific steps, platform reporting instructions, scripts, external issue/PR links, and write operations. It is not a drop-in replacement for the upstream scan. See `LICENSE` for the upstream Apache License 2.0 text; changes here are a condensed, portable adaptation, not a verbatim copy of the skills.

## Manual read-only triage

1. Establish the intended kubeconfig context, namespace scope, and observation time. If a read fails, say which read failed and avoid claiming the cluster is healthy. A single snapshot cannot prove historical health. Inspect pods, Deployments, StatefulSets, DaemonSets, Jobs, and recent Warning events in the authorized scope (`kubectl get pods,deployments,statefulsets,daemonsets,jobs -n <namespace>` and `kubectl get events -n <namespace> --field-selector type=Warning`). Cross-namespace inspection requires explicit authorization; event retention and visibility vary.
2. Separate newly created Pending/ContainerCreating/NotReady pods from persistent failures; check creation time and recent restarts before declaring them healthy or broken. Do not mistake a terminating pod or scheduling-gated pod for an incident by itself. Check controllers with ready replicas below desired, failed Jobs, and FailedCreate warnings even if no failing pod exists. Account for completed Jobs and replaced old pods rather than treating all retained failures as current. A clean pod list alone does not establish healthy DNS, networking, or service mesh.
3. Group failing replicas by owning workload. Investigate a representative pod per workload, prioritizing repeated crashes/OOM/evictions and recent restarts, then scheduling failures, image/configuration/startup failures, then NotReady. State which additional workloads were not investigated. Do not poll or retry until a problem disappears; report the observed state and uncertainty.
4. For crashes, read pod container and init-container `state`, `lastState`, restart count, resource limits and probe settings (`kubectl get pod <pod> -n <namespace> -o json`). If permitted, inspect bounded previous-container logs (`kubectl logs <pod> -n <namespace> -c <container> --previous --tail=50`) and pod events (`kubectl get events -n <namespace> --field-selector involvedObject.name=<pod>`). If there is no previous container, do not claim previous logs exist. Correlate termination reason and time with events before attributing an OOM to memory limits or a restart to probes.
5. For Pending, inspect pod scheduling conditions, requests, selectors, affinity, tolerations, PVC references and `FailedScheduling` events. Only then compare relevant node taints and allocatable resources, claim state or namespace quota as indicated by the scheduler message. Avoid inferring a single cause from Pending status alone.
6. For ContainerCreating or image/config errors, inspect waiting reason, image names, imagePullSecrets names, volume and ConfigMap/Secret references, and pod events. Check only the referenced non-sensitive objects that events implicate. A missing Secret event is evidence; do not print Secret data. Distinguish missing configuration, registry access and volume mount/attach errors before proposing a fix.
7. Report workload and namespace, observation time, exact relevant reason/event or bounded log excerpt (redacted), what was actually checked, the supported cause or remaining uncertainty, and a proposed change **for review only**. No automatic patches or cluster writes.

## Safe refresh

1. Obtain upstream source through a trusted channel; pin a full commit SHA and confirm the license at that revision. Do not track a moving branch in this directory.
2. Diff the four listed source files and license against the pinned revision; manually review any newly linked leaves, scripts, shell commands, external URLs, provider assumptions, permission changes, or write/reporting instructions. Reject anything requiring executable vendoring, runtime configuration, dependencies, or access beyond authorized read-only scope.
3. Update this adapted checklist and provenance commit only after reviewing each change for portability and sensitive-data exposure. Retain the license, keep files outside skill discovery, and validate the directory contains only inert text. Review the final diff before committing; do not execute upstream scripts as part of refresh.
