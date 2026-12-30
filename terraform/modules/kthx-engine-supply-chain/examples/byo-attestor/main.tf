module "supply_chain" {
  source = "../.."

  project    = "artifacts-project"
  location   = "northamerica-northeast1"
  repository = "i"

  attester_principals = [
    "serviceAccount:000000000000@cloudbuild.gserviceaccount.com",
  ]

  attestor = "projects/attestor-project/attestors/provenance"
}

output "registration" {
  value = {
    public_key_id = module.supply_chain.signer_key_version_uri
    pem           = module.supply_chain.signer_public_key_pem
    algorithm     = module.supply_chain.signer_public_key_algorithm
  }
}
