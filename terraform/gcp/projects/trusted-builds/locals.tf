locals {
  cloud_build_worker_member = "serviceAccount:${data.google_project.current.number}@cloudbuild.gserviceaccount.com"

  kthx_engine_build_workflow_principal = "principalSet://iam.googleapis.com/projects/629296473058/locations/global/workloadIdentityPools/homelab/attribute.workflow/jonpulsifer/infra/.github/workflows/kthx-engine-build.yml@refs/heads/main"

  attester_principals = [
    local.kthx_engine_build_workflow_principal,
    "principalSet://iam.googleapis.com/projects/629296473058/locations/global/workloadIdentityPools/homelab/attribute.repository_owner/jonpulsifer",
    local.cloud_build_worker_member,
  ]

  attestor_viewers = concat(local.attester_principals, [
    "serviceAccount:terraform@homelab-ng.iam.gserviceaccount.com",
  ])
}
