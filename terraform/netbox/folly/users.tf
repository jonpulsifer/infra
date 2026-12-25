resource "random_password" "netbox_user" {
  for_each = toset(["terraform", "fleetd"])
  length   = 64
  special  = false
}

resource "netbox_user" "terraform" {
  username = "terraform"
  password = random_password.netbox_user["terraform"].result
  active   = true
}

resource "netbox_user" "fleetd" {
  username = "fleetd"
  password = random_password.netbox_user["fleetd"].result
  active   = true
}

locals {
  terraform_manage = {
    name        = "terraform-manage"
    description = "Create, change and delete the objects netbox/folly manages"
    actions     = toset(["view", "add", "change", "delete"])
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
    users = [tonumber(netbox_user.terraform.id)]

  }
}

locals {
  terraform_read = {
    name        = "terraform-read"
    description = "Read the objects netbox/folly looks up and attaches to"
    actions     = toset(["view"])
    object_types = [
      "dcim.devicerole",
      "dcim.interface",
      "dcim.manufacturer",
      "dcim.platform",
      "dcim.site",
      "extras.tag",
    ]
    users = [tonumber(netbox_user.terraform.id)]

  }
}

locals {
  fleetd_read = {
    name        = "fleetd-read"
    description = "Read what fleetd looks up"
    actions     = toset(["view"])
    object_types = [
      "core.objectchange",
      "dcim.device",
      "dcim.interface",
      "dcim.macaddress",
      "extras.journalentry",
    ]
    users = [tonumber(netbox_user.fleetd.id)]

  }
}

locals {
  fleetd_change = {
    name        = "fleetd-change"
    description = "Change the device and interface fields fleetd writes"
    actions     = toset(["change"])
    object_types = [
      "dcim.device",
      "dcim.interface",
    ]
    users = [tonumber(netbox_user.fleetd.id)]

  }
}

locals {
  fleetd_add = {
    name        = "fleetd-add"
    description = "Add the interface, MAC address and journal entries fleetd records"
    actions     = toset(["add"])
    object_types = [
      "dcim.interface",
      "dcim.macaddress",
      "extras.journalentry",
    ]
    users = [tonumber(netbox_user.fleetd.id)]

  }
}
