module "topology" {
  for_each = toset(["folly", "offsite"])
  source   = "../../modules/cluster-topology"
  site     = each.key
}

locals {
  topology = { for site, m in module.topology : site => m.data }
}
