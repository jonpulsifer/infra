locals {
  rex_tag_owners = {
    "tag:rex"                = ["autogroup:admin"]
    "tag:rex-client"         = ["tag:k8s-operator"]
    "tag:crew-rex"           = ["tag:k8s-operator"]
    "tag:tallboy-rex-client" = ["tag:k8s-operator"]
  }

  rex_grants = [
    {
      src = ["tag:rex-client"]
      dst = ["rex"]
      ip  = ["tcp:443"]
    },
    {
      src = ["tag:rex-client"]
      dst = ["tag:rex"]
      ip  = ["tcp:7298"]
    },
    {
      src = ["tag:crew-rex"]
      dst = ["tag:rex"]
      ip  = ["tcp:7298"]
    },
    {
      src = ["tag:tallboy-rex-client"]
      dst = ["tallboy-rex"]
      ip  = ["tcp:443"]
    },
  ]

  rex_tests = [
    {
      src    = "tag:rex-client"
      accept = ["rex:443", "tag:rex:7298"]
      deny   = ["rex:22", "tallboy-rex:443", "tag:rex:22", "tag:rex:7297", "tag:lab-host:443", "tag:lab-host:7298"]
      proto  = "tcp"
    },
    {
      src    = "tag:crew-rex"
      accept = ["tag:rex:7298"]
      deny   = ["rex:443", "tallboy-rex:443", "tag:rex:22", "tag:rex:443", "tag:rex:7297", "tag:lab-host:7298", "tag:pi4:22"]
      proto  = "tcp"
    },
    {
      src    = "tag:tallboy-rex-client"
      accept = ["tallboy-rex:443"]
      deny   = ["tallboy-rex:22", "rex:443", "tag:lab-host:443", "tag:rex:7298"]
      proto  = "tcp"
    },
    {
      src    = "jonathan@pulsifer.ca"
      accept = ["tag:rex:7297", "tag:rex:7298", "tag:rex:22"]
      proto  = "tcp"
    },
    {
      src   = "tag:rex"
      deny  = ["tag:pi4:22", "tag:lab-host:22", "rex:443", "tallboy-rex:443"]
      proto = "tcp"
    },
  ]
}
