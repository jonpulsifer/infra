locals {
  controller_member = google_service_account.kthx_engine_controller_named.member
}

module "vessel" {
  source = "../../../modules/kthx-engine-vessel"

  project           = local.project
  controller_member = local.controller_member
  services          = local.vessel_services
  controller_roles  = local.spindrift_project_roles

  attestor = "projects/trusted-builds/attestors/provenance"

  supply_chain = {
    project            = "trusted-builds"
    location           = local.region
    repository         = "i"
    signer_key_id      = "projects/trusted-builds/locations/${local.region}/keyRings/keys/cryptoKeys/signer"
    attestor_name      = "provenance"
    note_name          = "provenance"
    is_home_controller = true
  }

  depends_on = [google_service_account.kthx_engine_controller_named]
}

module "network" {
  source = "../../../modules/vessel-network"

  project     = local.project
  region      = local.region
  subnet_cidr = local.vessel_topology.subnet_cidr

  depends_on = [module.vessel]
}
