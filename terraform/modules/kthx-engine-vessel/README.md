# kthx-engine-vessel

Module that makes one GCP project a kthx vessel, a boundary that kthx deploys into: its APIs, the runtime identity, the controller's grants, and the Binary Authorization admission policy. `terraform/gcp/projects/bluenose/vessel.tf` calls it. See [kthx built apps](https://docs.kthx.dev/apps/kthx/built-apps/) on the wiki.

- Declare `services` and `controller_roles` as locals in the calling root's `services.tf` and `iam.tf`. kthx proposes Terraform for unmet prerequisites into those files and reads them to skip what they already declare.
- Pass `attestor` from the `kthx-engine-supply-chain` module's `attestor` output, or an existing `projects/*/attestors/*` ID.

The controller service account, federation bindings, source bucket and cluster Secret Manager readers stay in the home vessel's root.

## Develop

```bash
tofu -chdir=terraform/modules/kthx-engine-vessel init -backend=false
tofu -chdir=terraform/modules/kthx-engine-vessel validate
```

`mise run tf:docs` regenerates the tables below. Atlantis plans `terraform/gcp/projects/bluenose` when this module changes.

<!-- BEGIN_TF_DOCS -->
## Requirements

| Name | Version |
| ---- | ------- |
| <a name="requirement_terraform"></a> [terraform](#requirement\_terraform) | >= 1.11.0 |
| <a name="requirement_google"></a> [google](#requirement\_google) | >= 7.0.0 |

## Providers

| Name | Version |
| ---- | ------- |
| <a name="provider_google"></a> [google](#provider\_google) | >= 7.0.0 |

## Modules

No modules.

## Resources

| Name | Type |
| ---- | ---- |
| [google_artifact_registry_repository_iam_member.supply_chain_binauthz_reader](https://registry.terraform.io/providers/hashicorp/google/latest/docs/resources/artifact_registry_repository_iam_member) | resource |
| [google_artifact_registry_repository_iam_member.supply_chain_controller_reader](https://registry.terraform.io/providers/hashicorp/google/latest/docs/resources/artifact_registry_repository_iam_member) | resource |
| [google_artifact_registry_repository_iam_member.supply_chain_controller_writer](https://registry.terraform.io/providers/hashicorp/google/latest/docs/resources/artifact_registry_repository_iam_member) | resource |
| [google_artifact_registry_repository_iam_member.supply_chain_serverless_reader](https://registry.terraform.io/providers/hashicorp/google/latest/docs/resources/artifact_registry_repository_iam_member) | resource |
| [google_binary_authorization_attestor_iam_member.supply_chain_controller_viewer](https://registry.terraform.io/providers/hashicorp/google/latest/docs/resources/binary_authorization_attestor_iam_member) | resource |
| [google_binary_authorization_attestor_iam_member.supply_chain_verifier](https://registry.terraform.io/providers/hashicorp/google/latest/docs/resources/binary_authorization_attestor_iam_member) | resource |
| [google_binary_authorization_policy.vessel](https://registry.terraform.io/providers/hashicorp/google/latest/docs/resources/binary_authorization_policy) | resource |
| [google_container_analysis_note_iam_member.supply_chain_controller_attacher](https://registry.terraform.io/providers/hashicorp/google/latest/docs/resources/container_analysis_note_iam_member) | resource |
| [google_container_analysis_note_iam_member.supply_chain_verifier_occurrences_viewer](https://registry.terraform.io/providers/hashicorp/google/latest/docs/resources/container_analysis_note_iam_member) | resource |
| [google_kms_crypto_key_iam_member.supply_chain_controller_signer](https://registry.terraform.io/providers/hashicorp/google/latest/docs/resources/kms_crypto_key_iam_member) | resource |
| [google_kms_crypto_key_iam_member.supply_chain_controller_signer_metadata](https://registry.terraform.io/providers/hashicorp/google/latest/docs/resources/kms_crypto_key_iam_member) | resource |
| [google_org_policy_policy.require_binary_authorization](https://registry.terraform.io/providers/hashicorp/google/latest/docs/resources/org_policy_policy) | resource |
| [google_project_iam_custom_role.bucket_lister](https://registry.terraform.io/providers/hashicorp/google/latest/docs/resources/project_iam_custom_role) | resource |
| [google_project_iam_member.controller](https://registry.terraform.io/providers/hashicorp/google/latest/docs/resources/project_iam_member) | resource |
| [google_project_iam_member.controller_bucket_lister](https://registry.terraform.io/providers/hashicorp/google/latest/docs/resources/project_iam_member) | resource |
| [google_project_iam_member.runtime_secret_reader](https://registry.terraform.io/providers/hashicorp/google/latest/docs/resources/project_iam_member) | resource |
| [google_project_iam_member.supply_chain_controller_build_logs](https://registry.terraform.io/providers/hashicorp/google/latest/docs/resources/project_iam_member) | resource |
| [google_project_iam_member.supply_chain_controller_builds](https://registry.terraform.io/providers/hashicorp/google/latest/docs/resources/project_iam_member) | resource |
| [google_project_iam_member.supply_chain_controller_occurrences](https://registry.terraform.io/providers/hashicorp/google/latest/docs/resources/project_iam_member) | resource |
| [google_project_iam_member.supply_chain_controller_probe_viewer](https://registry.terraform.io/providers/hashicorp/google/latest/docs/resources/project_iam_member) | resource |
| [google_project_service.service](https://registry.terraform.io/providers/hashicorp/google/latest/docs/resources/project_service) | resource |
| [google_service_account.runtime](https://registry.terraform.io/providers/hashicorp/google/latest/docs/resources/service_account) | resource |
| [google_service_account_iam_member.controller_acts_as_runtime](https://registry.terraform.io/providers/hashicorp/google/latest/docs/resources/service_account_iam_member) | resource |
| [google_project.vessel](https://registry.terraform.io/providers/hashicorp/google/latest/docs/data-sources/project) | data source |

## Inputs

| Name | Description | Type | Default | Required |
| ---- | ----------- | ---- | ------- | :------: |
| <a name="input_attestor"></a> [attestor](#input\_attestor) | The Binary Authorization attestor every container admission must carry, as projects/*/attestors/* — the kthx-engine-supply-chain module's attestor output | `string` | n/a | yes |
| <a name="input_controller_member"></a> [controller\_member](#input\_controller\_member) | The IAM member the kthx engine controller acts as in this vessel | `string` | n/a | yes |
| <a name="input_controller_roles"></a> [controller\_roles](#input\_controller\_roles) | Project roles the controller holds here. Pass from the root's iam.tf, for the same remediation-visibility reason as services. | `list(string)` | n/a | yes |
| <a name="input_project"></a> [project](#input\_project) | The project this vessel is, in the boundary's own terms | `string` | n/a | yes |
| <a name="input_runtime_account_id"></a> [runtime\_account\_id](#input\_runtime\_account\_id) | Account id of the runtime service account revisions and jobs run as | `string` | `"kthx-engine-runtime"` | no |
| <a name="input_services"></a> [services](#input\_services) | APIs enabled on the vessel. Pass this list from the root's services.tf so the kthx engine's generated remediation stanzas can see the quoted service strings where they look for them. | `list(string)` | n/a | yes |
| <a name="input_supply_chain"></a> [supply\_chain](#input\_supply\_chain) | Optional trusted-builds supply chain reference. When set, this vessel grants its own Binary Authorization and serverless robot agents (and, when is\_home\_controller is true, controller\_member) access to the supply chain, keeping a one-way DAG from supply-chain to vessels. | <pre>object({<br/>    project            = string<br/>    location           = string<br/>    repository         = string<br/>    signer_key_id      = string<br/>    attestor_name      = string<br/>    note_name          = string<br/>    is_home_controller = optional(bool, false)<br/>  })</pre> | `null` | no |

## Outputs

| Name | Description |
| ---- | ----------- |
| <a name="output_bucket_lister_role_id"></a> [bucket\_lister\_role\_id](#output\_bucket\_lister\_role\_id) | Id of the custom role that lists the project's buckets |
| <a name="output_runtime_service_account"></a> [runtime\_service\_account](#output\_runtime\_service\_account) | The runtime service account revisions and jobs run as |
<!-- END_TF_DOCS -->
