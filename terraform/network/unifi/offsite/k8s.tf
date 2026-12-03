locals {
  clients = yamldecode(file("./clients.yaml"))

  node_addresses = jsondecode(local.topology.NODE_ADDRESSES)
}

resource "unifi_client" "k8s_nodes" {
  for_each = local.node_addresses

  mac        = local.clients.k8s[each.key].mac
  name       = each.key
  fixed_ip   = each.value
  network_id = unifi_network.k8s.id
  note       = "terraform managed - offsite Kubernetes node"

  allow_existing         = true
  skip_forget_on_destroy = true
}
