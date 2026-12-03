variable "nodes_file" {
  description = "The nodes file, relative to this root. Only a test names another."
  type        = string
  default     = "../../../clusters/folly/inventory/nodes.yaml"
}

locals {
  inventory = yamldecode(file("${path.module}/${var.nodes_file}"))
  models    = local.inventory.models

  nodes = { for name, n in local.inventory.nodes : name => merge(
    { for k, v in lookup(local.models, n.model, {}) : k => v if contains(["disk", "tpm", "amt", "secure_boot"], k) },
    n,
  ) }

  approved_ek_keys = ["approved_ek_rsa2048", "approved_ek_eccp256"]
  approved_eks     = flatten([for n in values(local.nodes) : [for k in local.approved_ek_keys : n[k] if lookup(n, k, null) != null]])

  disk_serials = [for n in values(local.nodes) : n.disk_serial if lookup(n, "disk_serial", null) != null]

  node_prefix_length = split("/", local.topology.K8S_NODE_CIDR)[1]
  class_table        = jsondecode(file("${path.module}/../../../clusters/folly/fleet/classes.json"))
  classes            = sort(keys(local.class_table))
  bmc_types          = ["amt", "none"]
}
