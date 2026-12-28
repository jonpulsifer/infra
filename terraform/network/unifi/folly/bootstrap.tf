locals {
  bootstrap_cidr = "${cidrhost(local.anchor_topology.BOOTSTRAP_CIDR, 1)}/${split("/", local.anchor_topology.BOOTSTRAP_CIDR)[1]}"

  boot_server = local.anchor_topology.SPORE_BOOTSTRAP_IP

  boot_option = {
    enabled  = true
    server   = local.boot_server
    filename = "talos/folly/ipxe-amd64-secureboot.efi"
  }

  anchor_ports = {
    capsule = 6
    spore   = 8
    forge   = 10
  }
  boot_anchor = "spore"

  free_node_ports = [5, 7, 9, 17]
  node_ports = merge(
    { for port in local.free_node_ports : tostring(port) => "node" },
    { for node, m in local.nodes : tostring(m.switch_port) => node },
  )

  default_ports = [12]

  uplink_port = 25
  sensor_port = 23

  declared_ports = concat(
    values(local.anchor_ports),
    [for m in values(local.nodes) : m.switch_port],
    local.free_node_ports,
    local.default_ports,
    [local.sensor_port, local.uplink_port],
  )

  switch = local.clients.switches["USW 24 PoE"]
}

resource "unifi_network" "bootstrap" {
  name               = local.network_catalog.bootstrap.name
  subnet             = local.bootstrap_cidr
  vlan               = tonumber(local.anchor_topology.BOOTSTRAP_VLAN)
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
    enabled = false
  }

  lifecycle {
    precondition {
      condition = contains(
        [for i in range(2, pow(2, 32 - tonumber(split("/", local.bootstrap_cidr)[1])) - 1) : cidrhost(local.bootstrap_cidr, i)],
        local.boot_server,
      )
      error_message = "anchor-topology.json's SPORE_BOOTSTRAP_IP must be a host address in BOOTSTRAP_CIDR other than the gateway."
    }
  }
}

removed {
  from = unifi_radius_profile.default

  lifecycle {
    destroy = false
  }
}

resource "unifi_setting" "global_switch" {
  global_switch = {
    dot1x_portctrl_enabled = false
  }

  syslog = {
    enabled          = true
    ip               = local.folly_settings.data.UNIFI_SYSLOG_VIP
    port             = 514
    log_all_contents = true
    debug            = true
    this_controller = {
      enabled = true
    }
  }

  lifecycle {
    precondition {
      condition     = cidrcontains(local.lb_range, local.folly_settings.data.UNIFI_SYSLOG_VIP)
      error_message = "The UniFi syslog destination must be in the local cluster's load-balancer range."
    }
  }

  depends_on = [unifi_device.usw_24_poe]
}

resource "unifi_port_profile" "anchor" {
  name                  = "Anchor"
  forward               = "native"
  native_networkconf_id = unifi_network.lab.id
  tagged_vlan_mgmt      = "block_all"
  poe_mode              = "auto"
  dot1x = {
    ctrl = "force_authorized"
  }
}

resource "unifi_port_profile" "boot_anchor" {
  name                  = "Anchor + bootstrap"
  forward               = "customize"
  native_networkconf_id = unifi_network.lab.id
  tagged_vlan_mgmt      = "custom"
  excluded_networkconf_ids = [
    unifi_network.fml.id,
    unifi_network.k8s.id,
    unifi_network.future.id,
    unifi_network.iot.id,
  ]
  poe_mode = "auto"
  dot1x = {
    ctrl = "force_authorized"
  }
}

resource "unifi_port_profile" "node" {
  name                  = "Kubernetes node"
  forward               = "native"
  native_networkconf_id = unifi_network.k8s.id
  tagged_vlan_mgmt      = "block_all"
  dot1x = {
    ctrl = "force_authorized"
  }
}

resource "unifi_port_profile" "all" {
  name                  = "All"
  forward               = "all"
  native_networkconf_id = unifi_network.fml.id
  tagged_vlan_mgmt      = "auto"
  dot1x = {
    ctrl = "force_authorized"
  }
}

import {
  to = unifi_device.usw_24_poe
  id = local.switch.mac
}

resource "unifi_device" "usw_24_poe" {
  mac               = local.switch.mac
  name              = "USW 24 PoE"
  forget_on_destroy = false
  allow_adoption    = false

  dynamic "port_override" {
    for_each = local.anchor_ports
    content {
      index           = port_override.value
      name            = port_override.key
      port_profile_id = port_override.key == local.boot_anchor ? unifi_port_profile.boot_anchor.id : unifi_port_profile.anchor.id
    }
  }

  dynamic "port_override" {
    for_each = local.node_ports
    content {
      index           = tonumber(port_override.key)
      name            = port_override.value
      port_profile_id = unifi_port_profile.node.id
    }
  }

  dynamic "port_override" {
    for_each = toset(local.default_ports)
    content {
      index           = port_override.value
      name            = "Port ${port_override.value}"
      port_profile_id = unifi_port_profile.all.id
    }
  }

  port_override {
    index            = local.sensor_port
    name             = "sensor"
    op_mode          = "mirror"
    mirror_port_idx  = local.uplink_port
    forward          = "native"
    isolation        = true
    tagged_vlan_mgmt = "block_all"
  }

  lifecycle {
    precondition {
      condition     = length(distinct(local.declared_ports)) == length(local.declared_ports)
      error_message = "Two of the anchors' ports, the nodes' switch_port in clusters/folly/inventory/nodes.yaml, the free node ports, the default ports, the sensor port and the uplink share a port."
    }
    precondition {
      condition     = contains(keys(local.anchor_ports), local.boot_anchor)
      error_message = "boot_anchor is not an anchor."
    }
  }
}
