resource "unifi_bgp" "folly" {
  enabled     = true
  description = "Homelab BGP (Cilium <-> folly udm-pro)"
  config = templatefile("${path.module}/bgp-folly.conf", {
    node_cidr = local.topology.K8S_NODE_CIDR
  })
}
