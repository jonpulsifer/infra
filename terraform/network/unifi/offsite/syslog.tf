locals {
  offsite_settings = yamldecode(file("${path.module}/../../../../clusters/offsite/config/cluster-settings.yaml"))
}

resource "unifi_setting" "syslog" {
  syslog = {
    enabled          = true
    ip               = local.offsite_settings.data.UNIFI_SYSLOG_VIP
    port             = 514
    log_all_contents = true
    debug            = true
    this_controller = {
      enabled = true
    }
  }

  lifecycle {
    precondition {
      condition     = cidrcontains(local.lb_range, local.offsite_settings.data.UNIFI_SYSLOG_VIP)
      error_message = "The UniFi syslog destination must be in the local cluster's load-balancer range."
    }
  }
}
