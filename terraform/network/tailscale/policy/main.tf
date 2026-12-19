locals {
  policy = {
    acls = []
    ssh  = concat(local.core_ssh, local.ci_ssh)
    nodeAttrs = concat(
      local.core_node_attrs,
      local.tsidp_node_attrs,
    )
    tagOwners = merge(
      local.core_tag_owners,
      local.sites_tag_owners,
      local.rex_tag_owners,
      local.aperture_tag_owners,
      local.ingress_tag_owners,
      local.ci_tag_owners,
      local.tsidp_tag_owners,
    )
    hosts = var.hosts
    grants = concat(
      local.rex_grants,
      local.aperture_grants,
      local.sites_grants,
      local.core_grants,
      local.ci_grants,
      local.ingress_grants,
      local.tsidp_grants,
    )
    autoApprovers = {
      routes = local.sites_auto_approver_routes
    }
    ipsets = local.sites_ipsets
    tests = concat(
      local.rex_tests,
      local.aperture_tests,
      local.sites_tests,
      local.ci_tests,
      local.core_tests,
      local.ingress_tests,
      local.tsidp_tests,
    )
  }
}
