output "vessel_network_block" {
  description = "The installation manifest's bluenose vessel location.network block."
  value = {
    name   = module.network.network_name
    region = module.network.region
  }
}

output "kthx_bucket" {
  description = "The kthx depot bucket — KTHX_BUCKET on the kthx server."
  value       = google_storage_bucket.kthx.name
}

output "kthx_sites_bucket" {
  description = "The kthx quick-site bucket, one folder per site."
  value       = google_storage_bucket.kthx_sites.name
}
