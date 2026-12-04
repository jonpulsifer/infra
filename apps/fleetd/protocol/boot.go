package protocol

import (
	"crypto/sha256"
	"encoding/json"
)

const (
	PathBootRun    = "/v1/boot/{session}/run"
	PathBootReport = "/v1/boot/{session}/report"
)

const BootLabel = "boot"

const (
	StepWipe     = "wipe"
	StepInstall  = "install"
	StepNextBoot = "next-boot"
	StepReboot   = "reboot"
)

const (
	PhaseStarted   = "started"
	PhaseSucceeded = "succeeded"
	PhaseFailed    = "failed"
)

type BootRequest struct {
	Seq       uint64      `json:"seq"`
	Report    *BootReport `json:"report,omitempty"`
	Signature []byte      `json:"signature"`
}

type BootReport struct {
	Run    string `json:"run"`
	Step   string `json:"step"`
	Phase  string `json:"phase"`
	Detail string `json:"detail,omitempty"`
}

type BootRun struct {
	Run            string `json:"run"`
	Action         string `json:"action,omitempty"`
	Attest         bool   `json:"attest"`
	Wipe           bool   `json:"wipe"`
	Retire         bool   `json:"retire"`
	Install        bool   `json:"install"`
	Disk           string `json:"disk,omitempty"`
	DiskSerial     string `json:"install_disk_serial,omitempty"`
	InstallerImage string `json:"installer_image,omitempty"`
	ImageURL       string `json:"image_url,omitempty"`
	ImageDigest    string `json:"image_digest,omitempty"`
	ImageFormat    string `json:"image_format,omitempty"`
	PayloadKind    string `json:"payload_kind,omitempty"`
	OS             string `json:"os,omitempty"`
	SeedURL        string `json:"seed_url,omitempty"`
}

func BootData(nonce []byte, route string, seq uint64, report *BootReport) []byte {
	b, _ := json.Marshal(struct {
		Route  string      `json:"route"`
		Seq    uint64      `json:"seq"`
		Report *BootReport `json:"report,omitempty"`
	}{route, seq, report})
	sum := sha256.Sum256(b)
	return append(append(append([]byte{}, nonce...), BootLabel...), sum[:]...)
}

func BootDigest(nonce []byte, route string, seq uint64, report *BootReport) []byte {
	sum := sha256.Sum256(BootData(nonce, route, seq, report))
	return sum[:]
}
