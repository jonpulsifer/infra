output "acl_json" {
  description = "Rendered Tailscale policy JSON for tailscale_acl."
  value       = jsonencode(local.policy)
}
