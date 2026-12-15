locals {
  sites_tag_owners = {
    "tag:k8s"          = ["tag:k8s-operator"]
    "tag:k8s-operator" = []
    "tag:k8s-folly"    = ["tag:k8s-operator"]
    "tag:k8s-offsite"  = ["tag:k8s-operator"]
    "tag:folly"        = ["autogroup:admin", "tag:k8s-operator"]
    "tag:offsite"      = ["tag:k8s-operator"]
    "tag:pi4"          = ["autogroup:admin"]
    "tag:lab-host"     = ["autogroup:admin"]
  }

  sites_grants = [
    {
      src = ["tag:folly"]
      dst = ["ipset:k8s-offsite-nodes-and-lb", "ipset:offsite-lan"]
      ip  = ["*"]
    },
    {
      src = ["tag:offsite"]
      dst = ["ipset:k8s-folly-nodes-and-lb"]
      ip  = ["*"]
    },
  ]

  sites_auto_approver_routes = {
    "10.1.0.0/24"    = ["tag:k8s-folly"]
    "10.2.0.0/24"    = ["tag:k8s-folly"]
    "10.3.0.0/26"    = ["tag:k8s-folly"]
    "10.3.0.64/26"   = ["tag:k8s-folly"]
    "10.89.0.0/28"   = ["tag:k8s-offsite"]
    "10.89.0.64/26"  = ["tag:k8s-offsite"]
    "192.168.1.0/24" = ["tag:k8s-offsite"]
    "192.168.2.0/24" = ["tag:k8s-operator"]
  }

  sites_ipsets = {
    "ipset:folly-lan"                = ["add 10.1.0.0/24", "add 10.2.0.0/24"]
    "ipset:k8s-offsite-nodes-and-lb" = ["add ipset:k8s-offsite-nodes", "add ipset:k8s-offsite-lb"]
    "ipset:k8s-folly-nodes-and-lb"   = ["add ipset:k8s-folly-nodes", "add ipset:k8s-folly-lb"]
    "ipset:offsite-bell"             = ["add 192.168.2.0/24"]
    "ipset:k8s-folly-nodes"          = ["add 10.3.0.0/26"]
    "ipset:k8s-folly-lb"             = ["add 10.3.0.64/26"]
    "ipset:k8s-offsite-nodes"        = ["add 10.89.0.0/28"]
    "ipset:k8s-offsite-lb"           = ["add 10.89.0.64/26"]
    "ipset:offsite-lan"              = ["add 192.168.1.0/24"]
  }

  sites_tests = [
    {
      src   = "tag:k8s"
      deny  = ["rex:443", "tallboy-rex:443", "tag:rex:7298"]
      proto = "tcp"
    },
    {
      src    = "jonathan@pulsifer.ca"
      accept = ["tag:lab-host:22"]
      proto  = "tcp"
    },
    {
      src   = "tag:lab-host"
      deny  = ["tag:pi4:22"]
      proto = "tcp"
    },
  ]
}
