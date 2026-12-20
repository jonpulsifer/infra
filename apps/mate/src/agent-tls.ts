import { X509Certificate } from 'node:crypto';
import { Duplex } from 'node:stream';
import type { ReadableStream as NodeReadable } from 'node:stream/web';
import { connect, type TLSSocket } from 'node:tls';
import type { ExecClose, ExecStream } from './kube.ts';

const identity = 'URI:spiffe://oldschool.lolwtf.ca/crew/agent';

const verified = new WeakSet<ExecStream>();
declare const proof: unique symbol;
export function verifiedAgent(stream: ExecStream): stream is AgentStream {
  return verified.has(stream);
}
export interface AgentStream extends ExecStream {
  readonly [proof]: true;
  readonly expiresAt: number;
  isCurrent(): boolean;
}

export function authenticateAgent(
  raw: ExecStream,
  bundle: string,
  timeoutMs = 5000,
): Promise<AgentStream> {
  return new Promise((resolve, reject) => {
    const closed = Promise.withResolvers<ExecClose>();
    let transport: Duplex | undefined;
    let socket: TLSSocket | undefined;
    let ended = false;
    let timer: ReturnType<typeof setTimeout>;
    let output: ReadableStreamDefaultController<Uint8Array> | undefined;
    function finish(reason = 'agent TLS closed') {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      reject(new Error(reason));
      closed.resolve({ code: 1006, reason, status: null });
      output?.error(new Error(reason));
      socket?.destroy();
      transport?.destroy();
      raw.close();
    }
    const close = () => finish();
    void raw.closed.then(close, close);
    try {
      if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30000)
        throw new Error();
      const deadline = performance.now() + timeoutMs;
      timer = setTimeout(() => finish('agent TLS timeout'), timeoutMs);
      const pemBlock =
        /-----BEGIN CERTIFICATE-----[\s\w+/=]+-----END CERTIFICATE-----/g;
      const ca = bundle.match(pemBlock);
      if (
        !ca ||
        bundle.replace(pemBlock, '').trim() ||
        ca.some((pem) => !new X509Certificate(pem).ca)
      )
        throw new Error();
      transport = Duplex.fromWeb({
        readable: raw.stdout as unknown as NodeReadable<Uint8Array>,
        writable: raw.stdin,
      });
      transport.on('error', close).once('close', close).once('end', close);
      const tls = connect({
        socket: transport,
        ca,
        rejectUnauthorized: true,
        checkServerIdentity: (_, cert) =>
          cert.subjectaltname === identity
            ? undefined
            : new Error('agent identity mismatch'),
      });
      socket = tls;
      tls.on('error', close).once('close', close).once('end', close);
      tls.once('secureConnect', () => {
        try {
          const cert = tls.getPeerCertificate();
          const expiresAt = Date.parse(cert.valid_to);
          if (
            ended ||
            new X509Certificate(cert.raw).ca ||
            !tls.authorized ||
            cert.subjectaltname !== identity ||
            !Number.isFinite(expiresAt) ||
            performance.now() >= deadline
          )
            return close();
          clearTimeout(timer);
          function isCurrent() {
            if (Date.now() >= expiresAt) finish('agent TLS expired');
            if (tls.destroyed || !tls.readable || !tls.writable) close();
            return !ended;
          }
          function watch() {
            if (isCurrent())
              timer = setTimeout(
                watch,
                Math.min(2147483647, Math.max(1, expiresAt - Date.now())),
              );
          }
          watch();
          if (ended) return;
          const stdout = new ReadableStream<Uint8Array>({
            start(controller) {
              output = controller;
              tls.on('data', (chunk) => {
                if (typeof chunk === 'string') return close();
                if (isCurrent()) controller.enqueue(chunk);
              });
            },
            cancel: close,
          });
          const stdin = new WritableStream<Uint8Array>({
            write(chunk) {
              if (!isCurrent()) throw new Error('agent TLS closed');
              tls.write(chunk);
            },
            close,
            abort: close,
          });
          const stream = Object.freeze({
            stdout,
            stdin,
            closed: closed.promise,
            close,
            expiresAt,
            isCurrent,
          }) as AgentStream;
          verified.add(stream);
          resolve(stream);
        } catch {
          close();
        }
      });
    } catch {
      close();
    }
  });
}
