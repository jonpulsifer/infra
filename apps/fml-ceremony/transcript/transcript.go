package transcript

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/jonpulsifer/infra/apps/fml-ceremony/jcs"
)

const Schema = "fml-ceremony/transcript/v1"

const (
	StepOpen        = "open"
	StepEntropy     = "entropy"
	StepShards      = "shards"
	StepLeaf        = "leaf"
	StepCertificate = "certificate"
	StepReserved    = "reserved"
	StepClose       = "close"
)

const genesis = "0000000000000000000000000000000000000000000000000000000000000000"

const shardCheckTag = "fml-shard-check-v1"

func ShardCheck(secret []byte) string {
	sum := sha256.Sum256(append([]byte(shardCheckTag), secret...))
	return hex.EncodeToString(sum[:])
}

type Open struct {
	Notes                string `json:"notes"`
	SpecSHA256           string `json:"spec_sha256"`
	VCSRef               string `json:"vcs_ref"`
	Platform             string `json:"platform"`
	Toolchain            string `json:"toolchain"`
	Build                string `json:"build"`
	BinarySHA256         string `json:"binary_sha256"`
	ImageRef             string `json:"image_ref"`
	ImageSHA256          string `json:"image_sha256"`
	Hardware             string `json:"hardware"`
	Witnesses            int    `json:"witnesses"`
	SignerIdentity       string `json:"signer_identity"`
	SignerSSHFingerprint string `json:"signer_ssh_fingerprint"`
	SignatureNamespace   string `json:"signature_namespace"`
	AllowedSigners       string `json:"allowed_signers"`
	PinnedTime           string `json:"pinned_time"`
}

type Source struct {
	Label          string `json:"label"`
	Bytes          int    `json:"bytes"`
	MinEntropyBits int    `json:"min_entropy_bits"`
	WitnessSHA256  string `json:"witness_sha256,omitempty"`
	Tally          []int  `json:"tally,omitempty"`
}

type Entropy struct {
	Mix     string   `json:"mix"`
	Sources []Source `json:"sources"`
}

type Shards struct {
	Secret            string `json:"secret"`
	Encoding          string `json:"encoding"`
	Threshold         int    `json:"threshold"`
	Shares            int    `json:"shares"`
	Extendable        bool   `json:"extendable"`
	IterationExponent int    `json:"iteration_exponent"`
	Identifier        int    `json:"identifier"`
	CheckSHA256       string `json:"check_sha256"`
}

type Leaf struct {
	Path      string `json:"path"`
	KeyType   string `json:"key_type"`
	Public    string `json:"public,omitempty"`
	Recipient string `json:"recipient,omitempty"`
	Words     int    `json:"words,omitempty"`
}

type Certificate struct {
	Role    string `json:"role"`
	KeyPath string `json:"key_path"`
	SHA256  string `json:"sha256"`
	DER     string `json:"der"`
}

type Reserved struct {
	Names []string `json:"names"`
}

type Close struct {
	Outcome      string   `json:"outcome"`
	Attestations []string `json:"attestations"`
}

type Transcript struct {
	ceremony string
	entries  []json.RawMessage
	digest   string
}

func New(ceremony string) *Transcript {
	return &Transcript{ceremony: ceremony, digest: genesis}
}

func (t *Transcript) Digest() string { return t.digest }

func (t *Transcript) Append(step string, body any) (string, error) {
	if step == "" {
		return "", errors.New("transcript: entry with no step")
	}
	c, err := jcs.Marshal(map[string]any{
		"seq":  len(t.entries),
		"step": step,
		"prev": t.digest,
		"body": body,
	})
	if err != nil {
		return "", fmt.Errorf("transcript: %w", err)
	}
	sum := sha256.Sum256(c)
	t.digest = hex.EncodeToString(sum[:])
	t.entries = append(t.entries, c)
	return t.digest, nil
}

func (t *Transcript) Bytes() ([]byte, error) {
	if len(t.entries) == 0 {
		return nil, errors.New("transcript: no entries")
	}
	return jcs.Marshal(map[string]any{
		"schema":   Schema,
		"ceremony": t.ceremony,
		"entries":  t.entries,
	})
}
