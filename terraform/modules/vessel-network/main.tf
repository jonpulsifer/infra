resource "google_compute_network" "vessel" {
  project                 = var.project
  name                    = var.name
  auto_create_subnetworks = false
}

resource "google_compute_subnetwork" "vessel" {
  project                  = var.project
  name                     = var.name
  ip_cidr_range            = var.subnet_cidr
  region                   = var.region
  network                  = google_compute_network.vessel.id
  private_ip_google_access = true
}

resource "google_network_connectivity_service_connection_policy" "cloudsql" {
  project       = var.project
  name          = "${var.name}-cloudsql"
  location      = var.region
  network       = google_compute_network.vessel.id
  service_class = "google-cloud-sql"

  psc_config {
    subnetworks = [google_compute_subnetwork.vessel.id]
  }
}

resource "google_network_connectivity_service_connection_policy" "memorystore" {
  project       = var.project
  name          = "${var.name}-memorystore"
  location      = var.region
  network       = google_compute_network.vessel.id
  service_class = "gcp-memorystore"

  psc_config {
    subnetworks = [google_compute_subnetwork.vessel.id]
  }
}
