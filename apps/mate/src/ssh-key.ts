const BEGIN = '-----BEGIN OPENSSH PRIVATE KEY-----';
const END = '-----END OPENSSH PRIVATE KEY-----';
const MAGIC = Buffer.from('openssh-key-v1\0');

export function opensshKey(pem: string): string {
  const lines = pem.trim().split(/\r?\n/);
  if (lines.shift() !== BEGIN || lines.pop() !== END) {
    throw new Error('expected an OpenSSH private key');
  }
  const blob = Buffer.from(lines.join(''), 'base64');
  if (!blob.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new Error('invalid OpenSSH private key');
  }
  let offset = MAGIC.length;
  function uint32() {
    if (offset + 4 > blob.length) throw new Error('truncated OpenSSH key');
    const value = blob.readUInt32BE(offset);
    offset += 4;
    return value;
  }
  function readString() {
    const length = uint32();
    if (offset + length > blob.length) throw new Error('truncated OpenSSH key');
    const value = blob.subarray(offset, offset + length);
    offset += length;
    return value;
  }
  if (
    readString().toString() !== 'none' ||
    readString().toString() !== 'none' ||
    readString().length !== 0 ||
    uint32() !== 1
  ) {
    throw new Error('expected a single unencrypted OpenSSH key');
  }
  const publicKey = readString();
  if (!publicKey.subarray(0, 11).equals(Buffer.from('\0\0\0\x07ssh-rsa'))) {
    throw new Error('expected an RSA OpenSSH key');
  }
  if (!readString().length || offset !== blob.length) {
    throw new Error('invalid OpenSSH private key payload');
  }
  return [BEGIN, ...lines, END, ''].join('\n');
}
