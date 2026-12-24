resource "terraform_data" "netbox_v6" {
  lifecycle {
    prevent_destroy = true
    ignore_changes  = [input]
  }
}

resource "terraform_data" "bridge" {
  lifecycle {
    prevent_destroy = true
    ignore_changes  = [input]
  }
}

resource "terraform_data" "imports" {
  lifecycle {
    prevent_destroy = true
    ignore_changes  = [input]
    postcondition {
      condition     = try(length(self.input) == 58 && terraform_data.netbox_v6.input != null, false)
      error_message = "Do not import Folly inventory without all 58 saved bindings."
    }
  }
}
