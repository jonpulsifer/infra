locals {
  node_cidr = "${cidrhost(local.topology.K8S_NODE_CIDR, 1)}/${split("/", local.topology.K8S_NODE_CIDR)[1]}"
  lb_cidr   = local.topology.LB_RANGE
  dhcp_cidr = local.topology.K8S_DHCP_CIDR

  nodes = yamldecode(file("${path.module}/../../../../clusters/folly/inventory/nodes.yaml")).nodes

  static_records = merge(
    {
      "erx" = cidrhost(local.anchor_cidr, 5)
      "k8s" = local.topology.API_SERVER_IP
    },
    { for node, m in local.nodes : node => m.address },
  )
}

resource "unifi_network" "k8s" {
  name               = local.network_catalog.kubernetes.name
  subnet             = local.node_cidr
  vlan               = local.network_catalog.kubernetes.vlan
  domain_name        = local.lab_domain
  setting_preference = "manual"
  auto_scale         = false
  lte_lan            = false
  network_isolation  = true
  multicast_dns      = false
  ipv6 = {
    interface_type = "none"
  }

  dhcp_server = {
    enabled   = false
    leasetime = local.one_day
    start     = cidrhost(local.dhcp_cidr, 1)
    stop      = cidrhost(local.dhcp_cidr, -2)
    dns = {
      enabled = true
      servers = local.dns_servers
    }
    tftp_server = local.boot_server
    boot        = merge(local.boot_option, { enabled = false })
  }

  dhcp_relay = {
    enabled = true
    servers = [local.boot_server]
  }

  lifecycle {
    precondition {
      condition = alltrue([
        for node, m in local.nodes : cidrhost("${m.address}/${split("/", local.dhcp_cidr)[1]}", 0) != cidrhost(local.dhcp_cidr, 0)
      ])
      error_message = "A node's address in clusters/folly/inventory/nodes.yaml is inside K8S_DHCP_CIDR, the Kubernetes network's DHCP pool."
    }
    precondition {
      condition     = length(distinct([for m in values(local.nodes) : m.address])) == length(local.nodes)
      error_message = "Two nodes in clusters/folly/inventory/nodes.yaml share an address."
    }
    precondition {
      condition     = length(distinct([for m in values(local.nodes) : m.switch_port])) == length(local.nodes)
      error_message = "Two nodes in clusters/folly/inventory/nodes.yaml share a switch port."
    }
  }
}

removed {
  from = unifi_client.k8s_nodes

  lifecycle {
    destroy = false
  }
}

resource "cloudflare_dns_record" "k8s_remote_dns" {
  for_each = local.static_records

  zone_id = data.cloudflare_zone.lab.zone_id
  name    = "${each.key}.${local.lab_domain}"
  content = each.value
  type    = "A"
  ttl     = 1
  comment = "terraform managed"
  proxied = false
}
