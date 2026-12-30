locals {
  username = "jawn"
}

data "onepassword_item" "google_workspace_agent_user" {
  vault = local.vault_id
  title = "Google Workspace agent user"
}

resource "googleworkspace_user" "me" {
  primary_email = "jonathan@pulsifer.ca"
  name {
    given_name  = "Jonathan"
    family_name = "Pulsifer"
  }

  posix_accounts {
    primary               = true
    username              = local.username
    uid                   = "1337"
    gid                   = "1337"
    home_directory        = "/home/${local.username}"
    shell                 = "/home/${local.username}/.nix-profile/bin/zsh"
    operating_system_type = "linux"
  }

  ssh_public_keys {
    key = <<-EOT
        ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAACAQDKQOlAKP+i8qHUqLdNdml/0TnAQUG7jq7jItiaqnJrUE0qXVGOn4NTboH514XWWZq8tnx9OGTnHgGQBE44msPAonN2C+OL/Zb0LgWrj+3Qnd+938+ofcF420AAkyQ/1tQXZHpx6MMy2P8vLE1xKHc3UVeZEvpYx/E1GXmKEkB1+iukELwhcLFQbimVRVspohWztaNYgGRUuCzgzPbFNniHHTMmFz5GCwYfqu3s+rbtxbM3hTDqWd7IxDU/w4P6yDnntLKxcODffk6QVoWdCrt8T0pyH+PmNL6BVf6O2Bxg5+hE4kflCvSefBVM5oczBJEV+8qfZtLMwdQ7RlZqaElnbHPemrxLgZWw5OfyIm8/s0LBkGRsRae+MAVGt9RIfTg7z+uFL2iJdKLE6GaykcFglSWINgWT9cfnIm/F83lU9IfU1PKd8Yc5WkUnUa4dP2u3WkoK+d8INSA6zcXSB6ICbGq7bjNNKRbKnuX4SF1QHj9graT9vdRpQx6T+XYy+a7ODRKNxzozWmDNePH4UBtcnEeDZW28tUyodkKIBPKpPV+YdXwEtswoA1JI6QYuriOF2V10pXgZx2HaNtuIqQSbFaIoy83ev4MfaJGF1H9DRff7eQuVpp5zuiMBna3cBooSGH4Jki601TzOPKF2+rdnJ7FONOMhZhq51nJ5EknguQ==
    EOT
  }

  lifecycle {
    ignore_changes = [
      name,
      password,
      recovery_email,
      aliases,
      addresses,
      phones,
      organizations,
      external_ids,
    ]
  }
}

resource "googleworkspace_user" "terraform" {
  primary_email = "terraform@pulsifer.ca"
  name {
    given_name  = "HashiCorp"
    family_name = "Terraform"
  }
}

resource "googleworkspace_user" "agent" {
  primary_email = "agent@pulsifer.ca"
  password      = data.onepassword_item.google_workspace_agent_user.password

  name {
    given_name  = "Agent"
    family_name = "Account"
  }

  lifecycle {
    ignore_changes = [
      password,
      recovery_email,
      aliases,
      addresses,
      phones,
      organizations,
      external_ids,
    ]
  }
}
