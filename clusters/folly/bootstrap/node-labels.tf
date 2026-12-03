removed {
  from = kubernetes_labels.nodes

  lifecycle {
    destroy = false
  }
}
