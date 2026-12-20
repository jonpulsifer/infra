import { readFileSync } from 'node:fs';
import { Duplex } from 'node:stream';
import { createSecureContext, TLSSocket } from 'node:tls';

export async function secureStdio() {
  try {
    const secureContext = createSecureContext({
      cert: readFileSync('/run/mate-hands/tls/tls.crt'),
      key: readFileSync('/run/mate-hands/tls/tls.key'),
      minVersion: 'TLSv1.2',
    });
    const transport = pipePair(process.stdin, process.stdout);
    const channel = new TLSSocket(transport, { isServer: true, secureContext });
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(), 10000);
      channel.once('secure', () => {
        clearTimeout(timer);
        resolve();
      });
      channel.once('error', reject);
      channel.once('close', reject);
    });
    return { stdin: channel, stdout: channel };
  } catch {
    throw new Error('TLS stdio setup failed');
  }
}

export function pipePair(
  readable: NodeJS.ReadableStream,
  writable: NodeJS.WritableStream,
) {
  // Bun accepts Node pipe pairs here, but its declarations only list web stream pairs.
  return Duplex.from({ readable, writable } as unknown as Parameters<
    typeof Duplex.from
  >[0]);
}
