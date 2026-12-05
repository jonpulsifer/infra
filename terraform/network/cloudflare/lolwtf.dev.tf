locals {
  lolwtf_dev_zone_settings = {
    always_use_https         = "on"
    http3                    = "on"
    min_tls_version          = "1.3"
    opportunistic_encryption = "on"
    ssl                      = "full"
    tls_1_3                  = "on"
    websockets               = "on"
  }
}

data "cloudflare_zones" "lolwtf_dev" {
  name = "lolwtf.dev"
}

import {
  to = cloudflare_zone.lolwtf_dev
  id = data.cloudflare_zones.lolwtf_dev.result[0].id
}

resource "cloudflare_zone" "lolwtf_dev" {
  account = {
    id = local.fml_account_id
  }
  name = "lolwtf.dev"

  lifecycle {
    prevent_destroy = true
  }
}

resource "cloudflare_zone_setting" "lolwtf_dev" {
  for_each   = local.lolwtf_dev_zone_settings
  zone_id    = cloudflare_zone.lolwtf_dev.id
  setting_id = each.key
  value      = each.value
}
