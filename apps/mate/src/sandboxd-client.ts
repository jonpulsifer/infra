import { readFileSync } from 'node:fs';
import http2 from 'node:http2';
import { isIP } from 'node:net';

export const GRPC_SIGNAL = {
  SIGINT: 2,
  SIGKILL: 9,
  SIGTERM: 15,
} as const;

export type SandboxdSignal = (typeof GRPC_SIGNAL)[keyof typeof GRPC_SIGNAL];

export interface SandboxdFileEntry {
  readonly name: string;
  readonly size: number;
  readonly type: 'file' | 'directory';
  readonly modified_at: string;
  readonly mode?: string;
}

export interface SandboxdDirectoryListing {
  readonly path: string;
  readonly entries: readonly SandboxdFileEntry[];
}

export interface SandboxdWriteOptions {
  readonly mode?: string;
  readonly append?: boolean;
  readonly createOnly?: boolean;
}

export interface SandboxdProcessConfig {
  readonly command: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
  readonly cwd?: string;
}

export interface SandboxdExecuteResult {
  readonly exitCode: number;
  readonly stdout: Uint8Array;
  readonly stderr: Uint8Array;
}

export interface SandboxdExecuteWithLimitsOptions {
  readonly stdoutLimitBytes?: number;
  readonly stderrLimitBytes?: number;
  readonly timeLimitMs?: number;
}

export interface SandboxdExecuteWithLimitsResult extends SandboxdExecuteResult {
  readonly timedOut: boolean;
  readonly stdoutTruncated: boolean;
  readonly stderrTruncated: boolean;
  readonly elapsedMs: number;
}

export type SandboxdStartEvent =
  | { readonly kind: 'init'; readonly processId: number }
  | { readonly kind: 'stdout'; readonly data: Uint8Array }
  | { readonly kind: 'stderr'; readonly data: Uint8Array }
  | { readonly kind: 'exit'; readonly exitCode: number };

export class SandboxdError extends Error {
  override readonly name = 'SandboxdError';
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}

export interface SandboxdClientOptions {
  readonly host: string;
  readonly restPort?: number;
  readonly grpcPort?: number;
  readonly scheme?: 'http' | 'https';
  readonly authToken?: string | null;
  readonly authTokenFile?: string | null;
  readonly extraHeaders?: Readonly<Record<string, string>>;
  readonly fetchImpl?: typeof fetch;
  readonly requestTimeoutMs?: number;
}

const enc = new TextEncoder();
const dec = new TextDecoder();

function encodeVarint(value: bigint | number): Uint8Array {
  let n = typeof value === 'bigint' ? value : BigInt(Math.trunc(value));
  if (n < 0n) n = BigInt.asUintN(64, n);
  const out: number[] = [];
  do {
    let byte = Number(n & 0x7fn);
    n >>= 7n;
    if (n > 0n) byte |= 0x80;
    out.push(byte);
  } while (n > 0n);
  return Uint8Array.from(out);
}

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const part of parts) total += part.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

class ProtoWriter {
  private readonly parts: Uint8Array[] = [];

  private tag(field: number, wire: number): void {
    this.parts.push(encodeVarint((BigInt(field) << 3n) | BigInt(wire)));
  }

  varint(field: number, value: bigint | number): this {
    const n = typeof value === 'bigint' ? value : BigInt(Math.trunc(value));
    if (n === 0n) return this;
    this.tag(field, 0);
    this.parts.push(encodeVarint(n));
    return this;
  }

  string(field: number, value: string | undefined): this {
    if (!value) return this;
    const bytes = enc.encode(value);
    this.tag(field, 2);
    this.parts.push(encodeVarint(bytes.length), bytes);
    return this;
  }

  bytes(field: number, value: Uint8Array): this {
    this.tag(field, 2);
    this.parts.push(encodeVarint(value.length), value);
    return this;
  }

  message(field: number, body: Uint8Array): this {
    return this.bytes(field, body);
  }

  mapEntry(field: number, key: string, value: string): this {
    const entry = new ProtoWriter()
      .string(1, key)
      .bytes(2, enc.encode(value))
      .finish();
    return this.message(field, entry);
  }

  finish(): Uint8Array {
    return concatBytes(this.parts);
  }
}

class ProtoReader {
  private pos = 0;

  constructor(private readonly buf: Uint8Array) {}

  get done(): boolean {
    return this.pos >= this.buf.length;
  }

  readVarint(): bigint {
    let result = 0n;
    let shift = 0n;
    while (this.pos < this.buf.length) {
      const byte = this.buf[this.pos++]!;
      result |= BigInt(byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) return result;
      shift += 7n;
      if (shift > 70n) throw new Error('protobuf varint overflow');
    }
    throw new Error('truncated protobuf varint');
  }

  readInt32(): number {
    return Number(BigInt.asIntN(32, this.readVarint()));
  }

  readTag(): { field: number; wire: number } {
    const tag = this.readVarint();
    return { field: Number(tag >> 3n), wire: Number(tag & 7n) };
  }

  readBytes(): Uint8Array {
    const len = Number(this.readVarint());
    const end = this.pos + len;
    if (len < 0 || end > this.buf.length) {
      throw new Error('truncated protobuf length-delimited field');
    }
    const slice = this.buf.subarray(this.pos, end);
    this.pos = end;
    return slice;
  }

  skip(wire: number): void {
    if (wire === 0) this.readVarint();
    else if (wire === 1) this.pos += 8;
    else if (wire === 2) this.readBytes();
    else if (wire === 5) this.pos += 4;
    else throw new Error(`unsupported protobuf wire type ${wire}`);
    if (this.pos > this.buf.length) throw new Error('truncated protobuf field');
  }
}

function encodeProcessConfig(config: SandboxdProcessConfig): Uint8Array {
  const writer = new ProtoWriter();
  for (const arg of config.command) writer.string(1, arg);
  if (config.env) {
    for (const [k, v] of Object.entries(config.env)) writer.mapEntry(2, k, v);
  }
  if (config.cwd !== undefined) writer.string(3, config.cwd);
  return writer.finish();
}

function encodeDurationMs(ms: number): Uint8Array {
  const seconds = Math.floor(ms / 1000);
  const nanos = Math.round((ms - seconds * 1000) * 1_000_000);
  return new ProtoWriter().varint(1, seconds).varint(2, nanos).finish();
}

function decodeDurationMs(buf: Uint8Array): number {
  const reader = new ProtoReader(buf);
  let seconds = 0;
  let nanos = 0;
  while (!reader.done) {
    const { field, wire } = reader.readTag();
    if (field === 1 && wire === 0) seconds = Number(reader.readVarint());
    else if (field === 2 && wire === 0) nanos = Number(reader.readVarint());
    else reader.skip(wire);
  }
  return seconds * 1000 + Math.round(nanos / 1_000_000);
}

function decodeInitEvent(buf: Uint8Array): number {
  const reader = new ProtoReader(buf);
  let processId = 0;
  while (!reader.done) {
    const { field, wire } = reader.readTag();
    if (field === 1 && wire === 0) processId = reader.readInt32();
    else reader.skip(wire);
  }
  return processId;
}

function decodeExitEvent(buf: Uint8Array): number {
  const reader = new ProtoReader(buf);
  let exitCode = 0;
  while (!reader.done) {
    const { field, wire } = reader.readTag();
    if (field === 1 && wire === 0) exitCode = reader.readInt32();
    else reader.skip(wire);
  }
  return exitCode;
}

function decodeStartResponse(buf: Uint8Array): SandboxdStartEvent | null {
  const reader = new ProtoReader(buf);
  while (!reader.done) {
    const { field, wire } = reader.readTag();
    if (field === 1 && wire === 2) {
      return { kind: 'init', processId: decodeInitEvent(reader.readBytes()) };
    }
    if (field === 2 && wire === 2) {
      return { kind: 'stdout', data: reader.readBytes().slice() };
    }
    if (field === 3 && wire === 2) {
      return { kind: 'stderr', data: reader.readBytes().slice() };
    }
    if (field === 4 && wire === 2) {
      return { kind: 'exit', exitCode: decodeExitEvent(reader.readBytes()) };
    }
    reader.skip(wire);
  }
  return null;
}

function decodeExecuteResponse(buf: Uint8Array): SandboxdExecuteResult {
  const reader = new ProtoReader(buf);
  let exitCode = 0;
  let stdout: Uint8Array = new Uint8Array(0);
  let stderr: Uint8Array = new Uint8Array(0);
  while (!reader.done) {
    const { field, wire } = reader.readTag();
    if (field === 1 && wire === 0) exitCode = reader.readInt32();
    else if (field === 2 && wire === 2) stdout = reader.readBytes().slice();
    else if (field === 3 && wire === 2) stderr = reader.readBytes().slice();
    else reader.skip(wire);
  }
  return { exitCode, stdout, stderr };
}

function decodeExecuteWithLimitsResponse(
  buf: Uint8Array,
): SandboxdExecuteWithLimitsResult {
  const reader = new ProtoReader(buf);
  let exitCode = 0;
  let stdout: Uint8Array = new Uint8Array(0);
  let stderr: Uint8Array = new Uint8Array(0);
  let timedOut = false;
  let elapsedMs = 0;
  let stdoutTruncated = false;
  let stderrTruncated = false;
  while (!reader.done) {
    const { field, wire } = reader.readTag();
    if (field === 1 && wire === 0) exitCode = reader.readInt32();
    else if (field === 2 && wire === 2) stdout = reader.readBytes().slice();
    else if (field === 3 && wire === 2) stderr = reader.readBytes().slice();
    else if (field === 4 && wire === 0)
      timedOut = Number(reader.readVarint()) === 2;
    else if (field === 5 && wire === 2)
      elapsedMs = decodeDurationMs(reader.readBytes());
    else if (field === 6 && wire === 0)
      stdoutTruncated = reader.readVarint() !== 0n;
    else if (field === 7 && wire === 0)
      stderrTruncated = reader.readVarint() !== 0n;
    else reader.skip(wire);
  }
  return {
    exitCode,
    stdout,
    stderr,
    timedOut,
    stdoutTruncated,
    stderrTruncated,
    elapsedMs,
  };
}

function frameGrpc(payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(5 + payload.length);
  out[0] = 0;
  new DataView(out.buffer).setUint32(1, payload.length, false);
  out.set(payload, 5);
  return out;
}

function decodeGrpcMessage(raw: string | undefined): string {
  if (!raw) return 'gRPC error';
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function encodeSandboxPath(path: string): string {
  const normalized = path.replace(/^\/+/, '');
  return normalized ? encodeURIComponent(normalized) : '.';
}

function formatHost(host: string): string {
  if (host.includes(':') && !host.startsWith('[')) return `[${host}]`;
  return host;
}

function grpcStatusToHttp(code: number): number {
  if (code === 3) return 400;
  if (code === 4) return 504;
  if (code === 5) return 404;
  if (code === 7) return 403;
  if (code === 16) return 401;
  return 500;
}

export class SandboxdClient {
  private readonly scheme: 'http' | 'https';
  private readonly restBaseUrl: string;
  private readonly grpcOrigin: string;
  private readonly fetchImpl: typeof fetch;
  private readonly requestTimeoutMs: number;
  private session: http2.ClientHttp2Session | null = null;

  constructor(private readonly opts: SandboxdClientOptions) {
    this.scheme = opts.scheme ?? 'http';
    const host = formatHost(opts.host);
    this.restBaseUrl = `${this.scheme}://${host}:${opts.restPort ?? 8080}`;
    this.grpcOrigin = `${this.scheme}://${host}:${opts.grpcPort ?? 9090}`;
    this.fetchImpl = opts.fetchImpl ?? globalThis.fetch;
    this.requestTimeoutMs = opts.requestTimeoutMs ?? 60_000;
  }

  private authHeader(): string | null {
    if (this.opts.authToken) return `Bearer ${this.opts.authToken}`;
    if (this.opts.authTokenFile) {
      const token = readFileSync(this.opts.authTokenFile, 'utf8').trim();
      if (token) return `Bearer ${token}`;
    }
    return null;
  }

  private restHeaders(extra?: Record<string, string>): Record<string, string> {
    const headers: Record<string, string> = {
      ...(this.opts.extraHeaders ?? {}),
      ...(extra ?? {}),
    };
    const auth = this.authHeader();
    if (auth) headers.Authorization = auth;
    return headers;
  }

  private async restError(response: Response): Promise<SandboxdError> {
    const body = await response.text().catch(() => '');
    let message = body || response.statusText || `HTTP ${response.status}`;
    let code: string | undefined;
    try {
      const parsed = JSON.parse(body) as {
        error?: string | { message?: string; code?: string };
        message?: string;
        detail?: string;
        code?: string;
      };
      if (typeof parsed.error === 'string') message = parsed.error;
      else if (parsed.error?.message) {
        message = parsed.error.message;
        code = parsed.error.code;
      } else if (parsed.detail) message = parsed.detail;
      else if (parsed.message) message = parsed.message;
      if (!code && parsed.code) code = parsed.code;
    } catch {}
    return new SandboxdError(response.status, message, code);
  }

  private restSignal(signal?: AbortSignal): AbortSignal {
    const timeout = AbortSignal.timeout(this.requestTimeoutMs);
    return signal ? AbortSignal.any([signal, timeout]) : timeout;
  }

  async health(signal?: AbortSignal): Promise<boolean> {
    try {
      const response = await this.fetchImpl(`${this.restBaseUrl}/v1/health`, {
        method: 'GET',
        signal: this.restSignal(signal),
      });
      return response.ok;
    } catch {
      return false;
    }
  }

  async stat(
    path: string,
    signal?: AbortSignal,
  ): Promise<SandboxdFileEntry | null> {
    const response = await this.fetchImpl(
      `${this.restBaseUrl}/v1/files/${encodeSandboxPath(path)}?stat=true`,
      {
        method: 'GET',
        headers: this.restHeaders(),
        signal: this.restSignal(signal),
      },
    );
    if (response.status === 404) return null;
    if (!response.ok) throw await this.restError(response);
    return (await response.json()) as SandboxdFileEntry;
  }

  async exists(path: string, signal?: AbortSignal): Promise<boolean> {
    const response = await this.fetchImpl(
      `${this.restBaseUrl}/v1/files/${encodeSandboxPath(path)}`,
      {
        method: 'HEAD',
        headers: this.restHeaders(),
        signal: this.restSignal(signal),
      },
    );
    if (response.status === 404) return false;
    if (!response.ok) throw await this.restError(response);
    return true;
  }

  async readFile(path: string, signal?: AbortSignal): Promise<Uint8Array> {
    const response = await this.fetchImpl(
      `${this.restBaseUrl}/v1/files/${encodeSandboxPath(path)}`,
      {
        method: 'GET',
        headers: this.restHeaders({ Accept: 'application/octet-stream' }),
        signal: this.restSignal(signal),
      },
    );
    if (!response.ok) throw await this.restError(response);
    return new Uint8Array(await response.arrayBuffer());
  }

  async readTextFile(path: string, signal?: AbortSignal): Promise<string> {
    return dec.decode(await this.readFile(path, signal));
  }

  async writeFile(
    path: string,
    content: string | Uint8Array,
    opts: SandboxdWriteOptions = {},
    signal?: AbortSignal,
  ): Promise<void> {
    const params = new URLSearchParams();
    if (opts.mode) params.set('mode', opts.mode);
    if (opts.append) params.set('append', 'true');
    const query = params.toString();
    const extra: Record<string, string> = {
      'Content-Type': 'application/octet-stream',
    };
    if (opts.createOnly) extra['If-None-Match'] = '*';
    const body =
      typeof content === 'string'
        ? enc.encode(content)
        : new Uint8Array(content);
    const response = await this.fetchImpl(
      `${this.restBaseUrl}/v1/files/${encodeSandboxPath(path)}${query ? `?${query}` : ''}`,
      {
        method: 'PUT',
        headers: this.restHeaders(extra),
        body,
        signal: this.restSignal(signal),
      },
    );
    if (!response.ok) throw await this.restError(response);
  }

  async mkdir(
    path: string,
    parents = true,
    signal?: AbortSignal,
  ): Promise<void> {
    const params = new URLSearchParams({ type: 'directory' });
    if (parents) params.set('parents', 'true');
    const response = await this.fetchImpl(
      `${this.restBaseUrl}/v1/files/${encodeSandboxPath(path)}?${params.toString()}`,
      {
        method: 'PUT',
        headers: this.restHeaders(),
        signal: this.restSignal(signal),
      },
    );
    if (!response.ok) throw await this.restError(response);
  }

  async listDir(
    path: string,
    opts: { readonly recursive?: boolean; readonly maxDepth?: number } = {},
    signal?: AbortSignal,
  ): Promise<SandboxdDirectoryListing> {
    const params = new URLSearchParams({ type: 'directory' });
    if (opts.recursive) {
      params.set('recursive', 'true');
      if (opts.maxDepth !== undefined) {
        params.set('max_depth', String(opts.maxDepth));
      }
    }
    const response = await this.fetchImpl(
      `${this.restBaseUrl}/v1/files/${encodeSandboxPath(path)}?${params.toString()}`,
      {
        method: 'GET',
        headers: this.restHeaders({ Accept: 'application/json' }),
        signal: this.restSignal(signal),
      },
    );
    if (!response.ok) throw await this.restError(response);
    return (await response.json()) as SandboxdDirectoryListing;
  }

  async deletePath(
    path: string,
    opts: { readonly recursive?: boolean } = {},
    signal?: AbortSignal,
  ): Promise<void> {
    const query = opts.recursive ? '?recursive=true' : '';
    const response = await this.fetchImpl(
      `${this.restBaseUrl}/v1/files/${encodeSandboxPath(path)}${query}`,
      {
        method: 'DELETE',
        headers: this.restHeaders(),
        signal: this.restSignal(signal),
      },
    );
    if (response.status === 404) return;
    if (!response.ok) throw await this.restError(response);
  }

  async extractTar(
    path: string,
    tarBytes: Uint8Array,
    signal?: AbortSignal,
  ): Promise<void> {
    const response = await this.fetchImpl(
      `${this.restBaseUrl}/v1/files/${encodeSandboxPath(path)}?extract=tar`,
      {
        method: 'PUT',
        headers: this.restHeaders({
          'Content-Type': 'application/octet-stream',
        }),
        body: new Uint8Array(tarBytes),
        signal: this.restSignal(signal),
      },
    );
    if (!response.ok) throw await this.restError(response);
  }

  private getSession(): http2.ClientHttp2Session {
    if (this.session && !this.session.destroyed && !this.session.closed) {
      return this.session;
    }
    const url = new URL(this.grpcOrigin);
    const session = http2.connect(this.grpcOrigin, {
      ...(isIP(url.hostname) === 0 ? { servername: url.hostname } : {}),
    });
    session.on('error', () => {
      if (this.session === session) this.session = null;
    });
    session.on('close', () => {
      if (this.session === session) this.session = null;
    });
    this.session = session;
    return session;
  }

  private grpcHeaders(path: string): http2.OutgoingHttpHeaders {
    const headers: http2.OutgoingHttpHeaders = {
      ':method': 'POST',
      ':path': path,
      'content-type': 'application/grpc',
      te: 'trailers',
      ...(this.opts.extraHeaders ?? {}),
    };
    const auth = this.authHeader();
    if (auth) headers.authorization = auth;
    return headers;
  }

  private unaryRpc(
    path: string,
    payload: Uint8Array,
    signal?: AbortSignal,
  ): Promise<Uint8Array> {
    const session = this.getSession();
    return new Promise<Uint8Array>((resolve, reject) => {
      let settled = false;
      const chunks: Buffer[] = [];
      let grpcStatus = 0;
      let grpcMessage: string | undefined;

      const finish = (err?: unknown, body?: Uint8Array) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener('abort', onAbort);
        if (err) reject(err);
        else resolve(body ?? new Uint8Array(0));
      };

      const req = session.request(this.grpcHeaders(path));
      const onAbort = () => {
        req.close(http2.constants.NGHTTP2_CANCEL);
        finish(signal?.reason ?? new SandboxdError(499, 'aborted', 'aborted'));
      };
      if (signal?.aborted) {
        onAbort();
        return;
      }
      signal?.addEventListener('abort', onAbort, { once: true });

      req.on('response', (headers) => {
        const status = headers['grpc-status'];
        if (status !== undefined) grpcStatus = Number(status);
        const message = headers['grpc-message'];
        if (typeof message === 'string') grpcMessage = message;
      });
      req.on('trailers', (trailers) => {
        const status = trailers['grpc-status'];
        if (status !== undefined) grpcStatus = Number(status);
        const message = trailers['grpc-message'];
        if (typeof message === 'string') grpcMessage = message;
      });
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('error', (error) => finish(error));
      req.on('end', () => {
        if (grpcStatus !== 0) {
          finish(
            new SandboxdError(
              grpcStatusToHttp(grpcStatus),
              decodeGrpcMessage(grpcMessage),
              `grpc-${grpcStatus}`,
            ),
          );
          return;
        }
        const raw = Buffer.concat(chunks);
        if (raw.length === 0) {
          finish(undefined, new Uint8Array(0));
          return;
        }
        if (raw.length < 5) {
          finish(new SandboxdError(502, 'truncated gRPC frame header'));
          return;
        }
        if (raw[0] !== 0) {
          finish(
            new SandboxdError(502, `unsupported gRPC compression ${raw[0]}`),
          );
          return;
        }
        const len = raw.readUInt32BE(1);
        if (raw.length < 5 + len) {
          finish(new SandboxdError(502, 'truncated gRPC frame body'));
          return;
        }
        finish(undefined, new Uint8Array(raw.subarray(5, 5 + len)));
      });
      req.end(frameGrpc(payload));
    });
  }

  async execute(
    config: SandboxdProcessConfig,
    signal?: AbortSignal,
  ): Promise<SandboxdExecuteResult> {
    const req = new ProtoWriter()
      .message(1, encodeProcessConfig(config))
      .finish();
    const res = await this.unaryRpc(
      '/process.v1.ProcessService/Execute',
      req,
      signal,
    );
    return decodeExecuteResponse(res);
  }

  async executeWithLimits(
    config: SandboxdProcessConfig,
    limits: SandboxdExecuteWithLimitsOptions,
    signal?: AbortSignal,
  ): Promise<SandboxdExecuteWithLimitsResult> {
    const writer = new ProtoWriter().message(1, encodeProcessConfig(config));
    if (limits.stdoutLimitBytes !== undefined) {
      writer.varint(2, limits.stdoutLimitBytes);
    }
    if (limits.stderrLimitBytes !== undefined) {
      writer.varint(3, limits.stderrLimitBytes);
    }
    if (limits.timeLimitMs !== undefined) {
      writer.message(4, encodeDurationMs(limits.timeLimitMs));
    }
    const res = await this.unaryRpc(
      '/process.v1.ProcessService/ExecuteWithLimits',
      writer.finish(),
      signal,
    );
    return decodeExecuteWithLimitsResponse(res);
  }

  async sendSignal(
    processId: number,
    sig: SandboxdSignal,
    signal?: AbortSignal,
  ): Promise<void> {
    const req = new ProtoWriter().varint(1, processId).varint(2, sig).finish();
    await this.unaryRpc('/process.v1.ProcessService/SendSignal', req, signal);
  }

  async start(
    config: SandboxdProcessConfig,
    onEvent: (event: SandboxdStartEvent) => void,
    signal?: AbortSignal,
  ): Promise<number> {
    const session = this.getSession();
    const reqBody = new ProtoWriter()
      .message(1, encodeProcessConfig(config))
      .finish();

    return new Promise<number>((resolve, reject) => {
      let settled = false;
      let processId: number | null = null;
      let exitCode: number | null = null;
      let grpcStatus = 0;
      let grpcMessage: string | undefined;
      let buffer: Buffer = Buffer.alloc(0);

      const finish = (err?: unknown, code?: number) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener('abort', onAbort);
        if (err) reject(err);
        else resolve(code ?? 0);
      };

      const req = session.request(
        this.grpcHeaders('/process.v1.ProcessService/Start'),
      );

      const onAbort = () => {
        if (processId !== null) {
          void this.sendSignal(processId, GRPC_SIGNAL.SIGTERM).catch(() => {});
        }
        req.close(http2.constants.NGHTTP2_CANCEL);
        finish(signal?.reason ?? new SandboxdError(499, 'aborted', 'aborted'));
      };
      if (signal?.aborted) {
        onAbort();
        return;
      }
      signal?.addEventListener('abort', onAbort, { once: true });

      const drain = () => {
        while (buffer.length >= 5) {
          if (buffer[0] !== 0) {
            finish(
              new SandboxdError(
                502,
                `unsupported gRPC compression ${buffer[0]}`,
              ),
            );
            req.close();
            return;
          }
          const len = buffer.readUInt32BE(1);
          if (buffer.length < 5 + len) return;
          const payload = buffer.subarray(5, 5 + len);
          buffer = buffer.subarray(5 + len);
          const event = decodeStartResponse(payload);
          if (!event) continue;
          if (event.kind === 'init') processId = event.processId;
          else if (event.kind === 'exit') exitCode = event.exitCode;
          onEvent(event);
        }
      };

      req.on('response', (headers) => {
        const status = headers['grpc-status'];
        if (status !== undefined) grpcStatus = Number(status);
        const message = headers['grpc-message'];
        if (typeof message === 'string') grpcMessage = message;
      });
      req.on('trailers', (trailers) => {
        const status = trailers['grpc-status'];
        if (status !== undefined) grpcStatus = Number(status);
        const message = trailers['grpc-message'];
        if (typeof message === 'string') grpcMessage = message;
      });
      req.on('data', (chunk: Buffer) => {
        buffer = Buffer.concat([buffer, chunk]);
        drain();
      });
      req.on('error', (error) => finish(error));
      req.on('end', () => {
        drain();
        if (grpcStatus !== 0) {
          finish(
            new SandboxdError(
              grpcStatusToHttp(grpcStatus),
              decodeGrpcMessage(grpcMessage),
              `grpc-${grpcStatus}`,
            ),
          );
          return;
        }
        finish(undefined, exitCode ?? 0);
      });
      req.end(frameGrpc(reqBody));
    });
  }

  close(): void {
    const session = this.session;
    this.session = null;
    if (session && !session.destroyed) {
      session.close();
    }
  }
}

export function shellWords(words: readonly string[]): string {
  return words.map((word) => `'${word.replaceAll("'", "'\\''")}'`).join(' ');
}
