package fleetboot

import (
	"bytes"
	"crypto/sha256"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"sort"
)

const (
	ADVLength   = 256 * 1024
	advMagic1   = 0x5a4b3c2d
	advMagic2   = 0xa5b4c3d2
	syslinuxADV = 2 * 512
)

const METADownloadURLCode = 0x0b

const MetaPartition = "META"

func unmarshalADV(b []byte) (map[uint8][]byte, error) {
	if len(b) != ADVLength {
		return nil, fmt.Errorf("an ADV block is %d bytes, not %d", len(b), ADVLength)
	}
	if binary.BigEndian.Uint32(b[0:4]) != advMagic1 || binary.BigEndian.Uint32(b[len(b)-4:]) != advMagic2 {
		return nil, errors.New("no ADV magic")
	}
	c := append([]byte{}, b...)
	want := append([]byte{}, c[len(c)-36:len(c)-4]...)
	copy(c[len(c)-36:len(c)-4], make([]byte, 32))
	if sum := sha256.Sum256(c); !bytes.Equal(sum[:], want) {
		return nil, errors.New("the ADV checksum does not match")
	}
	tags := map[uint8][]byte{}
	data := b[4 : len(b)-36]
	for len(data) >= 8 {
		tag := binary.BigEndian.Uint32(data[0:4])
		if tag == 0 {
			break
		}
		size := binary.BigEndian.Uint32(data[4:8])
		if uint64(len(data)) < uint64(size)+8 {
			return nil, fmt.Errorf("tag %d's value runs past the block", tag)
		}
		tags[uint8(tag)] = append([]byte{}, data[8:8+size]...)
		data = data[8+size:]
	}
	return tags, nil
}

func marshalADV(tags map[uint8][]byte) ([]byte, error) {
	b := make([]byte, ADVLength)
	binary.BigEndian.PutUint32(b[0:4], advMagic1)
	binary.BigEndian.PutUint32(b[len(b)-4:], advMagic2)
	keys := make([]uint8, 0, len(tags))
	for k := range tags {
		if k == 0 {
			return nil, errors.New("tag 0 marks the end and holds no value")
		}
		keys = append(keys, k)
	}
	sort.Slice(keys, func(i, j int) bool { return keys[i] < keys[j] })
	data := b[4 : len(b)-36]
	for _, k := range keys {
		v := tags[k]
		if len(v)+8 > len(data) {
			return nil, fmt.Errorf("the ADV overflows by %d bytes", len(v)+8-len(data))
		}
		binary.BigEndian.PutUint32(data[0:4], uint32(k))
		binary.BigEndian.PutUint32(data[4:8], uint32(len(v)))
		copy(data[8:], v)
		data = data[8+len(v):]
	}
	sum := sha256.Sum256(b)
	copy(b[len(b)-36:len(b)-4], sum[:])
	return b, nil
}

func readADV(r io.ReaderAt) map[uint8][]byte {
	b := make([]byte, ADVLength)
	for _, off := range []int64{0, ADVLength} {
		if _, err := r.ReadAt(b, off); err != nil {
			continue
		}
		if tags, err := unmarshalADV(b); err == nil {
			return tags
		}
	}
	return map[uint8][]byte{}
}

func SetMETA(rw interface {
	io.ReaderAt
	io.WriterAt
}, length int64, key uint8, value []byte) error {
	if length < 2*ADVLength+syslinuxADV {
		return fmt.Errorf("a %d-byte META partition holds no two ADV copies", length)
	}
	tags := readADV(rw)
	tags[key] = value
	block, err := marshalADV(tags)
	if err != nil {
		return err
	}
	for _, off := range []int64{0, ADVLength} {
		if _, err := rw.WriteAt(block, off); err != nil {
			return err
		}
	}
	return nil
}
