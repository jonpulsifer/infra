locals {
  fleet    = jsondecode(file("${path.module}/../../../terraform/network/tailscale/fleet.tf.json")).locals.fleet
  dns_zone = local.fleet.dns_zone

  issuer      = "https://oidc.${local.dns_zone}/${module.topology.data.CLUSTER_NAME}"
  peer_issuer = "https://oidc.${local.dns_zone}/offsite"

  kube_login = jsondecode(file("${path.module}/../../base/config/kube-login.json"))
  google     = local.kube_login.providers.google
  google_jwt = local.google.client_id == "" ? [] : [{
    issuer = { url = local.google.issuer, audiences = [local.google.client_id] }
    claimValidationRules = [
      {
        expression = "claims.?email_verified.orValue(false) == true"
        message    = "the Google account's email address must be verified"
      },
      {
        expression = "claims.?hd.orValue(\"\") == \"${local.google.hosted_domain}\""
        message    = "only ${local.google.hosted_domain} accounts may sign in"
      },
    ]
    claimMappings = {
      username = { expression = "\"google:\" + claims.email" }
      uid      = { expression = "claims.sub" }
    }
  }]

  tailscale = local.kube_login.providers.tailscale
  tailscale_jwt = local.tailscale.client_id == "" ? [] : [{
    issuer = { url = "https://${local.tailscale.hostname}.${local.fleet.tailnet}", audiences = [local.tailscale.client_id] }
    claimValidationRules = [{
      expression = "claims.?email_verified.orValue(true) == true"
      message    = "the Tailscale login's email address must not be marked unverified"
    }]
    claimMappings = {
      username = { expression = "\"tailscale:\" + claims.email" }
      uid      = { expression = "claims.sub" }
    }
  }]

  certificate_gates = {
    ClusterTrustBundle           = true
    ClusterTrustBundleProjection = true
    PodCertificateRequest        = true
  }
  certificate_gate_args = join(",", [for gate, enabled in local.certificate_gates : "${gate}=${enabled}"])

  cluster_patches = [
    yamlencode({
      apiVersion = "v1alpha1"
      kind       = "SysctlConfig"
      params = {
        "user.max_user_namespaces"    = "11255"
        "fs.inotify.max_user_watches" = "524288"
        "vm.max_map_count"            = "1048576"
      }
    }),
    yamlencode({
      apiVersion                          = "v1alpha1"
      kind                                = "KubeletConfig"
      defaultRuntimeSeccompProfileEnabled = true
      config                              = { featureGates = local.certificate_gates }
    }),
    yamlencode({
      apiVersion = "v1alpha1"
      kind       = "UserVolumeConfig"
      name       = "data"
      provisioning = {
        diskSelector = { match = "system_disk" }
        minSize      = "100GiB"
        grow         = true
      }
      filesystem = { type = "xfs" }
    }),
    yamlencode({
      apiVersion = "v1alpha1"
      kind       = "TimeSyncConfig"
      ntp = {
        servers = [module.anchor_topology.data.NS1_IP, module.anchor_topology.data.NS2_IP]
      }
    }),
    join("\n---\n", [
      yamlencode({
        machine = {
          logging = {
            destinations = [{ endpoint = "tcp://127.0.0.1:6050/", format = "json_lines" }]
          }
        }
      }),
      yamlencode({
        apiVersion = "v1alpha1"
        kind       = "KmsgLogConfig"
        name       = "vector"
        url        = "tcp://127.0.0.1:6051/"
      }),
    ]),
  ]

  controlplane_patches = [
    yamlencode({
      apiVersion = "v1alpha1"
      kind       = "KubeAPIServerConfig"
      extraArgs = {
        "feature-gates"  = local.certificate_gate_args
        "runtime-config" = "certificates.k8s.io/v1beta1=true"
      }
    }),
    yamlencode({
      apiVersion = "v1alpha1"
      kind       = "KubeServiceAccountConfig"
      issuer     = { issuerURL = local.issuer }
      accepted   = { audiences = ["api", "https://kubernetes.default.svc"] }
    }),
    yamlencode({
      apiVersion = "v1alpha1"
      kind       = "KubeAuthenticationConfig"
      configuration = {
        anonymous = {
          enabled    = true
          conditions = [{ path = "/livez" }, { path = "/readyz" }, { path = "/healthz" }]
        }
        jwt = concat([{
          issuer = { url = local.peer_issuer, audiences = ["api"] }
          claimValidationRules = [{
            expression = <<-CEL
              claims.sub in [
                "system:serviceaccount:atlantis:atlantis",
                "system:serviceaccount:mate:mate-sandbox-admin",
                "system:serviceaccount:mate:mate-sandbox-reader",
                "system:serviceaccount:kthx-engine:kthx-engine",
                "system:serviceaccount:crew:crew",
                "system:serviceaccount:crew:crew-sandbox-admin",
                "system:serviceaccount:crew:crew-sandbox-reader"
              ]
            CEL
            message    = "only the Atlantis, Rowbutt sandbox (admin and reader) and kthx engine service accounts may authenticate across clusters"
          }]
          claimMappings = { username = { expression = "\"federated:\" + claims.sub" } }
        }], local.google_jwt, local.tailscale_jwt)
      }
    }),
    yamlencode({
      apiVersion = "v1alpha1"
      kind       = "VolumeConfig"
      name       = "ETCD"
      provisioning = {
        diskSelector = { match = "system_disk" }
        minSize      = "8GiB"
        maxSize      = "8GiB"
      }
    }),
    yamlencode({
      apiVersion                  = "v1alpha1"
      kind                        = "KubeTalosAPIAccessConfig"
      allowedRoles                = ["os:etcd:backup"]
      allowedKubernetesNamespaces = ["backups"]
    }),
    join("\n---\n", [
      yamlencode({
        cluster = {
          etcd = {
            extraArgs = { "listen-metrics-urls" = "http://0.0.0.0:2381" }
          }
        }
      }),
      yamlencode({
        apiVersion = "v1alpha1"
        kind       = "KubeControllerManagerConfig"
        extraArgs = {
          "bind-address"  = "0.0.0.0"
          "feature-gates" = local.certificate_gate_args
        }
      }),
      yamlencode({
        apiVersion = "v1alpha1"
        kind       = "KubeSchedulerConfig"
        extraArgs  = { "bind-address" = "0.0.0.0" }
      }),
    ]),
  ]

  ephemeral_patch = { for class, c in local.classes : class => yamlencode({
    apiVersion   = "v1alpha1"
    kind         = "VolumeConfig"
    name         = "EPHEMERAL"
    provisioning = { maxSize = c.ephemeral }
  }) }

  sensor_nic_patch = yamlencode({
    machine = {
      kernel = {
        modules = [{ name = "usbnet" }, { name = "ax88179_178a" }]
      }
    }
  })
}
