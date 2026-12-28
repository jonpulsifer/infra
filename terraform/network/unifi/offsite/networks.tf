locals {
  lan_cidr  = local.network_catalog.default.subnet
  node_cidr = "${cidrhost(local.topology.K8S_NODE_CIDR, 1)}/${split("/", local.topology.K8S_NODE_CIDR)[1]}"
}

resource "unifi_network" "default" {
  name               = local.network_catalog.default.name
  subnet             = local.lan_cidr
  domain_name        = "localdomain"
  setting_preference = "auto"
  auto_scale         = false
  lte_lan            = true
  multicast_dns      = true

  dhcp_server = {
    enabled   = true
    leasetime = local.one_day
    start     = cidrhost(local.lan_cidr, 6)
    stop      = cidrhost(local.lan_cidr, 254)
    boot = {
      enabled = false
    }
  }
}

resource "unifi_network" "k8s" {
  name               = local.network_catalog.kubernetes.name
  subnet             = local.node_cidr
  vlan               = local.network_catalog.kubernetes.vlan
  setting_preference = "auto"
  auto_scale         = false
  lte_lan            = true
  multicast_dns      = true

  dhcp_server = {
    enabled   = true
    leasetime = local.one_day
    start     = cidrhost(local.topology.K8S_NODE_CIDR, 2)
    stop      = cidrhost(local.topology.K8S_NODE_CIDR, 14)
    boot = {
      enabled = false
    }
  }
}

data "unifi_network" "folly" {
  name = "fml.pulsifer.ca"
}

resource "unifi_dns_record" "folly_console" {
  name        = "unifi.fml.pulsifer.ca"
  record_type = "A"
  value       = cidrhost(module.folly_anchor.data.FUTURE_CIDR, 1)
  ttl         = "5m0s"
  enabled     = true
}
