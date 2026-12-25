resource "random_password" "netbox_user" {
  for_each = toset(["terraform", "fleetd"])
  length   = 64
  special  = false
}

resource "netbox_user" "terraform" {
  first_name = ""
  last_name  = ""
  group_ids  = []
  username   = "terraform"
  password   = random_password.netbox_user["terraform"].result
  is_active  = true
}

resource "netbox_user" "fleetd" {
  first_name = ""
  last_name  = ""
  group_ids  = []
  username   = "fleetd"
  password   = random_password.netbox_user["fleetd"].result
  is_active  = true
}

resource "netbox_permission" "terraform_manage" {
  name        = "terraform-manage"
  description = "Create, change and delete the objects netbox/folly manages"
  actions     = ["view", "add", "change", "delete"]
  object_types = [
    "dcim.cable",
    "dcim.device",
    "dcim.devicerole",
    "dcim.devicetype",
    "dcim.frontport",
    "dcim.rearport",
    "dcim.interface",
    "dcim.interfacetemplate",
    "dcim.macaddress",
    "dcim.manufacturer",
    "dcim.platform",
    "dcim.rack",
    "dcim.site",
    "extras.customfield",
    "extras.customfieldchoiceset",
    "extras.eventrule",
    "extras.webhook",
    "ipam.ipaddress",
    "ipam.prefix",
    "ipam.vlan",
    "users.objectpermission",
    "users.user",
  ]
  user_ids = [netbox_user.terraform.id]
}

resource "netbox_permission" "terraform_read" {
  name        = "terraform-read"
  description = "Read the objects netbox/folly looks up and attaches to"
  actions     = ["view"]
  object_types = [
    "dcim.devicerole",
    "dcim.interface",
    "dcim.manufacturer",
    "dcim.platform",
    "dcim.site",
    "extras.tag",
  ]
  user_ids = [netbox_user.terraform.id]
}

resource "netbox_permission" "fleetd_read" {
  name        = "fleetd-read"
  description = "Read what fleetd looks up"
  actions     = ["view"]
  object_types = [
    "core.objectchange",
    "dcim.device",
    "dcim.interface",
    "dcim.macaddress",
    "extras.journalentry",
  ]
  user_ids = [netbox_user.fleetd.id]
}

resource "netbox_permission" "fleetd_change" {
  name        = "fleetd-change"
  description = "Change the device and interface fields fleetd writes"
  actions     = ["change"]
  object_types = [
    "dcim.device",
    "dcim.interface",
  ]
  user_ids = [netbox_user.fleetd.id]
}

resource "netbox_permission" "fleetd_add" {
  name        = "fleetd-add"
  description = "Add the interface, MAC address and journal entries fleetd records"
  actions     = ["add"]
  object_types = [
    "dcim.interface",
    "dcim.macaddress",
    "extras.journalentry",
  ]
  user_ids = [netbox_user.fleetd.id]
}
