import {
  to = module.supply_chain.google_kms_key_ring.keys[0]
  id = "projects/trusted-builds/locations/northamerica-northeast1/keyRings/keys"
}

import {
  to = module.supply_chain.google_kms_crypto_key.signer[0]
  id = "projects/trusted-builds/locations/northamerica-northeast1/keyRings/keys/cryptoKeys/signer"
}

module "supply_chain" {
  source = "../../../modules/kthx-engine-supply-chain"

  project    = local.project
  location   = local.region
  repository = google_artifact_registry_repository.images.repository_id

  attester_principals = local.attester_principals
  attestor_viewers    = local.attestor_viewers
}

# Preserve kept build principals while removing bluenose's grants from state
# without revoking live IAM (bluenose imports them in its own root).
moved {
  from = module.supply_chain.google_project_iam_member.attester_occurrences["principalSet://iam.googleapis.com/projects/629296473058/locations/global/workloadIdentityPools/homelab/attribute.workflow/jonpulsifer/infra/.github/workflows/kthx-engine-build.yml@refs/heads/main"]
  to   = module.supply_chain.google_project_iam_member.attester_occurrence["principalSet://iam.googleapis.com/projects/629296473058/locations/global/workloadIdentityPools/homelab/attribute.workflow/jonpulsifer/infra/.github/workflows/kthx-engine-build.yml@refs/heads/main"]
}
moved {
  from = module.supply_chain.google_project_iam_member.attester_occurrences["principalSet://iam.googleapis.com/projects/629296473058/locations/global/workloadIdentityPools/homelab/attribute.repository_owner/jonpulsifer"]
  to   = module.supply_chain.google_project_iam_member.attester_occurrence["principalSet://iam.googleapis.com/projects/629296473058/locations/global/workloadIdentityPools/homelab/attribute.repository_owner/jonpulsifer"]
}
moved {
  from = module.supply_chain.google_project_iam_member.attester_occurrences["serviceAccount:821879192255@cloudbuild.gserviceaccount.com"]
  to   = module.supply_chain.google_project_iam_member.attester_occurrence["serviceAccount:821879192255@cloudbuild.gserviceaccount.com"]
}

moved {
  from = module.supply_chain.google_kms_crypto_key_iam_member.signer["principalSet://iam.googleapis.com/projects/629296473058/locations/global/workloadIdentityPools/homelab/attribute.workflow/jonpulsifer/infra/.github/workflows/kthx-engine-build.yml@refs/heads/main"]
  to   = module.supply_chain.google_kms_crypto_key_iam_member.signer_member["principalSet://iam.googleapis.com/projects/629296473058/locations/global/workloadIdentityPools/homelab/attribute.workflow/jonpulsifer/infra/.github/workflows/kthx-engine-build.yml@refs/heads/main"]
}
moved {
  from = module.supply_chain.google_kms_crypto_key_iam_member.signer["principalSet://iam.googleapis.com/projects/629296473058/locations/global/workloadIdentityPools/homelab/attribute.repository_owner/jonpulsifer"]
  to   = module.supply_chain.google_kms_crypto_key_iam_member.signer_member["principalSet://iam.googleapis.com/projects/629296473058/locations/global/workloadIdentityPools/homelab/attribute.repository_owner/jonpulsifer"]
}
moved {
  from = module.supply_chain.google_kms_crypto_key_iam_member.signer["serviceAccount:821879192255@cloudbuild.gserviceaccount.com"]
  to   = module.supply_chain.google_kms_crypto_key_iam_member.signer_member["serviceAccount:821879192255@cloudbuild.gserviceaccount.com"]
}

moved {
  from = module.supply_chain.google_kms_crypto_key_iam_member.signer_metadata["principalSet://iam.googleapis.com/projects/629296473058/locations/global/workloadIdentityPools/homelab/attribute.workflow/jonpulsifer/infra/.github/workflows/kthx-engine-build.yml@refs/heads/main"]
  to   = module.supply_chain.google_kms_crypto_key_iam_member.signer_metadata_member["principalSet://iam.googleapis.com/projects/629296473058/locations/global/workloadIdentityPools/homelab/attribute.workflow/jonpulsifer/infra/.github/workflows/kthx-engine-build.yml@refs/heads/main"]
}
moved {
  from = module.supply_chain.google_kms_crypto_key_iam_member.signer_metadata["principalSet://iam.googleapis.com/projects/629296473058/locations/global/workloadIdentityPools/homelab/attribute.repository_owner/jonpulsifer"]
  to   = module.supply_chain.google_kms_crypto_key_iam_member.signer_metadata_member["principalSet://iam.googleapis.com/projects/629296473058/locations/global/workloadIdentityPools/homelab/attribute.repository_owner/jonpulsifer"]
}
moved {
  from = module.supply_chain.google_kms_crypto_key_iam_member.signer_metadata["serviceAccount:821879192255@cloudbuild.gserviceaccount.com"]
  to   = module.supply_chain.google_kms_crypto_key_iam_member.signer_metadata_member["serviceAccount:821879192255@cloudbuild.gserviceaccount.com"]
}

moved {
  from = module.supply_chain.google_binary_authorization_attestor_iam_member.viewer["principalSet://iam.googleapis.com/projects/629296473058/locations/global/workloadIdentityPools/homelab/attribute.workflow/jonpulsifer/infra/.github/workflows/kthx-engine-build.yml@refs/heads/main"]
  to   = module.supply_chain.google_binary_authorization_attestor_iam_member.viewer_member["principalSet://iam.googleapis.com/projects/629296473058/locations/global/workloadIdentityPools/homelab/attribute.workflow/jonpulsifer/infra/.github/workflows/kthx-engine-build.yml@refs/heads/main"]
}
moved {
  from = module.supply_chain.google_binary_authorization_attestor_iam_member.viewer["principalSet://iam.googleapis.com/projects/629296473058/locations/global/workloadIdentityPools/homelab/attribute.repository_owner/jonpulsifer"]
  to   = module.supply_chain.google_binary_authorization_attestor_iam_member.viewer_member["principalSet://iam.googleapis.com/projects/629296473058/locations/global/workloadIdentityPools/homelab/attribute.repository_owner/jonpulsifer"]
}
moved {
  from = module.supply_chain.google_binary_authorization_attestor_iam_member.viewer["serviceAccount:821879192255@cloudbuild.gserviceaccount.com"]
  to   = module.supply_chain.google_binary_authorization_attestor_iam_member.viewer_member["serviceAccount:821879192255@cloudbuild.gserviceaccount.com"]
}
moved {
  from = module.supply_chain.google_binary_authorization_attestor_iam_member.viewer["serviceAccount:terraform@homelab-ng.iam.gserviceaccount.com"]
  to   = module.supply_chain.google_binary_authorization_attestor_iam_member.viewer_member["serviceAccount:terraform@homelab-ng.iam.gserviceaccount.com"]
}

moved {
  from = module.supply_chain.google_container_analysis_note_iam_member.attacher["principalSet://iam.googleapis.com/projects/629296473058/locations/global/workloadIdentityPools/homelab/attribute.workflow/jonpulsifer/infra/.github/workflows/kthx-engine-build.yml@refs/heads/main"]
  to   = module.supply_chain.google_container_analysis_note_iam_member.attacher_member["principalSet://iam.googleapis.com/projects/629296473058/locations/global/workloadIdentityPools/homelab/attribute.workflow/jonpulsifer/infra/.github/workflows/kthx-engine-build.yml@refs/heads/main"]
}
moved {
  from = module.supply_chain.google_container_analysis_note_iam_member.attacher["principalSet://iam.googleapis.com/projects/629296473058/locations/global/workloadIdentityPools/homelab/attribute.repository_owner/jonpulsifer"]
  to   = module.supply_chain.google_container_analysis_note_iam_member.attacher_member["principalSet://iam.googleapis.com/projects/629296473058/locations/global/workloadIdentityPools/homelab/attribute.repository_owner/jonpulsifer"]
}
moved {
  from = module.supply_chain.google_container_analysis_note_iam_member.attacher["serviceAccount:821879192255@cloudbuild.gserviceaccount.com"]
  to   = module.supply_chain.google_container_analysis_note_iam_member.attacher_member["serviceAccount:821879192255@cloudbuild.gserviceaccount.com"]
}

moved {
  from = module.supply_chain.google_container_analysis_note_iam_member.occurrences_viewer["serviceAccount:service-821879192255@gcp-sa-binaryauthorization.iam.gserviceaccount.com"]
  to   = module.supply_chain.google_container_analysis_note_iam_member.occurrences_viewer_member["serviceAccount:service-821879192255@gcp-sa-binaryauthorization.iam.gserviceaccount.com"]
}

moved {
  from = module.supply_chain.google_artifact_registry_repository_iam_member.writer["principalSet://iam.googleapis.com/projects/629296473058/locations/global/workloadIdentityPools/homelab/attribute.workflow/jonpulsifer/infra/.github/workflows/kthx-engine-build.yml@refs/heads/main"]
  to   = module.supply_chain.google_artifact_registry_repository_iam_member.writer_member["principalSet://iam.googleapis.com/projects/629296473058/locations/global/workloadIdentityPools/homelab/attribute.workflow/jonpulsifer/infra/.github/workflows/kthx-engine-build.yml@refs/heads/main"]
}
moved {
  from = module.supply_chain.google_artifact_registry_repository_iam_member.writer["principalSet://iam.googleapis.com/projects/629296473058/locations/global/workloadIdentityPools/homelab/attribute.repository_owner/jonpulsifer"]
  to   = module.supply_chain.google_artifact_registry_repository_iam_member.writer_member["principalSet://iam.googleapis.com/projects/629296473058/locations/global/workloadIdentityPools/homelab/attribute.repository_owner/jonpulsifer"]
}
moved {
  from = module.supply_chain.google_artifact_registry_repository_iam_member.writer["serviceAccount:821879192255@cloudbuild.gserviceaccount.com"]
  to   = module.supply_chain.google_artifact_registry_repository_iam_member.writer_member["serviceAccount:821879192255@cloudbuild.gserviceaccount.com"]
}

removed {
  from = google_project_iam_member.kthx_engine_controller_named
  lifecycle {
    destroy = false
  }
}

removed {
  from = module.supply_chain.google_project_iam_member.controller_builds
  lifecycle {
    destroy = false
  }
}

removed {
  from = module.supply_chain.google_project_iam_member.controller_build_logs
  lifecycle {
    destroy = false
  }
}

removed {
  from = module.supply_chain.google_project_iam_member.controller_probe_viewer
  lifecycle {
    destroy = false
  }
}

removed {
  from = module.supply_chain.google_project_iam_member.attester_occurrences
  lifecycle {
    destroy = false
  }
}

removed {
  from = module.supply_chain.google_kms_crypto_key_iam_member.signer
  lifecycle {
    destroy = false
  }
}

removed {
  from = module.supply_chain.google_kms_crypto_key_iam_member.signer_metadata
  lifecycle {
    destroy = false
  }
}

removed {
  from = module.supply_chain.google_binary_authorization_attestor_iam_member.viewer
  lifecycle {
    destroy = false
  }
}

removed {
  from = module.supply_chain.google_binary_authorization_attestor_iam_member.verifier
  lifecycle {
    destroy = false
  }
}

removed {
  from = module.supply_chain.google_container_analysis_note_iam_member.attacher
  lifecycle {
    destroy = false
  }
}

removed {
  from = module.supply_chain.google_container_analysis_note_iam_member.occurrences_viewer
  lifecycle {
    destroy = false
  }
}

removed {
  from = module.supply_chain.google_artifact_registry_repository_iam_member.reader
  lifecycle {
    destroy = false
  }
}

removed {
  from = module.supply_chain.google_artifact_registry_repository_iam_member.writer
  lifecycle {
    destroy = false
  }
}
