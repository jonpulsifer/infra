module "supply_chain" {
  source = "../.."

  project           = "artifacts-project"
  location          = "northamerica-northeast1"
  repository        = "i"
  controller_member = "serviceAccount:kthx-engine-controller@home-vessel.iam.gserviceaccount.com"

  attester_principals = [
    "serviceAccount:kthx-engine-controller@home-vessel.iam.gserviceaccount.com",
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
