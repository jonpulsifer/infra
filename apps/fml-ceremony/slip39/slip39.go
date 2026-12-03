package slip39

import (
	"crypto/hkdf"
	"crypto/hmac"
	"crypto/pbkdf2"
	"crypto/sha256"
	"crypto/subtle"
	_ "embed"
	"encoding/binary"
	"encoding/hex"
	"fmt"
	"strings"
	"sync"
)

const (
	radix          = 1024
	radixBits      = 10
	idBits         = 15
	checksumLen    = 3
	metadataBits   = 40
	digestLen      = 4
	secretIndex    = 255
	digestIndex    = 254
	maxShares      = 16
	minStrength    = 128
	baseIterations = 2500
)

//go:embed wordlist.txt
var wordlistFile string

const wordlistSHA256 = "bcc4555340332d169718aed8bf31dd9d5248cb7da6e5d355140ef4f1e601eec3"

type lists struct {
	words []string
	index map[string]int
}

var wordlist = sync.OnceValues(func() (*lists, error) {
	sum := sha256.Sum256([]byte(wordlistFile))
	if got := hex.EncodeToString(sum[:]); got != wordlistSHA256 {
		return nil, fmt.Errorf("slip39: wordlist SHA-256 is %s, want %s", got, wordlistSHA256)
	}
	words := strings.Split(strings.TrimSuffix(wordlistFile, "\n"), "\n")
	if len(words) != radix {
		return nil, fmt.Errorf("slip39: wordlist has %d entries, want %d", len(words), radix)
	}
	idx := make(map[string]int, radix)
	for i, w := range words {
		idx[w] = i
	}
	return &lists{words: words, index: idx}, nil
})

func rs1024Polymod(values []int) uint32 {
	gen := [10]uint32{0xe0e040, 0x1c1c080, 0x3838100, 0x7070200, 0xe0e0009,
		0x1c0c2412, 0x38086c24, 0x3090fc48, 0x21b1f890, 0x3f3f120}
	chk := uint32(1)
	for _, v := range values {
		b := chk >> 20
		chk = (chk&0xfffff)<<10 ^ uint32(v)
		for i := 0; i < 10; i++ {
			if (b>>i)&1 == 1 {
				chk ^= gen[i]
			}
		}
	}
	return chk
}

func customization(ext bool) []int {
	s := "shamir"
	if ext {
		s = "shamir_extendable"
	}
	out := make([]int, len(s))
	for i := 0; i < len(s); i++ {
		out[i] = int(s[i])
	}
	return out
}

func rs1024Verify(ext bool, data []int) bool {
	return rs1024Polymod(append(customization(ext), data...)) == 1
}

func rs1024Create(ext bool, data []int) []int {
	values := append(customization(ext), data...)
	polymod := rs1024Polymod(append(values, 0, 0, 0)) ^ 1
	out := make([]int, checksumLen)
	for i := 0; i < checksumLen; i++ {
		out[i] = int(polymod>>(radixBits*(2-i))) & (radix - 1)
	}
	return out
}

type bitCursor struct {
	words []int
	pos   int
}

func (c *bitCursor) read(n int) uint32 {
	var v uint32
	for i := 0; i < n; i++ {
		p := c.pos + i
		v = v<<1 | uint32(c.words[p/radixBits]>>(radixBits-1-p%radixBits))&1
	}
	c.pos += n
	return v
}

func (c *bitCursor) write(v uint32, n int) {
	for i := n - 1; i >= 0; i-- {
		p := c.pos
		for p/radixBits >= len(c.words) {
			c.words = append(c.words, 0)
		}
		c.words[p/radixBits] |= int(v>>i&1) << (radixBits - 1 - p%radixBits)
		c.pos++
	}
}

type share struct {
	id    uint16
	ext   bool
	e     uint8
	group uint8
	gt    uint8
	gc    uint8
	index uint8
	t     uint8
	value []byte
}

func checkCommonFields(shares []share) error {
	first := shares[0]
	for _, s := range shares[1:] {
		switch {
		case s.id != first.id:
			return fmt.Errorf("slip39: mismatched identifier — these shares are from different sets")
		case s.ext != first.ext:
			return fmt.Errorf("slip39: mismatched extendable flag")
		case s.e != first.e:
			return fmt.Errorf("slip39: mismatched iteration exponent")
		case s.gt != first.gt:
			return fmt.Errorf("slip39: mismatched group threshold")
		case s.gc != first.gc:
			return fmt.Errorf("slip39: mismatched group count")
		case len(s.value) != len(first.value):
			return fmt.Errorf("slip39: mismatched share length")
		}
	}
	return nil
}

func decodeShare(mnemonic string) (share, error) {
	wl, err := wordlist()
	if err != nil {
		return share{}, err
	}
	words := strings.Fields(mnemonic)
	data := make([]int, len(words))
	for i, w := range words {
		idx, ok := wl.index[strings.ToLower(w)]
		if !ok {
			return share{}, fmt.Errorf("slip39: %q is not in the wordlist", w)
		}
		data[i] = idx
	}
	if len(data)*radixBits < metadataBits+minStrength+checksumLen*radixBits {
		return share{}, fmt.Errorf("slip39: mnemonic has %d words, too short to carry a share", len(data))
	}
	if !rs1024Verify(peekExt(data), data) {
		return share{}, fmt.Errorf("slip39: invalid checksum")
	}
	c := &bitCursor{words: data}
	var s share
	s.id = uint16(c.read(idBits))
	s.ext = c.read(1) == 1
	s.e = uint8(c.read(4))
	s.group = uint8(c.read(4))
	s.gt = uint8(c.read(4)) + 1
	s.gc = uint8(c.read(4)) + 1
	s.index = uint8(c.read(4))
	s.t = uint8(c.read(4)) + 1

	paddedBits := len(data)*radixBits - metadataBits - checksumLen*radixBits
	padding := paddedBits % 16
	if padding > 8 {
		return share{}, fmt.Errorf("slip39: mnemonic has %d words, which is not a valid share length", len(data))
	}
	if c.read(padding) != 0 {
		return share{}, fmt.Errorf("slip39: non-zero padding")
	}
	valueBits := paddedBits - padding
	if valueBits < minStrength {
		return share{}, fmt.Errorf("slip39: share value is %d bits, minimum %d", valueBits, minStrength)
	}
	s.value = make([]byte, valueBits/8)
	for i := range s.value {
		s.value[i] = byte(c.read(8))
	}
	return s, nil
}

func peekExt(data []int) bool {
	c := &bitCursor{words: data, pos: idBits}
	return c.read(1) == 1
}

func encodeShare(s share) (string, error) {
	wl, err := wordlist()
	if err != nil {
		return "", err
	}
	valueBits := len(s.value) * 8
	padding := (radixBits - valueBits%radixBits) % radixBits
	c := &bitCursor{}
	c.write(uint32(s.id), idBits)
	c.write(boolBit(s.ext), 1)
	c.write(uint32(s.e), 4)
	c.write(uint32(s.group), 4)
	c.write(uint32(s.gt-1), 4)
	c.write(uint32(s.gc-1), 4)
	c.write(uint32(s.index), 4)
	c.write(uint32(s.t-1), 4)
	c.write(0, padding)
	for _, b := range s.value {
		c.write(uint32(b), 8)
	}
	data := append(c.words, rs1024Create(s.ext, c.words)...)
	words := make([]string, len(data))
	for i, d := range data {
		words[i] = wl.words[d]
	}
	return strings.Join(words, " "), nil
}

func boolBit(b bool) uint32 {
	if b {
		return 1
	}
	return 0
}

func roundFunction(i byte, passphrase string, e uint8, salt, r []byte) ([]byte, error) {
	return pbkdf2.Key(sha256.New, string([]byte{i})+passphrase,
		append(append([]byte{}, salt...), r...), baseIterations<<e, len(r))
}

func saltPrefix(id uint16, ext bool) []byte {
	if ext {
		return nil
	}
	return binary.BigEndian.AppendUint16([]byte("shamir"), id)
}

func crypt(ms []byte, passphrase string, e uint8, id uint16, ext bool, forward bool) ([]byte, error) {
	half := len(ms) / 2
	l := append([]byte{}, ms[:half]...)
	r := append([]byte{}, ms[half:]...)
	salt := saltPrefix(id, ext)
	for n := 0; n < 4; n++ {
		i := byte(n)
		if !forward {
			i = byte(3 - n)
		}
		f, err := roundFunction(i, passphrase, e, salt, r)
		if err != nil {
			return nil, err
		}
		next := make([]byte, half)
		subtle.XORBytes(next, l, f)
		l, r = r, next
	}
	return append(r, l...), nil
}

func splitSecret(threshold, count int, secret, random []byte) ([][]byte, error) {
	if threshold <= 0 || threshold > count || count > maxShares {
		return nil, fmt.Errorf("slip39: %d-of-%d is out of range", threshold, count)
	}
	if len(secret)*8 < minStrength || len(secret)%2 != 0 {
		return nil, fmt.Errorf("slip39: secret is %d octets, want at least %d and a whole number of 16-bit units", len(secret), minStrength/8)
	}
	if threshold == 1 {
		out := make([][]byte, count)
		for i := range out {
			out[i] = append([]byte{}, secret...)
		}
		return out, nil
	}
	n := len(secret)
	want := (n - digestLen) + (threshold-2)*n
	if len(random) != want {
		return nil, fmt.Errorf("slip39: %d random octets supplied, need %d", len(random), want)
	}
	r := random[:n-digestLen]
	rest := random[n-digestLen:]

	mac := hmac.New(sha256.New, r)
	mac.Write(secret)
	digest := append(mac.Sum(nil)[:digestLen], r...)

	xs := make([]byte, 0, threshold)
	ys := make([][]byte, 0, threshold)
	out := make([][]byte, count)
	for i := 0; i < threshold-2; i++ {
		y := append([]byte{}, rest[i*n:(i+1)*n]...)
		out[i] = y
		xs = append(xs, byte(i))
		ys = append(ys, y)
	}
	xs = append(xs, digestIndex, secretIndex)
	ys = append(ys, digest, secret)
	for i := threshold - 2; i < count; i++ {
		out[i] = interpolate(byte(i), xs, ys)
	}
	return out, nil
}

func recoverSecret(threshold int, xs []byte, ys [][]byte) ([]byte, error) {
	if threshold == 1 {
		return append([]byte{}, ys[0]...), nil
	}
	secret := interpolate(secretIndex, xs, ys)
	digest := interpolate(digestIndex, xs, ys)
	r := digest[digestLen:]
	mac := hmac.New(sha256.New, r)
	mac.Write(secret)
	if !hmac.Equal(mac.Sum(nil)[:digestLen], digest[:digestLen]) {
		return nil, fmt.Errorf("slip39: invalid digest — these shares do not belong together")
	}
	return secret, nil
}

const (
	splitSalt = "fml-slip39-split-v1"
)

func checkSplitParams(secret []byte, threshold, count int) error {
	if threshold <= 0 || threshold > count || count > maxShares {
		return fmt.Errorf("slip39: %d-of-%d is out of range (1..%d)", threshold, count, maxShares)
	}
	if threshold == 1 && count > 1 {
		return fmt.Errorf("slip39: 1-of-%d hands the whole secret to every holder", count)
	}
	if len(secret)*8 < minStrength || len(secret)%2 != 0 {
		return fmt.Errorf("slip39: secret is %d octets, want at least %d and a whole number of 16-bit units", len(secret), minStrength/8)
	}
	return nil
}

func splitStream(secret []byte, threshold, count int) ([]byte, error) {
	n := len(secret)
	need := 2 + (n - digestLen) + max(threshold-2, 0)*n
	return hkdf.Key(sha256.New, secret, []byte(splitSalt),
		fmt.Sprintf("%d-of-%d", threshold, count), need)
}

func identifierFrom(stream []byte) uint16 {
	return binary.BigEndian.Uint16(stream[:2]) & (1<<idBits - 1)
}

func Identifier(secret []byte, threshold, count int) (uint16, error) {
	if err := checkSplitParams(secret, threshold, count); err != nil {
		return 0, err
	}
	stream, err := splitStream(secret, threshold, count)
	if err != nil {
		return 0, err
	}
	return identifierFrom(stream), nil
}

func Split(secret []byte, threshold, count int, passphrase string) ([]string, error) {
	if err := checkSplitParams(secret, threshold, count); err != nil {
		return nil, err
	}
	for i := 0; i < len(passphrase); i++ {
		if passphrase[i] < 32 || passphrase[i] > 126 {
			return nil, fmt.Errorf("slip39: passphrase must be printable ASCII")
		}
	}
	stream, err := splitStream(secret, threshold, count)
	if err != nil {
		return nil, err
	}
	id := identifierFrom(stream)
	const ext = true

	ems, err := crypt(secret, passphrase, 0, id, ext, true)
	if err != nil {
		return nil, err
	}
	values, err := splitSecret(threshold, count, ems, stream[2:])
	if err != nil {
		return nil, err
	}
	out := make([]string, count)
	for i, v := range values {
		out[i], err = encodeShare(share{
			id: id, ext: ext, e: 0,
			group: 0, gt: 1, gc: 1,
			index: uint8(i), t: uint8(threshold),
			value: v,
		})
		if err != nil {
			return nil, err
		}
	}
	return out, nil
}

func Combine(mnemonics []string, passphrase string) ([]byte, error) {
	if len(mnemonics) == 0 {
		return nil, fmt.Errorf("slip39: no mnemonics")
	}
	shares := make([]share, 0, len(mnemonics))
	for _, m := range mnemonics {
		s, err := decodeShare(m)
		if err != nil {
			return nil, err
		}
		shares = append(shares, s)
	}
	first := shares[0]
	if err := checkCommonFields(shares); err != nil {
		return nil, err
	}
	if first.gc < first.gt {
		return nil, fmt.Errorf("slip39: group count %d is below group threshold %d", first.gc, first.gt)
	}

	type group struct {
		t   uint8
		xs  []byte
		ys  [][]byte
		set map[uint8]bool
	}
	groups := map[uint8]*group{}
	order := []uint8{}
	for _, s := range shares {
		g, ok := groups[s.group]
		if !ok {
			g = &group{t: s.t, set: map[uint8]bool{}}
			groups[s.group] = g
			order = append(order, s.group)
		}
		if g.t != s.t {
			return nil, fmt.Errorf("slip39: mismatched member threshold within group %d", s.group)
		}
		if g.set[s.index] {
			return nil, fmt.Errorf("slip39: duplicate member index %d in group %d", s.index, s.group)
		}
		g.set[s.index] = true
		g.xs = append(g.xs, s.index)
		g.ys = append(g.ys, s.value)
	}
	if len(groups) != int(first.gt) {
		return nil, fmt.Errorf("slip39: %d group(s) supplied, need exactly %d", len(groups), first.gt)
	}

	gxs := make([]byte, 0, len(order))
	gys := make([][]byte, 0, len(order))
	for _, gi := range order {
		g := groups[gi]
		if len(g.xs) != int(g.t) {
			return nil, fmt.Errorf("slip39: group %d has %d share(s), needs exactly %d", gi, len(g.xs), g.t)
		}
		v, err := recoverSecret(int(g.t), g.xs, g.ys)
		if err != nil {
			return nil, err
		}
		gxs = append(gxs, gi)
		gys = append(gys, v)
	}
	ems, err := recoverSecret(int(first.gt), gxs, gys)
	if err != nil {
		return nil, err
	}
	return crypt(ems, passphrase, first.e, first.id, first.ext, false)
}

func Recover(mnemonics []string, passphrase string) ([]byte, error) {
	if len(mnemonics) == 0 {
		return nil, fmt.Errorf("slip39: no mnemonics")
	}
	shares := make([]share, 0, len(mnemonics))
	for _, m := range mnemonics {
		s, err := decodeShare(m)
		if err != nil {
			return nil, err
		}
		shares = append(shares, s)
	}
	if err := checkCommonFields(shares); err != nil {
		return nil, err
	}
	byGroup := map[uint8][]int{}
	var order []uint8
	seen := map[[2]uint8]bool{}
	for i, s := range shares {
		key := [2]uint8{s.group, s.index}
		if seen[key] {
			continue
		}
		seen[key] = true
		if _, ok := byGroup[s.group]; !ok {
			order = append(order, s.group)
		}
		byGroup[s.group] = append(byGroup[s.group], i)
	}
	gt := int(shares[0].gt)
	if len(order) < gt {
		return nil, fmt.Errorf("slip39: %d group(s) supplied, need at least %d", len(order), gt)
	}
	var quorum []string
	var surplus []share
	for gi, group := range order {
		members := byGroup[group]
		t := int(shares[members[0]].t)
		if gi >= gt {
			return nil, fmt.Errorf("slip39: %d group(s) supplied, need exactly %d", len(order), gt)
		}
		if len(members) < t {
			return nil, fmt.Errorf("slip39: group %d has %d share(s), needs %d", group, len(members), t)
		}
		for _, i := range members[:t] {
			quorum = append(quorum, mnemonics[i])
		}
		for _, i := range members[t:] {
			surplus = append(surplus, shares[i])
		}
	}
	secret, err := Combine(quorum, passphrase)
	if err != nil {
		return nil, err
	}
	if len(surplus) > 0 {
		if err := checkSurplus(shares, surplus); err != nil {
			return nil, err
		}
	}
	return secret, nil
}

func checkSurplus(all []share, surplus []share) error {
	quorumOf := map[uint8]struct {
		xs []byte
		ys [][]byte
		t  int
	}{}
	for _, s := range all {
		q := quorumOf[s.group]
		q.t = int(s.t)
		if len(q.xs) < q.t {
			q.xs = append(q.xs, s.index)
			q.ys = append(q.ys, s.value)
		}
		quorumOf[s.group] = q
	}
	for _, s := range surplus {
		q := quorumOf[s.group]
		if q.t == 1 {
			if subtle.ConstantTimeCompare(s.value, q.ys[0]) != 1 {
				return fmt.Errorf("slip39: share %d of group %d disagrees with the others", s.index, s.group)
			}
			continue
		}
		want := interpolate(s.index, q.xs, q.ys)
		if subtle.ConstantTimeCompare(want, s.value) != 1 {
			return fmt.Errorf("slip39: share %d of group %d does not lie on the same polynomial as the rest — wrong or mis-stamped plate", s.index, s.group)
		}
	}
	return nil
}
