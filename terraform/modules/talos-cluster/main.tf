module "topology" {
  source = "../cluster-topology"
  site   = var.site
}

locals {
  topology         = module.topology.data
  cluster_endpoint = "https://${local.topology.API_SERVER_HOSTNAME}:${local.topology.API_SERVER_PORT}"
  controlplanes    = { for name, n in var.nodes : name => n if n.role == "controlplane" }
  workers          = { for name, n in var.nodes : name => n if n.role == "worker" }
  bootstrap        = { for name, n in local.controlplanes : name => n if n.address == local.topology.API_SERVER_IP }
  joining          = { for name, n in local.controlplanes : name => n if n.address != local.topology.API_SERVER_IP }
}

ephemeral "onepassword_item" "secrets" {
  vault = var.op_vault
  uuid  = var.secrets_item_uuid
}

locals {
  bundle = yamldecode(ephemeral.onepassword_item.secrets.note_value)

  machine_secrets = {
    cluster = {
      id     = local.bundle.cluster.id
      secret = local.bundle.cluster.secret
    }
    secrets = {
      bootstrap_token             = local.bundle.secrets.bootstraptoken
      secretbox_encryption_secret = local.bundle.secrets.secretboxencryptionsecret
    }
    trustdinfo = {
      token = local.bundle.trustdinfo.token
    }
    certs = {
      etcd               = { cert = local.bundle.certs.etcd.crt, key = local.bundle.certs.etcd.key }
      k8s                = { cert = local.bundle.certs.k8s.crt, key = local.bundle.certs.k8s.key }
      k8s_aggregator     = { cert = local.bundle.certs.k8saggregator.crt, key = local.bundle.certs.k8saggregator.key }
      k8s_serviceaccount = { key = local.bundle.certs.k8sserviceaccount.key }
      os                 = { cert = local.bundle.certs.os.crt, key = local.bundle.certs.os.key }
    }
  }
}

ephemeral "talos_client_configuration" "this" {
  cluster_name    = local.topology.CLUSTER_NAME
  machine_secrets = local.machine_secrets
  endpoints       = [for n in local.controlplanes : n.address]
}

resource "talos_image_factory_schematic" "this" {
  schematic = yamlencode({
    customization = {
      systemExtensions = {
        officialExtensions = var.extensions
      }
      extraKernelArgs = var.extra_kernel_args
    }
  })
}

locals {
  installer_image      = "factory.talos.dev/metal-installer/${talos_image_factory_schematic.this.id}:${var.talos_version}"
  node_installer_image = { for name, n in var.nodes : name => coalesce(n.installer_image, local.installer_image) }
}
