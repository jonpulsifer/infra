locals {
  tsidp_tag_owners = {
    "tag:tsidp" = ["autogroup:admin"]
  }

  tsidp_node_attrs = [
    {
      target = ["tag:tsidp"]
      attr   = ["funnel"]
    },
  ]

  tsidp_grants = [
    {
      src = ["autogroup:members"]
      dst = ["tag:tsidp"]
      ip  = ["tcp:443"]
    },
    {
      src = ["autogroup:owner"]
      dst = ["tag:tsidp"]
      app = {
        "tailscale.com/cap/tsidp" = [
          {
            allow_admin_ui = true
          },
        ]
      }
    },
  ]

  tsidp_tests = [
    {
      src    = "jonathan@pulsifer.ca"
      accept = ["tag:tsidp:443"]
      proto  = "tcp"
    },
  ]
}
