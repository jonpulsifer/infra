import {
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import type { Server, ServerWebSocket, Subprocess } from 'bun';
import { EXECUTOR_BINARY } from '../src/executor.ts';
import type { KubeConfig } from '../src/kube.ts';

const DAEMON = Bun.resolveSync('@repo/mate-hands/main', import.meta.dir);

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export const STDIN = 0;
export const STDOUT = 1;
export const STDERR = 2;
export const STATUS = 3;

export function frame(channel: number, text: string | Uint8Array): Uint8Array {
  const body = typeof text === 'string' ? encoder.encode(text) : text;
  const out = new Uint8Array(body.length + 1);
  out[0] = channel;
  out.set(body, 1);
  return out;
}

export interface FakeExecutor {
  workspace: string;
  home: string;
  stateRoot: string;
  credBroker?: boolean;
}

function exitStatus(code: number): unknown {
  return code === 0
    ? { status: 'Success' }
    : {
        status: 'Failure',
        reason: 'NonZeroExitCode',
        message: `command terminated with non-zero exit code: exit status ${code}`,
        details: { causes: [{ reason: 'ExitCode', message: String(code) }] },
      };
}

export interface ExecRecord {
  pod: string;
  container: string;
  command: string[];
  protocol: string | null;
  authorization: string | null;
  stdin: string[];
  clientClosed: boolean;
  podLabels: Record<string, string>;
}

type Daemon = Subprocess<'pipe', 'pipe', 'pipe'>;

export interface ExecHandlerResult {
  stdout?: Uint8Array | string;
  stderr?: string;
  ok?: boolean;
}

export type ExecHandler = (
  command: string[],
  stdin: Uint8Array,
  pod: string,
) => Promise<ExecHandlerResult> | ExecHandlerResult;

interface SocketData {
  exec: ExecRecord;
  buffer: string;
  daemon: Daemon | null;
  old: boolean;
  rawStdin: Uint8Array[];
  rawStdinBytes: number;
  expectedStdinBytes: number | null;
  handled: boolean;
}

type Json = Record<string, unknown>;

interface Watcher {
  push(event: string, object: Json): void;
}

function status(code: number, message: string, reason: string): Response {
  return Response.json(
    {
      kind: 'Status',
      apiVersion: 'v1',
      status: 'Failure',
      code,
      message,
      reason,
    },
    { status: code },
  );
}

const SET_TERM = /^\s*(\S+)\s+in\s+\(([^)]*)\)\s*$/;

function matches(object: Json, labelSelector: string | null): boolean {
  if (!labelSelector) return true;
  const labels = ((object.metadata as Json).labels ?? {}) as Record<
    string,
    string
  >;
  return (labelSelector.match(/[^,(]+(?:\([^)]*\))?/g) ?? []).every((term) => {
    const set = SET_TERM.exec(term);
    if (set) {
      const value = labels[set[1] as string];
      return (
        value !== undefined &&
        (set[2] as string).split(',').some((v) => v.trim() === value)
      );
    }
    const [key, value] = term.split('=');
    return key !== undefined && labels[key.trim()] === value;
  });
}

function labelsOf(object: Json): Record<string, string> {
  return ((object.metadata as Json).labels ?? {}) as Record<string, string>;
}

function podLabels(sandbox: Json, name: string): Record<string, string> {
  const template = ((sandbox.spec as Json | undefined)?.podTemplate ??
    {}) as Json;
  const labels = ((template.metadata as Json | undefined)?.labels ??
    {}) as Record<string, string>;
  return {
    ...labels,
    'agents.x-k8s.io/sandbox-name-hash': name,
    'agents.x-k8s.io/sandbox-uid': (sandbox.metadata as Json).uid as string,
  };
}

function named(object: Json, fieldSelector: string | null): boolean {
  if (!fieldSelector) return true;
  const want = fieldSelector.replace('metadata.name=', '');
  return (object.metadata as Json).name === want;
}

function merge(into: Json, patch: Json): Json {
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) {
      delete into[key];
    } else if (
      typeof value === 'object' &&
      !Array.isArray(value) &&
      typeof into[key] === 'object' &&
      into[key] !== null &&
      !Array.isArray(into[key])
    ) {
      merge(into[key] as Json, value as Json);
    } else {
      into[key] = value;
    }
  }
  return into;
}

export interface Patched {
  name: string;
  contentType: string | null;
  query: string;
  body: Json;
}

export class FakeKube {
  readonly sandboxes = new Map<string, Json>();
  readonly claims = new Map<string, Json>();
  readonly deletedClaimUids: (string | undefined)[] = [];
  readonly templates = new Map<string, Json>();
  readonly pools = new Map<string, Json>();
  private readonly claimWatchers = new Set<Watcher>();
  readonly pods = new Map<string, Json>();
  readonly secrets = new Map<string, Json>();
  readonly files = new Map<string, string>();
  readonly execs: ExecRecord[] = [];
  readonly patches: Patched[] = [];
  readonly requests: { method: string; path: string; query: string }[] = [];
  readonly daemons = new Map<string, Daemon[]>();
  executorFails: string | null = null;
  oldExecutor = false;
  refuseExecutor = false;
  readyOnCreate = true;
  patchFails = false;
  patchDelayMs = 0;
  secretPatchFails = false;
  secretMovesAfterRead = 0;
  deleteFails = false;
  commandFails: string | null = null;
  writeFails: string | null = null;
  tokenRequestFails: string | null = null;
  execHandler: ExecHandler | null = null;
  readonly tokenRequests: {
    account: string;
    expirationSeconds: number;
    audiences: string[];
  }[] = [];
  private minted = 0;
  readonly namespace = 'mate';

  private readonly server: Server<SocketData>;
  private readonly sandboxWatchers = new Set<Watcher>();
  private readonly podWatchers = new Set<Watcher>();
  private revision = 1;
  private serial = 0;

  constructor(private readonly opts: { executor?: FakeExecutor } = {}) {
    const fake = this;
    this.server = Bun.serve<SocketData>({
      hostname: '127.0.0.1',
      port: 0,
      idleTimeout: 60,
      fetch(request, server) {
        return fake.route(request, server);
      },
      websocket: {
        open(ws) {
          if (ws.data.exec.command[0] === EXECUTOR_BINARY) {
            fake.startExecutor(ws);
            return;
          }
          if (fake.execHandler) {
            if (ws.data.expectedStdinBytes !== null) {
              if (ws.data.expectedStdinBytes === 0) {
                void fake.finishCustomExec(ws, new Uint8Array());
              }
              return;
            }
            void fake.finishCustomExec(ws, new Uint8Array());
            return;
          }
          const said =
            fake.commandFails ??
            (ws.data.exec.command.some((word) => word.includes('printf %s'))
              ? fake.writeFails
              : null);
          const out = said ? '' : fake.shell(ws.data.exec.command);
          if (out) ws.send(frame(STDOUT, out));
          ws.send(
            frame(
              STATUS,
              JSON.stringify(
                said
                  ? { status: 'Failure', message: said }
                  : { status: 'Success' },
              ),
            ),
          );
          ws.close(1000, 'command completed');
        },
        message(ws, message) {
          fake.onStdin(ws, message);
        },
        close(ws) {
          ws.data.exec.clientClosed = true;
        },
      },
    });
  }

  get url(): string {
    return `http://127.0.0.1:${this.server.port}`;
  }

  config(): KubeConfig {
    return {
      server: this.url,
      namespace: this.namespace,
      credentials: async () => ({ token: 'fake-token' }),
    };
  }

  stop(): void {
    this.server.stop(true);
    for (const daemons of this.daemons.values()) {
      for (const daemon of daemons) {
        daemon.kill('SIGTERM');
        daemon.kill('SIGCONT');
      }
    }
  }

  async close(): Promise<void> {
    this.stop();
    await Promise.all(
      [...this.daemons.values()].flat().map((daemon) => daemon.exited),
    );
  }

  get executorExecs(): ExecRecord[] {
    return this.execs.filter((e) => e.command[0] === EXECUTOR_BINARY);
  }

  get lastExec(): ExecRecord | undefined {
    return this.execs.at(-1);
  }

  markReady(name: string): void {
    const sandbox = this.sandboxes.get(name);
    if (!sandbox) throw new Error(`no sandbox ${name}`);
    const meta = sandbox.metadata as Json;
    sandbox.status = {
      conditions: [{ type: 'Ready', status: 'True', reason: 'SandboxReady' }],
      selector: `agents.x-k8s.io/sandbox-name-hash=${meta.name},agents.x-k8s.io/sandbox-uid=${meta.uid}`,
      podIPs: ['10.42.0.9'],
      nodeName: 'retrofit',
    };
    this.addPod(name, meta.uid as string);
    for (const claim of this.claims.values()) {
      const binding = (
        claim.status as { sandbox?: { name: string } } | undefined
      )?.sandbox;
      if (binding?.name !== name) continue;
      (claim.status as Json).conditions = [{ type: 'Ready', status: 'True' }];
      this.bump(claim);
      this.emit(this.claimWatchers, 'MODIFIED', claim);
    }
    this.bump(sandbox);
    this.emit(this.sandboxWatchers, 'MODIFIED', sandbox);
  }

  markNotReady(name: string): void {
    const sandbox = this.sandboxes.get(name);
    if (!sandbox) throw new Error(`no sandbox ${name}`);
    (sandbox.status as Json).conditions = [
      { type: 'Ready', status: 'False', reason: 'PodNotRunning' },
    ];
    this.bump(sandbox);
    this.emit(this.sandboxWatchers, 'MODIFIED', sandbox);
  }

  killPod(name: string): void {
    for (const daemon of this.daemons.get(name) ?? []) daemon.kill('SIGTERM');
    const pod = this.pods.get(name);
    if (!pod) return;
    this.pods.delete(name);
    this.emit(this.podWatchers, 'DELETED', pod);
  }

  private addPod(name: string, uid: string, phase = 'Running'): void {
    const sandbox = this.sandboxes.get(name);
    const labels = sandbox
      ? podLabels(sandbox, name)
      : { 'agents.x-k8s.io/sandbox-name-hash': name };
    const pod: Json = {
      apiVersion: 'v1',
      kind: 'Pod',
      metadata: {
        name,
        namespace: this.namespace,
        labels,
        uid: `pod-uid-${++this.serial}`,
        ownerReferences: [{ kind: 'Sandbox', name, uid, controller: true }],
        resourceVersion: String(++this.revision),
      },
      spec: {},
      status: { phase },
    };
    this.pods.set(name, pod);
    this.emit(this.podWatchers, 'ADDED', pod);
  }

  putSecret(name: string, data: Record<string, string>): void {
    const secret: Json = {
      apiVersion: 'v1',
      kind: 'Secret',
      metadata: { name, namespace: this.namespace },
      type: 'Opaque',
      data: Object.fromEntries(
        Object.entries(data).map(([key, value]) => [
          key,
          Buffer.from(value).toString('base64'),
        ]),
      ),
    };
    this.bump(secret);
    this.secrets.set(name, secret);
  }

  secretRevision(name: string): string {
    const secret = this.secrets.get(name);
    if (!secret) throw new Error(`no secret ${name}`);
    return (secret.metadata as Json).resourceVersion as string;
  }

  secretValue(name: string, key: string): string | undefined {
    const data = (this.secrets.get(name)?.data ?? {}) as Record<string, string>;
    const raw = data[key];
    return raw === undefined
      ? undefined
      : Buffer.from(raw, 'base64').toString('utf8');
  }

  private shell(command: string[]): string {
    const [shell, flag, script, ...argv] = command;
    if (shell !== '/bin/sh' || flag !== '-c' || !script) return '';
    const secret = script.includes('umask 077');
    for (const [, index, path] of script.matchAll(
      /printf %s "\$(\d+)" > ([^\s;]+)/g,
    )) {
      this.put(path as string, argv[Number(index)] ?? '', secret);
    }
    const read = /(?:cat|head -c (\d+)) ([^\s;]+)/.exec(script);
    if (!read) return '';
    const text = this.take(read[2] as string);
    return read[1] ? text.slice(0, Number(read[1])) : text;
  }

  private put(path: string, content: string, secret: boolean): void {
    if (!this.opts.executor) {
      this.files.set(path, content);
      return;
    }
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(path, content, { mode: secret ? 0o600 : 0o644 });
  }

  private take(path: string): string {
    if (!this.opts.executor) return this.files.get(path) ?? '';
    return existsSync(path) && statSync(path).isFile()
      ? readFileSync(path, 'utf8')
      : '';
  }

  private startExecutor(ws: ServerWebSocket<SocketData>): void {
    const { exec } = ws.data;
    const executor = this.opts.executor;
    const refused = executor
      ? this.executorFails
      : 'exec: "mate-hands": executable file not found in $PATH';
    if (refused) {
      ws.send(
        frame(STATUS, JSON.stringify({ status: 'Failure', message: refused })),
      );
      ws.close(1000, 'command failed');
      return;
    }
    if (this.oldExecutor) {
      ws.data.old = true;
      return;
    }
    const args = exec.command.slice(1);
    const cwd = args.indexOf('--cwd');
    if (cwd >= 0) args[cwd + 1] = executor?.workspace ?? '';
    const daemon: Daemon = Bun.spawn(
      [
        '/bin/sh',
        '-c',
        'umask 000; exec "$@"',
        'mate-hands',
        process.execPath,
        DAEMON,
        ...args,
        '--state-dir',
        join(executor?.stateRoot ?? '', exec.pod),
      ],
      {
        stdin: 'pipe',
        stdout: 'pipe',
        stderr: 'pipe',
        env: {
          ...process.env,
          HOME: executor?.home ?? '',
          BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0',
          ...(executor?.credBroker === false
            ? { MATE_HANDS_CRED_BROKER: '0' }
            : {}),
        },
      },
    );
    ws.data.daemon = daemon;
    this.daemons.set(exec.pod, [...(this.daemons.get(exec.pod) ?? []), daemon]);
    const send = (bytes: Uint8Array) => {
      try {
        ws.send(bytes);
      } catch {}
    };
    const pipe = async (from: ReadableStream<Uint8Array>, channel: number) => {
      const reader = from.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        send(frame(channel, value));
      }
    };
    const piped = Promise.all([
      pipe(daemon.stdout, STDOUT),
      pipe(daemon.stderr, STDERR),
    ]);
    void daemon.exited.then(async (code) => {
      await piped.catch(() => {});
      if (exec.clientClosed) return;
      send(frame(STATUS, JSON.stringify(exitStatus(code))));
      try {
        ws.close(1000, 'command exited');
      } catch {}
    });
  }

  private answerOld(ws: ServerWebSocket<SocketData>, line: string): void {
    const request = JSON.parse(line) as Json;
    if (request.method !== 'hello') return;
    const { command } = ws.data.exec;
    const epoch = Number(command[command.indexOf('--epoch') + 1]);
    ws.send(
      frame(
        STDOUT,
        `${JSON.stringify({ id: request.id, result: { protocol: 1, epoch } })}\n`,
      ),
    );
  }

  private bump(object: Json): void {
    (object.metadata as Json).resourceVersion = String(++this.revision);
  }

  private emit(watchers: Set<Watcher>, type: string, object: Json): void {
    for (const watcher of watchers) watcher.push(type, object);
  }

  private async tokenRequest(
    request: Request,
    account: string,
  ): Promise<Response> {
    if (this.tokenRequestFails) {
      return status(403, this.tokenRequestFails, 'Forbidden');
    }
    const body = (await request.json()) as {
      spec?: { expirationSeconds?: number; audiences?: string[] };
    };
    this.tokenRequests.push({
      account,
      expirationSeconds: body.spec?.expirationSeconds ?? 0,
      audiences: body.spec?.audiences ?? [],
    });
    this.minted += 1;
    return Response.json({
      apiVersion: 'authentication.k8s.io/v1',
      kind: 'TokenRequest',
      status: { token: `sa-token-${this.minted}` },
    });
  }

  private route(
    request: Request,
    server: Server<SocketData>,
  ): Response | Promise<Response> | undefined {
    const url = new URL(request.url);
    const path = url.pathname;
    this.requests.push({
      method: request.method,
      path,
      query: url.searchParams.toString(),
    });
    const sandboxes = `/apis/agents.x-k8s.io/v1beta1/namespaces/${this.namespace}/sandboxes`;
    const pods = `/api/v1/namespaces/${this.namespace}/pods`;

    if (path.endsWith('/exec')) return this.upgrade(request, server, url);
    const extension =
      /^\/apis\/extensions\.agents\.x-k8s\.io\/v1beta1\/namespaces\/([^/]+)\/(sandboxclaims|sandboxtemplates|sandboxwarmpools)(?:\/([^/]+))?$/.exec(
        path,
      );
    if (extension && extension[1] === this.namespace) {
      return this.extension(request, url, extension[2] as string, extension[3]);
    }
    if (path === sandboxes) {
      if (request.method === 'POST') return this.create(request);
      return this.list(this.sandboxes, this.sandboxWatchers, url);
    }
    if (path.startsWith(`${sandboxes}/`)) {
      return this.one(request, path.slice(sandboxes.length + 1), url);
    }
    if (path === pods) return this.list(this.pods, this.podWatchers, url);
    const secrets = `/api/v1/namespaces/${this.namespace}/secrets/`;
    if (path.startsWith(secrets)) {
      return this.secret(request, path.slice(secrets.length), url);
    }
    const token = /\/serviceaccounts\/([^/]+)\/token$/.exec(path);
    if (token && request.method === 'POST') {
      return this.tokenRequest(request, token[1] as string);
    }
    return status(404, `no route ${path}`, 'NotFound');
  }

  private async extension(
    request: Request,
    url: URL,
    kind: string,
    name?: string,
  ): Promise<Response> {
    const store =
      kind === 'sandboxclaims'
        ? this.claims
        : kind === 'sandboxwarmpools'
          ? this.pools
          : this.templates;
    if (request.method === 'GET') {
      if (!name) return this.list(store, this.claimWatchers, url);
      const object = store.get(name);
      return object
        ? Response.json(object)
        : status(404, `no ${kind} ${name}`, 'NotFound');
    }
    if (request.method === 'DELETE' && name) {
      const object = store.get(name);
      if (!object) return status(404, `no ${kind} ${name}`, 'NotFound');
      const options = (request.body ? await request.json() : {}) as {
        preconditions?: { uid?: string };
      };
      if (kind === 'sandboxclaims')
        this.deletedClaimUids.push(options.preconditions?.uid);
      if (
        options.preconditions?.uid &&
        options.preconditions.uid !== (object.metadata as Json).uid
      )
        return status(409, 'object UID has changed', 'Conflict');
      if (this.deleteFails)
        return status(500, `cannot delete ${name}`, 'Error');
      store.delete(name);
      if (kind === 'sandboxclaims') {
        const bound = (
          object.status as { sandbox?: { name: string } } | undefined
        )?.sandbox?.name;
        const worker = bound && this.sandboxes.get(bound);
        const owners = worker
          ? ((worker.metadata as Json).ownerReferences as { uid: string }[])
          : [];
        if (
          bound &&
          owners.some((owner) => owner.uid === (object.metadata as Json).uid)
        )
          this.removeWorker(bound);
        this.emit(this.claimWatchers, 'DELETED', object);
      }
      return Response.json({ status: 'Success' });
    }
    const body = (await request.json()) as Json;
    if (request.method === 'POST') {
      const meta = body.metadata as Json;
      name = meta.name as string;
      if (store.has(name))
        return status(409, `${kind} ${name} exists`, 'AlreadyExists');
      meta.uid = `uid-${++this.serial}`;
      this.bump(body);
      store.set(name, body);
      if (kind === 'sandboxclaims') this.bindClaim(name, body);
      return Response.json(body, { status: 201 });
    }
    if (
      name &&
      request.method === 'PATCH' &&
      request.headers.get('content-type') === 'application/apply-patch+yaml'
    ) {
      const current = store.get(name);
      const changed =
        JSON.stringify(current?.spec) !== JSON.stringify(body.spec);
      if (!current || changed) {
        (body.metadata as Json).uid = current
          ? (current.metadata as Json).uid
          : `uid-${++this.serial}`;
        this.bump(body);
        store.set(name, body);
        if (kind === 'sandboxtemplates') {
          for (const [pool, value] of this.pools) {
            if (
              (value.spec as { sandboxTemplateRef: { name: string } })
                .sandboxTemplateRef.name !== name
            )
              continue;
            for (const worker of this.poolMembers(pool))
              this.removeWorker(worker);
            this.fillPool(pool);
          }
        }
        if (kind === 'sandboxwarmpools') this.fillPool(name);
      }
      return Response.json(store.get(name), { status: current ? 200 : 201 });
    }
    if (!name || !store.has(name))
      return status(404, `no ${kind} ${name}`, 'NotFound');
    if (this.patchDelayMs) await Bun.sleep(this.patchDelayMs);
    if (this.patchFails)
      return status(403, `${kind} "${name}" is forbidden`, 'Forbidden');
    const previous = store.get(name) as Json;
    const patchUid = (body.metadata as Json | undefined)?.uid;
    if (patchUid && patchUid !== (previous.metadata as Json).uid)
      return status(409, 'object UID has changed', 'Conflict');
    this.patches.push({
      name,
      contentType: request.headers.get('content-type'),
      query: url.searchParams.toString(),
      body,
    });
    merge(previous, body);
    this.bump(previous);
    if (kind === 'sandboxwarmpools') this.fillPool(name);
    if (kind === 'sandboxclaims')
      this.emit(this.claimWatchers, 'MODIFIED', previous);
    return Response.json(previous);
  }

  private removeWorker(name: string): void {
    const object = this.sandboxes.get(name);
    if (!object) return;
    this.sandboxes.delete(name);
    this.killPod(name);
    this.emit(this.sandboxWatchers, 'DELETED', object);
  }

  poolMembers(name: string): string[] {
    return [...this.sandboxes]
      .filter(([, sandbox]) =>
        (
          (sandbox.metadata as Json).ownerReferences as
            | { kind: string; name: string }[]
            | undefined
        )?.some(
          (owner) => owner.kind === 'SandboxWarmPool' && owner.name === name,
        ),
      )
      .map(([worker]) => worker);
  }

  private createWorker(
    name: string,
    pool: string,
    owner: { kind: string; name: string; uid: unknown; controller: boolean },
  ): Json {
    const spec = this.pools.get(pool)?.spec as {
      sandboxTemplateRef: { name: string };
    };
    const template = this.templates.get(spec.sandboxTemplateRef.name) as Json;
    const podTemplate = structuredClone(
      (template.spec as Json).podTemplate as Json,
    );
    const volumeClaimTemplates = (template.spec as Json).volumeClaimTemplates;
    const sandbox: Json = {
      apiVersion: 'agents.x-k8s.io/v1beta1',
      kind: 'Sandbox',
      metadata: {
        name,
        uid: `uid-${++this.serial}`,
        labels: {},
        ownerReferences: [owner],
      },
      spec: {
        podTemplate,
        ...(volumeClaimTemplates
          ? { volumeClaimTemplates: structuredClone(volumeClaimTemplates) }
          : {}),
      },
    };
    this.bump(sandbox);
    this.sandboxes.set(name, sandbox);
    this.emit(this.sandboxWatchers, 'ADDED', sandbox);
    if (this.readyOnCreate) this.markReady(name);
    return sandbox;
  }

  private fillPool(pool: string): void {
    const members = this.poolMembers(pool);
    const desired = this.pools.get(pool);
    if (!desired) throw new Error(`no warm pool ${pool}`);
    const target = (desired.spec as { replicas: number }).replicas;
    for (const extra of members.slice(target)) this.removeWorker(extra);
    for (let i = members.length; i < target; i++) {
      this.createWorker(`${pool}-${++this.serial}`, pool, {
        kind: 'SandboxWarmPool',
        name: pool,
        uid: (desired.metadata as Json).uid as string,
        controller: true,
      });
    }
  }

  private bindClaim(name: string, claim: Json): void {
    const pool = (claim.spec as { warmPoolRef: { name: string } }).warmPoolRef
      .name;
    if (!this.pools.has(pool)) return;
    const warm = this.poolMembers(pool).find((worker) => {
      const status = this.sandboxes.get(worker)?.status as
        | { conditions?: { type: string; status: string }[] }
        | undefined;
      return status?.conditions?.some(
        (c) => c.type === 'Ready' && c.status === 'True',
      );
    });
    const owner = {
      kind: 'SandboxClaim',
      name,
      uid: (claim.metadata as Json).uid,
      controller: true,
    };
    const bound = warm ?? name;
    claim.status = {
      sandbox: { name: bound },
      conditions: [{ type: 'Ready', status: 'False' }],
    };
    const worker = warm
      ? (this.sandboxes.get(warm) as Json)
      : this.createWorker(bound, pool, owner);
    const meta = worker.metadata as Json;
    meta.ownerReferences = [owner];
    (meta.labels as Json)['agents.x-k8s.io/launch-type'] = warm
      ? 'warm'
      : 'cold';
    if (warm) {
      (claim.status as Json).conditions = [{ type: 'Ready', status: 'True' }];
      this.fillPool(pool);
    }
    this.emit(this.claimWatchers, 'ADDED', claim);
  }

  private async create(request: Request): Promise<Response> {
    const object = (await request.json()) as Json;
    const meta = object.metadata as Json;
    const name = meta.name as string;
    if (this.sandboxes.has(name)) {
      return status(409, `sandboxes "${name}" already exists`, 'AlreadyExists');
    }
    meta.uid = `uid-${++this.serial}`;
    meta.namespace = this.namespace;
    this.bump(object);
    this.sandboxes.set(name, object);
    this.emit(this.sandboxWatchers, 'ADDED', object);
    if (this.readyOnCreate) this.markReady(name);
    return Response.json(this.sandboxes.get(name), { status: 201 });
  }

  private async secret(
    request: Request,
    name: string,
    url: URL,
  ): Promise<Response> {
    const secret = this.secrets.get(name);
    if (!secret) return status(404, `secrets "${name}" not found`, 'NotFound');
    if (request.method === 'PATCH') {
      if (this.patchFails || this.secretPatchFails) {
        return status(403, `secrets "${name}" is forbidden`, 'Forbidden');
      }
      const body = (await request.json()) as Json;
      this.patches.push({
        name,
        contentType: request.headers.get('content-type'),
        query: url.searchParams.toString(),
        body,
      });
      const want = ((body.metadata ?? {}) as Json).resourceVersion;
      if (want && want !== (secret.metadata as Json).resourceVersion) {
        return status(
          409,
          `Operation cannot be fulfilled on secrets "${name}": the object has been modified`,
          'Conflict',
        );
      }
      merge(secret, body);
      this.bump(secret);
      return Response.json(secret);
    }
    const served = Response.json(secret);
    if (this.secretMovesAfterRead > 0) {
      this.secretMovesAfterRead -= 1;
      this.bump(secret);
    }
    return served;
  }

  private async one(
    request: Request,
    name: string,
    url: URL,
  ): Promise<Response> {
    const sandbox = this.sandboxes.get(name);
    if (request.method === 'DELETE') {
      if (!sandbox) return status(404, `no sandbox ${name}`, 'NotFound');
      if (this.deleteFails) {
        return status(500, `sandboxes "${name}" could not be deleted`, 'Error');
      }
      this.sandboxes.delete(name);
      this.killPod(name);
      this.emit(this.sandboxWatchers, 'DELETED', sandbox);
      return Response.json({ kind: 'Status', status: 'Success' });
    }
    if (!sandbox) return status(404, `no sandbox ${name}`, 'NotFound');
    if (request.method === 'PATCH') {
      if (this.patchDelayMs) await Bun.sleep(this.patchDelayMs);
      if (this.patchFails) {
        return status(403, `sandboxes "${name}" is forbidden`, 'Forbidden');
      }
      const body = (await request.json()) as Json;
      this.patches.push({
        name,
        contentType: request.headers.get('content-type'),
        query: url.searchParams.toString(),
        body,
      });
      const want = ((body.metadata ?? {}) as Json).resourceVersion;
      if (want && want !== (sandbox.metadata as Json).resourceVersion) {
        return status(
          409,
          `Operation cannot be fulfilled on sandboxes "${name}": the object has been modified`,
          'Conflict',
        );
      }
      merge(sandbox, body);
      const mode = (sandbox.spec as Json | undefined)?.operatingMode;
      if (mode === 'Suspended') {
        this.killPod(name);
        sandbox.status = {
          ...((sandbox.status as Json | undefined) ?? {}),
          conditions: [
            {
              type: 'Ready',
              status: 'False',
              reason: 'PodAbsent',
              message: 'Sandbox is suspended',
            },
          ],
        };
      } else if (
        mode === 'Running' &&
        !this.pods.has(name) &&
        this.readyOnCreate
      ) {
        this.markReady(name);
      } else {
        this.bump(sandbox);
        this.emit(this.sandboxWatchers, 'MODIFIED', sandbox);
        const pod = this.pods.get(name);
        if (pod) {
          (pod.metadata as Json).labels = podLabels(sandbox, name);
          this.bump(pod);
          this.emit(this.podWatchers, 'MODIFIED', pod);
        }
      }
      if (mode === 'Suspended') {
        this.bump(sandbox);
        this.emit(this.sandboxWatchers, 'MODIFIED', sandbox);
      }
    }
    return Response.json(sandbox);
  }

  private list(
    store: Map<string, Json>,
    watchers: Set<Watcher>,
    url: URL,
  ): Response {
    const labelSelector = url.searchParams.get('labelSelector');
    const fieldSelector = url.searchParams.get('fieldSelector');
    const keep = (object: Json) =>
      matches(object, labelSelector) && named(object, fieldSelector);
    if (url.searchParams.get('watch') !== 'true') {
      return Response.json({
        metadata: { resourceVersion: String(this.revision) },
        items: [...store.values()].filter(keep),
      });
    }
    const seconds = Number(url.searchParams.get('timeoutSeconds') ?? '10');
    let watcher: Watcher;
    let open = true;
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => {
        const finish = () => {
          if (!open) return;
          open = false;
          watchers.delete(watcher);
          controller.close();
        };
        watcher = {
          push: (type, object) => {
            if (!open || !keep(object)) return;
            controller.enqueue(
              encoder.encode(`${JSON.stringify({ type, object })}\n`),
            );
          },
        };
        watchers.add(watcher);
        setTimeout(finish, seconds * 1000).unref?.();
      },
      cancel: () => {
        open = false;
        watchers.delete(watcher);
      },
    });
    return new Response(body, {
      headers: { 'Content-Type': 'application/json' },
    });
  }

  private upgrade(
    request: Request,
    server: Server<SocketData>,
    url: URL,
  ): Response | undefined {
    const parts = url.pathname.split('/');
    const pod = parts[parts.length - 2] ?? '';
    const protocol = request.headers.get('sec-websocket-protocol');
    const exec: ExecRecord = {
      pod,
      container: url.searchParams.get('container') ?? '',
      command: url.searchParams.getAll('command'),
      protocol,
      authorization: request.headers.get('authorization'),
      stdin: [],
      clientClosed: false,
      podLabels: { ...labelsOf(this.pods.get(pod) ?? { metadata: {} }) },
    };
    if (this.refuseExecutor && exec.command[0] === EXECUTOR_BINARY) {
      return status(403, `pods "${pod}" is forbidden`, 'Forbidden');
    }
    this.execs.push(exec);
    const expectedStdinBytes =
      exec.command[3] === 'mate-restore' && exec.command[4] !== undefined
        ? Number(exec.command[4])
        : null;
    const upgraded = server.upgrade(request, {
      data: {
        exec,
        buffer: '',
        daemon: null,
        old: false,
        rawStdin: [],
        rawStdinBytes: 0,
        expectedStdinBytes: Number.isFinite(expectedStdinBytes)
          ? expectedStdinBytes
          : null,
        handled: false,
      },
      headers: protocol ? { 'Sec-WebSocket-Protocol': protocol } : undefined,
    });
    return upgraded
      ? undefined
      : status(400, 'expected a websocket', 'BadRequest');
  }

  private async finishCustomExec(
    ws: ServerWebSocket<SocketData>,
    stdin: Uint8Array,
  ): Promise<void> {
    if (ws.data.handled) return;
    ws.data.handled = true;
    const handler = this.execHandler;
    if (!handler) {
      ws.send(frame(STATUS, JSON.stringify({ status: 'Success' })));
      ws.close(1000, 'command completed');
      return;
    }
    try {
      const result = await handler(
        ws.data.exec.command,
        stdin,
        ws.data.exec.pod,
      );
      if (result.stdout && result.stdout.length > 0) {
        ws.send(frame(STDOUT, result.stdout));
      }
      if (result.stderr) {
        ws.send(frame(STDERR, result.stderr));
      }
      ws.send(
        frame(
          STATUS,
          JSON.stringify(
            result.ok === false
              ? { status: 'Failure', message: result.stderr || 'failed' }
              : { status: 'Success' },
          ),
        ),
      );
    } catch (error) {
      ws.send(
        frame(
          STATUS,
          JSON.stringify({
            status: 'Failure',
            message: error instanceof Error ? error.message : String(error),
          }),
        ),
      );
    }
    ws.close(1000, 'command completed');
  }

  private onStdin(
    ws: ServerWebSocket<SocketData>,
    message: string | Buffer,
  ): void {
    const bytes =
      typeof message === 'string' ? encoder.encode(message) : message;
    if (bytes.length === 0 || bytes[0] !== STDIN) return;
    const payload = bytes.subarray(1);
    if (
      this.execHandler &&
      ws.data.expectedStdinBytes !== null &&
      !ws.data.handled
    ) {
      const chunk = new Uint8Array(payload);
      ws.data.rawStdin.push(chunk);
      ws.data.rawStdinBytes += chunk.byteLength;
      if (ws.data.rawStdinBytes >= ws.data.expectedStdinBytes) {
        const merged = new Uint8Array(ws.data.expectedStdinBytes);
        let offset = 0;
        for (const part of ws.data.rawStdin) {
          const slice = part.subarray(
            0,
            Math.max(0, ws.data.expectedStdinBytes - offset),
          );
          merged.set(slice, offset);
          offset += slice.byteLength;
        }
        void this.finishCustomExec(ws, merged);
      }
      return;
    }
    const { daemon } = ws.data;
    if (daemon) {
      const onError = (error: unknown) => {
        if ((error as NodeJS.ErrnoException)?.code !== 'EPIPE') throw error;
      };
      try {
        daemon.stdin.write(payload);
        void Promise.resolve(daemon.stdin.flush()).catch(onError);
      } catch (error) {
        onError(error);
      }
    }
    ws.data.buffer += decoder.decode(payload);
    for (;;) {
      const at = ws.data.buffer.indexOf('\n');
      if (at < 0) break;
      const line = ws.data.buffer.slice(0, at).trim();
      ws.data.buffer = ws.data.buffer.slice(at + 1);
      if (!line) continue;
      ws.data.exec.stdin.push(line);
      if (ws.data.old) this.answerOld(ws, line);
    }
  }
}
