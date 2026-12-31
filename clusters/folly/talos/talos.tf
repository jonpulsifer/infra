terraform {
  required_version = ">= 1.11"
  backend "gcs" {
    bucket = "homelab-ng"
    prefix = "clusters/folly/talos"
  }
  required_providers {
    talos = {
      source  = "siderolabs/talos"
      version = "0.13.0-beta.1"
    }
    onepassword = {
      source  = "1Password/onepassword"
      version = "~> 3.0"
    }
    netbox = {
      source  = "e-breuninger/netbox"
      version = "~> 6.0"
    }
  }
}

provider "talos" {}

provider "onepassword" {}

variable "secrets_item_uuid" {
  type        = string
  description = "UUID of the 1Password Secure Note talos-folly-secrets, whose note is folly's Talos secrets bundle. Issue a talosconfig names the item."
  default     = "a3jq5rtwm4b22eeht7jg6idtli"

  validation {
    condition     = can(regex("^[a-z0-9]{26}$", var.secrets_item_uuid))
    error_message = "Create the talos-folly-secrets Secure Note, then set secrets_item_uuid to its 26-character UUID."
  }
}

locals {
  op_vault_homelab = "ib23znjeikv74p37f6mbfk7uya"

  # renovate: datasource=github-releases depName=siderolabs/talos
  talos_version = "v1.15.0"

  secureboot_installer = "ghcr.io/jonpulsifer/talos-installer-folly:${local.talos_version}"

  fleet_classes = jsondecode(file("${path.module}/../fleet/classes.json"))

  workloads = {
    general = {
      labels = {}
      taints = {}
    }
  }
  class_workload = { for class, c in local.classes : class => local.workloads[local.fleet_classes[class].workload] }
  classes = {
    controlplane = {
      role      = "controlplane"
      ephemeral = "100GiB"
    }
    worker-g5 = {
      role      = "worker"
      ephemeral = "80GiB"
    }
    worker-g2 = {
      role      = "worker"
      ephemeral = "128GiB"
    }
  }
  install_generation = "secureboot-3"

  class_patches = { for class, c in local.classes : class => concat(
    [local.ephemeral_patch[class]],
    class == "worker-g2" ? [local.sensor_nic_patch] : [],
  ) }

  nodes = { for name, m in local.machines : name => {
    class = m.class
    role  = local.classes[m.class].role
  } if contains(["active", "failed"], m.status) && lookup(local.fleet_classes, m.class, { os = "" }).os == "talos" }

  tpm_nodes = sort([for name, m in local.machines : name if m.tpm == "2.0" && contains(keys(local.nodes), name)])

  fleet_workers = [for name, n in local.nodes : name if n.role == "worker" && try(merge(
    local.inventory.models[local.inventory.nodes[name].model], local.inventory.nodes[name],
  ).tpm, null) == "2.0"]
  no_join_token = "nojoin.0000000000000000"

  plain_nodes     = ["optiplex"]
  encrypted_nodes = [for name in local.tpm_nodes : name if !contains(local.plain_nodes, name)]

  class_inputs = { for class, c in local.classes : class => {
    machine_type       = c.role
    cluster_name       = module.talos.render_inputs.cluster_name
    cluster_endpoint   = module.talos.render_inputs.cluster_endpoint
    talos_contract     = module.talos.render_inputs.talos_contract
    kubernetes_version = module.talos.render_inputs.kubernetes_version
    installer_image    = local.secureboot_installer
    dns_zone           = module.talos.render_inputs.dns_zone
    config_patches = concat(
      module.talos.render_inputs.cluster_patches,
      c.role == "controlplane" ? module.talos.render_inputs.controlplane_patches : [],
    )
    tpm_patches   = module.talos.render_inputs.tpm_patches
    class_patches = local.class_patches[class]
    labels        = local.class_workload[class].labels
    taints        = local.class_workload[class].taints
    tpm_labels    = module.talos.render_inputs.tpm_labels
    node_network  = module.talos.render_inputs.node_network
  } }
}

check "classes" {
  assert {
    condition = (
      sort([for class, c in local.fleet_classes : class if c.os == "talos"]) == sort(keys(local.classes))
    )
    error_message = "The talos classes in clusters/folly/fleet/classes.json and local.classes in talos.tf must name the same classes."
  }
}

module "talos" {
  source = "../../../terraform/modules/talos-cluster"

  site = "folly"

  talos_version  = local.talos_version
  talos_contract = "v1.14"
  # renovate: datasource=docker depName=ghcr.io/siderolabs/kubelet
  kubernetes_version = "v1.36.3"

  extensions = [
    "siderolabs/gvisor",
    "siderolabs/i915",
    "siderolabs/intel-ucode",
    "siderolabs/kata-containers",
    "siderolabs/realtek-firmware",
    "siderolabs/usb-modem-drivers",
  ]

  op_vault          = local.op_vault_homelab
  secrets_item_uuid = var.secrets_item_uuid

  nodes = { for name, n in local.nodes : name => {
    role               = n.role
    address            = local.machines[name].address
    install            = "disk.dev_path == \"${local.machines[name].disk}\""
    patches            = local.class_patches[n.class]
    labels             = local.class_workload[n.class].labels
    taints             = local.class_workload[n.class].taints
    installer_image    = local.secureboot_installer
    install_generation = local.install_generation
    bootstrap_token    = contains(local.fleet_workers, name) ? local.no_join_token : null
  } }
  tpm_nodes       = local.tpm_nodes
  encrypted_nodes = local.encrypted_nodes

  static_addresses = true
  nameservers = [
    module.anchor_topology.data.NS1_IP,
    module.anchor_topology.data.NS2_IP,
  ]

  cluster_patches      = local.cluster_patches
  controlplane_patches = local.controlplane_patches
}

output "schematic_id" {
  description = "Image Factory schematic of folly's nodes without a signed installer. The kexec and PXE assets must use the same ID."
  value       = module.talos.schematic_id
}

output "installer_image" {
  description = "Installer image each folly node runs."
  value       = module.talos.node_installer_images
}

output "class_inputs" {
  description = "Per class, the inputs of talosctl gen config other than the node's own documents and the secrets. fleet-controller renders a node's config from its class's entry and NetBox's facts about the node."
  value       = local.class_inputs
}

output "nodes" {
  description = "Node name to address, as applied."
  value       = module.talos.nodes
}
