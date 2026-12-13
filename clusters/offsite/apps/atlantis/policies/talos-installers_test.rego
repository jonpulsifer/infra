package talos_installers

import rego.v1

installer := "ghcr.io/jonpulsifer/talos-installer-folly:v1.14.8"

plan(before, after, actions, unknown) := {"resource_changes": [{
	"address": "talos_machine.node",
	"type": "talos_machine",
	"change": {"before": before, "after": after, "actions": actions, "after_unknown": unknown},
}]}

registry_ok(request) := {"status_code": 200, "body": {"token": "anonymous"}} if request.method == "GET"

registry_ok(request) := {"status_code": 200} if {
	request.method == "HEAD"
	request.url == "https://ghcr.io/v2/jonpulsifer/talos-installer-folly/manifests/v1.14.8"
	request.headers.Authorization == "Bearer anonymous"
}

registry_missing(_) := {"status_code": 404}

test_new_installer_uses_anonymous_manifest_lookup if {
	result := deny with input as plan(null, {"image": installer}, ["create"], {}) with http.send as registry_ok
	count(result) == 0
}

test_missing_installer_blocks_apply if {
	result := deny with input as plan({"image": "old"}, {"image": installer}, ["update"], {}) with http.send as registry_missing
	count(result) == 1
}

test_same_image_does_not_need_registry if {
	result := deny with input as plan({"image": installer}, {"image": installer}, ["update"], {}) with http.send as registry_missing
	count(result) == 0
}

test_unknown_image_blocks_apply if {
	result := deny with input as plan(null, {}, ["create"], {"image": true})
	count(result) == 1
}
