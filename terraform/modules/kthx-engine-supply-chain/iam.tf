resource "google_project_iam_member" "attester_occurrence" {
  for_each = toset(var.attester_principals)

  project = var.project
  role    = "roles/containeranalysis.occurrences.editor"
  member  = each.key
}
