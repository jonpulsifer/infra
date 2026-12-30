import {
  to = module.vessel.google_binary_authorization_attestor_iam_member.supply_chain_verifier[0]
  id = "projects/trusted-builds/attestors/provenance roles/binaryauthorization.attestorsVerifier serviceAccount:service-558198215187@gcp-sa-binaryauthorization.iam.gserviceaccount.com"
}

import {
  to = module.vessel.google_container_analysis_note_iam_member.supply_chain_verifier_occurrences_viewer[0]
  id = "projects/trusted-builds/notes/provenance roles/containeranalysis.notes.occurrences.viewer serviceAccount:service-558198215187@gcp-sa-binaryauthorization.iam.gserviceaccount.com"
}

import {
  to = module.vessel.google_artifact_registry_repository_iam_member.supply_chain_binauthz_reader[0]
  id = "projects/trusted-builds/locations/northamerica-northeast1/repositories/i roles/artifactregistry.reader serviceAccount:service-558198215187@gcp-sa-binaryauthorization.iam.gserviceaccount.com"
}

import {
  to = module.vessel.google_artifact_registry_repository_iam_member.supply_chain_serverless_reader[0]
  id = "projects/trusted-builds/locations/northamerica-northeast1/repositories/i roles/artifactregistry.reader serviceAccount:service-558198215187@serverless-robot-prod.iam.gserviceaccount.com"
}

import {
  to = module.vessel.google_project_iam_member.supply_chain_controller_builds[0]
  id = "trusted-builds roles/cloudbuild.builds.editor serviceAccount:kthx-engine-controller@bluenose.iam.gserviceaccount.com"
}

import {
  to = module.vessel.google_project_iam_member.supply_chain_controller_build_logs[0]
  id = "trusted-builds roles/logging.viewer serviceAccount:kthx-engine-controller@bluenose.iam.gserviceaccount.com"
}

import {
  to = module.vessel.google_project_iam_member.supply_chain_controller_occurrences[0]
  id = "trusted-builds roles/containeranalysis.occurrences.editor serviceAccount:kthx-engine-controller@bluenose.iam.gserviceaccount.com"
}

import {
  to = module.vessel.google_project_iam_member.supply_chain_controller_probe_viewer[0]
  id = "trusted-builds roles/cloudkms.viewer serviceAccount:kthx-engine-controller@bluenose.iam.gserviceaccount.com"
}

import {
  to = module.vessel.google_kms_crypto_key_iam_member.supply_chain_controller_signer[0]
  id = "projects/trusted-builds/locations/northamerica-northeast1/keyRings/keys/cryptoKeys/signer roles/cloudkms.signerVerifier serviceAccount:kthx-engine-controller@bluenose.iam.gserviceaccount.com"
}

import {
  to = module.vessel.google_kms_crypto_key_iam_member.supply_chain_controller_signer_metadata[0]
  id = "projects/trusted-builds/locations/northamerica-northeast1/keyRings/keys/cryptoKeys/signer roles/cloudkms.viewer serviceAccount:kthx-engine-controller@bluenose.iam.gserviceaccount.com"
}

import {
  to = module.vessel.google_binary_authorization_attestor_iam_member.supply_chain_controller_viewer[0]
  id = "projects/trusted-builds/attestors/provenance roles/binaryauthorization.attestorsViewer serviceAccount:kthx-engine-controller@bluenose.iam.gserviceaccount.com"
}

import {
  to = module.vessel.google_container_analysis_note_iam_member.supply_chain_controller_attacher[0]
  id = "projects/trusted-builds/notes/provenance roles/containeranalysis.notes.attacher serviceAccount:kthx-engine-controller@bluenose.iam.gserviceaccount.com"
}

import {
  to = module.vessel.google_artifact_registry_repository_iam_member.supply_chain_controller_reader[0]
  id = "projects/trusted-builds/locations/northamerica-northeast1/repositories/i roles/artifactregistry.reader serviceAccount:kthx-engine-controller@bluenose.iam.gserviceaccount.com"
}

import {
  to = module.vessel.google_artifact_registry_repository_iam_member.supply_chain_controller_writer[0]
  id = "projects/trusted-builds/locations/northamerica-northeast1/repositories/i roles/artifactregistry.writer serviceAccount:kthx-engine-controller@bluenose.iam.gserviceaccount.com"
}
