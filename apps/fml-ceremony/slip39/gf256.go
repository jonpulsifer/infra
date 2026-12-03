package slip39

func gmul(a, b byte) byte {
	var p byte
	for i := 0; i < 8; i++ {
		p ^= a & -(b & 1)
		hi := -(a >> 7)
		a <<= 1
		a ^= 0x1b & hi
		b >>= 1
	}
	return p
}

func ginv(a byte) byte {
	r := byte(1)
	for _, bit := range [8]byte{1, 1, 1, 1, 1, 1, 1, 0} {
		r = gmul(r, r)
		if bit == 1 {
			r = gmul(r, a)
		}
	}
	return r
}

func interpolate(x byte, xs []byte, ys [][]byte) []byte {
	n := len(ys[0])
	out := make([]byte, n)
	for i := range xs {
		num, den := byte(1), byte(1)
		for j := range xs {
			if i == j {
				continue
			}
			num = gmul(num, x^xs[j])
			den = gmul(den, xs[i]^xs[j])
		}
		coeff := gmul(num, ginv(den))
		for k := 0; k < n; k++ {
			out[k] ^= gmul(ys[i][k], coeff)
		}
	}
	return out
}
