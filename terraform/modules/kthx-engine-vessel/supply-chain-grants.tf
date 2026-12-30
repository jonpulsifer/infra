data "google_project" "vessel" {
  count = var.supply_chain != null ? 1 : 0

  project_id = var.project
}

locals {
  supply_chain_home_controller  = var.supply_chain != null && var.supply_chain.is_home_controller
  supply_chain_binauthz_agent   = var.supply_chain != null ? "serviceAccount:service-${data.google_project.vessel[0].number}@gcp-sa-binaryauthorization.iam.gserviceaccount.com" : null
  supply_chain_serverless_agent = var.supply_chain != null ? "serviceAccount:service-${data.google_project.vessel[0].number}@serverless-robot-prod.iam.gserviceaccount.com" : null
}

resource "google_binary_authorization_attestor_iam_member" "supply_chain_verifier" {
  count = var.supply_chain != null ? 1 : 0

  project  = var.supply_chain.project
  attestor = var.supply_chain.attestor_name
  role     = "roles/binaryauthorization.attestorsVerifier"
  member   = local.supply_chain_binauthz_agent
}

resource "google_container_analysis_note_iam_member" "supply_chain_verifier_occurrences_viewer" {
  count = var.supply_chain != null ? 1 : 0

  project = var.supply_chain.project
  note    = var.supply_chain.note_name
  role    = "roles/containeranalysis.notes.occurrences.viewer"
  member  = local.supply_chain_binauthz_agent
}

resource "google_artifact_registry_repository_iam_member" "supply_chain_binauthz_reader" {
  count = var.supply_chain != null ? 1 : 0

  project    = var.supply_chain.project
  location   = var.supply_chain.location
  repository = var.supply_chain.repository
  role       = "roles/artifactregistry.reader"
  member     = local.supply_chain_binauthz_agent
}

resource "google_artifact_registry_repository_iam_member" "supply_chain_serverless_reader" {
  count = var.supply_chain != null ? 1 : 0

  project    = var.supply_chain.project
  location   = var.supply_chain.location
  repository = var.supply_chain.repository
  role       = "roles/artifactregistry.reader"
  member     = local.supply_chain_serverless_agent
}

resource "google_project_iam_member" "supply_chain_controller_builds" {
  count = local.supply_chain_home_controller ? 1 : 0

  project = var.supply_chain.project
  role    = "roles/cloudbuild.builds.editor"
  member  = var.controller_member
}

resource "google_project_iam_member" "supply_chain_controller_build_logs" {
  count = local.supply_chain_home_controller ? 1 : 0

  project = var.supply_chain.project
  role    = "roles/logging.viewer"
  member  = var.controller_member
}

resource "google_project_iam_member" "supply_chain_controller_occurrences" {
  count = local.supply_chain_home_controller ? 1 : 0

  project = var.supply_chain.project
  role    = "roles/containeranalysis.occurrences.editor"
  member  = var.controller_member
}

resource "google_project_iam_member" "supply_chain_controller_probe_viewer" {
  count = local.supply_chain_home_controller ? 1 : 0

  project = var.supply_chain.project
  role    = "roles/cloudkms.viewer"
  member  = var.controller_member
}

resource "google_kms_crypto_key_iam_member" "supply_chain_controller_signer" {
  count = local.supply_chain_home_controller ? 1 : 0

  crypto_key_id = var.supply_chain.signer_key_id
  role          = "roles/cloudkms.signerVerifier"
  member        = var.controller_member
}

resource "google_kms_crypto_key_iam_member" "supply_chain_controller_signer_metadata" {
  count = local.supply_chain_home_controller ? 1 : 0

  crypto_key_id = var.supply_chain.signer_key_id
  role          = "roles/cloudkms.viewer"
  member        = var.controller_member
}

resource "google_binary_authorization_attestor_iam_member" "supply_chain_controller_viewer" {
  count = local.supply_chain_home_controller ? 1 : 0

  project  = var.supply_chain.project
  attestor = var.supply_chain.attestor_name
  role     = "roles/binaryauthorization.attestorsViewer"
  member   = var.controller_member
}

resource "google_container_analysis_note_iam_member" "supply_chain_controller_attacher" {
  count = local.supply_chain_home_controller ? 1 : 0

  project = var.supply_chain.project
  note    = var.supply_chain.note_name
  role    = "roles/containeranalysis.notes.attacher"
  member  = var.controller_member
}

resource "google_artifact_registry_repository_iam_member" "supply_chain_controller_reader" {
  count = local.supply_chain_home_controller ? 1 : 0

  project    = var.supply_chain.project
  location   = var.supply_chain.location
  repository = var.supply_chain.repository
  role       = "roles/artifactregistry.reader"
  member     = var.controller_member
}

resource "google_artifact_registry_repository_iam_member" "supply_chain_controller_writer" {
  count = local.supply_chain_home_controller ? 1 : 0

  project    = var.supply_chain.project
  location   = var.supply_chain.location
  repository = var.supply_chain.repository
  role       = "roles/artifactregistry.writer"
  member     = var.controller_member
}
