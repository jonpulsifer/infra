locals {
  ingress_tag_owners = {}

  ingress_grants = [
    {
      src = ["autogroup:members"]
      dst = ["10.89.0.69/32"]
      ip  = ["tcp:443"]
    },
  ]

  ingress_tests = [
    {
      src    = "jonathan@pulsifer.ca"
      accept = ["10.89.0.69:443"]
      proto  = "tcp"
    },
    {
      src   = "tag:k8s"
      deny  = ["10.89.0.69:443"]
      proto = "tcp"
    },
  ]
}
