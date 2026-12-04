---
title: Cloud accounts decisions
description: The constraints behind the cloud accounts' OpenTofu, kthx discovery and federation code, each with the file it governs.
---

These are the constraints behind the cloud accounts, each with the file it governs. Change one only after you read its reason.

## Keyless access

- Workload identity federation accepts only an `external_account` credential file. It rejects a service account key file, which the organization forbids for cloud access from a workload. `packages/archive/federation-credential.ts`
- Federation exchanges a projected token whose audience is the workload identity pool. It has no default token path, because cloud APIs refuse the default service account token. `packages/archive/federation.ts`
- kthx and Prowler reach GCP through a projected token and an ADC `external_account` document. The pool principal names the ServiceAccount's namespace and name, so both must match. `packages/charts/kthx/values.yaml`
- Provider writes wait about two minutes after an `allowed_values` change to the workload identity org policy, because GCP checks them against the old values for that long. `terraform/gcp/projects/homelab-ng/workload-identity.tf`

## kthx installation discovery

- GCP reports a disabled API as a 403, like a missing grant, with the reason in the error details or only in the message. Discovery reads both. It names the consumer project from `ErrorInfo`, which can differ from the project in the URL. `apps/kthx-engine/test/commands/installation-discover.test.ts`
- GCP refuses a call when the consumer project has the service off, so a generated remediation targets the consumer project. A prerequisite the probe cannot assess, such as one behind a disabled API or a refused listing, gets no generated change. `apps/kthx-engine/test/domain/remediation.test.ts`

## Organization policy and access

- The access binding ignores changes to `organization_id`, because an import leaves it empty and a change to it forces replacement. `terraform/gcp/organization/access-context-manager.tf`
- Project org policies are relaxed for specific needs. Public bucket grants need any-domain members, Cloud Functions needs service account creation, and Workspace BigQuery exports need any-domain members and their locations. `terraform/gcp/projects/homelab-ng/policy.tf`

## Prowler scanner

- The Prowler scanner has a custom role that reads bucket IAM policy to find `allUsers` grants. It holds `serviceUsageConsumer` so checks skip disabled APIs. It has no `cloudasset.viewer`, because the App scans one project per Provider row. `terraform/gcp/organization/organization-iam.tf`

## Vessels and storage

- The vessel module depends on the controller service account, because a grant to a missing service account fails with a 400 and is not retried. `terraform/gcp/projects/bluenose/vessel.tf`
- Bundles under `ephemeral/` expire by age, because they never reach ten newer versions. Re-staging a commit overwrites its bundle and resets its age. `terraform/gcp/projects/bluenose/storage.tf`
- Memorystore for Valkey uses the `gcp-memorystore` service class, and Redis Cluster uses `gcp-memorystore-redis`. Valkey supports no custom service instance scopes. `terraform/modules/vessel-network/main.tf`

## Compute

- NixOS GCE instances run with Secure Boot off. The NixOS bootloader is not signed with a key in the GCE UEFI db, so the firmware fails with a Security Violation. `terraform/gcp/projects/homelab-ng/compute.tf`
