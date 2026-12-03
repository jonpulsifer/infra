locals {
  inventory = yamldecode(file("${path.module}/../inventory/nodes.yaml"))
  tpm_off   = ["optiplex"]
  declared = { for name, n in local.inventory.nodes : name => merge(
    { for k, v in local.inventory.models[n.model] : k => v if contains(["disk", "tpm", "amt", "secure_boot"], k) },
    n,
    contains(local.tpm_off, name) ? { tpm = "off" } : {},
  ) }
  node_status = { for d in data.netbox_devices.nodes.devices : d.name => d.status }
  machines = { for name, m in local.declared : name => merge(m, {
    status = local.node_status[name]
  }) }
}

ephemeral "onepassword_item" "netbox" {
  vault = local.op_vault_homelab
  title = "netbox-folly-terraform"
}

provider "netbox" {
  server_url = "http://${module.anchor_topology.data.CAPSULE_IP}:8080"
  api_token  = ephemeral.onepassword_item.netbox.credential
}

data "netbox_site" "folly" {
  slug = "folly"
}

data "netbox_device_role" "node" {
  name = "kubernetes-node"
}

data "netbox_devices" "nodes" {
  filter {
    name  = "site_id"
    value = data.netbox_site.folly.id
  }
  filter {
    name  = "role_id"
    value = data.netbox_device_role.node.id
  }

  lifecycle {
    postcondition {
      condition     = length(self.devices) > 0
      error_message = "NetBox holds no kubernetes-node device at site folly; this root plans nothing against an empty NetBox."
    }
    postcondition {
      condition     = length(setsubtract(keys(local.declared), [for d in self.devices : d.name])) == 0
      error_message = "A node in clusters/folly/inventory/nodes.yaml has no NetBox device: ${join(", ", setsubtract(keys(local.declared), [for d in self.devices : d.name]))}. For a new node, comment `atlantis apply -d terraform/netbox/folly`, then plan this root again."
    }
  }
}
