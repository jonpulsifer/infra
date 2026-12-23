locals {
  kthx_dev_zone_settings = {
    always_online            = "off"
    always_use_https         = "on"
    browser_cache_ttl        = 0
    brotli                   = "on"
    http3                    = "on"
    min_tls_version          = "1.3"
    opportunistic_encryption = "on"
    ssl                      = "full"
    tls_1_3                  = "on"
    websockets               = "on"
  }
}

data "cloudflare_zones" "kthx_dev" {
  name = "kthx.dev"
}

import {
  to = cloudflare_zone.kthx_dev
  id = data.cloudflare_zones.kthx_dev.result[0].id
}

resource "cloudflare_zone" "kthx_dev" {
  account = {
    id = local.fml_account_id
  }
  name = "kthx.dev"

  lifecycle {
    prevent_destroy = true
  }
}

resource "cloudflare_zone_dnssec" "kthx_dev_dnssec" {
  zone_id = cloudflare_zone.kthx_dev.id
  status  = "active"
}

resource "cloudflare_zone_setting" "kthx_dev" {
  for_each   = local.kthx_dev_zone_settings
  zone_id    = cloudflare_zone.kthx_dev.id
  setting_id = each.key
  value      = each.value
}

resource "cloudflare_dns_record" "www_kthx_dev" {
  zone_id = cloudflare_zone.kthx_dev.id
  comment = "terraform managed"
  name    = "www.kthx.dev"
  type    = "CNAME"
  content = "kthx.dev"
  proxied = true
  ttl     = 1
}

resource "cloudflare_ruleset" "kthx_dev_cache" {
  zone_id     = cloudflare_zone.kthx_dev.id
  name        = "cache"
  description = "sites cache on the origin's terms; the data plane never does"
  kind        = "zone"
  phase       = "http_request_cache_settings"

  rules = [
    {
      description = "sites cache on the origin's terms"
      expression  = "(ends_with(http.host, \"kthx.dev\"))"
      action      = "set_cache_settings"
      enabled     = true
      action_parameters = {
        cache                = true
        respect_strong_etags = true
        edge_ttl = {
          mode = "respect_origin"
        }
        browser_ttl = {
          mode = "respect_origin"
        }
        serve_stale = {
          disable_stale_while_updating = false
        }
      }
    },
    {
      description = "the data plane and the API are never cached; the SDK is not data"
      expression  = "((http.request.uri.path eq \"/api\" or starts_with(http.request.uri.path, \"/api/\")) and http.request.uri.path ne \"/api/sdk.js\") or starts_with(http.request.uri.path, \"/files/\") or (starts_with(http.request.uri.path, \"/_/\") and http.request.uri.path ne \"/_/sdk.js\") or (http.host eq \"kthx.dev\" and starts_with(http.request.uri.path, \"/kthx/\"))"
      action      = "set_cache_settings"
      enabled     = true
      action_parameters = {
        cache = false
      }
    },
  ]
}

resource "cloudflare_ruleset" "kthx_dev_redirects" {
  zone_id     = cloudflare_zone.kthx_dev.id
  name        = "redirects"
  description = "www to the apex"
  kind        = "zone"
  phase       = "http_request_dynamic_redirect"

  rules = [
    {
      description = "www.kthx.dev to kthx.dev"
      expression  = "(http.host eq \"www.kthx.dev\")"
      action      = "redirect"
      enabled     = true
      action_parameters = {
        from_value = {
          status_code           = 301
          preserve_query_string = true
          target_url = {
            expression = "concat(\"https://kthx.dev\", http.request.uri.path)"
          }
        }
      }
    },
  ]
}

output "kthx_dev_name_servers" {
  description = "What the registrar's NS records for kthx.dev must be set to."
  value       = cloudflare_zone.kthx_dev.name_servers
}

output "kthx_dev_ds_record" {
  description = "The DS record to publish at the registrar once NS point here."
  value = {
    key_tag     = cloudflare_zone_dnssec.kthx_dev_dnssec.key_tag
    algorithm   = cloudflare_zone_dnssec.kthx_dev_dnssec.algorithm
    digest_type = cloudflare_zone_dnssec.kthx_dev_dnssec.digest_type
    digest      = cloudflare_zone_dnssec.kthx_dev_dnssec.digest
    ds          = cloudflare_zone_dnssec.kthx_dev_dnssec.ds
  }
}

resource "cloudflare_dns_record" "crew_kthx_dev" {
  zone_id = cloudflare_zone.kthx_dev.id
  comment = "terraform managed"
  name    = "crew.kthx.dev"
  type    = "A"
  content = local.topology.offsite.CREW_TAILNET_IPV4
  proxied = false
  ttl     = 60
}

resource "cloudflare_dns_record" "internal_sites_kthx_dev" {
  zone_id = cloudflare_zone.kthx_dev.id
  comment = "terraform managed"
  name    = "*.internal.kthx.dev"
  type    = "A"
  content = local.topology.offsite.KTHX_APPS_IPV4
  proxied = false
  ttl     = 60
}
