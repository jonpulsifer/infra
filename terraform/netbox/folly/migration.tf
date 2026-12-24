# Preserve only the IDs required for declarative re-import after the v5 bindings are retired.
resource "terraform_data" "netbox_v6" {
  input = {
    node                     = { for k, v in netbox_cable.node : k => v.id }
    oldschool_node           = { for k, v in netbox_cable.oldschool_node : k => v.id }
    oldschool_patch_switch   = { for k, v in netbox_cable.oldschool_patch_switch : k => v.id }
    oldschool_uplink_gateway = netbox_cable.oldschool_uplink_gateway.id
    oldschool_uplink_switch  = netbox_cable.oldschool_uplink_switch.id
    fields                   = { for k, v in netbox_custom_field.device : k => v.id }
    choices                  = { for k, v in netbox_custom_field_choice_set.fleet : k => v.id }
    primary                  = { for k, v in netbox_device_primary_ip.lab : k => "device/${v.device_id}/4" }
    permissions = {
      terraform_manage = netbox_permission.terraform_manage.id
      terraform_read   = netbox_permission.terraform_read.id
      fleetd_read      = netbox_permission.fleetd_read.id
      fleetd_change    = netbox_permission.fleetd_change.id
      fleetd_add       = netbox_permission.fleetd_add.id
    }
  }
  lifecycle {
    prevent_destroy = true
  }
}
