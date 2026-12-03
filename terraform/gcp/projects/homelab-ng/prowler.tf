resource "google_service_account" "prowler" {
  account_id   = "prowler-scanner"
  display_name = "Prowler Cloud Security Scanner"
  description  = "Read-only posture scanning across the organization, impersonated from the offsite cluster by workload identity federation"
}

resource "google_service_account_iam_member" "prowler_offsite_workload_identity" {
  service_account_id = google_service_account.prowler.name
  role               = "roles/iam.workloadIdentityUser"
  member             = "principal://iam.googleapis.com/${google_iam_workload_identity_pool.fml.name}/subject/offsite:system:serviceaccount:prowler:prowler"
}
