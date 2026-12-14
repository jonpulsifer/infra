locals {
  tailnet_domain = local.fleet.tailnet

  devices = {
    "atomic" = {
      key_expiry_disabled = true
      tags                = []
    }
    "capsule" = {
      key_expiry_disabled = true
      tags                = ["tag:folly", "tag:rex"]
    }
    "chromebook-a288" = {
      key_expiry_disabled = true
      tags                = []
    }
    "cloudpi4" = {
      key_expiry_disabled = true
      tags                = ["tag:pi4", "tag:rex"]
    }
    "craftbook-air" = {
      key_expiry_disabled = false
      tags                = []
    }
    "desktop-g7i75ls" = {
      key_expiry_disabled = true
      tags                = ["tag:offsite"]
    }
    "forge" = {
      key_expiry_disabled = true
      tags                = ["tag:lab-host", "tag:rex"]
    }
    "homepi4" = {
      key_expiry_disabled = true
      tags                = ["tag:pi4", "tag:rex"]
    }
    "spore" = {
      key_expiry_disabled = true
      tags                = ["tag:folly", "tag:rex"]
    }
    "tallboy" = {
      key_expiry_disabled = true
      tags                = []
    }
    "weatherpi4" = {
      key_expiry_disabled = true
      tags                = ["tag:pi4", "tag:rex"]
    }
  }
}

data "tailscale_device" "devices" {
  for_each = local.devices
  name     = "${each.key}.${local.tailnet_domain}"
}

resource "tailscale_device_authorization" "devices" {
  for_each   = local.devices
  device_id  = data.tailscale_device.devices[each.key].node_id
  authorized = true
}

resource "tailscale_device_key" "devices" {
  for_each            = local.devices
  device_id           = data.tailscale_device.devices[each.key].node_id
  key_expiry_disabled = each.value.key_expiry_disabled
}

resource "tailscale_device_tags" "devices" {
  for_each  = { for k, v in local.devices : k => v if length(v.tags) > 0 }
  device_id = data.tailscale_device.devices[each.key].node_id
  tags      = each.value.tags

  depends_on = [tailscale_acl.this]
}
