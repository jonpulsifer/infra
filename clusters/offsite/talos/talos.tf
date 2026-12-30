terraform {
  required_version = ">= 1.11"
  backend "gcs" {
    bucket = "homelab-ng"
    prefix = "clusters/offsite/talos"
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
  }
}

provider "talos" {}

provider "onepassword" {}

variable "secrets_item_uuid" {
  type        = string
  description = "UUID of the 1Password Secure Note talos-offsite-secrets, whose note is offsite's Talos secrets bundle. Issue a talosconfig names the item."
  default     = "kbtd3p7uw2rjbiiuflxdxr6njm"

  validation {
    condition     = can(regex("^[a-z0-9]{26}$", var.secrets_item_uuid))
    error_message = "Create the talos-offsite-secrets Secure Note, then set secrets_item_uuid to its 26-character UUID."
  }
}

locals {
  op_vault_homelab = "ib23znjeikv74p37f6mbfk7uya"

  node_addresses = jsondecode(module.topology.data.NODE_ADDRESSES)

  nodes = {
    retrofit = {
      role       = "controlplane"
      install    = "disk.dev_path == \"/dev/sda\""
      ephemeral  = "100GiB"
      generation = "v1.15.0-1"
    }
    oldschool = {
      role       = "worker"
      install    = "disk.dev_path == \"/dev/sda\""
      ephemeral  = "100GiB"
      generation = "v1.15.0-1"
    }
    hotrod = {
      role       = "worker"
      install    = "disk.dev_path == \"/dev/nvme0n1\""
      ephemeral  = "64GiB"
      generation = "v1.15.0-1"
      labels     = { "lolwtf.ca/sandbox" = "true" }
      taints     = { "lolwtf.ca/sandbox" = "true:NoSchedule" }
    }
  }
}

import {
  for_each = local.nodes
  to       = module.talos.terraform_data.install[each.key]
  id       = each.key
}

module "talos" {
  source = "../../../terraform/modules/talos-cluster"

  site = "offsite"

  # renovate: datasource=github-releases depName=siderolabs/talos
  talos_version  = "v1.15.0"
  talos_contract = "v1.14"
  # renovate: datasource=docker depName=ghcr.io/siderolabs/kubelet
  kubernetes_version = "v1.36.3"

  extensions = [
    "siderolabs/gvisor",
    "siderolabs/i915",
    "siderolabs/intel-ucode",
    "siderolabs/kata-containers",
    "siderolabs/realtek-firmware",
  ]

  op_vault          = local.op_vault_homelab
  secrets_item_uuid = var.secrets_item_uuid

  nodes = { for name, n in local.nodes : name => {
    role    = n.role
    address = local.node_addresses[name]
    install = n.install
    patches = [local.ephemeral_patch[name]]
    labels  = try(n.labels, {})
    taints  = try(n.taints, {})

    install_generation = try(n.generation, null)
  } }

  cluster_patches      = local.cluster_patches
  controlplane_patches = local.controlplane_patches
}

output "schematic_id" {
  description = "Image Factory schematic of offsite's nodes. The kexec and PXE assets must use the same ID."
  value       = module.talos.schematic_id
}

output "installer_image" {
  description = "Installer image every offsite node runs."
  value       = module.talos.installer_image
}

output "nodes" {
  description = "Node name to address, as applied."
  value       = module.talos.nodes
}
