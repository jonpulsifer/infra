locals {
  kthx_engine_principal = "principal://${local.fml_pool}/subject/offsite:system:serviceaccount:kthx-engine:kthx-engine"
  crew_principal        = "principal://${local.fml_pool}/subject/offsite:system:serviceaccount:crew:crew"
  engine_principals = {
    kthx-engine = local.kthx_engine_principal
    crew        = local.crew_principal
  }
}

resource "google_service_account" "kthx_engine_controller_named" {
  account_id   = "kthx-engine-controller"
  display_name = "kthx engine platform controller"
}

resource "google_service_account_iam_member" "kthx_engine_controller_named_workload_identity" {
  for_each = local.engine_principals

  service_account_id = google_service_account.kthx_engine_controller_named.name
  role               = "roles/iam.workloadIdentityUser"
  member             = each.value
}

resource "google_service_account_iam_member" "kthx_engine_controller_named_token_creator" {
  for_each = local.engine_principals

  service_account_id = google_service_account.kthx_engine_controller_named.name
  role               = "roles/iam.serviceAccountTokenCreator"
  member             = each.value
}

removed {
  from = google_service_account_iam_member.kthx_engine_controller_named_acts_as_runtime
  lifecycle {
    destroy = false
  }
}

removed {
  from = google_project_iam_member.kthx_engine_controller_named_bucket_lister
  lifecycle {
    destroy = false
  }
}

removed {
  from = google_project_iam_member.kthx_engine_controller_named
  lifecycle {
    destroy = false
  }
}

locals {
  spindrift_project_roles = [
    "roles/cloudfunctions.developer",
    "roles/cloudsql.admin",
    "roles/cloudscheduler.admin",
    "roles/compute.networkUser",
    "roles/firebasehosting.admin",
    "roles/iap.admin",
    "roles/logging.viewer",
    "roles/redis.admin",
    "roles/run.admin",
    "roles/secretmanager.admin",
    "roles/serviceusage.serviceUsageConsumer",
  ]
}

data "google_compute_default_service_account" "default" {
  project = local.project
}

resource "google_service_account_iam_member" "kthx_engine_controller_named_acts_as_default" {
  service_account_id = data.google_compute_default_service_account.default.name
  role               = "roles/iam.serviceAccountUser"
  member             = google_service_account.kthx_engine_controller_named.member
}

resource "google_project_iam_member" "default_service_account_cloudbuild_builder" {
  project = local.project
  role    = "roles/cloudbuild.builds.builder"
  member  = "serviceAccount:${data.google_compute_default_service_account.default.email}"
}

locals {
  cluster_secret_readers = toset(["folly", "offsite"])
}

resource "google_project_iam_member" "cluster_secret_reader" {
  for_each = local.cluster_secret_readers

  project = local.project
  role    = "roles/secretmanager.secretAccessor"
  member  = "principal://${local.fml_pool}/subject/${each.key}:system:serviceaccount:external-secrets:gcp-secret-manager"
}

resource "google_service_account" "kthx" {
  account_id   = "kthx-server"
  display_name = "kthx server"
}

resource "google_service_account_iam_member" "kthx_workload_identity" {
  service_account_id = google_service_account.kthx.name
  role               = "roles/iam.workloadIdentityUser"
  member             = "principal://${local.fml_pool}/subject/offsite:system:serviceaccount:kthx:kthx"
}

resource "google_service_account" "kthx_sites" {
  account_id   = "kthx-sites"
  display_name = "kthx site file server"
}

resource "google_service_account_iam_member" "kthx_sites_workload_identity" {
  service_account_id = google_service_account.kthx_sites.name
  role               = "roles/iam.workloadIdentityUser"
  member             = "principal://${local.fml_pool}/subject/offsite:system:serviceaccount:kthx-sites:kthx-sites"
}

resource "google_service_account" "kthx_deployer" {
  account_id   = "kthx-deployer"
  display_name = "kthx site deployer for mate sandboxes"
}

resource "google_service_account_iam_member" "kthx_deployer_workload_identity" {
  service_account_id = google_service_account.kthx_deployer.name
  role               = "roles/iam.workloadIdentityUser"
  member             = "principal://${local.fml_pool}/subject/offsite:system:serviceaccount:mate:mate-sandbox-kthx"
}

resource "google_service_account_iam_member" "kthx_deployer_crew_workload_identity" {
  service_account_id = google_service_account.kthx_deployer.name
  role               = "roles/iam.workloadIdentityUser"
  member             = "principal://${local.fml_pool}/subject/offsite:system:serviceaccount:crew:crew-sandbox-kthx"
}
