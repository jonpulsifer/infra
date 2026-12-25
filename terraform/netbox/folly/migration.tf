resource "terraform_data" "netbox_v6" {
  lifecycle {
    prevent_destroy = true
    ignore_changes  = [input]
  }
}
