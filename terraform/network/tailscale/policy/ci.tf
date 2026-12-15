locals {
  ci_tag_owners = {
    "tag:ci" = ["autogroup:admin"]
  }

  ci_ssh = [
    {
      action = "accept"
      src    = ["tag:ci"]
      dst    = ["tag:pi4"]
      users  = ["jawn"]
    },
  ]

  ci_grants = [
    {
      src = ["tag:ci"]
      dst = ["tag:pi4"]
      ip  = ["tcp:22"]
    },
  ]

  ci_tests = [
    {
      src    = "tag:ci"
      accept = ["tag:pi4:22"]
      deny   = ["tag:rex:7298", "tag:lab-host:22"]
      proto  = "tcp"
    },
  ]
}
