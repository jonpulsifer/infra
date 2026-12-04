terraform {
  required_version = ">= 1.11"
  backend "gcs" {
    bucket = "homelab-ng"
    prefix = "terraform/netbox/folly"
  }
  required_providers {
    netbox = {
      source  = "e-breuninger/netbox"
      version = "~> 6.0"
    }
    restapi = {
      source  = "Mastercard/restapi"
      version = "~> 3.0"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.7"
    }
    onepassword = {
      source  = "1Password/onepassword"
      version = "~> 3.0"
    }
  }
}

locals {
  vault_id = "ib23znjeikv74p37f6mbfk7uya"

  netbox_url = "http://${local.anchor_topology.CAPSULE_IP}:8080"
}

ephemeral "onepassword_item" "netbox" {
  vault = local.vault_id
  title = "netbox-folly-terraform"
}

provider "onepassword" {}

provider "netbox" {
  server_url = local.netbox_url
  api_token  = ephemeral.onepassword_item.netbox.credential
}

provider "restapi" {
  uri                  = "${local.netbox_url}/api"
  bearer_token         = ephemeral.onepassword_item.netbox.credential
  id_attribute         = "id"
  write_returns_object = true
  update_method        = "PATCH"
}
