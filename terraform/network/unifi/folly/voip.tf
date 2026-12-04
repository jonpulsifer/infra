locals {
  folly_settings = yamldecode(file("../../../../clusters/folly/config/cluster-settings.yaml"))
}

resource "unifi_client" "cathy" {
  mac      = local.clients.voip.cathy.mac
  name     = local.clients.voip.cathy.name
  fixed_ip = cidrhost(local.fml_cidr, local.clients.voip.cathy.ip)
  note     = "terraform managed - ${local.clients.voip.cathy.model} SIP handset (${local.clients.voip.cathy.hostname})"

  allow_existing         = true
  skip_forget_on_destroy = true

  lifecycle {
    precondition {
      condition     = cidrhost(local.fml_cidr, local.clients.voip.cathy.ip) == local.folly_settings.data.CATHY_IP
      error_message = "clusters/folly/config/cluster-settings.yaml's CATHY_IP disagrees with the clients.yaml octet for cathy."
    }
  }
}
