package protocol

import (
	"crypto/sha256"
	"encoding/json"
	"time"
)

const (
	PathStart         = "/v1/attest"
	PathEvidence      = "/v1/attest/{session}/evidence"
	PathConfirm       = "/v1/attest/{session}/confirm"
	PathDevID         = "/devid/{serial}"
	PathVerdict       = "/verdict/{serial}"
	PathRenew         = "/v1/renew"
	PathRenewEvidence = "/v1/renew/{session}/evidence"
)

const (
	VerdictPass               = "pass"
	VerdictQuarantine         = "quarantine"
	VerdictPending            = "pending-approval"
	VerdictRefused            = "refused"
	VerdictFailedNoQuarantine = "failed-no-quarantine"
)

type Machine struct {
	Serial       string `json:"serial"`
	UUID         string `json:"uuid"`
	MAC          string `json:"mac"`
	Hostname     string `json:"hostname,omitempty"`
	Manufacturer string `json:"manufacturer,omitempty"`
	Model        string `json:"model,omitempty"`
	SKU          string `json:"sku,omitempty"`
	BIOS         string `json:"bios,omitempty"`
}

type EK struct {
	Public []byte `json:"public"`
	Cert   []byte `json:"cert,omitempty"`
}

type AK struct {
	Public            []byte `json:"public"`
	CreateData        []byte `json:"create_data"`
	CreateAttestation []byte `json:"create_attestation"`
	CreateSignature   []byte `json:"create_signature"`
}

type StartRequest struct {
	Machine Machine `json:"machine"`
	EKs     []EK    `json:"eks"`
	AK      AK      `json:"ak"`
}

type Challenge struct {
	EKHash     string `json:"ek_hash"`
	Credential []byte `json:"credential"`
	Secret     []byte `json:"secret"`
}

type StartResponse struct {
	Session    string      `json:"session"`
	Nonce      []byte      `json:"nonce"`
	Challenges []Challenge `json:"challenges"`
	Expires    time.Time   `json:"expires"`
}

type Activated struct {
	EKHash string `json:"ek_hash"`
	Secret []byte `json:"secret"`
}

type PCR struct {
	Index  int    `json:"index"`
	Digest []byte `json:"digest"`
}

type Quote struct {
	Quote     []byte `json:"quote"`
	Signature []byte `json:"signature"`
}

type Certified struct {
	Public      []byte `json:"public"`
	Attestation []byte `json:"attestation"`
	Signature   []byte `json:"signature"`
}

type Blobs struct {
	Public  []byte `json:"public"`
	Private []byte `json:"private"`
}

type EvidenceRequest struct {
	Activated        []Activated `json:"activated"`
	Quote            Quote       `json:"quote"`
	PCRs             []PCR       `json:"pcrs"`
	EventLog         []byte      `json:"event_log"`
	LDevID           Certified   `json:"ldevid"`
	LDevIDBlobs      Blobs       `json:"ldevid_blobs"`
	AKBlobs          Blobs       `json:"ak_blobs"`
	Network          *Network    `json:"network,omitempty"`
	NetworkSignature []byte      `json:"network_signature,omitempty"`
}

type LLDP struct {
	ChassisID       string `json:"chassis_id"`
	PortID          string `json:"port_id"`
	PortDescription string `json:"port_description,omitempty"`
	SystemName      string `json:"system_name,omitempty"`
}

type Network struct {
	Address string `json:"address,omitempty"`
	LLDP    *LLDP  `json:"lldp,omitempty"`
}

const NetworkLabel = "network"

func NetworkData(nonce []byte, n Network) []byte {
	b, _ := json.Marshal(n)
	sum := sha256.Sum256(b)
	return append(append(append([]byte{}, nonce...), NetworkLabel...), sum[:]...)
}

func NetworkDigest(nonce []byte, n Network) []byte {
	sum := sha256.Sum256(NetworkData(nonce, n))
	return sum[:]
}

type Verdict struct {
	Verdict    string   `json:"verdict"`
	Reason     string   `json:"reason,omitempty"`
	Detail     []string `json:"detail,omitempty"`
	LDevIDCert []byte   `json:"ldevid_cert,omitempty"`
	LAKCert    []byte   `json:"lak_cert,omitempty"`
	Chain      [][]byte `json:"chain,omitempty"`
}

type RenewRequest struct {
	Serial string `json:"serial"`
	Check  bool   `json:"check,omitempty"`
}

type RenewStart struct {
	Session string `json:"session"`
	Nonce   []byte `json:"nonce"`
	Check   bool   `json:"check,omitempty"`
}

type RenewEvidence struct {
	Quote    Quote     `json:"quote"`
	PCRs     []PCR     `json:"pcrs"`
	EventLog []byte    `json:"event_log"`
	LDevID   Certified `json:"ldevid"`
	BIOS     string    `json:"bios,omitempty"`
}

type Renewed struct {
	LDevIDCert string    `json:"ldevid_cert_pem"`
	LAKCert    string    `json:"lak_cert_pem,omitempty"`
	Checked    bool      `json:"checked,omitempty"`
	AttestedAt time.Time `json:"attested_at,omitzero"`
}

type ConfirmRequest struct {
	NVIndexes []uint32 `json:"nv_indexes,omitempty"`
	Signature []byte   `json:"signature"`
}

const ConfirmLabel = "confirm"

func ConfirmDigest(nonce []byte) []byte {
	h := sha256.New()
	h.Write(nonce)
	h.Write([]byte(ConfirmLabel))
	return h.Sum(nil)
}

type ConfirmResponse struct {
	Status                string `json:"status"`
	InstallCodeEKHash     string `json:"install_code_ek_hash,omitempty"`
	InstallCodeCredential []byte `json:"install_code_credential,omitempty"`
	InstallCodeSecret     []byte `json:"install_code_secret,omitempty"`
}

type DevID struct {
	Machine       string            `json:"node"`
	Serial        string            `json:"serial"`
	LDevIDCert    string            `json:"ldevid_cert_pem"`
	LAKCert       string            `json:"lak_cert_pem"`
	Chain         string            `json:"chain_pem"`
	LDevIDPublic  []byte            `json:"ldevid_pub_blob_b64"`
	LDevIDPrivate []byte            `json:"ldevid_priv_blob_b64"`
	AKPublic      []byte            `json:"ak_pub_blob_b64"`
	AKPrivate     []byte            `json:"ak_priv_blob_b64"`
	SRK           string            `json:"srk"`
	EKHashes      []string          `json:"ek_hashes"`
	EKHashesByAlg map[string]string `json:"ek_hashes_by_alg,omitempty"`
	RSAEKCert     bool              `json:"rsa_ek_cert"`
	AttestedAt    time.Time         `json:"attested_at"`
	Confirmed     bool              `json:"confirmed"`
}

type Status struct {
	Status       string    `json:"status"`
	AttestedAt   time.Time `json:"attested_at"`
	Node         string    `json:"node"`
	UUID         string    `json:"uuid,omitempty"`
	RSAEKCert    bool      `json:"rsa_ek_cert"`
	UpdatedAt    time.Time `json:"updated_at"`
	Class        string    `json:"class,omitempty"`
	Site         string    `json:"site,omitempty"`
	ConsumedAt   time.Time `json:"consumed_at,omitzero"`
	LDevIDSerial string    `json:"ldevid_serial,omitempty"`
}

const (
	StatusAttested    = "attested"
	StatusQuarantined = "quarantined"
)

const SRKECCHighRange = "ecc-p256-h2"

const (
	NVLDevIDCert uint32 = 0x01c90000
	NVLAKCert    uint32 = 0x01c90001
)
