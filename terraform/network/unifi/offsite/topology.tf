module "topology" {
  source = "../../../modules/cluster-topology"
  site   = "offsite"
}

module "folly_anchor" {
  source     = "../../../modules/cluster-topology"
  site       = "folly"
  config_map = "anchor-topology"
}

locals {
  network_catalog = jsondecode(file("${path.module}/network-catalog.json"))
  topology        = module.topology.data
  lb_range        = local.topology.LB_RANGE
}
