import {
  to = module.supply_chain.google_kms_key_ring.keys[0]
  id = "projects/trusted-builds/locations/northamerica-northeast1/keyRings/keys"
}

import {
  to = module.supply_chain.google_kms_crypto_key.signer[0]
  id = "projects/trusted-builds/locations/northamerica-northeast1/keyRings/keys/cryptoKeys/signer"
}

module "supply_chain" {
  source = "../../../modules/kthx-engine-supply-chain"

  project    = local.project
  location   = local.region
  repository = google_artifact_registry_repository.images.repository_id

  attester_principals = local.attester_principals
  attestor_viewers    = local.attestor_viewers
}
