resource "google_project_service_identity" "developer_connect" {
  provider = google-beta

  project = data.google_project.current.project_id
  service = "developerconnect.googleapis.com"

  depends_on = [google_project_service.service]
}

resource "google_project_iam_member" "developer_connect_secret_admin" {
  project = local.project
  role    = "roles/secretmanager.admin"
  member  = google_project_service_identity.developer_connect.member
}

resource "google_developer_connect_connection" "github" {
  location      = local.region
  connection_id = "github"

  github_config {
    github_app = "DEVELOPER_CONNECT"
  }

  depends_on = [google_project_iam_member.developer_connect_secret_admin]
}

resource "google_developer_connect_git_repository_link" "infra" {
  location               = local.region
  parent_connection      = google_developer_connect_connection.github.connection_id
  git_repository_link_id = "jonpulsifer-infra"
  clone_uri              = "https://github.com/jonpulsifer/infra.git"
}
