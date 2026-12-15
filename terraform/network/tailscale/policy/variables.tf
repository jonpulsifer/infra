variable "hosts" {
  description = "Tailscale host map keyed by device name."
  type        = map(string)
}
