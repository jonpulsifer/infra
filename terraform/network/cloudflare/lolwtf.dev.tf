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
