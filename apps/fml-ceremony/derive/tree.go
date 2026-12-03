package derive

import (
	"crypto/ed25519"
	"fmt"
	"strings"
)

type KeyType string

const (
	KeyEd25519 KeyType = "ed25519"
	KeyAge     KeyType = "x25519-age"
	KeyBIP39   KeyType = "bip39"
)

type LeafDecl struct {
	Path   string
	Branch string
	Type   KeyType
	L      int
}

var (
	MintedBranches   = []string{"fml/infra/v1", "fml/wallet/v1"}
	ReservedBranches = []string{"fml/kms", "fml/ssh"}
)

var V1Tree = []LeafDecl{
	{Path: "fml/infra/v1/pki/root/v1", Branch: "fml/infra/v1", Type: KeyEd25519, L: 32},
	{Path: "fml/infra/v1/pki/intermediate/v1", Branch: "fml/infra/v1", Type: KeyEd25519, L: 32},
	{Path: "fml/infra/v1/age/operator/v1", Branch: "fml/infra/v1", Type: KeyAge, L: 32},
	{Path: "fml/wallet/v1/cold/v1", Branch: "fml/wallet/v1", Type: KeyBIP39, L: 32},
}

func Declared(leafPath string) (LeafDecl, error) {
	for _, r := range ReservedBranches {
		if leafPath == r || strings.HasPrefix(leafPath, r+"/") {
			return LeafDecl{}, fmt.Errorf("derive: %q is under reserved branch %q, which mints nothing", leafPath, r)
		}
	}
	for _, d := range V1Tree {
		if d.Path == leafPath {
			return d, nil
		}
	}
	return LeafDecl{}, fmt.Errorf("derive: %q is not declared in the v1 tree", leafPath)
}

type Material struct {
	Leaf      LeafDecl
	OKM       []byte
	Ed25519   ed25519.PrivateKey
	Identity  string
	Recipient string
	Mnemonic  string
}

func MintLeaf(branchSecret []byte, branchPath, leafPath string) (Material, error) {
	decl, err := Declared(leafPath)
	if err != nil {
		return Material{}, err
	}
	if decl.Branch != branchPath {
		return Material{}, fmt.Errorf("derive: leaf %q belongs to branch %q, not %q", leafPath, decl.Branch, branchPath)
	}
	okm, err := Leaf(branchSecret, decl.Branch, decl.Path, decl.L)
	if err != nil {
		return Material{}, err
	}
	m := Material{Leaf: decl, OKM: okm}
	switch decl.Type {
	case KeyEd25519:
		m.Ed25519, err = Ed25519FromOKM(okm)
	case KeyAge:
		m.Identity, m.Recipient, err = AgeFromOKM(okm)
	case KeyBIP39:
		m.Mnemonic, err = MnemonicFromEntropy(okm)
	default:
		err = fmt.Errorf("derive: leaf %q has unknown key type %q", decl.Path, decl.Type)
	}
	if err != nil {
		return Material{}, err
	}
	return m, nil
}

func MintFromMaster(masterSeed []byte, leafPath string) (Material, error) {
	decl, err := Declared(leafPath)
	if err != nil {
		return Material{}, err
	}
	secret, err := Branch(masterSeed, decl.Branch)
	if err != nil {
		return Material{}, err
	}
	return MintLeaf(secret, decl.Branch, leafPath)
}
