locals {
  config_patches = { for name, n in var.nodes : name => concat(
    [local.cluster_patch],
    var.cluster_patches,
    n.role == "controlplane" ? concat([local.controlplane_patch], var.controlplane_patches) : [],
    [local.node_patch[name]],
    n.patches,
  ) }
  install_patches = { for name, n in var.nodes : name => concat(
    [local.cluster_patch],
    var.cluster_patches,
    n.role == "controlplane" ? concat([local.controlplane_patch], var.controlplane_patches) : [],
    [local.node_patch_install[name]],
    n.patches,
  ) }
}

ephemeral "talos_machine_configuration" "node" {
  for_each = var.nodes

  cluster_name     = local.topology.CLUSTER_NAME
  cluster_endpoint = local.cluster_endpoint
  machine_type     = each.value.role
  machine_secrets = each.value.bootstrap_token == null ? local.machine_secrets : merge(local.machine_secrets, {
    secrets = merge(local.machine_secrets.secrets, { bootstrap_token = each.value.bootstrap_token })
  })
  talos_version      = var.talos_contract
  kubernetes_version = var.kubernetes_version
  config_patches     = local.config_patches[each.key]
}

resource "terraform_data" "install" {
  for_each = var.nodes

  input = each.value.install_generation

  lifecycle {
    precondition {
      condition = !var.static_addresses || (
        length(var.nameservers) > 0 &&
        cidrhost("${each.value.address}/${local.node_prefix_length}", 0) == cidrhost(local.topology.K8S_NODE_CIDR, 0) &&
        try(cidrhost("${each.value.address}/${split("/", local.topology.K8S_DHCP_CIDR)[1]}", 0) != cidrhost(local.topology.K8S_DHCP_CIDR, 0), true)
      )
      error_message = "With static_addresses, every node's address must be in K8S_NODE_CIDR and outside K8S_DHCP_CIDR, and nameservers must name a resolver."
    }
  }
}

resource "talos_machine" "controlplane" {
  for_each = local.bootstrap

  node                     = each.value.address
  client_configuration_wo  = ephemeral.talos_client_configuration.this.client_configuration
  machine_configuration_wo = ephemeral.talos_machine_configuration.node[each.key].machine_configuration
  image                    = local.node_installer_image[each.key]
  reboot_mode              = each.value.reboot_mode

  drain_on_upgrade = false

  ignore_kubernetes_upgrade_drift = true

  timeouts = {
    create = "40m"
    update = "90m"
  }

  lifecycle {
    replace_triggered_by = [terraform_data.install[each.key]]
  }
}

resource "talos_cluster" "this" {
  depends_on = [talos_machine.controlplane]

  node                    = local.topology.API_SERVER_IP
  client_configuration_wo = ephemeral.talos_client_configuration.this.client_configuration
  kubernetes_version      = var.kubernetes_version

  timeouts = {
    create = "30m"
    update = "60m"
  }

  lifecycle {
    precondition {
      condition     = length(local.bootstrap) == 1
      error_message = "One applied control plane's address must equal API_SERVER_IP in cluster-topology.json."
    }
  }
}

resource "talos_machine" "joining" {
  for_each   = local.joining
  depends_on = [talos_cluster.this]

  node                     = each.value.address
  client_configuration_wo  = ephemeral.talos_client_configuration.this.client_configuration
  machine_configuration_wo = ephemeral.talos_machine_configuration.node[each.key].machine_configuration
  image                    = local.node_installer_image[each.key]
  reboot_mode              = each.value.reboot_mode
  drain_on_upgrade         = false

  ignore_kubernetes_upgrade_drift = true

  timeouts = {
    create = "40m"
    update = "90m"
  }

  lifecycle {
    replace_triggered_by = [terraform_data.install[each.key]]
  }
}

resource "talos_machine" "worker" {
  for_each   = local.workers
  depends_on = [talos_cluster.this]

  node                     = each.value.address
  client_configuration_wo  = ephemeral.talos_client_configuration.this.client_configuration
  machine_configuration_wo = ephemeral.talos_machine_configuration.node[each.key].machine_configuration
  image                    = local.node_installer_image[each.key]
  reboot_mode              = each.value.reboot_mode
  drain_on_upgrade         = false

  ignore_kubernetes_upgrade_drift = true

  timeouts = {
    create = "40m"
    update = "90m"
  }

  lifecycle {
    replace_triggered_by = [terraform_data.install[each.key]]
  }
}
