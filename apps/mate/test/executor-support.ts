import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Context } from '@earendil-works/chord/context';
import {
  BACKGROUND_CONTEXT,
  withAbortSignal,
} from '@earendil-works/chord/context';
import type { ThreadRef } from '../src/channel.ts';
import type { SandboxConfig } from '../src/config.ts';
import { Epochs } from '../src/executor-env.ts';
import {
  type ExecClose,
  type ExecOptions,
  type ExecStream,
  Kube,
} from '../src/kube.ts';
import type {
  ExecutorCallResult,
  ExecutorConnectResult,
  ExecutorConnectSample,
  ExecutorDropReason,
  ExecutorInstruments,
  GitAuthor,
  KubeExecutorDeps,
  LeaseEvent,
  MintResult,
  MintSample,
  SandboxGoneReason,
  TeardownReason,
  ThreadExecutor,
  ThreadExecutorHooks,
  TokenSource,
  TurnIdentityContext,
  TurnSandboxSource,
} from '../src/lease.ts';
import { type Lane, type Profile, runProfile } from '../src/profiles.ts';
import type { TurnLeaseImpl } from '../src/sandbox-lease.ts';
import { KubeExecutor } from '../src/sandboxes.ts';
import { FakeKube } from './fakeapi.ts';
import { FIXTURE_PROFILES as PROFILES } from './fixtures-profiles.ts';
import { RecordingLog } from './support.ts';

export const DAEMON = Bun.resolveSync('@repo/mate-hands/main', import.meta.dir);

export const OPERATOR = PROFILES.get('operator') as Profile;
export const SCHEDULED_OPERATOR = runProfile(OPERATOR, 'schedule');
export const INVESTIGATOR = PROFILES.get('investigator') as Profile;

export class RecordingExecutorInstruments implements ExecutorInstruments {
  live = 0;
  waiters = 0;
  readonly waitersBy: Record<Lane, number> = { interactive: 0, automation: 0 };
  pool: { ready: number; wanted: number } | null = null;
  readonly mints: MintResult[] = [];
  readonly mintSamples: MintSample[] = [];
  readonly connects: {
    result: ExecutorConnectResult;
    sample: ExecutorConnectSample;
  }[] = [];
  readonly calls: { method: string; result: ExecutorCallResult; ms: number }[] =
    [];
  readonly drops: ExecutorDropReason[] = [];
  readonly tokenMints: string[] = [];
  readonly tokenStamps: string[] = [];
  readonly teardowns: TeardownReason[] = [];
  readonly turnSandboxes: TurnSandboxSource[] = [];
  readonly snapshotOps: {
    op: 'capture' | 'restore' | 'delete' | 'suspend' | 'resume';
    result: 'ok' | 'error';
    bytes?: number;
  }[] = [];

  sandboxesLive(count: number): void {
    this.live = count;
  }
  sandboxWaiters(count: number, lane: Lane): void {
    this.waitersBy[lane] = count;
    if (lane === 'interactive') this.waiters = count;
  }
  spares(ready: number, wanted: number): void {
    this.pool = { ready, wanted };
  }
  minted(result: MintResult, sample?: MintSample): void {
    this.mints.push(result);
    if (sample) this.mintSamples.push(sample);
  }
  executorConnected(
    result: ExecutorConnectResult,
    sample: ExecutorConnectSample,
  ): void {
    this.connects.push({ result, sample });
  }
  executorCall(method: string, result: ExecutorCallResult, ms: number): void {
    this.calls.push({ method, result, ms });
  }
  executorDropped(reason: ExecutorDropReason): void {
    this.drops.push(reason);
  }
  githubTokenMinted(result: string): void {
    this.tokenMints.push(result);
  }
  githubTokenStamped(result: string): void {
    this.tokenStamps.push(result);
  }
  teardown(reason: TeardownReason): void {
    this.teardowns.push(reason);
  }
  turnSandbox(source: TurnSandboxSource): void {
    this.turnSandboxes.push(source);
  }
  snapshotOp(
    op: 'capture' | 'restore' | 'delete' | 'suspend' | 'resume',
    result: 'ok' | 'error',
    bytes?: number,
  ): void {
    this.snapshotOps.push({ op, result, bytes });
  }
}

const dirs: string[] = [];
const spawned: ReturnType<typeof Bun.spawn>[] = [];

export function tempDir(name: string): string {
  const made = mkdtempSync(join(tmpdir(), `mate-hands-${name}-`));
  dirs.push(made);
  return made;
}

export async function cleanUp(): Promise<void> {
  await closeRigs();
  for (const proc of spawned.splice(0)) {
    proc.kill('SIGTERM');
    proc.kill('SIGCONT');
    await proc.exited;
  }
  for (const made of dirs.splice(0)) {
    rmSync(made, { recursive: true, force: true });
  }
}

export interface Started {
  exec: ExecStream;
  proc: ReturnType<typeof Bun.spawn>;
  cwd: string;
  state: string;
}

export interface DaemonOptions {
  epoch?: number;
  cwd?: string;
  home?: string;
  state?: string;
  args?: string[];
}

export function daemon(opts: DaemonOptions = {}): Started {
  const cwd = opts.cwd ?? tempDir('cwd');
  const state = opts.state ?? tempDir('state');
  const proc = Bun.spawn(
    [
      '/bin/sh',
      '-c',
      'umask 000; exec "$@"',
      'mate-hands',
      process.execPath,
      DAEMON,
      '--epoch',
      String(opts.epoch ?? 1),
      '--cwd',
      cwd,
      '--state-dir',
      state,
      ...(opts.args ?? []),
    ],
    {
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'pipe',
      env: {
        ...process.env,
        ...(opts.home ? { HOME: opts.home } : {}),
        BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0',
      },
    },
  );
  spawned.push(proc);
  const stdin = new WritableStream<Uint8Array>({
    async write(chunk) {
      proc.stdin.write(chunk);
      await proc.stdin.flush();
    },
  });
  const exec: ExecStream = {
    stdout: proc.stdout,
    stdin,
    closed: proc.exited.then(
      (code): ExecClose => ({
        code,
        reason: `exited ${code}`,
        status:
          code === 0
            ? { status: 'Success' }
            : { status: 'Failure', message: `exit status ${code}` },
      }),
    ),
    close: () => {},
  };
  return { exec, proc, cwd, state };
}

function flag(command: string[], name: string): string | undefined {
  const at = command.indexOf(name);
  return at < 0 ? undefined : command[at + 1];
}

export interface PipeKube {
  kube: Kube;
  readonly started: Started[];
  readonly commands: string[][];
}

export function pipeKube(opts: {
  cwd: string;
  home?: string;
  state?: string;
  args?: string[];
}): PipeKube {
  const state = opts.state ?? tempDir('state');
  const started: Started[] = [];
  const commands: string[][] = [];
  const kube = {
    namespace: 'mate',
    async exec(exec: ExecOptions): Promise<ExecStream> {
      commands.push(exec.command);
      const run = daemon({
        epoch: Number(flag(exec.command, '--epoch')),
        cwd: opts.cwd,
        home: opts.home,
        state,
        args: opts.args,
      });
      started.push(run);
      return run.exec;
    },
  } as unknown as Kube;
  return { kube, started, commands };
}

export function alive(pid: number): boolean {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    return stat.slice(stat.lastIndexOf(')') + 2)[0] !== 'Z';
  } catch {
    return false;
  }
}

export async function pidsIn(path: string, count: number): Promise<number[]> {
  for (let i = 0; i < 250; i++) {
    const pids = await Bun.file(path)
      .text()
      .then((t) => t.split('\n').filter(Boolean).map(Number))
      .catch(() => []);
    if (pids.length >= count) return pids;
    await Bun.sleep(20);
  }
  throw new Error(`no pids in ${path}`);
}

export async function until(what: () => boolean, ms = 5_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!what()) {
    if (Date.now() > deadline) throw new Error('it never happened');
    await Bun.sleep(10);
  }
}

export const THREAD: ThreadRef = {
  channel: 'discord',
  thread: '1509024937422356777',
  chat: '1509024937422356532',
};
export const OTHER_THREAD: ThreadRef = {
  channel: 'discord',
  thread: '1509024937422356999',
  chat: '1509024937422356532',
};
export const THIRD_THREAD: ThreadRef = {
  channel: 'discord',
  thread: '1509024937422356888',
  chat: '1509024937422356532',
};
export const GUILD = '1509024936717455381';

export const SANDBOX_IMAGE =
  'ghcr.io/jonpulsifer/mate-sandbox:latest@sha256:6f135be2df9ddf2cca529e845b3325cba5c6e72c8587c1ce48ec30bd5b10cbac';

export const SANDBOX_CONFIG: SandboxConfig = {
  imageFile: '/var/run/mate/sandbox-image/image',
  runtimeClasses: ['kata-clh'],
  nodeLabel: null,
  namespace: 'mate',
  checkoutRepo: 'https://github.com/jonpulsifer/infra',
  checkoutMirror: null,
  checkoutRef: 'main',
  turnTimeoutMs: 4000,
  spares: 0,
  vault: null,
  kubeServiceAccount: null,
  kubeReaderServiceAccount: null,
  kubeContext: 'offsite',
  kubePeers: [],
  labJump: 'capsule.lolwtf.ca',
  github: false,
  kthx: {
    origin: null,
    gcp: null,
  },
  switchboard: null,
};

export class Hooks implements ThreadExecutorHooks {
  readonly sandboxes: string[] = [];
  readonly gone: SandboxGoneReason[] = [];
  onSandbox(name: string): void {
    this.sandboxes.push(name);
  }
  onSandboxGone(reason: SandboxGoneReason): void {
    this.gone.push(reason);
  }
}

export interface Turn {
  readonly lease: TurnLeaseImpl;
  readonly env: ThreadExecutor['env'];
  readonly events: LeaseEvent[];
  kinds(): string[];
  end(): void;
}

export function begin(
  thread: ThreadExecutor,
  turnContext?: TurnIdentityContext,
  profile?: Profile,
): Turn {
  const events: LeaseEvent[] = [];
  const controller = new AbortController();
  const lease = thread.beginTurn(
    {
      onEvent: (event) => events.push(event),
      signal: controller.signal,
      ...(turnContext ? { turnContext } : {}),
    },
    profile,
  ) as TurnLeaseImpl;
  return {
    lease,
    env: thread.env,
    events,
    kinds: () =>
      events.map((e) => (e.kind === 'step' ? `step:${e.step}` : e.kind)),
    end: () => controller.abort(),
  };
}

export function aborting(): { context: Context; abort: () => void } {
  const controller = new AbortController();
  return {
    context: withAbortSignal(controller.signal, BACKGROUND_CONTEXT),
    abort: () => controller.abort(),
  };
}

export class FakeApp implements TokenSource {
  minted = 0;
  asked = 0;
  readonly revoked: string[] = [];
  author: GitAuthor | null = {
    name: 'jonpulsifer[bot]',
    email: '332275392+jonpulsifer[bot]@users.noreply.github.com',
  };
  failMint: Error | null = null;
  hold: Promise<void> | null = null;
  async token(): Promise<{ token: string }> {
    this.asked += 1;
    if (this.hold) await this.hold;
    if (this.failMint) throw this.failMint;
    this.minted += 1;
    return { token: `ghs-token-${this.minted}` };
  }
  async revoke(token: string): Promise<void> {
    this.revoked.push(token);
  }
}

export interface Rig {
  readonly fake: FakeKube;
  readonly kube: Kube;
  readonly log: RecordingLog;
  readonly metrics: RecordingExecutorInstruments;
  readonly workspace: string;
  readonly home: string;
  executor: KubeExecutor;
  another(overrides?: Partial<KubeExecutorDeps>): KubeExecutor;
}

const fakes: FakeKube[] = [];

export function rig(
  opts: {
    config?: Partial<SandboxConfig>;
    deps?: Partial<KubeExecutorDeps>;
    credBroker?: boolean;
  } = {},
): Rig {
  const workspace = tempDir('workspace');
  const home = tempDir('home');
  const fake = new FakeKube({
    executor: {
      workspace,
      home,
      stateRoot: tempDir('state'),
      ...(opts.credBroker === undefined ? {} : { credBroker: opts.credBroker }),
    },
  });
  fakes.push(fake);
  const kube = new Kube(fake.config());
  const log = new RecordingLog();
  const metrics = new RecordingExecutorInstruments();
  const make = (overrides: Partial<KubeExecutorDeps> = {}) =>
    new KubeExecutor(
      {
        profiles: PROFILES,
        defaultProfile: () => 'operator',
        kube,
        config: { ...SANDBOX_CONFIG, ...opts.config },
        image: async () => SANDBOX_IMAGE,
        guildId: GUILD,
        capacity: () => 4,
        log,
        metrics,
        readyTimeoutMs: 4000,
        goneTimeoutMs: 4000,
        ...opts.deps,
        ...overrides,
      },
      {
        workspace,
        home,
        expectHome: home,
        epochs: new Epochs(),
      },
    );
  return {
    fake,
    kube,
    log,
    metrics,
    workspace,
    home,
    executor: make(),
    another: make,
  };
}

export async function closeRigs(): Promise<void> {
  await Promise.all(fakes.splice(0).map((fake) => fake.close()));
}
