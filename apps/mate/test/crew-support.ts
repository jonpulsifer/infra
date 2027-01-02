import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Provider } from '@earendil-works/pi-ai';
import {
  type FauxResponseFactory,
  type FauxResponseStep,
  fauxProvider,
} from '@earendil-works/pi-ai/providers/faux';
import type { SQL } from 'bun';
import { GatewayDispatchEvents } from 'discord-api-types/v10';
import type { ChannelListener } from '../src/channel.ts';
import { type Clock, type Handle, systemClock } from '../src/clock.ts';
import type { BrainConfig, Config, SandboxConfig } from '../src/config.ts';
import { discordListener } from '../src/discord.ts';
import type { Log } from '../src/log.ts';
import { People } from '../src/people.ts';
import type { Database } from '../src/store.ts';
import { type FakeDiscord, FakeGateway, settle } from './support.ts';

export const GUILD = '140000000000000001';
export const SANDBOX_IMAGE = 'ghcr.io/jonpulsifer/mate-sandbox:test';

const tempDirs: string[] = [];

export function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), `mate-${prefix}-`));
  tempDirs.push(dir);
  return dir;
}

export function cleanUp(): void {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
}

export const SANDBOX_CONFIG: SandboxConfig = {
  backend: 'kube',
  imageFile: '/nonexistent/image',
  runtimeClasses: ['runc', 'kata-clh', 'gvisor'],
  nodeLabel: { key: 'lolwtf.ca/sandbox', value: 'true' },
  namespace: 'crew',
  checkoutRepo: 'jonpulsifer/infra',
  checkoutMirror: null,
  checkoutRef: 'origin/main',
  turnTimeoutMs: 30 * 60_000,
  spares: 0,
  vault: null,
  github: false,
  kubeServiceAccount: null,
  kubeReaderServiceAccount: null,
  kubeContext: 'offsite',
  kubePeers: [],
  labJump: 'capsule',
  kthx: { origin: null, gcp: null },
  switchboard: null,
};

export const ME = '900000000000000001';
export const OWNER = '308072071949320204';
export const CHANNEL = '1509024937422356532';
export const APP = '900000000000000002';

export class RealClock implements Clock {
  private readonly timers = new Map<ReturnType<typeof setTimeout>, number>();

  now(): number {
    return Date.now();
  }

  after(ms: number, fn: () => void): Handle {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      fn();
    }, ms);
    this.timers.set(timer, ms);
    return timer;
  }

  armed(): number[] {
    return [...this.timers.values()];
  }

  cancel(handle: Handle): void {
    const timer = handle as ReturnType<typeof setTimeout>;
    clearTimeout(timer);
    this.timers.delete(timer);
  }

  sleep(ms: number, signal?: AbortSignal): Promise<void> {
    return systemClock.sleep(ms, signal);
  }

  stop(): void {
    for (const timer of this.timers.keys()) clearTimeout(timer);
    this.timers.clear();
  }
}

export function profileRoot(): string {
  const root = tempDir('profile');
  writeFileSync(join(root, 'AGENTS.md'), 'You help.\n');
  return root;
}

export interface ConfigOverrides
  extends Partial<Omit<Config, 'sandbox' | 'brain'>> {
  readonly sandbox?: Partial<SandboxConfig>;
  readonly brain?: Partial<BrainConfig>;
}

export function crewConfig(overrides: ConfigOverrides = {}): Config {
  const { sandbox, brain, ...rest } = overrides;
  const imageFile = join(tempDir('sandbox-image'), 'image');
  writeFileSync(imageFile, SANDBOX_IMAGE);
  return {
    token: 'discord-token',
    guildId: GUILD,
    allowedUserIds: new Set([OWNER]),
    allowedChannelIds: new Set([CHANNEL]),
    quietMs: 3_600_000,
    maxConcurrent: 3,
    maxSandboxes: 4,
    port: 0,
    sandbox: {
      ...SANDBOX_CONFIG,
      imageFile,
      turnTimeoutMs: 30 * 60_000,
      ...sandbox,
    },
    voice: {
      model: 'faux/faux',
      thinking: 'off',
      timeoutMs: 20_000,
      fillerMs: 1_200,
      speechEngineKeySha256: null,
      voices: [],
      web: null,
    },
    brain: {
      model: 'faux/faux',
      thinking: 'off',
      fallbackModel: null,
      fallbackThinking: null,
      chatModel: null,
      databaseUrl: null,
      databaseCaFile: '/nonexistent/ca.crt',
      mcp: null,
      profileRoot: profileRoot(),
      sessionRetentionDays: 0,
      ...brain,
    },
    githubApp: null,
    sshKeyFile: null,
    talosconfigFile: null,
    web: { port: 0, peopleFile: null },
    ...rest,
  };
}

export interface TestDatabase extends Database {
  onClose: () => void | Promise<void>;
}

export function testDatabase(sql: SQL | null): TestDatabase {
  const db: TestDatabase = {
    sql,
    up: () => sql !== null,
    ready: sql ? Promise.resolve() : new Promise(() => {}),
    onClose: () => {},
    close: async () => {
      await db.onClose();
    },
  };
  return db;
}

export function fauxModel(): {
  provider: Provider;
  budgetProvider: Provider;
  respond(...steps: FauxResponseStep[]): void;
} {
  const faux = fauxProvider({
    api: 'faux',
    provider: 'faux',
    tokenSize: { min: 3, max: 3 },
    models: [{ id: 'faux', reasoning: true }],
  });
  const budget = fauxProvider({
    api: 'faux',
    provider: 'aperture',
    tokenSize: { min: 3, max: 3 },
    models: [{ id: 'gpt-6-luna', reasoning: true }],
  });
  return {
    provider: faux.provider,
    budgetProvider: budget.provider,
    respond: (...steps) => {
      let next = 0;
      const shared: FauxResponseFactory[] = steps.map(
        () => (context, options, state, model) => {
          const step = steps[next++];
          if (!step) throw new Error('the faux model ran out of responses');
          return typeof step === 'function'
            ? step(context, options, state, model)
            : step;
        },
      );
      faux.setResponses(shared);
      budget.setResponses(shared);
    },
  };
}

const serial = 0;

export class DiscordDriver {
  readonly gateway = new FakeGateway();
  readonly listener: ChannelListener;

  constructor(
    readonly api: FakeDiscord,
    clock: Clock,
    log: Log,
  ) {
    this.listener = discordListener({
      gateway: this.gateway,
      api,
      commands: {
        getGlobalCommands: async () => [] as never,
        bulkOverwriteGlobalCommands: async () => [] as never,
        bulkOverwriteGuildCommands: async () => [] as never,
      },
      guildId: GUILD,
      allowedUserIds: new Set([OWNER]),
      allowedChannelIds: new Set([CHANNEL]),
      clock,
      log,
    });
  }

  async ready(): Promise<void> {
    this.gateway.dispatch(GatewayDispatchEvents.Ready, {
      user: { id: ME, username: 'mate' },
      application: { id: APP },
      guilds: [{ id: GUILD }],
    });
    await settle();
  }
}

export async function eventually(
  check: () => boolean | Promise<boolean>,
  what: string,
  ms = 10_000,
): Promise<void> {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(10);
  }
}

export function testPeopleSide(): import('../src/web-api.ts').WebSide {
  return {
    people: new People([
      {
        id: 'owner',
        name: 'Owner',
        logins: ['owner@example.com'],
        ownerLogin: 'owner@example.com',
        voiceId: null,
        profile: 'primary',
        discordId: OWNER,
      },
    ]),
    setLane() {},
    open: () => ({ port: null, async start() {}, stop() {}, async close() {} }),
  };
}
