import { generateDependencyReport } from '@discordjs/voice';
import { DAVE_PROTOCOL_VERSION, DAVESession, VERSION } from '@snazzah/davey';
import {
  createOpusDecoder,
  createOpusEncoder,
  OPUS_FRAME_BYTES,
} from './opus.ts';
import { CHANNELS, SAMPLE_RATE, tone } from './playback.ts';

function fail(message: string): never {
  console.error(`smoke: ${message}`);
  process.exit(1);
}

const session = new DAVESession(DAVE_PROTOCOL_VERSION, '1', '1');
const keyPackage = session.getSerializedKeyPackage();
if (keyPackage.length === 0) fail('davey produced an empty key package');

const decoders = Array.from({ length: 4 }, () =>
  createOpusDecoder(SAMPLE_RATE, CHANNELS),
);
const encoders = Array.from({ length: 2 }, () =>
  createOpusEncoder(SAMPLE_RATE, CHANNELS),
);
const frame = tone(440, 20).subarray(0, OPUS_FRAME_BYTES);
if (frame.length !== OPUS_FRAME_BYTES) {
  fail(`tone frame is ${frame.length} bytes`);
}

let packet: Buffer = Buffer.alloc(0);
for (let round = 0; round < 3; round++) {
  for (const encoder of encoders) {
    packet = encoder.encode(frame);
    if (packet.length === 0) fail('opus encoder produced an empty packet');
    for (const decoder of decoders) {
      const decoded = decoder.decode(packet);
      if (decoded.length !== OPUS_FRAME_BYTES) {
        fail(
          `opus round trip gave ${packet.length}B packet, ${decoded.length}B pcm`,
        );
      }
    }
  }
}
for (const decoder of decoders) decoder.delete();

console.log(
  JSON.stringify({
    davey: VERSION,
    daveProtocol: DAVE_PROTOCOL_VERSION,
    keyPackageBytes: keyPackage.length,
    opusPacketBytes: packet.length,
  }),
);
console.log(generateDependencyReport());
