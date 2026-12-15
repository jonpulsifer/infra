locals {
  core_tag_owners = {
    "tag:gcp" = ["autogroup:admin"]
  }

  core_ssh = [
    {
      action = "check"
      src    = ["autogroup:members"]
      dst    = ["autogroup:self"]
      users  = ["autogroup:nonroot", "root"]
    },
    {
      action = "accept"
      src    = ["autogroup:owner"]
      dst    = ["tag:folly", "tag:lab-host", "tag:pi4", "tag:rex", "tag:gcp"]
      users  = ["jawn", "rowbutt", "autogroup:nonroot"]
    },
  ]

  core_node_attrs = [
    {
      target = ["autogroup:members"]
      attr   = ["funnel"]
    },
    {
      target = ["100.73.219.127"]
      attr   = ["mullvad"]
    },
  ]

  core_grants = [
    {
      src = ["autogroup:owner"]
      dst = ["autogroup:tagged"]
      ip  = ["*"]
    },
    {
      src = ["autogroup:owner"]
      dst = ["ipset:folly-lan", "ipset:offsite-lan", "ipset:offsite-bell"]
      ip  = ["*"]
    },
    {
      src = ["autogroup:owner"]
      dst = ["ipset:k8s-folly-nodes-and-lb"]
      ip  = ["*"]
    },
    {
      src = ["autogroup:owner"]
      dst = ["ipset:k8s-offsite-nodes-and-lb"]
      ip  = ["*"]
    },
    {
      src = ["autogroup:owner"]
      dst = ["autogroup:owner"]
      ip  = ["*"]
    },
  ]

  core_tests = [
    {
      src    = "jonathan@pulsifer.ca"
      accept = ["jonathan@pulsifer.ca:22"]
      proto  = "tcp"
    },
    {
      src    = "jonathan@pulsifer.ca"
      accept = ["10.3.0.70:443"]
      proto  = "tcp"
    },
    {
      src    = "jonathan@pulsifer.ca"
      accept = ["10.1.0.1:443", "10.2.0.20:53", "10.89.0.1:443", "192.168.1.1:443"]
      proto  = "tcp"
    },
    {
      src   = "tag:gcp"
      deny  = ["tag:pi4:22", "tag:lab-host:22", "jonathan@pulsifer.ca:22"]
      proto = "tcp"
    },
  ]
}
