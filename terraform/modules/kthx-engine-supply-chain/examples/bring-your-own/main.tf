module "supply_chain" {
  source = "../.."

  project    = "artifacts-project"
  location   = "northamerica-northeast1"
  repository = "i"

  attester_principals = [
    "serviceAccount:000000000000@cloudbuild.gserviceaccount.com",
  ]

  signer_key = "projects/keys-project/locations/northamerica-northeast1/keyRings/keys/cryptoKeys/signer"
  attestor   = "projects/attestor-project/attestors/provenance"
}

output "attestor" {
  value = module.supply_chain.attestor
}

output "signer_uri" {
  value = module.supply_chain.signer_uri
}
