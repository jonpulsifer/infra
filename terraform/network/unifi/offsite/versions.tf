terraform {
  backend "gcs" {
    bucket = "homelab-ng"
    prefix = "terraform/unifi/offsite"
  }
  required_providers {
    unifi = {
      source  = "ubiquiti-community/unifi"
      version = "~> 0.70"
    }
    onepassword = {
      source  = "1password/onepassword"
      version = "~> 3.0"
    }
  }
}

locals {
  vault_id = "ib23znjeikv74p37f6mbfk7uya"
  one_day  = "24h0m0s"
}

ephemeral "onepassword_item" "unifi" {
  vault = local.vault_id
  uuid  = "4bz2i2uy5iylsqpyib54fhm2de"
}

provider "onepassword" {
}

provider "unifi" {
  username       = "terraform"
  password       = ephemeral.onepassword_item.unifi.password
  api_url        = ephemeral.onepassword_item.unifi.url
  allow_insecure = true
  site           = "default"
}
