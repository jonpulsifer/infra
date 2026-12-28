module "topology" {
  source = "../../../modules/cluster-topology"
  site   = "offsite"
}

locals {
  network_catalog = jsondecode(file("${path.module}/network-catalog.json"))
  topology        = module.topology.data
  lb_range        = local.topology.LB_RANGE
}
