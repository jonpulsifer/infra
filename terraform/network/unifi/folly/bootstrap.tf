locals {
  bootstrap_cidr = "${cidrhost(local.anchor_topology.BOOTSTRAP_CIDR, 1)}/${split("/", local.anchor_topology.BOOTSTRAP_CIDR)[1]}"

  boot_server = local.anchor_topology.SPORE_BOOTSTRAP_IP

  boot_option = {
    enabled  = true
    server   = local.boot_server
    filename = "talos/folly/ipxe-amd64-secureboot.efi"
  }

  anchor_ports = {
    capsule = 5
    spore   = 7
    forge   = 9
  }

  free_node_ports = [4, 12, 20, 24]
  node_ports = merge(
    { for port in local.free_node_ports : tostring(port) => "node" },
    { for node, m in local.nodes : tostring(m.switch_port) => node },
  )

  uplink_port = 25
  sensor_port = 23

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

  depends_on = [unifi_device.usw_24_poe]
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
      index    = port_override.value
      name     = port_override.key
      poe_mode = "auto"
      dot1x = {
        ctrl = "force_authorized"
      }
      forward               = port_override.key == "spore" ? "customize" : "native"
      native_networkconf_id = unifi_network.lab.id
      tagged_vlan_mgmt      = port_override.key == "spore" ? "custom" : "block_all"
      excluded_networkconf_ids = port_override.key == "spore" ? [
        unifi_network.fml.id,
        unifi_network.k8s.id,
        unifi_network.future.id,
        unifi_network.iot.id,
      ] : []
    }
  }

  dynamic "port_override" {
    for_each = local.node_ports
    content {
      index                 = tonumber(port_override.key)
      name                  = port_override.value
      forward               = "native"
      native_networkconf_id = unifi_network.k8s.id
      tagged_vlan_mgmt      = "block_all"
      dot1x = {
        ctrl = "force_authorized"
      }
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
      condition     = length(setintersection(keys(local.node_ports), [for p in values(local.anchor_ports) : tostring(p)])) == 0
      error_message = "A node's switch_port in clusters/folly/inventory/nodes.yaml, or a free node port, is an anchor's port."
    }
    precondition {
      condition     = !contains(concat(keys(local.node_ports), [for p in values(local.anchor_ports) : tostring(p)]), tostring(local.sensor_port)) && local.sensor_port != local.uplink_port
      error_message = "The sensor port is a node's, an anchor's or the uplink's port."
    }
  }
}
