locals {
  aperture_tag_owners = {
    "tag:crew-aperture" = ["tag:k8s-operator"]
  }

  aperture_grants = [
    {
      src = ["tag:crew-aperture"]
      dst = ["aperture"]
      ip  = ["tcp:80"]
    },
  ]

  aperture_tests = [
    {
      src    = "tag:crew-aperture"
      accept = ["aperture:80"]
      deny   = ["aperture:22", "aperture:443", "aperture:7298", "rex:80", "tallboy-rex:80", "tag:rex:7298", "tag:lab-host:80"]
      proto  = "tcp"
    },
    {
      src   = "tag:crew-aperture"
      deny  = ["aperture:80"]
      proto = "udp"
    },
    {
      src   = "tag:crew-rex"
      deny  = ["aperture:80"]
      proto = "tcp"
    },
    {
      src   = "tag:rex-client"
      deny  = ["aperture:80"]
      proto = "tcp"
    },
  ]
}
