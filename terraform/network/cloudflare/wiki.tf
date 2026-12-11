resource "cloudflare_pages_project" "wiki" {
  account_id        = local.fml_account_id
  name              = "infra-wiki"
  production_branch = "main"
}

resource "cloudflare_dns_record" "wiki_lolwtf_ca" {
  zone_id = cloudflare_zone.lolwtf_ca.id
  name    = "wiki.lolwtf.ca"
  type    = "CNAME"
  content = cloudflare_dns_record.docs_kthx_dev.name
  proxied = true
  ttl     = 1
}

resource "cloudflare_ruleset" "lolwtf_ca_redirects" {
  zone_id     = cloudflare_zone.lolwtf_ca.id
  name        = "redirects"
  description = "wiki.lolwtf.ca to docs.kthx.dev"
  kind        = "zone"
  phase       = "http_request_dynamic_redirect"

  rules = [
    {
      description = "wiki.lolwtf.ca to docs.kthx.dev"
      expression  = "(http.host eq \"wiki.lolwtf.ca\")"
      action      = "redirect"
      enabled     = true
      action_parameters = {
        from_value = {
          status_code           = 301
          preserve_query_string = true
          target_url = {
            expression = "concat(\"https://docs.kthx.dev\", http.request.uri.path)"
          }
        }
      }
    },
  ]
}

resource "cloudflare_pages_domain" "wiki_docs" {
  account_id   = local.fml_account_id
  project_name = cloudflare_pages_project.wiki.name
  name         = "docs.${cloudflare_zone.kthx_dev.name}"
}

resource "cloudflare_dns_record" "docs_kthx_dev" {
  zone_id = cloudflare_zone.kthx_dev.id
  comment = "terraform managed"
  name    = "docs.kthx.dev"
  type    = "CNAME"
  content = cloudflare_pages_project.wiki.subdomain
  proxied = true
  ttl     = 1
}
