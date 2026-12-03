package client

import (
	"encoding/binary"
	"fmt"
	"io"
	"strings"

	"github.com/google/go-tpm/legacy/tpm2"
	"github.com/google/go-tpm/tpm2/transport"
)

type TPMReport struct {
	Manufacturer, Vendor, Firmware, Spec string
	Intake                               []*EK
	IntakeErr                            error
	IntakeNote                           string
	Profiles                             []ProfileReport
	HighRange                            []uint32
	HighRangeErr                         error
}

type ProfileReport struct {
	Alg, Name             string
	Cert, Template, Nonce NVState
	EK                    *EK
	Err                   error
}

type NVState struct {
	Index   uint32
	Defined bool
	Size    int
	Err     error
}

func Inspect(rw io.ReadWriter) (*TPMReport, error) {
	r, err := tpmIdentity(rw)
	if err != nil {
		return nil, err
	}
	r.Intake, r.IntakeErr = DiscoverEKs(rw)
	if r.IntakeErr == nil {
		r.IntakeNote = HighRangeNote(rw, r.Intake)
	}
	tpm := transport.FromReadWriter(rw)
	for _, p := range ekProfiles {
		pr := ProfileReport{Alg: p.alg, Name: p.name, Cert: probeNV(tpm, p.cert), Template: probeNV(tpm, p.template), Nonce: probeNV(tpm, p.nonce)}
		pr.EK, pr.Err = DiscoverEK(rw, p.alg)
		r.Profiles = append(r.Profiles, pr)
	}
	r.HighRange, r.HighRangeErr = HighRangeEKCerts(rw)
	return r, nil
}

func probeNV(tpm transport.TPM, index uint32) NVState {
	_, pub, err := nvPublic(tpm, index)
	s := NVState{Index: index, Defined: pub != nil, Err: err}
	if pub != nil {
		s.Size = int(pub.DataSize)
	}
	return s
}

func tpmIdentity(rw io.ReadWriter) (*TPMReport, error) {
	vals, _, err := tpm2.GetCapability(rw, tpm2.CapabilityTPMProperties, uint32(tpm2.FirmwareVersion2-tpm2.FamilyIndicator+1), uint32(tpm2.FamilyIndicator))
	if err != nil {
		return nil, fmt.Errorf("read the TPM's properties: %w", err)
	}
	props := map[tpm2.TPMProp]uint32{}
	for _, v := range vals {
		if p, ok := v.(tpm2.TaggedProperty); ok {
			props[p.Tag] = p.Value
		}
	}
	fw1, fw2 := props[tpm2.FirmwareVersion1], props[tpm2.FirmwareVersion2]
	rev := props[tpm2.SpecRevision]
	return &TPMReport{
		Manufacturer: propString(props[tpm2.Manufacturer]),
		Vendor:       propString(props[tpm2.VendorString1], props[tpm2.VendorString2], props[tpm2.VendorString3], props[tpm2.VendorString4]),
		Firmware:     fmt.Sprintf("%d.%d.%d.%d", fw1>>16, fw1&0xffff, fw2>>16, fw2&0xffff),
		Spec:         fmt.Sprintf("family %s level %d revision %d.%02d", propString(props[tpm2.FamilyIndicator]), props[tpm2.SpecLevel], rev/100, rev%100),
	}, nil
}

func propString(vals ...uint32) string {
	var b []byte
	for _, v := range vals {
		b = binary.BigEndian.AppendUint32(b, v)
	}
	return strings.TrimSpace(strings.ReplaceAll(string(b), "\x00", ""))
}
