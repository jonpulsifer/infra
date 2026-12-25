resource "netbox_device" "node" {
  for_each = local.nodes

  name           = each.key
  site_id        = data.netbox_site.folly.id
  role_id        = data.netbox_device_role.node.id
  platform_id    = data.netbox_platform.talos.id
  device_type_id = netbox_device_type.node[each.value.model].id
  serial         = each.value.serial
  status         = "planned"
  tags           = [local.managed_tag]

  lifecycle {
    ignore_changes = all
  }

  depends_on = [netbox_interface_template.node]
}

data "netbox_devices" "nodes" {
  filters = [
    { name = "site_id", value = data.netbox_site.folly.id },
    { name = "role_id", value = data.netbox_device_role.node.id },
  ]
}

locals {
  device_ids = { for d in data.netbox_devices.nodes.devices : d.name => d.id }
}

data "netbox_device_interfaces" "existing" {
  for_each = { for name, n in local.nodes : name => n if contains(keys(local.device_ids), name) }

  filters = [
    { name = "device_id", value = local.device_ids[each.key] },
    { name = "name", value = local.models[each.value.model].interface },
  ]
}

data "netbox_device_interfaces" "created" {
  for_each = { for name, n in local.nodes : name => n if !contains(keys(local.device_ids), name) }

  filters = [
    { name = "device_id", value = netbox_device.node[each.key].id },
    { name = "name", value = local.models[each.value.model].interface },
  ]
}

locals {
  node_interface = merge(
    { for name, d in data.netbox_device_interfaces.existing : name => one(d.device_interfaces).id },
    { for name, d in data.netbox_device_interfaces.created : name => one(d.device_interfaces).id },
  )
}

resource "netbox_ip_address" "node" {
  for_each = local.nodes

  ip_address          = "${each.value.address}/${local.node_prefix_length}"
  status              = "active"
  device_interface_id = local.node_interface[each.key]
  tags                = [local.managed_tag]

  lifecycle {
    ignore_changes = [dns_name, description, comments, role]
  }
}

resource "netbox_cable" "node" {
  for_each = local.nodes

  status = "connected"
  tags   = [local.managed_tag]

  a_side = { device_interface_ids = [local.node_interface[each.key]] }
  b_side = { device_interface_ids = [local.switch_ports["Port ${each.value.switch_port}"]] }

  lifecycle {
    ignore_changes = [tags, description, comments, label, color_hex, length_unit, type]
  }
}

resource "restapi_object" "declared" {
  for_each = local.nodes

  path                    = "/dcim/devices"
  object_id               = tostring(netbox_device.node[each.key].id)
  create_method           = "PATCH"
  create_path             = "/dcim/devices/{id}/"
  read_path               = "/dcim/devices/{id}/"
  update_path             = "/dcim/devices/{id}/"
  destroy_method          = "PATCH"
  destroy_path            = "/dcim/devices/{id}/"
  destroy_data            = jsonencode({})
  ignore_server_additions = true

  data = jsonencode({
    serial      = each.value.serial
    device_type = tonumber(netbox_device_type.node[each.value.model].id)
    primary_ip4 = tonumber(netbox_ip_address.node[each.key].id)
    custom_fields = {
      class                = each.value.class
      bmc_type             = each.value.bmc
      install_disk         = each.value.disk
      install_disk_serial  = lookup(each.value, "disk_serial", null)
      tpm_version          = each.value.tpm
      amt                  = each.value.amt
      secure_boot_expected = each.value.secure_boot
      expected_port        = tonumber(each.value.switch_port)
      approved_ek_hash     = lookup(each.value, "approved_ek_rsa2048", null)
      approved_ek_hash_ecc = lookup(each.value, "approved_ek_eccp256", null)
    }
  })

  lifecycle {
    postcondition {
      condition = try(alltrue([for k in ["class", "bmc_type"] :
        try(jsondecode(self.api_response).custom_fields[k].value, jsondecode(self.api_response).custom_fields[k]) == jsondecode(self.data).custom_fields[k]
      ]), false)
      error_message = "The NetBox class or BMC type differs from the declared node inventory."
    }
  }

  depends_on = [netbox_custom_field.device]
}
