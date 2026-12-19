locals {
  ingress_tag_owners = {
    "tag:crew-ingress" = ["tag:k8s-operator"]
    "tag:crew-dns"     = ["tag:k8s-operator"]
    "tag:kthx-ingress" = ["tag:k8s-operator"]
    "tag:mate-ingress" = ["tag:k8s-operator"]
  }

  ingress_grants = [
    {
      src = ["autogroup:members"]
      dst = ["tag:kthx-ingress"]
      ip  = ["tcp:443"]
    },
    {
      src = ["autogroup:members"]
      dst = ["tag:mate-ingress"]
      ip  = ["tcp:443"]
    },
  ]

  ingress_tests = [
    {
      src    = "jonathan@pulsifer.ca"
      accept = ["tag:crew-dns:53"]
      proto  = "tcp"
    },
    {
      src    = "jonathan@pulsifer.ca"
      accept = ["tag:crew-dns:53"]
      proto  = "udp"
    },
    {
      src   = "tag:k8s"
      deny  = ["tag:crew-dns:53"]
      proto = "tcp"
    },
    {
      src   = "tag:k8s"
      deny  = ["tag:crew-dns:53"]
      proto = "udp"
    },
    {
      src    = "jonathan@pulsifer.ca"
      accept = ["tag:crew-ingress:443"]
      proto  = "tcp"
    },
    {
      src   = "tag:k8s"
      deny  = ["tag:crew-ingress:443"]
      proto = "tcp"
    },
    {
      src    = "jonathan@pulsifer.ca"
      accept = ["tag:kthx-ingress:443"]
      proto  = "tcp"
    },
    {
      src    = "jonathan@pulsifer.ca"
      accept = ["tag:mate-ingress:443"]
      proto  = "tcp"
    },
  ]
}
