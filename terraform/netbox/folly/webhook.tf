resource "netbox_webhook" "fleet_controller" {
  body_template      = ""
  additional_headers = ""
  ca_file_path       = ""
  description        = "Wakes the fleet controller on spore"
  tags               = [local.managed_tag]
  lifecycle {
    ignore_changes = [secret]
  }
  name              = "fleet-controller"
  payload_url       = "http://${local.anchor_topology.SPORE_IP}:8446/webhook"
  http_method       = "POST"
  http_content_type = "application/json"
}

resource "netbox_event_rule" "fleet_controller" {
  name               = "fleet-controller-device-update"
  description        = "A device changed; the controller reconciles on desired_action and status"
  object_types       = ["dcim.device"]
  event_types        = ["object_updated"]
  enabled            = true
  action_type        = "webhook"
  action_object_type = "extras.webhook"
  action_object_id   = netbox_webhook.fleet_controller.id
  tags               = [local.managed_tag]
}
