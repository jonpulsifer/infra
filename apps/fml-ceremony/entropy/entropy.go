package entropy

import (
	"crypto/hkdf"
	"crypto/sha256"
	"encoding/binary"
	"errors"
	"fmt"
)

const SeedLen = 32

const MinSources = 2

const DiceRolls = 100

const WitnessFloorBits = 128

const (
	mixSalt    = "fml-entropy-mix-v1"
	mixInfo    = "fml/master/v1"
	witnessTag = "fml-entropy-witness-v1"
)

type Source struct {
	Label string
	Bytes []byte
}

func appendFrame(dst []byte, s Source) []byte {
	dst = binary.BigEndian.AppendUint32(dst, uint32(len(s.Label)))
	dst = append(dst, s.Label...)
	dst = binary.BigEndian.AppendUint32(dst, uint32(len(s.Bytes)))
	return append(dst, s.Bytes...)
}

func Mix(sources []Source) ([]byte, error) {
	if len(sources) < MinSources {
		return nil, fmt.Errorf("entropy: %d sources, need at least %d", len(sources), MinSources)
	}
	var ikm []byte
	seen := make(map[string]bool, len(sources))
	for _, s := range sources {
		if s.Label == "" {
			return nil, errors.New("entropy: source with no label")
		}
		if seen[s.Label] {
			return nil, fmt.Errorf("entropy: duplicate source label %q", s.Label)
		}
		seen[s.Label] = true
		if err := check(s); err != nil {
			return nil, err
		}
		ikm = appendFrame(ikm, s)
	}
	return hkdf.Key(sha256.New, ikm, []byte(mixSalt), mixInfo, SeedLen)
}

func check(s Source) error {
	if len(s.Bytes) == 0 {
		return fmt.Errorf("entropy: source %q contributed nothing", s.Label)
	}
	if constant(s.Bytes, 0x00) || constant(s.Bytes, 0xff) {
		return fmt.Errorf("entropy: source %q returned %d constant bytes", s.Label, len(s.Bytes))
	}
	return nil
}

func constant(b []byte, v byte) bool {
	for _, c := range b {
		if c != v {
			return false
		}
	}
	return true
}

func Witness(s Source) []byte {
	sum := sha256.Sum256(appendFrame([]byte(witnessTag), s))
	return sum[:]
}

func Dice(rolls string) (Source, [6]int, error) {
	var tally [6]int
	if len(rolls) != DiceRolls {
		return Source{}, tally, fmt.Errorf("entropy: %d rolls, want exactly %d", len(rolls), DiceRolls)
	}
	for i := 0; i < len(rolls); i++ {
		c := rolls[i]
		if c < '1' || c > '6' {
			return Source{}, tally, fmt.Errorf("entropy: roll %d is %q, want a digit 1-6", i+1, c)
		}
		tally[c-'1']++
	}
	for face, n := range tally {
		if n == 0 {
			return Source{}, tally, fmt.Errorf("entropy: face %d never appeared in %d rolls, re-check the entry", face+1, DiceRolls)
		}
	}
	return Source{Label: "dice-d6", Bytes: []byte(rolls)}, tally, nil
}
