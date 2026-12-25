import {
  for_each = try(terraform_data.netbox_v6.input.node, {})
  to       = netbox_cable.node[each.key]
  id       = each.value
}

import {
  for_each = try(terraform_data.netbox_v6.input.oldschool_node, {})
  to       = netbox_cable.oldschool_node[each.key]
  id       = each.value
}

import {
  for_each = try(terraform_data.netbox_v6.input.oldschool_patch_switch, {})
  to       = netbox_cable.oldschool_patch_switch[each.key]
  id       = each.value
}

import {
  for_each = try(terraform_data.netbox_v6.input.fields, {})
  to       = netbox_custom_field.device[each.key]
  id       = each.value
}

import {
  for_each = try(terraform_data.netbox_v6.input.choices, {})
  to       = netbox_custom_field_choice_set.fleet[each.key]
  id       = each.value
}

import {
  for_each = try(terraform_data.netbox_v6.input.primary, {})
  to       = netbox_primary_ip.lab[each.key]
  id       = each.value
}

import {
  for_each = try(toset([terraform_data.netbox_v6.input.oldschool_uplink_gateway]), toset([]))
  to       = netbox_cable.oldschool_uplink_gateway
  id       = each.value
}

import {
  for_each = try(toset([terraform_data.netbox_v6.input.oldschool_uplink_switch]), toset([]))
  to       = netbox_cable.oldschool_uplink_switch
  id       = each.value
}

import {
  for_each = try(toset([terraform_data.netbox_v6.input.permissions.terraform_manage]), toset([]))
  to       = netbox_permission.terraform_manage
  id       = each.value
}

import {
  for_each = try(toset([terraform_data.netbox_v6.input.permissions.terraform_read]), toset([]))
  to       = netbox_permission.terraform_read
  id       = each.value
}

import {
  for_each = try(toset([terraform_data.netbox_v6.input.permissions.fleetd_read]), toset([]))
  to       = netbox_permission.fleetd_read
  id       = each.value
}

import {
  for_each = try(toset([terraform_data.netbox_v6.input.permissions.fleetd_change]), toset([]))
  to       = netbox_permission.fleetd_change
  id       = each.value
}

import {
  for_each = try(toset([terraform_data.netbox_v6.input.permissions.fleetd_add]), toset([]))
  to       = netbox_permission.fleetd_add
  id       = each.value
}
