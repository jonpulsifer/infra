module "tunnel_kthx_engine" {
  source     = "./modules/tunnel"
  account_id = local.fml_account_id
  zone_id    = cloudflare_zone.lolwtf_dev.id
  name       = "kthx-engine"
  config = {
    ingress = [
      {
        hostname       = "hooks.${cloudflare_zone.kthx_dev.name}"
        path           = "^/github$"
        service        = "http://kthx-engine.kthx-engine.svc.cluster.local:3000"
        publish_record = false
      },
      {
        hostname       = "hooks.${cloudflare_zone.kthx_dev.name}"
        service        = "http_status:404"
        publish_record = false
      },
      {
        hostname       = "builds.${cloudflare_zone.kthx_dev.name}"
        path           = "^/v1/(claim|requests/[^/]+/(heartbeat|result))$"
        service        = "http://kthx-engine.kthx-engine.svc.cluster.local:3000"
        publish_record = false
      },
      {
        hostname       = "builds.${cloudflare_zone.kthx_dev.name}"
        service        = "http_status:404"
        publish_record = false
      },
      {
        hostname = "*.${cloudflare_zone.lolwtf_dev.name}"
        service  = "http://cilium-gateway-kthx-apps.kthx-apps.svc.cluster.local"
      },
      {
        hostname = "*.${cloudflare_zone.lolwtf_ca.name}"
        service  = "http://cilium-gateway-kthx-apps.kthx-apps.svc.cluster.local"
      },
      {
        hostname = "*.${cloudflare_zone.wishin_app.name}"
        service  = "http://cilium-gateway-kthx-apps.kthx-apps.svc.cluster.local"
      },
      {
        hostname       = cloudflare_zone.kthx_dev.name
        service        = "http://cilium-gateway-kthx-apps.kthx-apps.svc.cluster.local"
        publish_record = false
      },
      {
        hostname       = "crew.${cloudflare_zone.kthx_dev.name}"
        service        = "http_status:404"
        publish_record = false
      },
      {
        hostname       = "mcp.${cloudflare_zone.kthx_dev.name}"
        path           = "^/mcp$"
        service        = "http://kthx-engine.kthx-engine.svc.cluster.local:3000"
        publish_record = false
      },
      {
        hostname       = "mcp.${cloudflare_zone.kthx_dev.name}"
        service        = "http_status:404"
        publish_record = false
      },
      {
        hostname = "*.${cloudflare_zone.kthx_dev.name}"
        service  = "http://cilium-gateway-kthx-apps.kthx-apps.svc.cluster.local"
      },
      {
        hostname       = cloudflare_zone.clankerbanker_ca.name
        service        = "http://cilium-gateway-kthx-apps.kthx-apps.svc.cluster.local"
        publish_record = false
      },
      {
        hostname = "*.${cloudflare_zone.clankerbanker_ca.name}"
        service  = "http://cilium-gateway-kthx-apps.kthx-apps.svc.cluster.local"
      },
      {
        service = "http_status:404"
      }
    ]
  }
}

moved {
  from = module.tunnel_spindrift
  to   = module.tunnel_kthx_engine
}

resource "cloudflare_dns_record" "kthx_engine_apps_wildcard" {
  zone_id = cloudflare_zone.lolwtf_dev.id
  comment = "terraform managed"
  name    = "*.${cloudflare_zone.lolwtf_dev.name}"
  content = module.tunnel_kthx_engine.cloudflare_tunnel_url
  type    = "CNAME"
  proxied = true
  ttl     = 1
}

moved {
  from = cloudflare_dns_record.spindrift_apps_wildcard
  to   = cloudflare_dns_record.kthx_engine_apps_wildcard
}

resource "cloudflare_dns_record" "kthx_sites_wildcard" {
  zone_id = cloudflare_zone.kthx_dev.id
  comment = "terraform managed"
  name    = "*.${cloudflare_zone.kthx_dev.name}"
  content = module.tunnel_kthx_engine.cloudflare_tunnel_url
  type    = "CNAME"
  proxied = true
  ttl     = 1
}

resource "cloudflare_dns_record" "kthx_apex" {
  zone_id = cloudflare_zone.kthx_dev.id
  comment = "terraform managed"
  name    = cloudflare_zone.kthx_dev.name
  content = module.tunnel_kthx_engine.cloudflare_tunnel_url
  type    = "CNAME"
  proxied = true
  ttl     = 1
}

resource "cloudflare_dns_record" "kthx_mcp" {
  zone_id = cloudflare_zone.kthx_dev.id
  comment = "terraform managed"
  name    = "mcp.${cloudflare_zone.kthx_dev.name}"
  content = module.tunnel_kthx_engine.cloudflare_tunnel_url
  type    = "CNAME"
  proxied = true
  ttl     = 1
}

resource "onepassword_item" "kthx_engine_cloudflared" {
  vault    = local.vault_id
  title    = "kthx engine cloudflared"
  category = "password"

  password_wo = module.tunnel_kthx_engine.cloudflare_tunnel_token
  password_wo_version = parseint(
    substr(sha256(module.tunnel_kthx_engine.cloudflare_tunnel_token), 0, 7),
    16,
  )

  tags = [
    "cloudflare",
    "kubernetes",
    "kthx-engine",
  ]
}

moved {
  from = onepassword_item.spindrift_cloudflared
  to   = onepassword_item.kthx_engine_cloudflared
}


resource "cloudflare_dns_record" "kthx_engine_callbacks" {
  for_each = toset(["hooks", "builds"])
  zone_id  = cloudflare_zone.kthx_dev.id
  comment  = "terraform managed"
  name     = "${each.key}.${cloudflare_zone.kthx_dev.name}"
  content  = module.tunnel_kthx_engine.cloudflare_tunnel_url
  type     = "CNAME"
  proxied  = true
  ttl      = 1
}
