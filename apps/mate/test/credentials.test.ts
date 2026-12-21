import { afterEach, describe, expect, test } from 'bun:test';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { AgentDefinitionSchema, AgentRegistry } from '../src/agents.ts';
import { parsePeer, STAMP_TIMEOUT_MS } from '../src/credentials.ts';
import { GITHUB_PRESET_PERMISSIONS } from '../src/github-policy.ts';
import { resolveTurnIdentity } from '../src/identity.ts';
import { withPersonalGithub } from '../src/personal-github.ts';
import { type Profile, runProfile } from '../src/profiles.ts';
import {
  begin,
  cleanUp,
  DAEMON,
  FakeApp,
  Hooks,
  INVESTIGATOR,
  OPERATOR,
  type Rig,
  rig,
  SCHEDULED_OPERATOR,
  THREAD,
  until,
} from './executor-support.ts';
import { fixtureRoster } from './fixtures-roster.ts';
import { FakeClock } from './support.ts';

afterEach(cleanUp);

const C = BACKGROUND_CONTEXT;
const CA = '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n';

interface KubeconfigShape {
  clusters: {
    name: string;
    cluster: { server: string; 'certificate-authority-data'?: string };
  }[];
  users: { name: string; user: { token: string } }[];
  contexts: { name: string; context: { cluster: string; user: string } }[];
  'current-context': string;
}

interface Options {
  app?: FakeApp | null;
  cluster?: boolean;
  reader?: string | null;
  ssh?: string | null;
  talos?: string | null;
  jump?: string;
  peers?: string[];
  credBroker?: boolean;
}

function credentialled(opts: Options = {}): Rig & { app: FakeApp | null } {
  const app = opts.app === undefined ? new FakeApp() : opts.app;
  const r = rig({
    credBroker: opts.credBroker ?? false,
    config: {
      github: Boolean(app),
      kubeServiceAccount: opts.cluster === false ? null : 'mate-sandbox-admin',
      kubeReaderServiceAccount: opts.reader ?? null,
      kubePeers: opts.peers ?? [],
      ...(opts.jump ? { labJump: opts.jump } : {}),
    },
    deps: {
      githubApp: app,
      sshKey: opts.ssh ?? null,
      talosconfig: opts.talos ?? null,
    },
  });
  return Object.assign(r, { app });
}

function home(r: Rig, path: string): string {
  return join(r.home, path);
}

function read(r: Rig, path: string): string {
  return readFileSync(home(r, path), 'utf8');
}

function mode(path: string): number {
  return statSync(path).mode & 0o777;
}

function writes(r: Rig): string[] {
  return r.fake.executorExecs.flatMap((e) =>
    e.stdin.filter((line) => line.includes('"writeFiles"')),
  );
}

async function turn(r: Rig, during?: () => void, profile = OPERATOR) {
  const t = begin(r.executor.thread(THREAD, new Hooks(), profile));
  const result = await t.env.exec('true', undefined, C);
  during?.();
  const summary = await t.lease.finish();
  t.end();
  return { result, summary };
}

describe('the stamp', () => {
  test('writes each file at 0600 in directories at 0700, whatever the umask', async () => {
    const r = credentialled();
    const t = begin(r.executor.thread(THREAD, new Hooks(), OPERATOR));
    expect((await t.env.exec('true', undefined, C)).ok).toBe(true);

    expect(read(r, '.github-token')).toBe('ghs-token-1');
    expect(read(r, '.gitconfig')).toBe(
      '[user]\n\tname = jonpulsifer[bot]\n\temail = 332275392+jonpulsifer[bot]@users.noreply.github.com\n',
    );
    for (const file of [
      '.github-token',
      '.gitconfig',
      '.kube/config',
      '.ssh/id_rsa',
    ]) {
      expect(mode(home(r, file))).toBe(0o600);
    }
    for (const dir of ['.kube', '.ssh']) expect(mode(home(r, dir))).toBe(0o700);

    const kubeconfig = Bun.YAML.parse(
      read(r, '.kube/config'),
    ) as KubeconfigShape;
    expect(kubeconfig['current-context']).toBe('offsite');
    expect(kubeconfig.users).toEqual([
      { name: 'sandbox', user: { token: 'sa-token-1' } },
    ]);
    expect(kubeconfig.clusters.map((c) => c.cluster.server)).toEqual([
      'https://kubernetes.default.svc:443',
    ]);
    expect(read(r, '.kube/config')).not.toContain('insecure-skip-tls-verify');
    const [asked] = r.fake.tokenRequests;
    expect(asked?.audiences).toEqual(['api']);
    expect(asked?.expirationSeconds).toBeGreaterThanOrEqual(600);
    expect(r.metrics.tokenMints).toEqual(['ok']);
    expect(r.metrics.tokenStamps).toEqual(['ok']);
    for (const exec of r.fake.execs) {
      expect(exec.command.join(' ')).not.toContain('ghs-token-1');
    }
    await t.lease.finish();
  });

  test('replaces a symlink rather than following it, and overwrites a turn later', async () => {
    const r = credentialled();
    const victim = join(r.workspace, 'victim');
    writeFileSync(victim, 'keep me');
    symlinkSync(victim, home(r, '.github-token'));
    await turn(r, () => {
      expect(lstatSync(home(r, '.github-token')).isSymbolicLink()).toBe(false);
      expect(read(r, '.github-token')).toBe('ghs-token-1');
    });
    expect(readFileSync(victim, 'utf8')).toBe('keep me');
    await turn(r, () => {
      expect(read(r, '.github-token')).toBe('ghs-token-2');
    });
  });

  test('an SSH key comes with the client config that finds it', async () => {
    const r = credentialled({ ssh: 'PRIVATE-KEY-BYTES' });
    await turn(r, () => {
      expect(read(r, '.ssh/id_rsa')).toBe('PRIVATE-KEY-BYTES');
      const config = read(r, '.ssh/config');
      expect(config).toContain('User rowbutt');
      expect(config).toContain(`IdentityFile ${home(r, '.ssh/id_rsa')}`);
      expect(config).toContain('StrictHostKeyChecking accept-new');
      expect(config).toContain('CanonicalizeHostname always');
      expect(config).toMatch(
        /Host [^\n]*spore\.lolwtf\.ca[^\n]*\n {2}ProxyJump capsule\.lolwtf\.ca/,
      );
      expect(config).not.toMatch(/Host [^\n]*capsule\.lolwtf\.ca/);
      expect(config).not.toContain('riptide');
      expect(config.indexOf('Host *')).toBeGreaterThan(
        config.indexOf('ProxyJump'),
      );
    });
  });

  test('the Anchor network jump host is the one the config names', async () => {
    const r = credentialled({
      ssh: 'PRIVATE-KEY-BYTES',
      jump: 'spore.lolwtf.ca',
    });
    await turn(r, () => {
      const config = read(r, '.ssh/config');
      expect(config).toMatch(
        /Host [^\n]*capsule\.lolwtf\.ca[^\n]*\n {2}ProxyJump spore\.lolwtf\.ca/,
      );
      expect(config).not.toMatch(/Host [^\n]*spore\.lolwtf\.ca/);
    });
  });

  test('a talosconfig is written where talosctl looks, for the operator only', async () => {
    const r = credentialled({ talos: 'TALOSCONFIG-BYTES' });
    await turn(r, () => {
      expect(read(r, '.talos/config')).toBe('TALOSCONFIG-BYTES');
      expect(mode(home(r, '.talos/config'))).toBe(0o600);
      expect(mode(home(r, '.talos'))).toBe(0o700);
    });
    expect(read(r, '.talos/config')).toBe('');

    const investigator = credentialled({
      app: null,
      cluster: false,
      reader: 'mate-sandbox-reader',
      talos: 'TALOSCONFIG-BYTES',
    });
    await turn(
      investigator,
      () => expect(read(investigator, '.talos/config')).toBe(''),
      INVESTIGATOR,
    );
  });

  test('a talosconfig alone is reason enough to stamp', async () => {
    const r = credentialled({ app: null, cluster: false, talos: 'TALOS' });
    const { summary } = await turn(r, () => {
      expect(read(r, '.talos/config')).toBe('TALOS');
    });
    expect(summary.stamped).toBe(true);
  });

  test('no talosconfig, and the file is empty', async () => {
    const r = credentialled();
    await turn(r, () => expect(read(r, '.talos/config')).toBe(''));
  });

  test('no key, and no client config pointing ssh at one', async () => {
    const r = credentialled();
    await turn(r, () => {
      expect(read(r, '.ssh/id_rsa')).toBe('');
      expect(read(r, '.ssh/config')).toBe('');
    });
  });

  test('a turn answers when nothing can be minted', async () => {
    const r = credentialled();
    (r.app as FakeApp).failMint = new Error('422 from GitHub');
    r.fake.tokenRequestFails = 'no RBAC for serviceaccounts/token';
    const { result } = await turn(r, () => {
      expect(read(r, '.github-token')).toBe('');
      expect(read(r, '.kube/config')).toBe('');
    });
    expect(result.ok).toBe(true);
    expect(r.metrics.tokenMints).toEqual(['mint-failed']);
    expect(r.metrics.tokenStamps).toEqual(['mint-failed']);
    expect(r.app?.revoked).toEqual([]);
    expect(
      r.log.of('could not mint a GitHub token for this turn'),
    ).toHaveLength(1);
    expect(
      r.log.of('could not mint cluster access for this turn'),
    ).toHaveLength(1);
  });

  test('a token that cannot be written is revoked at once', async () => {
    const r = credentialled();
    writeFileSync(home(r, '.ssh'), 'not a directory');
    const t = begin(r.executor.thread(THREAD, new Hooks(), OPERATOR));
    expect((await t.env.exec('true', undefined, C)).ok).toBe(true);
    expect(r.metrics.tokenStamps).toEqual(['stamp-failed']);
    expect(r.app?.revoked).toEqual(['ghs-token-1']);
    await t.lease.finish();
    expect(r.app?.revoked).toEqual(['ghs-token-1']);
  });

  test('with no App, a stamp that fails says nothing about a token', async () => {
    const r = credentialled({ app: null });
    writeFileSync(home(r, '.ssh'), 'not a directory');
    const { result } = await turn(r);
    expect(result.ok).toBe(true);
    expect(
      r.log.of("could not stamp the turn's credentials into the sandbox"),
    ).toHaveLength(1);
    expect(r.metrics.tokenStamps).toEqual([]);
  });

  test('with no App, no account, no key and no kthx, nothing is written', async () => {
    const r = credentialled({ app: null, cluster: false });
    const { summary } = await turn(r);
    expect(summary.stamped).toBe(false);
    expect(writes(r)).toEqual([]);
    expect(existsSync(home(r, '.github-token'))).toBe(false);
    expect(r.fake.tokenRequests).toEqual([]);
  });
});

describe('the peers', () => {
  function describePeer(r: Rig, ca: boolean): void {
    const topology = join(
      r.workspace,
      'clusters/folly/config/cluster-topology.json',
    );
    mkdirSync(dirname(topology), { recursive: true });
    writeFileSync(
      topology,
      JSON.stringify({
        data: {
          API_SERVER_HOSTNAME: 'folly.example.test',
          API_SERVER_PORT: '6443',
        },
      }),
    );
    if (!ca) return;
    const bundle = join(r.workspace, 'clusters/folly/config/kubernetes-ca.pem');
    mkdirSync(dirname(bundle), { recursive: true });
    writeFileSync(bundle, CA);
  }

  test('each peer the checkout describes gets a context', async () => {
    const r = credentialled({ peers: ['folly'] });
    describePeer(r, true);
    await turn(r, () => {
      const parsed = Bun.YAML.parse(read(r, '.kube/config')) as KubeconfigShape;
      expect(parsed.clusters.map((c) => c.name)).toEqual(['offsite', 'folly']);
      const folly = parsed.clusters[1]?.cluster;
      expect(folly?.server).toBe('https://folly.example.test:6443');
      expect(
        Buffer.from(
          folly?.['certificate-authority-data'] ?? '',
          'base64',
        ).toString(),
      ).toBe(CA);
      expect(parsed.contexts).toContainEqual({
        name: 'folly',
        context: { cluster: 'folly', user: 'sandbox' },
      });
      expect(parsed['current-context']).toBe('offsite');
    });
  });

  test('a peer with no CA bundle is left out, with a warning', async () => {
    const r = credentialled({ peers: ['folly'] });
    describePeer(r, false);
    await turn(r, () => {
      const parsed = Bun.YAML.parse(read(r, '.kube/config')) as KubeconfigShape;
      expect(parsed.clusters.map((c) => c.name)).toEqual(['offsite']);
    });
    const [warned] = r.log.of(
      'the checkout does not say where this cluster is',
    );
    expect(warned?.fields?.peer).toBe('folly');
    expect(String(warned?.fields?.error)).toContain(
      'folly/config/kubernetes-ca.pem',
    );
  });

  test('parsePeer takes only an apiserver URL and a certificate', () => {
    const topology = (data: Record<string, unknown>) =>
      JSON.stringify({ data });
    expect(
      parsePeer(
        'folly',
        topology({ API_SERVER_HOSTNAME: 'a.test', API_SERVER_PORT: '6443' }),
        CA,
      ),
    ).toEqual({ name: 'folly', server: 'https://a.test:6443', ca: CA });
    expect(() => parsePeer('folly', topology({}), CA)).toThrow(/no apiserver/);
    expect(() =>
      parsePeer(
        'folly',
        topology({ API_SERVER_HOSTNAME: 'a b', API_SERVER_PORT: '6443' }),
        CA,
      ),
    ).toThrow(/no apiserver/);
    expect(() =>
      parsePeer(
        'folly',
        topology({ API_SERVER_HOSTNAME: 'a.test', API_SERVER_PORT: '6443' }),
        'not a pem',
      ),
    ).toThrow(/no certificate/);
    expect(() => parsePeer('folly', '{not json', CA)).toThrow();
  });
});

describe('the retire', () => {
  test('blanks every file and revokes the token', async () => {
    const r = credentialled({ ssh: 'PRIVATE-KEY-BYTES', talos: 'TALOS' });
    const { summary } = await turn(r);
    expect(summary.stamped).toBe(true);
    for (const file of [
      '.github-token',
      '.gitconfig',
      '.kube/config',
      '.ssh/id_rsa',
      '.ssh/config',
      '.talos/config',
    ]) {
      expect(read(r, file)).toBe('');
    }
    expect(r.app?.revoked).toEqual(['ghs-token-1']);
    expect(writes(r)).toHaveLength(2);
  });

  test('stamps the configured bot author from FakeApp into .gitconfig', async () => {
    const app = new FakeApp();
    app.author = {
      name: 'custom-bot[bot]',
      email: '999+custom-bot[bot]@users.noreply.github.com',
    };
    const r = credentialled({ app });
    await turn(r, () => {
      expect(read(r, '.gitconfig')).toBe(
        '[user]\n\tname = custom-bot[bot]\n\temail = 999+custom-bot[bot]@users.noreply.github.com\n',
      );
    });
    expect(read(r, '.gitconfig')).toBe('');
  });

  test('with the link gone, a one-shot command blanks them with no secret in argv', async () => {
    const r = credentialled({ ssh: 'PRIVATE-KEY-BYTES', talos: 'TALOS-BYTES' });
    const t = begin(r.executor.thread(THREAD, new Hooks(), OPERATOR));
    expect((await t.env.exec('true', undefined, C)).ok).toBe(true);
    const client = t.lease.current();
    if (client) t.lease.drop(client, 'deadline');
    await t.lease.finish();
    t.end();

    const blank = r.fake.execs.find((e) =>
      e.command.some((word) => word.includes('printf %s')),
    );
    expect(blank?.command.slice(0, 2)).toEqual(['/bin/sh', '-c']);
    expect(blank?.command.slice(4)).toEqual(['', '', '', '', '', '']);
    for (const exec of r.fake.execs) {
      const argv = exec.command.join(' ');
      expect(argv).not.toContain('ghs-token');
      expect(argv).not.toContain('sa-token');
      expect(argv).not.toContain('PRIVATE-KEY-BYTES');
      expect(argv).not.toContain('TALOS-BYTES');
    }
    for (const file of [
      '.github-token',
      '.gitconfig',
      '.kube/config',
      '.ssh/id_rsa',
      '.talos/config',
    ]) {
      expect(read(r, file)).toBe('');
    }
    expect(r.app?.revoked).toEqual(['ghs-token-1']);
  });

  test('a token still minting when the turn is abandoned is revoked as it lands, and never written', async () => {
    const r = credentialled();
    const app = r.app as FakeApp;
    const held = Promise.withResolvers<void>();
    app.hold = held.promise;
    const t = begin(r.executor.thread(THREAD, new Hooks(), OPERATOR));
    const call = t.env.exec('true', undefined, C);
    await until(() => app.asked === 1);
    const abandoning = t.lease.abandon();
    held.resolve();
    await abandoning;
    expect((await call).ok).toBe(false);
    await until(() => app.revoked.length > 0);
    expect(app.revoked).toEqual(['ghs-token-1']);
    expect(r.fake.tokenRequests).toHaveLength(1);
    const stamped = writes(r).filter((line) => /ghs-|sa-token/.test(line));
    expect(stamped).toEqual([]);
  });

  test('a token minted after its stamp gave up is revoked as it lands', async () => {
    const clock = new FakeClock();
    const app = new FakeApp();
    const held = Promise.withResolvers<void>();
    app.hold = held.promise;
    const r = rig({
      credBroker: false,
      config: { github: true },
      deps: { githubApp: app, clock },
    });
    const t = begin(r.executor.thread(THREAD, new Hooks(), OPERATOR));
    const call = t.env.exec('true', undefined, C);
    await until(() => app.asked === 1);
    await clock.advance(STAMP_TIMEOUT_MS);
    expect((await call).ok).toBe(true);
    expect(r.metrics.tokenStamps).toEqual(['stamp-failed']);
    await t.lease.finish();
    t.end();
    expect(app.revoked).toEqual([]);

    held.resolve();
    await until(() => app.revoked.length > 0);
    expect(app.revoked).toEqual(['ghs-token-1']);
    expect(writes(r).filter((line) => line.includes('ghs-token'))).toEqual([]);
  });

  test('the token is revoked even when the blanking fails', async () => {
    const r = credentialled();
    const t = begin(r.executor.thread(THREAD, new Hooks(), OPERATOR));
    expect((await t.env.exec('true', undefined, C)).ok).toBe(true);
    const client = t.lease.current();
    if (client) t.lease.drop(client, 'deadline');
    r.fake.commandFails = 'container not found';
    await t.lease.finish();
    expect(r.log.of("could not clear the turn's credentials")).toHaveLength(1);
    expect(r.app?.revoked).toEqual(['ghs-token-1']);
  });
});

describe('a read-only turn', () => {
  function everything(reader: string | null): Rig & { app: FakeApp | null } {
    const r = credentialled({
      ssh: 'PRIVATE-KEY-BYTES',
      peers: ['folly'],
      reader,
    });
    return r;
  }

  test('stamps the reader token for its own turn length, and blanks the rest', async () => {
    const r = everything('mate-sandbox-reader');
    const { summary } = await turn(
      r,
      () => {
        expect(read(r, '.github-token')).toBe('');
        expect(read(r, '.gitconfig')).toBe('');
        expect(read(r, '.ssh/id_rsa')).toBe('');
        expect(read(r, '.ssh/config')).toBe('');
        const parsed = Bun.YAML.parse(
          read(r, '.kube/config'),
        ) as KubeconfigShape;
        expect(parsed.users).toEqual([
          { name: 'sandbox', user: { token: 'sa-token-1' } },
        ]);
      },
      INVESTIGATOR,
    );
    expect(summary.stamped).toBe(true);
    expect(
      r.fake.tokenRequests.map(({ account, expirationSeconds }) => ({
        account,
        expirationSeconds,
      })),
    ).toEqual([{ account: 'mate-sandbox-reader', expirationSeconds: 1500 }]);
    expect(r.app?.asked).toBe(0);
    expect(r.metrics.tokenMints).toEqual([]);
    expect(r.metrics.tokenStamps).toEqual([]);
    for (const file of ['.github-token', '.kube/config', '.ssh/id_rsa']) {
      expect(read(r, file)).toBe('');
    }
  });

  test('with no reader account, nothing is minted or written', async () => {
    const r = everything(null);
    const { summary } = await turn(r, undefined, INVESTIGATOR);
    expect(summary.stamped).toBe(false);
    expect(r.fake.tokenRequests).toEqual([]);
    expect(r.app?.asked).toBe(0);
    expect(writes(r)).toEqual([]);
    expect(existsSync(home(r, '.kube/config'))).toBe(false);
  });

  test('an operator turn on the same mate still gets the admin, the token and the key', async () => {
    const r = everything('mate-sandbox-reader');
    await turn(r, () => {
      expect(read(r, '.github-token')).toBe('ghs-token-1');
      expect(read(r, '.ssh/id_rsa')).toBe('PRIVATE-KEY-BYTES');
    });
    expect(r.fake.tokenRequests.map((q) => q.account)).toEqual([
      'mate-sandbox-admin',
    ]);
    expect(r.fake.tokenRequests[0]?.expirationSeconds).toBe(600);
  });
});

describe('on-demand brokered credentials', () => {
  const operatorWithPolicy: Profile = {
    ...OPERATOR,
    githubPolicy: {
      mode: 'selected',
      repos: [{ repo: 'jonpulsifer/infra', preset: 'contribute' }],
    },
  };

  const registry = new AgentRegistry([], {
    appId: '1',
    keyFile: '/app-key',
    owner: 'jonpulsifer',
    repo: 'infra',
    extraRepos: ['wishlist'],
  });
  registry.loadRoster(
    fixtureRoster(
      {
        operator: AgentDefinitionSchema.parse({
          prompt: 'Keep updates short.',
          tools: null,
          skills: null,
          repositories: [],
          setup: '',
        }),
      },
      [],
    ),
  );
  const savedOperator = registry.profiles.get('operator')!;
  const personal = (checkoutActionsWrite: boolean) =>
    withPersonalGithub(savedOperator, {
      checkout: 'jonpulsifer/infra',
      revision: 2,
      actionsWriteAllowed: true,
      checkoutActionsWrite,
      repos: ['jonpulsifer/infra', 'jonpulsifer/wishlist'].map((repo) => ({
        repo,
        preset: 'contribute',
      })),
    });

  test('the same worker gets new broker permissions next turn and rejects stale grants after revocation', async () => {
    const minted: string[] = [];
    const app = new FakeApp();
    const githubApp = Object.assign(app, {
      async scopedToken(
        repo: string,
        permissions: Readonly<Record<string, string>>,
      ) {
        minted.push(repo);
        expect(permissions).toEqual(GITHUB_PRESET_PERMISSIONS.triage);
        return { ...(await app.token()), expiresAt: Date.now() + 600_000 };
      },
    });
    const r = rig({
      credBroker: true,
      config: { github: true },
      deps: { githubApp },
    });
    const thread = r.executor.thread(THREAD, new Hooks(), personal(false));
    const repo = 'org/new';
    const active = withPersonalGithub(savedOperator, {
      checkout: 'jonpulsifer/infra',
      revision: 3,
      actionsWriteAllowed: true,
      checkoutActionsWrite: false,
      repos: [{ repo, preset: 'triage' }],
    });
    const revoked = withPersonalGithub(savedOperator, {
      checkout: 'jonpulsifer/infra',
      revision: 4,
      actionsWriteAllowed: true,
      checkoutActionsWrite: false,
      repos: [],
    });
    const request = async (profile: Profile) => {
      const t = begin(
        thread,
        {
          identity: resolveTurnIdentity({ agentId: profile.id }),
          githubPolicy: active.githubPolicy,
        },
        profile,
      );
      try {
        expect((await thread.env.exists('.', C)).ok).toBe(true);
        return await Bun.spawn(
          [process.execPath, DAEMON, 'cred', 'github', '--repo', repo],
          {
            env: {
              ...process.env,
              MATE_HANDS_SOCKET: t.lease.current()!.hello.credSocket,
            },
            stdout: 'ignore',
            stderr: 'ignore',
          },
        ).exited;
      } finally {
        await t.lease.finish();
        t.end();
      }
    };
    expect(await request(active)).toBe(0);
    expect(await request(revoked)).not.toBe(0);
    expect(minted).toEqual([repo]);
    expect(app.revoked).toHaveLength(1);
  });

  test('personal profiles never stamp the legacy multi-repository token', async () => {
    const r = credentialled();
    await turn(r, undefined, personal(false));
    expect(r.app?.asked).toBe(0);
  });

  test.each([
    ['personal checkout enabled', personal(true), true, 'write', false],
    ['personal checkout disabled', personal(false), true, 'read', false],
    [
      'personal checkout beyond deployment ceiling',
      personal(true),
      false,
      'read',
      false,
    ],
    ['explicit personal turn', personal(true), true, 'read', true],
    [
      'non-interactive personal profile',
      runProfile(personal(true), 'job'),
      true,
      'read',
      false,
    ],
    ['interactive operator opted in', OPERATOR, true, 'write', false],
    ['interactive operator by default', OPERATOR, false, 'read', false],
    ['scheduled operator', SCHEDULED_OPERATOR, true, 'read', false],
    ['explicit repository policy', operatorWithPolicy, true, 'read', false],
    [
      'saved operator with its default policy',
      savedOperator,
      true,
      'write',
      false,
    ],
    [
      'scheduled saved operator',
      runProfile(savedOperator, 'job'),
      true,
      'read',
      false,
    ],
    [
      'explicit turn policy on a saved operator',
      savedOperator,
      true,
      'read',
      true,
    ],
  ] as const)(
    'scopes Actions permissions for %s',
    async (_name, profile, githubCheckoutActionsWrite, actions, turnOverride) => {
      const minted: {
        repo: string;
        permissions: Readonly<Record<string, string>>;
      }[] = [];
      const app = new FakeApp();
      const githubApp = Object.assign(app, {
        async scopedToken(
          repo: string,
          permissions: Readonly<Record<string, string>>,
        ) {
          minted.push({ repo, permissions });
          return { ...(await app.token()), expiresAt: Date.now() + 600_000 };
        },
      });
      const r = rig({
        credBroker: true,
        config: { github: true, githubCheckoutActionsWrite },
        deps: { githubApp },
      });
      const githubPolicy = turnOverride
        ? operatorWithPolicy.githubPolicy
        : profile.githubPolicy;
      const t = begin(
        r.executor.thread(THREAD, new Hooks(), profile),
        githubPolicy
          ? {
              identity: resolveTurnIdentity({ agentId: profile.id }),
              githubPolicy,
            }
          : undefined,
      );
      expect((await t.env.exists('.', C)).ok).toBe(true);
      const socketPath = t.lease.current()?.hello.credSocket ?? '';
      const request = (repo: string) =>
        Bun.spawn(
          [process.execPath, DAEMON, 'cred', 'github', '--repo', repo],
          {
            env: { ...process.env, MATE_HANDS_SOCKET: socketPath },
            stdout: 'ignore',
            stderr: 'ignore',
          },
        ).exited;
      expect(await request('jonpulsifer/infra')).toBe(0);
      expect(await request('jonpulsifer/ungranted')).not.toBe(0);
      const extra = githubPolicy?.repos.some(
        ({ repo }) => repo === 'jonpulsifer/wishlist',
      );
      if (extra) expect(await request('jonpulsifer/wishlist')).toBe(0);
      expect(minted).toEqual([
        {
          repo: 'jonpulsifer/infra',
          permissions: { ...GITHUB_PRESET_PERMISSIONS.contribute, actions },
        },
        ...(extra
          ? [
              {
                repo: 'jonpulsifer/wishlist',
                permissions: GITHUB_PRESET_PERMISSIONS.contribute,
              },
            ]
          : []),
      ]);
      await t.lease.finish();
      t.end();
    },
  );

  test('omits disk github tokens and mints/revokes via mate-hands credSocket', async () => {
    const app = new FakeApp();
    const r = rig({
      credBroker: true,
      config: {
        kubeServiceAccount: 'mate-sandbox-admin',
        github: true,
      },
      deps: {
        githubApp: app,
      },
    });
    const t = begin(r.executor.thread(THREAD, new Hooks(), OPERATOR));
    expect((await t.env.exists('.', C)).ok).toBe(true);
    const socketPath = t.lease.current()?.hello.credSocket ?? '';
    expect(socketPath.endsWith('cred.sock')).toBe(true);
    expect(read(r, '.github-token')).toBe('');
    expect(app.minted).toBe(0);

    const proc = Bun.spawn([process.execPath, DAEMON, 'cred', 'git', 'get'], {
      env: {
        ...process.env,
        MATE_HANDS_SOCKET: socketPath,
      },
      stdin: Buffer.from(
        'protocol=https\nhost=github.com\npath=jonpulsifer/infra.git\n\n',
      ),
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [exitCode, stdout] = await Promise.all([
      proc.exited,
      new Response(proc.stdout).text(),
    ]);
    expect(exitCode).toBe(0);
    expect(stdout).toContain('username=x-access-token');
    expect(stdout).toContain('password=ghs-token-1');
    expect(app.minted).toBe(1);

    await t.lease.finish();
    t.end();
    expect(app.revoked).toEqual(['ghs-token-1']);
  });
});
