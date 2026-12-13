package talos_installers

import rego.v1

accept := "application/vnd.oci.image.index.v1+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json, application/vnd.docker.distribution.manifest.list.v2+json"

images contains image if {
	some resource in input.resource_changes
	resource.type == "talos_machine"
	some action in resource.change.actions
	action in {"create", "update"}
	image := resource.change.after.image
	not unchanged(resource.change)
}

unchanged(change) if change.before.image == change.after.image

reachable(image) if {
	parts := regex.find_all_string_submatch_n(`^ghcr\.io/jonpulsifer/talos-installer-folly:(v[0-9]+\.[0-9]+\.[0-9]+)$`, image, 1)
	version := parts[0][1]
	token := http.send({"method": "GET", "url": "https://ghcr.io/token?service=ghcr.io&scope=repository:jonpulsifer/talos-installer-folly:pull", "timeout": "10s", "raise_error": false, "cache": true})
	token.status_code == 200
	manifest := http.send({"method": "HEAD", "url": sprintf("https://ghcr.io/v2/jonpulsifer/talos-installer-folly/manifests/%s", [version]), "headers": {"Accept": accept, "Authorization": sprintf("Bearer %s", [token.body.token])}, "timeout": "10s", "raise_error": false})
	manifest.status_code == 200
}

reachable(image) if {
	parts := regex.find_all_string_submatch_n(`^factory\.talos\.dev/metal-installer/([a-f0-9]{64}):(v[0-9]+\.[0-9]+\.[0-9]+)$`, image, 1)
	manifest := http.send({"method": "HEAD", "url": sprintf("https://factory.talos.dev/v2/metal-installer/%s/manifests/%s", [parts[0][1], parts[0][2]]), "headers": {"Accept": accept}, "timeout": "10s", "raise_error": false})
	manifest.status_code == 200
}

deny contains msg if {
	some image in images
	not reachable(image)
	msg := sprintf("Talos installer %q does not resolve from Atlantis; publish or restore access to the image before applying", [image])
}

deny contains msg if {
	some resource in input.resource_changes
	resource.type == "talos_machine"
	some action in resource.change.actions
	action in {"create", "update"}
	object.get(object.get(resource.change, "after_unknown", {}), "image", false)
	msg := sprintf("Talos installer for %s must be known before apply", [resource.address])
}
