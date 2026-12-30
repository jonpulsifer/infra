resource "google_artifact_registry_repository_iam_member" "writer_member" {
  for_each = toset(local.registry_writers)

  project    = var.project
  location   = var.location
  repository = var.repository
  role       = "roles/artifactregistry.writer"
  member     = each.key
}
