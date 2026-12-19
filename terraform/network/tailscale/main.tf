data "tailscale_device" "rex" {
  for_each = toset(["rex", "tallboy-rex", "aperture"])
  name     = "${each.key}.${local.tailnet}"

  lifecycle {
    postcondition {
      condition     = self.authorized && !self.is_external && self.user == one(tailscale_contacts.this.account).email
      error_message = "${each.key} must be an approved device of the tailnet owner."
    }
  }
}

module "policy" {
  source = "./policy"
  hosts = { for name, device in data.tailscale_device.rex :
    name => one([for address in device.addresses : address if can(cidrnetmask("${address}/32"))])
  }
}

resource "tailscale_acl" "this" {
  acl = module.policy.acl_json
}

resource "tailscale_dns_configuration" "this" {
  magic_dns = true

  nameservers {
    address = "1.1.1.1"
  }
}

resource "tailscale_tailnet_settings" "this" {
  acls_externally_managed_on                  = false
  devices_approval_on                         = true
  devices_auto_updates_on                     = true
  devices_key_duration_days                   = 180
  https_enabled                               = true
  network_flow_logging_on                     = false
  posture_identity_collection_on              = true
  regional_routing_on                         = false
  users_approval_on                           = true
  users_role_allowed_to_join_external_tailnet = "admin"
}

resource "tailscale_contacts" "this" {
  account {
    email = "jonathan@pulsifer.ca"
  }

  support {
    email = "jonathan@pulsifer.ca"
  }

  security {
    email = "jonathan@pulsifer.ca"
  }
}
