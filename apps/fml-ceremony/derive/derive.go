package derive

import (
	"crypto/hkdf"
	"crypto/sha256"
	"errors"
	"fmt"
)

const SeedLen = 32

const (
	saltMaster = "fml-derive-master"
	saltBranch = "fml-derive-branch"
)

func Branch(masterSeed []byte, branchPath string) ([]byte, error) {
	if len(masterSeed) != SeedLen {
		return nil, fmt.Errorf("derive: master seed is %d octets, want %d", len(masterSeed), SeedLen)
	}
	if err := CheckBranchPath(branchPath); err != nil {
		return nil, err
	}
	prk, err := branchPRK(masterSeed)
	if err != nil {
		return nil, err
	}
	return hkdf.Expand(sha256.New, prk, branchPath, SeedLen)
}

func Leaf(branchSecret []byte, branchPath, leafPath string, length int) ([]byte, error) {
	if len(branchSecret) != SeedLen {
		return nil, fmt.Errorf("derive: branch secret is %d octets, want %d", len(branchSecret), SeedLen)
	}
	if err := CheckLeafPath(branchPath, leafPath); err != nil {
		return nil, err
	}
	if length <= 0 {
		return nil, fmt.Errorf("derive: leaf %q length %d", leafPath, length)
	}
	prk, err := leafPRK(branchSecret)
	if err != nil {
		return nil, err
	}
	return hkdf.Expand(sha256.New, prk, leafPath, length)
}

func branchPRK(masterSeed []byte) ([]byte, error) {
	return hkdf.Extract(sha256.New, masterSeed, []byte(saltMaster))
}

func leafPRK(branchSecret []byte) ([]byte, error) {
	return hkdf.Extract(sha256.New, branchSecret, []byte(saltBranch))
}

func CheckCeremonyMaster(masterSeed []byte) error {
	if len(masterSeed) != SeedLen {
		return fmt.Errorf("derive: master seed is %d octets, want %d", len(masterSeed), SeedLen)
	}
	if constant(masterSeed, 0x00) || constant(masterSeed, 0xff) {
		return errors.New("derive: master seed is a constant — entropy collection failed")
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
