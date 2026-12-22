import { readFileSync } from 'node:fs';
import http2 from 'node:http2';
import { isIP } from 'node:net';

export const GRPC_STATUS = {
  OK: 0,
  CANCELLED: 1,
  UNKNOWN: 2,
  INVALID_ARGUMENT: 3,
  DEADLINE_EXCEEDED: 4,
  NOT_FOUND: 5,
  ALREADY_EXISTS: 6,
  PERMISSION_DENIED: 7,
  RESOURCE_EXHAUSTED: 8,
  FAILED_PRECONDITION: 9,
  UNAUTHENTICATED: 16,
} as const;

export const ACTOR_STATE = {
  UNSPECIFIED: 0,
  RESUMING: 1,
  RUNNING: 2,
  SUSPENDING: 3,
  SUSPENDED: 4,
  CRASHED: 5,
  DELETING: 6,
  REVERTING: 7,
} as const;

export type ActorStateCode = (typeof ACTOR_STATE)[keyof typeof ACTOR_STATE];

export const SNAPSHOT_FIDELITY_MEMORY = 3;
export const GOLDEN_SNAPSHOT_MODE_DISABLED = 2;
export const DURABILITY_MODE_SYNCHRONOUS = 1;
export const DURABILITY_MODE_ASYNCHRONOUS = 2;

export class SubstrateApiError extends Error {
  override readonly name = 'SubstrateApiError';
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(`ate-api gRPC ${code}: ${message}`);
  }
}

export interface ResourceMetadata {
  readonly atespace?: string;
  readonly name: string;
  readonly uid?: string;
  readonly version?: string;
}

export interface ObjectRef {
  readonly atespace: string;
  readonly name: string;
}

export interface EnvVar {
  readonly name: string;
  readonly value: string;
}

export interface VolumeMount {
  readonly name: string;
  readonly mountPath: string;
}

export interface ContainerSpec {
  readonly name: string;
  readonly image: string;
  readonly command?: readonly string[];
  readonly args?: readonly string[];
  readonly env?: readonly EnvVar[];
  readonly wakeupProbe?: {
    readonly path: string;
    readonly port: number;
    readonly timeoutSeconds?: number;
  };
  readonly volumeMounts?: readonly VolumeMount[];
  readonly securityContext?: {
    readonly runAsUser?: number;
    readonly runAsGroup?: number;
  };
  readonly limits?: {
    readonly cpuMillicores: number;
    readonly memoryBytes: number;
  };
}

export interface ActorTemplateSpec {
  readonly atespace: string;
  readonly name: string;
  readonly workerSelector?: Readonly<Record<string, string>>;
  readonly containers: readonly ContainerSpec[];
  readonly volumes?: readonly {
    readonly name: string;
    readonly durableDir: true;
  }[];
  readonly snapshotConfig?: {
    readonly preferredFidelity: number;
    readonly goldenSnapshotMode: number;
  };
  readonly limits?: {
    readonly cpuMillicores: number;
    readonly memoryBytes: number;
  };
}

export interface WorkerAssignment {
  readonly workerNamespace?: string;
  readonly workerPool?: string;
  readonly workerPod?: string;
  readonly workerPodUid?: string;
  readonly nodeName?: string;
  readonly actorActivationUid?: string;
}

export interface ActorRecord {
  readonly metadata: ResourceMetadata;
  readonly template?: ObjectRef;
  readonly workerSelector?: Readonly<Record<string, string>>;
  readonly state: ActorStateCode;
  readonly assignment?: WorkerAssignment;
  readonly snapshotSandboxClass?: string;
}

export interface EgressRulePorts {
  readonly all?: true;
  readonly numbers?: readonly number[];
}

export interface EgressRuleSpec {
  readonly kind: 'http' | 'https' | 'tls_passthrough';
  readonly hostnames: readonly string[];
  readonly ports?: EgressRulePorts;
}

export interface SubstrateClient {
  ensureAtespace(name: string): Promise<void>;
  ensureActorTemplate(spec: ActorTemplateSpec): Promise<void>;
  createActor(input: {
    readonly atespace: string;
    readonly name: string;
    readonly template: string;
    readonly workerSelector?: Readonly<Record<string, string>>;
  }): Promise<ActorRecord>;
  getActor(atespace: string, name: string): Promise<ActorRecord | null>;
  listActors(atespace: string): Promise<ActorRecord[]>;
  suspendActor(
    atespace: string,
    name: string,
    opts?: {
      readonly mode?: number;
      readonly version?: string;
      readonly uid?: string;
    },
  ): Promise<ActorRecord>;
  resumeActor(
    atespace: string,
    name: string,
    opts?: { readonly version?: string; readonly uid?: string },
  ): Promise<{ readonly actor: ActorRecord; readonly resumed: boolean }>;
  deleteActor(
    atespace: string,
    name: string,
    opts?: { readonly version?: string; readonly uid?: string },
  ): Promise<void>;
  setActorEgressPolicy(
    atespace: string,
    actorName: string,
    rules: readonly EgressRuleSpec[],
  ): Promise<void>;
  close(): void;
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

function encodeTag(field: number, wire: number): Uint8Array {
  return encodeVarint((BigInt(field) << 3n) | BigInt(wire));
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

export class ProtoWriter {
  private readonly parts: Uint8Array[] = [];

  varint(field: number, value: bigint | number): this {
    const n = typeof value === 'bigint' ? value : BigInt(Math.trunc(value));
    if (n === 0n) return this;
    this.parts.push(encodeTag(field, 0), encodeVarint(n));
    return this;
  }

  varintAlways(field: number, value: bigint | number): this {
    this.parts.push(encodeTag(field, 0), encodeVarint(value));
    return this;
  }

  string(field: number, value: string | undefined): this {
    if (!value) return this;
    const bytes = enc.encode(value);
    this.parts.push(encodeTag(field, 2), encodeVarint(bytes.length), bytes);
    return this;
  }

  bytes(field: number, value: Uint8Array): this {
    this.parts.push(encodeTag(field, 2), encodeVarint(value.length), value);
    return this;
  }

  message(field: number, body: Uint8Array): this {
    return this.bytes(field, body);
  }

  mapEntry(field: number, key: string, value: string): this {
    const entry = new ProtoWriter().string(1, key).string(2, value).finish();
    return this.message(field, entry);
  }

  packedVarints(field: number, values: readonly number[]): this {
    if (values.length === 0) return this;
    const body = concatBytes(values.map((v) => encodeVarint(v)));
    return this.bytes(field, body);
  }

  finish(): Uint8Array {
    return concatBytes(this.parts);
  }
}

export class ProtoReader {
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

  readString(): string {
    return dec.decode(this.readBytes());
  }

  readPackedVarints(): number[] {
    const sub = new ProtoReader(this.readBytes());
    const out: number[] = [];
    while (!sub.done) out.push(Number(sub.readVarint()));
    return out;
  }

  skip(wire: number): void {
    if (wire === 0) {
      this.readVarint();
    } else if (wire === 1) {
      this.pos += 8;
    } else if (wire === 2) {
      this.readBytes();
    } else if (wire === 5) {
      this.pos += 4;
    } else {
      throw new Error(`unsupported protobuf wire type ${wire}`);
    }
    if (this.pos > this.buf.length) {
      throw new Error('truncated protobuf field');
    }
  }
}

export function encodeObjectRef(ref: ObjectRef): Uint8Array {
  return new ProtoWriter().string(1, ref.atespace).string(2, ref.name).finish();
}

export function encodeMetadata(meta: ResourceMetadata): Uint8Array {
  const writer = new ProtoWriter()
    .string(1, meta.atespace)
    .string(2, meta.name)
    .string(3, meta.uid);
  if (meta.version) writer.varint(4, BigInt(meta.version));
  return writer.finish();
}

export function encodeSelector(
  selector: Readonly<Record<string, string>>,
): Uint8Array {
  const writer = new ProtoWriter();
  for (const [key, value] of Object.entries(selector)) {
    writer.mapEntry(1, key, value);
  }
  return writer.finish();
}

function encodeResources(limits: {
  readonly cpuMillicores: number;
  readonly memoryBytes: number;
}): Uint8Array {
  const inner = new ProtoWriter()
    .varint(1, limits.cpuMillicores)
    .varint(2, limits.memoryBytes)
    .finish();
  return new ProtoWriter().message(1, inner).finish();
}

export function encodeActorTemplate(spec: ActorTemplateSpec): Uint8Array {
  const writer = new ProtoWriter().message(
    1,
    encodeMetadata({ atespace: spec.atespace, name: spec.name }),
  );
  if (spec.workerSelector && Object.keys(spec.workerSelector).length > 0) {
    writer.message(2, encodeSelector(spec.workerSelector));
  }
  for (const container of spec.containers) {
    const c = new ProtoWriter()
      .string(1, container.name)
      .string(2, container.image);
    for (const cmd of container.command ?? []) c.string(3, cmd);
    for (const arg of container.args ?? []) c.string(4, arg);
    for (const env of container.env ?? []) {
      c.message(
        5,
        new ProtoWriter().string(1, env.name).string(2, env.value).finish(),
      );
    }
    if (container.wakeupProbe) {
      const httpGet = new ProtoWriter()
        .string(1, container.wakeupProbe.path)
        .varint(2, container.wakeupProbe.port)
        .finish();
      const probe = new ProtoWriter()
        .message(1, httpGet)
        .varint(2, container.wakeupProbe.timeoutSeconds ?? 0)
        .finish();
      c.message(6, probe);
    }
    for (const mount of container.volumeMounts ?? []) {
      c.message(
        7,
        new ProtoWriter()
          .string(1, mount.name)
          .string(2, mount.mountPath)
          .finish(),
      );
    }
    if (container.securityContext) {
      const sc = new ProtoWriter();
      if (container.securityContext.runAsUser !== undefined) {
        sc.varintAlways(2, container.securityContext.runAsUser);
      }
      if (container.securityContext.runAsGroup !== undefined) {
        sc.varintAlways(3, container.securityContext.runAsGroup);
      }
      c.message(8, sc.finish());
    }
    if (container.limits) c.message(9, encodeResources(container.limits));
    writer.message(3, c.finish());
  }
  for (const volume of spec.volumes ?? []) {
    writer.message(
      4,
      new ProtoWriter()
        .string(1, volume.name)
        .bytes(2, new Uint8Array(0))
        .finish(),
    );
  }
  if (spec.snapshotConfig) {
    const golden = new ProtoWriter()
      .varint(1, spec.snapshotConfig.goldenSnapshotMode)
      .finish();
    const snap = new ProtoWriter()
      .varint(2, spec.snapshotConfig.preferredFidelity)
      .message(3, golden)
      .finish();
    writer.message(5, snap);
  }
  if (spec.limits) writer.message(6, encodeResources(spec.limits));
  return writer.finish();
}

export function encodeEgressPolicy(
  rules: readonly EgressRuleSpec[],
  atespace: string,
  meta?: { readonly uid?: string; readonly version?: string },
): Uint8Array {
  const writer = new ProtoWriter().message(
    1,
    encodeMetadata({
      atespace,
      name: 'default',
      uid: meta?.uid,
      version: meta?.version,
    }),
  );
  for (const rule of rules) {
    const inner = new ProtoWriter();
    for (const host of rule.hostnames) inner.string(1, host);
    if (rule.ports?.all) {
      inner.message(2, new ProtoWriter().bytes(1, new Uint8Array(0)).finish());
    } else if (rule.ports?.numbers && rule.ports.numbers.length > 0) {
      inner.message(
        2,
        new ProtoWriter().packedVarints(2, rule.ports.numbers).finish(),
      );
    }
    const field = rule.kind === 'http' ? 1 : rule.kind === 'https' ? 2 : 3;
    writer.message(
      2,
      new ProtoWriter().message(field, inner.finish()).finish(),
    );
  }
  return writer.finish();
}

function decodeMapEntry(buf: Uint8Array): [string, string] {
  const reader = new ProtoReader(buf);
  let key = '';
  let value = '';
  while (!reader.done) {
    const { field, wire } = reader.readTag();
    if (field === 1 && wire === 2) key = reader.readString();
    else if (field === 2 && wire === 2) value = reader.readString();
    else reader.skip(wire);
  }
  return [key, value];
}

export function decodeEgressPolicyMetadata(buf: Uint8Array): ResourceMetadata {
  const reader = new ProtoReader(buf);
  while (!reader.done) {
    const { field, wire } = reader.readTag();
    if (field === 1 && wire === 2) return decodeMetadata(reader.readBytes());
    reader.skip(wire);
  }
  return { name: 'default' };
}

export function decodeMetadata(buf: Uint8Array): ResourceMetadata {
  const reader = new ProtoReader(buf);
  let atespace: string | undefined;
  let name = '';
  let uid: string | undefined;
  let version: string | undefined;
  while (!reader.done) {
    const { field, wire } = reader.readTag();
    if (field === 1 && wire === 2) atespace = reader.readString();
    else if (field === 2 && wire === 2) name = reader.readString();
    else if (field === 3 && wire === 2) uid = reader.readString();
    else if (field === 4 && wire === 0)
      version = reader.readVarint().toString();
    else reader.skip(wire);
  }
  return {
    name,
    ...(atespace !== undefined ? { atespace } : {}),
    ...(uid !== undefined ? { uid } : {}),
    ...(version !== undefined ? { version } : {}),
  };
}

export function decodeObjectRef(buf: Uint8Array): ObjectRef {
  const reader = new ProtoReader(buf);
  let atespace = '';
  let name = '';
  while (!reader.done) {
    const { field, wire } = reader.readTag();
    if (field === 1 && wire === 2) atespace = reader.readString();
    else if (field === 2 && wire === 2) name = reader.readString();
    else reader.skip(wire);
  }
  return { atespace, name };
}

function decodeSelector(buf: Uint8Array): Record<string, string> {
  const reader = new ProtoReader(buf);
  const out: Record<string, string> = {};
  while (!reader.done) {
    const { field, wire } = reader.readTag();
    if (field === 1 && wire === 2) {
      const [key, value] = decodeMapEntry(reader.readBytes());
      if (key) out[key] = value;
    } else {
      reader.skip(wire);
    }
  }
  return out;
}

function decodeWorkerAssignment(buf: Uint8Array): WorkerAssignment {
  const reader = new ProtoReader(buf);
  let workerNamespace: string | undefined;
  let workerPool: string | undefined;
  let workerPod: string | undefined;
  let workerPodUid: string | undefined;
  let nodeName: string | undefined;
  let actorActivationUid: string | undefined;
  while (!reader.done) {
    const { field, wire } = reader.readTag();
    if (field === 1 && wire === 2) workerNamespace = reader.readString();
    else if (field === 2 && wire === 2) workerPool = reader.readString();
    else if (field === 3 && wire === 2) workerPod = reader.readString();
    else if (field === 4 && wire === 2) workerPodUid = reader.readString();
    else if (field === 7 && wire === 2) nodeName = reader.readString();
    else if (field === 11 && wire === 2)
      actorActivationUid = reader.readString();
    else reader.skip(wire);
  }
  return {
    ...(workerNamespace ? { workerNamespace } : {}),
    ...(workerPool ? { workerPool } : {}),
    ...(workerPod ? { workerPod } : {}),
    ...(workerPodUid ? { workerPodUid } : {}),
    ...(nodeName ? { nodeName } : {}),
    ...(actorActivationUid ? { actorActivationUid } : {}),
  };
}

function decodeActorSandboxClass(buf: Uint8Array): string | undefined {
  const reader = new ProtoReader(buf);
  let sandboxClass: string | undefined;
  while (!reader.done) {
    const { field, wire } = reader.readTag();
    if (field === 1 && wire === 2) sandboxClass = reader.readString();
    else reader.skip(wire);
  }
  return sandboxClass || undefined;
}

function decodeSnapshotMeta(buf: Uint8Array): {
  generation: number;
  sandboxClass?: string;
} {
  const reader = new ProtoReader(buf);
  let generation = 0;
  let sandboxClass: string | undefined;
  while (!reader.done) {
    const { field, wire } = reader.readTag();
    if (field === 2 && wire === 0) generation = Number(reader.readVarint());
    else if (field === 8 && wire === 2)
      sandboxClass = decodeActorSandboxClass(reader.readBytes());
    else reader.skip(wire);
  }
  return { generation, ...(sandboxClass ? { sandboxClass } : {}) };
}

function decodeActorStatus(buf: Uint8Array): {
  state: ActorStateCode;
  assignment?: WorkerAssignment;
  snapshotSandboxClass?: string;
} {
  const reader = new ProtoReader(buf);
  let state: ActorStateCode = ACTOR_STATE.UNSPECIFIED;
  let assignment: WorkerAssignment | undefined;
  let bestGen = -1;
  let snapshotSandboxClass: string | undefined;
  while (!reader.done) {
    const { field, wire } = reader.readTag();
    if (field === 1 && wire === 0)
      state = Number(reader.readVarint()) as ActorStateCode;
    else if (field === 2 && wire === 2) {
      assignment = decodeWorkerAssignment(reader.readBytes());
    } else if (field === 6 && wire === 2) {
      const snap = decodeSnapshotMeta(reader.readBytes());
      if (snap.generation >= bestGen) {
        bestGen = snap.generation;
        snapshotSandboxClass = snap.sandboxClass;
      }
    } else reader.skip(wire);
  }
  return {
    state,
    ...(assignment ? { assignment } : {}),
    ...(snapshotSandboxClass ? { snapshotSandboxClass } : {}),
  };
}

export function decodeActor(buf: Uint8Array): ActorRecord {
  const reader = new ProtoReader(buf);
  let metadata: ResourceMetadata = { name: '' };
  let template: ObjectRef | undefined;
  let workerSelector: Record<string, string> | undefined;
  let state: ActorStateCode = ACTOR_STATE.UNSPECIFIED;
  let assignment: WorkerAssignment | undefined;
  let snapshotSandboxClass: string | undefined;
  while (!reader.done) {
    const { field, wire } = reader.readTag();
    if (field === 1 && wire === 2)
      metadata = decodeMetadata(reader.readBytes());
    else if (field === 2 && wire === 2)
      template = decodeObjectRef(reader.readBytes());
    else if (field === 3 && wire === 2) {
      workerSelector = decodeSelector(reader.readBytes());
    } else if (field === 5 && wire === 2) {
      const status = decodeActorStatus(reader.readBytes());
      state = status.state;
      assignment = status.assignment;
      snapshotSandboxClass = status.snapshotSandboxClass;
    } else {
      reader.skip(wire);
    }
  }
  return {
    metadata,
    ...(template ? { template } : {}),
    ...(workerSelector ? { workerSelector } : {}),
    state,
    ...(assignment ? { assignment } : {}),
    ...(snapshotSandboxClass ? { snapshotSandboxClass } : {}),
  };
}

export function decodeListActorsResponse(buf: Uint8Array): {
  actors: ActorRecord[];
  nextPageToken: string;
} {
  const reader = new ProtoReader(buf);
  const actors: ActorRecord[] = [];
  let nextPageToken = '';
  while (!reader.done) {
    const { field, wire } = reader.readTag();
    if (field === 1 && wire === 2) actors.push(decodeActor(reader.readBytes()));
    else if (field === 2 && wire === 2) nextPageToken = reader.readString();
    else reader.skip(wire);
  }
  return { actors, nextPageToken };
}

function decodeActorResponse(buf: Uint8Array): {
  actor: ActorRecord;
  resumed: boolean;
} {
  const reader = new ProtoReader(buf);
  let actor: ActorRecord = {
    metadata: { name: '' },
    state: ACTOR_STATE.UNSPECIFIED,
  };
  let resumed = false;
  while (!reader.done) {
    const { field, wire } = reader.readTag();
    if (field === 1 && wire === 2) actor = decodeActor(reader.readBytes());
    else if (field === 2 && wire === 0) resumed = reader.readVarint() !== 0n;
    else reader.skip(wire);
  }
  return { actor, resumed };
}

function frameGrpc(payload: Uint8Array): Uint8Array {
  const framed = new Uint8Array(5 + payload.length);
  framed[0] = 0;
  new DataView(framed.buffer).setUint32(1, payload.length, false);
  framed.set(payload, 5);
  return framed;
}

function unframeGrpc(data: Uint8Array): Uint8Array {
  if (data.length === 0) return new Uint8Array(0);
  if (data.length < 5) throw new Error('truncated gRPC frame header');
  const compressed = data[0];
  if (compressed !== 0) {
    throw new Error(`unsupported gRPC compression flag ${compressed}`);
  }
  const len = new DataView(
    data.buffer,
    data.byteOffset,
    data.byteLength,
  ).getUint32(1, false);
  if (data.length < 5 + len) {
    throw new Error('truncated gRPC frame body');
  }
  return data.subarray(5, 5 + len);
}

function decodeGrpcMessage(raw: string | undefined): string {
  if (!raw) return 'unknown error';
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export interface SubstrateApiOptions {
  readonly apiUrl: string;
  readonly caFile: string;
  readonly tokenFile: string;
  readonly timeoutMs?: number;
}

const DEFAULT_RPC_TIMEOUT_MS = 60_000;
const SUSPEND_TIMEOUT_MS = 300_000;

export class SubstrateApi implements SubstrateClient {
  private session: http2.ClientHttp2Session | null = null;
  private readonly url: URL;
  private readonly timeoutMs: number;

  constructor(private readonly opts: SubstrateApiOptions) {
    this.url = new URL(opts.apiUrl);
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_RPC_TIMEOUT_MS;
  }

  private getSession(): http2.ClientHttp2Session {
    if (this.session && !this.session.destroyed && !this.session.closed) {
      return this.session;
    }
    const ca = readFileSync(this.opts.caFile);
    const session = http2.connect(this.url.origin, {
      ca,
      ...(isIP(this.url.hostname) === 0
        ? { servername: this.url.hostname }
        : {}),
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

  private rpc(
    method: string,
    payload: Uint8Array,
    timeoutMs = this.timeoutMs,
  ): Promise<Uint8Array> {
    const token = readFileSync(this.opts.tokenFile, 'utf8').trim();
    if (!token) {
      return Promise.reject(
        new SubstrateApiError(
          GRPC_STATUS.UNAUTHENTICATED,
          'empty bearer token',
        ),
      );
    }
    const session = this.getSession();
    return new Promise<Uint8Array>((resolve, reject) => {
      let settled = false;
      const done = (err?: unknown, value?: Uint8Array) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (err) reject(err);
        else resolve(value ?? new Uint8Array(0));
      };
      const req = session.request({
        ':method': 'POST',
        ':path': `/substrate.ateapi.v1.Control/${method}`,
        ':authority': this.url.host,
        'content-type': 'application/grpc',
        te: 'trailers',
        authorization: `Bearer ${token}`,
      });
      const timer = setTimeout(() => {
        req.close(http2.constants.NGHTTP2_CANCEL);
        done(
          new SubstrateApiError(
            GRPC_STATUS.DEADLINE_EXCEEDED,
            `${method} timed out after ${timeoutMs}ms`,
          ),
        );
      }, timeoutMs);
      const chunks: Buffer[] = [];
      let headerStatus: string | undefined;
      let headerMessage: string | undefined;
      let trailerStatus: string | undefined;
      let trailerMessage: string | undefined;
      req.on('response', (headers) => {
        const gs = headers['grpc-status'];
        const gm = headers['grpc-message'];
        if (typeof gs === 'string') headerStatus = gs;
        if (typeof gm === 'string') headerMessage = gm;
      });
      req.on('trailers', (trailers) => {
        const gs = trailers['grpc-status'];
        const gm = trailers['grpc-message'];
        if (typeof gs === 'string') trailerStatus = gs;
        if (typeof gm === 'string') trailerMessage = gm;
      });
      req.on('data', (chunk: Buffer) => {
        chunks.push(chunk);
      });
      req.on('error', (error) => {
        done(error);
      });
      req.on('close', () => {
        done(
          new SubstrateApiError(
            GRPC_STATUS.CANCELLED,
            `${method} stream closed`,
          ),
        );
      });
      req.on('end', () => {
        const statusRaw = trailerStatus ?? headerStatus;
        if (statusRaw === undefined) {
          done(
            new SubstrateApiError(
              GRPC_STATUS.UNKNOWN,
              `${method} closed without grpc-status`,
            ),
          );
          return;
        }
        const status = Number.parseInt(statusRaw, 10);
        if (!Number.isInteger(status) || status !== GRPC_STATUS.OK) {
          const message = decodeGrpcMessage(trailerMessage ?? headerMessage);
          done(
            new SubstrateApiError(
              Number.isInteger(status) ? status : GRPC_STATUS.UNKNOWN,
              message,
            ),
          );
          return;
        }
        try {
          const combined = Buffer.concat(chunks);
          done(undefined, unframeGrpc(combined));
        } catch (error) {
          done(error);
        }
      });
      req.end(frameGrpc(payload));
    });
  }

  async ensureAtespace(name: string): Promise<void> {
    const req = new ProtoWriter()
      .message(
        1,
        new ProtoWriter().message(1, encodeMetadata({ name })).finish(),
      )
      .finish();
    try {
      await this.rpc('CreateAtespace', req);
    } catch (error) {
      if (
        error instanceof SubstrateApiError &&
        error.code === GRPC_STATUS.ALREADY_EXISTS
      ) {
        return;
      }
      throw error;
    }
  }

  async ensureActorTemplate(spec: ActorTemplateSpec): Promise<void> {
    const req = new ProtoWriter()
      .message(1, encodeActorTemplate(spec))
      .finish();
    try {
      await this.rpc('CreateActorTemplate', req);
    } catch (error) {
      if (
        error instanceof SubstrateApiError &&
        error.code === GRPC_STATUS.ALREADY_EXISTS
      ) {
        return;
      }
      throw error;
    }
  }

  async createActor(input: {
    readonly atespace: string;
    readonly name: string;
    readonly template: string;
    readonly workerSelector?: Readonly<Record<string, string>>;
  }): Promise<ActorRecord> {
    const actor = new ProtoWriter()
      .message(
        1,
        encodeMetadata({ atespace: input.atespace, name: input.name }),
      )
      .message(
        2,
        encodeObjectRef({ atespace: input.atespace, name: input.template }),
      );
    if (input.workerSelector && Object.keys(input.workerSelector).length > 0) {
      actor.message(3, encodeSelector(input.workerSelector));
    }
    const req = new ProtoWriter().message(1, actor.finish()).finish();
    return decodeActor(await this.rpc('CreateActor', req));
  }

  async getActor(atespace: string, name: string): Promise<ActorRecord | null> {
    const req = new ProtoWriter()
      .message(1, encodeObjectRef({ atespace, name }))
      .finish();
    try {
      return decodeActor(await this.rpc('GetActor', req));
    } catch (error) {
      if (
        error instanceof SubstrateApiError &&
        error.code === GRPC_STATUS.NOT_FOUND
      ) {
        return null;
      }
      throw error;
    }
  }

  async listActors(atespace: string): Promise<ActorRecord[]> {
    const all: ActorRecord[] = [];
    let pageToken = '';
    for (let page = 0; page < 100; page++) {
      const options = new ProtoWriter()
        .varint(1, 200)
        .string(2, pageToken || undefined)
        .finish();
      const req = new ProtoWriter()
        .string(1, atespace)
        .message(2, options)
        .finish();
      const decoded = decodeListActorsResponse(
        await this.rpc('ListActors', req),
      );
      all.push(...decoded.actors);
      if (!decoded.nextPageToken) break;
      pageToken = decoded.nextPageToken;
    }
    return all;
  }

  async suspendActor(
    atespace: string,
    name: string,
    opts?: {
      readonly mode?: number;
      readonly version?: string;
      readonly uid?: string;
    },
  ): Promise<ActorRecord> {
    const options = new ProtoWriter()
      .varint(1, opts?.mode ?? DURABILITY_MODE_ASYNCHRONOUS)
      .string(3, opts?.uid);
    if (opts?.version) options.varint(2, BigInt(opts.version));
    const req = new ProtoWriter()
      .message(1, encodeObjectRef({ atespace, name }))
      .message(2, options.finish())
      .finish();
    return decodeActorResponse(
      await this.rpc('SuspendActor', req, SUSPEND_TIMEOUT_MS),
    ).actor;
  }

  async resumeActor(
    atespace: string,
    name: string,
    opts?: { readonly version?: string; readonly uid?: string },
  ): Promise<{ readonly actor: ActorRecord; readonly resumed: boolean }> {
    const options = new ProtoWriter().string(2, opts?.uid);
    if (opts?.version) options.varint(1, BigInt(opts.version));
    const req = new ProtoWriter()
      .message(1, encodeObjectRef({ atespace, name }))
      .message(2, options.finish())
      .finish();
    return decodeActorResponse(
      await this.rpc('ResumeActor', req, SUSPEND_TIMEOUT_MS),
    );
  }

  async deleteActor(
    atespace: string,
    name: string,
    opts?: { readonly version?: string; readonly uid?: string },
  ): Promise<void> {
    const options = new ProtoWriter().string(2, opts?.uid);
    if (opts?.version) options.varint(1, BigInt(opts.version));
    const req = new ProtoWriter()
      .message(1, encodeObjectRef({ atespace, name }))
      .message(2, options.finish())
      .finish();
    try {
      await this.rpc('DeleteActor', req, SUSPEND_TIMEOUT_MS);
    } catch (error) {
      if (
        error instanceof SubstrateApiError &&
        error.code === GRPC_STATUS.NOT_FOUND
      ) {
        return;
      }
      throw error;
    }
  }

  async setActorEgressPolicy(
    atespace: string,
    actorName: string,
    rules: readonly EgressRuleSpec[],
  ): Promise<void> {
    const actorRef = encodeObjectRef({ atespace, name: actorName });
    const createReq = new ProtoWriter()
      .message(1, actorRef)
      .message(2, encodeEgressPolicy(rules, atespace))
      .finish();
    try {
      await this.rpc('CreateActorEgressPolicy', createReq);
    } catch (error) {
      if (
        error instanceof SubstrateApiError &&
        error.code === GRPC_STATUS.ALREADY_EXISTS
      ) {
        const getReq = new ProtoWriter()
          .message(1, actorRef)
          .string(2, 'default')
          .finish();
        const existing = await this.rpc('GetActorEgressPolicy', getReq);
        const meta = decodeEgressPolicyMetadata(existing);
        const updateReq = new ProtoWriter()
          .message(1, actorRef)
          .message(
            2,
            encodeEgressPolicy(rules, atespace, {
              uid: meta.uid,
              version: meta.version,
            }),
          )
          .finish();
        await this.rpc('UpdateActorEgressPolicy', updateReq);
        return;
      }
      throw error;
    }
  }

  close(): void {
    const session = this.session;
    this.session = null;
    session?.destroy();
  }
}
