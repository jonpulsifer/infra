resource "google_project_service" "service" {
  for_each = toset(var.services)

  project            = var.project
  service            = each.key
  disable_on_destroy = false
}

resource "google_service_account" "runtime" {
  project      = var.project
  account_id   = var.runtime_account_id
  display_name = "kthx engine workload runtime"

  depends_on = [google_project_service.service]
}

resource "google_service_account_iam_member" "controller_acts_as_runtime" {
  service_account_id = google_service_account.runtime.name
  role               = "roles/iam.serviceAccountUser"
  member             = var.controller_member
}

resource "google_project_iam_member" "runtime_secret_reader" {
  project = var.project
  role    = "roles/secretmanager.secretAccessor"
  member  = google_service_account.runtime.member
}

resource "google_project_iam_custom_role" "bucket_lister" {
  project     = var.project
  role_id     = "kthxEngineBucketLister"
  title       = "kthx engine bucket lister"
  description = "List the project's buckets, nothing else"
  permissions = ["storage.buckets.list"]
}

resource "google_project_iam_member" "controller_bucket_lister" {
  project = var.project
  role    = google_project_iam_custom_role.bucket_lister.id
  member  = var.controller_member
}

resource "google_project_iam_member" "controller" {
  for_each = toset(var.controller_roles)

  project = var.project
  role    = each.key
  member  = var.controller_member
}
