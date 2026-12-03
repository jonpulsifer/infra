package classes

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/url"
	"os"
	"regexp"
)

const (
	PayloadTalosConfig = "talos-machineconfig"
	PayloadCloudInit   = "cloud-init-nocloud"
	PayloadNixOSImage  = "nixos-image"
	PayloadAlpineImage = "alpine-image"
)

type Class struct {
	Description    string `json:"description"`
	OS             string `json:"os"`
	Workload       string `json:"workload"`
	Template       string `json:"template"`
	InstallerImage string `json:"installer_image"`
	Image          string `json:"image,omitempty"`
	ImageDigest    string `json:"image_digest,omitempty"`
	ImageFormat    string `json:"image_format,omitempty"`
	PolicyProfile  string `json:"policy_profile"`
	SecureBoot     bool   `json:"secure_boot"`
	PayloadKind    string `json:"payload_kind"`
	Reattest       bool   `json:"reattest"`
}

type Table map[string]Class

var workloadRE = regexp.MustCompile(`^[a-z][a-z0-9-]*$`)

var digestRE = regexp.MustCompile(`@sha256:[0-9a-f]{64}$`)

var fileDigestRE = regexp.MustCompile(`^sha256:[0-9a-f]{64}$`)

var ImageFormats = []string{"raw", "raw.zst", "raw.gz", "tar.xz"}

func PinnedByDigest(image string) bool { return digestRE.MatchString(image) }

func ImagePayload(kind string) bool {
	switch kind {
	case PayloadCloudInit, PayloadNixOSImage, PayloadAlpineImage:
		return true
	}
	return false
}

func WritesImage(kind string) bool { return ImagePayload(kind) || kind == PayloadTalosConfig }

func (c Class) Installs() bool {
	return ImagePayload(c.PayloadKind) && c.hasImage()
}

func (c Class) TalosImage() bool {
	return c.PayloadKind == PayloadTalosConfig && c.hasImage()
}

func (c Class) hasImage() bool { return c.Image != "" && c.ImageDigest != "" && c.ImageFormat != "" }

func Load(path string) (Table, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var t Table
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&t); err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	if len(t) == 0 {
		return nil, fmt.Errorf("%s: no classes", path)
	}
	for name, c := range t {
		if err := c.validate(); err != nil {
			return nil, fmt.Errorf("%s: class %s: %w", path, name, err)
		}
	}
	return t, nil
}

func (c Class) validate() error {
	switch c.OS {
	case "talos", "nixos", "alpine", "debian", "ubuntu":
	default:
		return fmt.Errorf("os %q is not talos, nixos, alpine, debian or ubuntu", c.OS)
	}
	if !workloadRE.MatchString(c.Workload) {
		return fmt.Errorf("workload %q is required and must match %s", c.Workload, workloadRE)
	}
	switch c.PayloadKind {
	case PayloadTalosConfig, PayloadCloudInit, PayloadNixOSImage, PayloadAlpineImage:
	default:
		return fmt.Errorf("payload_kind %q is unknown", c.PayloadKind)
	}
	if c.Template == "" || c.PolicyProfile == "" {
		return fmt.Errorf("template and policy_profile are required")
	}
	if c.InstallerImage != "" && !digestRE.MatchString(c.InstallerImage) {
		return fmt.Errorf("installer_image %q is not pinned by digest", c.InstallerImage)
	}
	return c.validateImage()
}

func (c Class) validateImage() error {
	set := 0
	for _, f := range []string{c.Image, c.ImageDigest, c.ImageFormat} {
		if f != "" {
			set++
		}
	}
	if set == 0 {
		return nil
	}
	if set != 3 {
		return fmt.Errorf("image, image_digest and image_format go together")
	}
	if !WritesImage(c.PayloadKind) {
		return fmt.Errorf("image is for a %s, %s, %s or %s class, not a %s one", PayloadNixOSImage, PayloadAlpineImage, PayloadCloudInit, PayloadTalosConfig, c.PayloadKind)
	}
	switch talos := c.PayloadKind == PayloadTalosConfig; {
	case talos && c.InstallerImage == "":
		return fmt.Errorf("a Talos class's image goes with its installer_image")
	case !talos && c.InstallerImage != "":
		return fmt.Errorf("an image class installs its image, not an installer_image")
	}
	if u, err := url.Parse(c.Image); err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" {
		return fmt.Errorf("image %q is not an http(s) URL", c.Image)
	}
	if !fileDigestRE.MatchString(c.ImageDigest) {
		return fmt.Errorf("image_digest %q is not sha256: and 64 hex digits", c.ImageDigest)
	}
	known := false
	for _, f := range ImageFormats {
		known = known || f == c.ImageFormat
	}
	if !known {
		return fmt.Errorf("image_format %q is not one of %v", c.ImageFormat, ImageFormats)
	}
	return nil
}
