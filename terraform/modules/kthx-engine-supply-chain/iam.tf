resource "google_project_iam_member" "controller_builds" {
  project = var.project
  role    = "roles/cloudbuild.builds.editor"
  member  = var.controller_member
}

resource "google_project_iam_member" "controller_build_logs" {
  project = var.project
  role    = "roles/logging.viewer"
  member  = var.controller_member
}

resource "google_project_iam_member" "attester_occurrences" {
  for_each = toset(var.attester_principals)

  project = var.project
  role    = "roles/containeranalysis.occurrences.editor"
  member  = each.key
}
