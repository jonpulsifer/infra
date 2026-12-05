locals {
  dns_zone = jsondecode(file("${path.module}/../../network/tailscale/fleet.tf.json")).locals.fleet.dns_zone

  cluster_patch = join("\n---\n", concat([
    yamlencode({
      apiVersion = "v1alpha1"
      kind       = "KubeFlannelCNIConfig"
      "$patch"   = "delete"
    }),
    yamlencode({
      apiVersion     = "v1alpha1"
      kind           = "KubeNetworkConfig"
      podSubnets     = [local.topology.CILIUM_POD_CIDR]
      serviceSubnets = [local.topology.SERVICE_CIDR]
    }),
    yamlencode({
      apiVersion = "v1alpha1"
      kind       = "KubeletConfig"
      clusterDNS = [local.topology.CLUSTER_DNS]
    }),
    yamlencode({
      apiVersion        = "v1alpha1"
      kind              = "SecurityProfileConfig"
      workloadIsolation = var.workload_isolation
    }),
    var.static_addresses ? yamlencode(merge(local.resolver, {
      nameservers   = [for a in var.nameservers : { address = a }]
      searchDomains = { domains = [local.dns_zone] }
    })) : yamlencode(local.resolver),
  ], local.node_link_alias))

  resolver = {
    apiVersion = "v1alpha1"
    kind       = "ResolverConfig"
    hostDNS = {
      enabled              = true
      forwardKubeDNSToHost = false
    }
  }

  node_link          = "net0"
  node_prefix_length = tonumber(split("/", local.topology.K8S_NODE_CIDR)[1])
  node_link_alias = var.static_addresses ? [yamlencode({
    apiVersion = "v1alpha1"
    kind       = "LinkAliasConfig"
    name       = local.node_link
    selector   = { match = "glob(\"0000:*\", link.bus_path)" }
  })] : []

  controlplane_patch = join("\n---\n", [
    yamlencode({
      apiVersion = "v1alpha1"
      kind       = "KubeProxyConfig"
      enabled    = false
    }),
    yamlencode({
      apiVersion = "v1alpha1"
      kind       = "KubeCoreDNSConfig"
      enabled    = false
    }),
    yamlencode({
      apiVersion = "v1alpha1"
      kind       = "KubeAPIServerConfig"
      certExtraSANs = distinct(concat(
        [for name, n in local.controlplanes : name],
        [for name, n in local.controlplanes : "${name}.${local.dns_zone}"],
        [for name, n in local.controlplanes : "${name}.${local.topology.CLUSTER_NAME}.${local.dns_zone}"],
        [local.topology.API_SERVER_HOSTNAME, local.topology.API_SERVER_IP],
      ))
      extraArgs = {
        enable-aggregator-routing = "true"
        tls-min-version           = "VersionTLS13"
      }
    }),
  ])

  node_taints = { for name, n in var.nodes : name => merge(
    n.role == "controlplane" ? { "node-role.kubernetes.io/control-plane" = { "$patch" = "delete" } } : {},
    n.taints,
  ) }

  node_docs = { for name, n in var.nodes : name => concat([
    yamlencode({
      apiVersion = "v1alpha1"
      kind       = "HostnameConfig"
      auto       = "off"
      hostname   = name
    }),
    yamlencode({
      apiVersion = "v1alpha1"
      kind       = "UnattendedInstallConfig"
      installer  = { image = local.node_installer_image[name] }
      provisioning = {
        diskSelector = { match = n.install }
        wipe         = true
      }
    }),
    yamlencode({
      machine = { certSANs = ["${name}.${local.dns_zone}"] }
    }),
    yamlencode(merge(
      {
        apiVersion = "v1alpha1"
        kind       = "KubeNodeConfig"
        labels = merge(
          { "bgp-enabled" = "true" },
          n.role == "controlplane" ? { "node.kubernetes.io/exclude-from-external-load-balancers" = { "$patch" = "delete" } } : {},
          contains(var.tpm_nodes, name) ? { "lolwtf.ca/tpm" = "true" } : {},
          n.labels,
        )
      },
      length(local.node_taints[name]) > 0 ? { taints = local.node_taints[name] } : {},
    )),
  ], local.node_link_config[name]) }

  node_link_config = { for name, n in var.nodes : name => var.static_addresses ? [yamlencode({
    apiVersion = "v1alpha1"
    kind       = "LinkConfig"
    name       = local.node_link
    up         = true
    addresses  = [{ address = "${n.address}/${local.node_prefix_length}" }]
    routes     = [{ gateway = local.topology.ROUTER_IP }]
  })] : [] }

  node_patch_install = { for name, n in var.nodes : name => join("\n---\n", concat(
    local.node_docs[name],
    contains(var.tpm_nodes, name) ? concat(local.tpm_volume_patches, [local.tpm_no_kexec_patch]) : [],
  )) }
  node_patch = { for name, n in var.nodes : name => join("\n---\n", concat(
    local.node_docs[name],
    contains(var.tpm_nodes, name) ? [local.tpm_no_kexec_patch] : [],
    contains(var.encrypted_nodes, name) ? local.tpm_volume_patches : [],
  )) }

  tpm_no_kexec_patch = yamlencode({
    apiVersion = "v1alpha1"
    kind       = "SysctlConfig"
    params     = { "kernel.kexec_load_disabled" = "1" }
  })

  tpm_volume_patches = [for volume in ["STATE", "EPHEMERAL"] : yamlencode({
    apiVersion = "v1alpha1"
    kind       = "VolumeConfig"
    name       = volume
    encryption = {
      provider = "luks2"
      keys     = [{ slot = 0, tpm = {} }]
    }
  })]
}
