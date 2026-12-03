package verifier

import "encoding/json"

type VerificationRequest struct {
	Version      string       `json:"version"`
	Artifact     Artifact     `json:"artifact"`
	Provenance   Provenance   `json:"provenance"`
	Expectations Expectations `json:"expectations"`
}

type Artifact struct {
	Digest string   `json:"digest"`
	Refs   []string `json:"refs,omitempty"`
}

type Provenance struct {
	Statement    json.RawMessage `json:"statement"`
	Signature    string          `json:"signature,omitempty"`
	ClaimedLevel int             `json:"claimedLevel"`
}

type Expectations struct {
	Backend           string `json:"backend"`
	ExpectedBuilderID string `json:"expectedBuilderId"`
	BuilderPublicKey  string `json:"builderPublicKey,omitempty"`
	MinimumLevel      int    `json:"minimumLevel"`
	MaximumLevel      int    `json:"maximumLevel"`
	SourceURI         string `json:"sourceUri"`
	BundleDigest      string `json:"bundleDigest"`
}

type VerificationResponse struct {
	Version    string                       `json:"version"`
	OK         bool                         `json:"ok"`
	Code       string                       `json:"code,omitempty"`
	Message    string                       `json:"message,omitempty"`
	Assessment *BackendProvenanceAssessment `json:"assessment,omitempty"`
}

type BackendProvenanceAssessment struct {
	ArtifactDigest string          `json:"artifactDigest"`
	BundleDigest   string          `json:"bundleDigest"`
	Backend        string          `json:"backend"`
	BuilderID      string          `json:"builderId"`
	SLSAVersion    string          `json:"slsaVersion"`
	AchievedLevel  int             `json:"achievedLevel"`
	VerifiedAt     string          `json:"verifiedAt"`
	Envelope       json.RawMessage `json:"envelope"`
}

type SignRequest struct {
	Version  string   `json:"version"`
	Artifact Artifact `json:"artifact"`
	Key      string   `json:"key"`
}

type SignResponse struct {
	Version   string         `json:"version"`
	OK        bool           `json:"ok"`
	Code      string         `json:"code,omitempty"`
	Message   string         `json:"message,omitempty"`
	Signature *CoreSignature `json:"signature,omitempty"`
}

type CoreSignature struct {
	ArtifactDigest string          `json:"artifactDigest"`
	Signer         string          `json:"signer"`
	Format         string          `json:"format"`
	Bundle         json.RawMessage `json:"bundle"`
	SignedAt       string          `json:"signedAt"`
}
