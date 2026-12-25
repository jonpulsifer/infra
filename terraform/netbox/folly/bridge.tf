removed {
  from = netbox_cable.oldschool_node
  lifecycle { destroy = false }
}

removed {
  from = netbox_cable.oldschool_patch_switch
  lifecycle { destroy = false }
}

removed {
  from = netbox_cable.oldschool_uplink_switch
  lifecycle { destroy = false }
}

removed {
  from = netbox_cable.oldschool_uplink_gateway
  lifecycle { destroy = false }
}

removed {
  from = netbox_custom_field_choice_set.fleet
  lifecycle { destroy = false }
}

removed {
  from = netbox_custom_field.device
  lifecycle { destroy = false }
}

removed {
  from = netbox_cable.node
  lifecycle { destroy = false }
}

removed {
  from = netbox_device_primary_ip.lab
  lifecycle { destroy = false }
}

removed {
  from = netbox_permission.terraform_manage
  lifecycle { destroy = false }
}

removed {
  from = netbox_permission.terraform_read
  lifecycle { destroy = false }
}

removed {
  from = netbox_permission.fleetd_read
  lifecycle { destroy = false }
}

removed {
  from = netbox_permission.fleetd_change
  lifecycle { destroy = false }
}

removed {
  from = netbox_permission.fleetd_add
  lifecycle { destroy = false }
}

resource "terraform_data" "bridge" {
  input = {
    permissions = [local.terraform_manage, local.terraform_read, local.fleetd_add, local.fleetd_read, local.fleetd_change]
    panel       = [local.oldschool_node, local.oldschool_patch_switch]
    devices     = { for k in keys(local.lab_addresses) : k => netbox_device.lab[k].id }
  }
}

locals {
  imports = try(concat(
    [for k, id in terraform_data.netbox_v6.input.node : { to = "netbox_cable.node[${jsonencode(k)}]", id = id }],
    [for k, id in terraform_data.netbox_v6.input.oldschool_node : { to = "netbox_cable.oldschool_node[${jsonencode(k)}]", id = id }],
    [for k, id in terraform_data.netbox_v6.input.oldschool_patch_switch : { to = "netbox_cable.oldschool_patch_switch[${jsonencode(k)}]", id = id }],
    [for k, id in terraform_data.netbox_v6.input.fields : { to = "netbox_custom_field.device[${jsonencode(k)}]", id = id }],
    [for k, id in terraform_data.netbox_v6.input.choices : { to = "netbox_custom_field_choice_set.fleet[${jsonencode(k)}]", id = id }],
    [for k, id in terraform_data.netbox_v6.input.primary : { to = "netbox_primary_ip.lab[${jsonencode(k)}]", id = id }],
    [{ to = "netbox_cable.oldschool_uplink_gateway", id = terraform_data.netbox_v6.input.oldschool_uplink_gateway }],
    [{ to = "netbox_cable.oldschool_uplink_switch", id = terraform_data.netbox_v6.input.oldschool_uplink_switch }],
    [{ to = "netbox_permission.terraform_manage", id = terraform_data.netbox_v6.input.permissions.terraform_manage }],
    [{ to = "netbox_permission.terraform_read", id = terraform_data.netbox_v6.input.permissions.terraform_read }],
    [{ to = "netbox_permission.fleetd_read", id = terraform_data.netbox_v6.input.permissions.fleetd_read }],
    [{ to = "netbox_permission.fleetd_change", id = terraform_data.netbox_v6.input.permissions.fleetd_change }],
    [{ to = "netbox_permission.fleetd_add", id = terraform_data.netbox_v6.input.permissions.fleetd_add }]
  ), [])
  expected_imports = toset(concat(
    [for k in keys(local.nodes) : "netbox_cable.node[${jsonencode(k)}]"],
    [for k in keys(local.oldschool_node) : "netbox_cable.oldschool_node[${jsonencode(k)}]"],
    [for k in keys(local.oldschool_patch_switch) : "netbox_cable.oldschool_patch_switch[${jsonencode(k)}]"],
    [for k, f in local.custom_fields : "netbox_custom_field.device[${jsonencode(k)}]" if f.type != "datetime"],
    [for k in ["class", "bmc-type", "desired-action"] : "netbox_custom_field_choice_set.fleet[${jsonencode(k)}]"],
    [for k in keys(local.lab_addresses) : "netbox_primary_ip.lab[${jsonencode(k)}]"],
    [for k in ["terraform_manage", "terraform_read", "fleetd_add", "fleetd_read", "fleetd_change"] : "netbox_permission.${k}"],
    ["netbox_cable.oldschool_uplink_gateway", "netbox_cable.oldschool_uplink_switch"],
  ))
}

resource "terraform_data" "imports" {
  input = local.imports
  lifecycle {
    precondition {
      condition = (
        length(local.imports) == length(local.expected_imports) &&
        toset([for i in local.imports : i.to]) == local.expected_imports &&
        alltrue([for i in local.imports : can(regex(startswith(i.to, "netbox_primary_ip.") ? "^device/[1-9][0-9]*/4$" : "^[1-9][0-9]*$", i.id))]) &&
        length(distinct([for i in local.imports : "${split(".", i.to)[0]}:${i.id}"])) == length(local.imports)
      )
      error_message = "The saved NetBox migration IDs must cover every detached binding."
    }
  }
}
