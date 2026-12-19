resource "tailscale_oauth_client" "forge_enrollment" {
  description = "forge enrollment"
  scopes      = ["auth_keys"]
  tags        = ["tag:lab-host", "tag:rex"]

  depends_on = [tailscale_acl.this]
}

resource "onepassword_item" "forge_tailscale_oauth" {
  vault    = local.vault_id
  title    = "tailscale OAuth (forge)"
  category = "login"
  username = tailscale_oauth_client.forge_enrollment.id

  password_wo         = tailscale_oauth_client.forge_enrollment.key
  password_wo_version = 1

  lifecycle {
    replace_triggered_by = [tailscale_oauth_client.forge_enrollment]
  }

  tags = [
    "forge",
    "nixos",
    "tailscale",
  ]
}

resource "tailscale_oauth_client" "tsidp_enrollment" {
  description = "tsidp enrollment"
  scopes      = ["auth_keys"]
  tags        = ["tag:tsidp"]

  depends_on = [tailscale_acl.this]
}

resource "onepassword_item" "tsidp_tailscale_oauth" {
  vault    = local.vault_id
  title    = "tailscale OAuth (tsidp)"
  url      = "https://localhost:8080"
  category = "login"
  username = tailscale_oauth_client.tsidp_enrollment.id

  password_wo         = tailscale_oauth_client.tsidp_enrollment.key
  password_wo_version = 1

  lifecycle {
    replace_triggered_by = [tailscale_oauth_client.tsidp_enrollment]
  }

  tags = [
    "spore",
    "nixos",
    "tailscale",
  ]
}
