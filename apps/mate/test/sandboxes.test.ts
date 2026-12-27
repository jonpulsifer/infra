import { afterEach, describe, expect, test } from 'bun:test';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import type { ThreadRef } from '../src/channel.ts';
import type { KthxConfig, SandboxConfig } from '../src/config.ts';
import { HARNESS_CONTAINER } from '../src/executor.ts';
import {
  type KubeExecutorDeps,
  type TurnLeaseSummary,
  WORKSPACE,
} from '../src/lease.ts';
import type { Profile } from '../src/profiles.ts';
import { PREEMPT_IDLE_MS } from '../src/sandbox-lease.ts';
import {
  DEFAULT_SHAPE,
  type SandboxShape,
  SHAPE_LABEL,
  shapeKey,
  workerTemplate,
} from '../src/sandbox-shape.ts';
import { sandboxLabels, sandboxName } from '../src/sandboxes.ts';
import {
  begin,
  cleanUp,
  GUILD,
  Hooks,
  INVESTIGATOR,
  OPERATOR,
  OTHER_THREAD,
  type Rig,
  rig,
  SANDBOX_CONFIG,
  SANDBOX_IMAGE,
  SCHEDULED_OPERATOR,
  THREAD,
  until,
} from './executor-support.ts';
import { FakeClock } from './support.ts';

afterEach(cleanUp);

const C = BACKGROUND_CONTEXT;
const NAME = sandboxName(THREAD);

const FULL: Partial<SandboxConfig> = {
  vault: {
    connectHost:
      'http://onepassword-connect.external-secrets.svc.cluster.local:8080',
    connectSecret: 'mate-onepassword',
  },
  kubeServiceAccount: 'mate-sandbox-admin',
  kubePeers: ['folly'],
  github: true,
  switchboard: {
    url: 'http://switchboard.elevenlabs.svc.cluster.local:8080',
    secret: 'mate-switchboard',
  },
};

type Json = Record<string, any>;

async function mint(
  r: Rig,
  thread: ThreadRef = THREAD,
): Promise<TurnLeaseSummary & { error: string | null }> {
  const turn = begin(r.executor.thread(thread, new Hooks(), OPERATOR));
  const result = await turn.env.exists('.', C);
  const summary = await turn.lease.finish();
  turn.end();
  return { ...summary, error: result.ok ? null : result.error.message };
}

function object(r: Rig, name = NAME): Json {
  return r.fake.sandboxes.get(name) as Json;
}

function podTemplate(r: Rig, name = NAME): Json {
  return object(r, name).spec.podTemplate.spec;
}

function envOf(container: Json): Json {
  return Object.fromEntries(
    (container.env ?? []).map((e: Json) => [e.name, e]),
  );
}

function spareNames(r: Rig): string[] {
  return [...r.fake.sandboxes.entries()]
    .filter(([, o]) =>
      (o.metadata as Json).ownerReferences?.some(
        (owner: Json) => owner.kind === 'SandboxWarmPool',
      ),
    )
    .map(([name]) => name);
}

function tokenFile(contents: string | null): string {
  const dir = mkdtempSync(join(tmpdir(), 'mate-token-'));
  const path = join(dir, '.github-token');
  if (contents !== null) writeFileSync(path, contents, { mode: 0o600 });
  return path;
}

function credential(
  r: Rig,
  token: string,
  operation: 'fill' | 'approve' | 'reject',
  host: string,
  global = '/dev/null',
) {
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? '',
    GIT_CONFIG_GLOBAL: global,
    GIT_CONFIG_SYSTEM: '/dev/null',
  };
  for (const entry of podTemplate(r).containers[0].env as {
    name: string;
    value?: string;
  }[]) {
    if (entry.value !== undefined) env[entry.name] = entry.value;
  }
  env.MATE_GITHUB_TOKEN_FILE = token;
  const answer =
    operation === 'fill' ? '' : 'username=x-access-token\npassword=a-pat\n';
  return Bun.spawnSync(['git', 'credential', operation], {
    env,
    stdin: Buffer.from(`protocol=https\nhost=${host}\n${answer}\n`),
  });
}

test('inventory relates live claims to their workers and includes unclaimed pool members', async () => {
  const r = rig({ config: { spares: 1 } });
  await r.executor.ensureSpares();
  const web: ThreadRef = {
    channel: 'web',
    chat: 'web',
    thread: '21f21257-7641-478a-9300-f9527f526d2c',
  };
  expect((await mint(r, web)).error).toBeNull();
  const [warm] = spareNames(r);
  r.fake.markNotReady(warm as string);
  const foreign = structuredClone(r.fake.claims.get(sandboxName(web)) as Json);
  foreign.metadata.name = 'foreign';
  foreign.metadata.labels['lolwtf.ca/guild'] = 'some-other-guild';
  r.fake.claims.set('foreign', foreign);
  r.fake.sandboxes.set('unowned', { metadata: { name: 'unowned' }, spec: {} });
  expect(await r.executor.inventory()).toEqual([
    {
      name: sandboxName(web),
      threadId: web.thread,
      profile: OPERATOR.id,
      runtime: 'runc',
      ready: true,
      operatingMode: 'Running',
      storage: 'emptyDir',
    },
    {
      name: warm as string,
      threadId: null,
      profile: OPERATOR.id,
      runtime: 'runc',
      ready: false,
      operatingMode: 'Running',
      storage: 'emptyDir',
    },
  ]);
});

test('a stale claim binding cannot connect a thread to another claim’s worker', async () => {
  const r = rig({ config: { kubeServiceAccount: 'mate-sandbox-admin' } });
  const turn = begin(r.executor.thread(THREAD, new Hooks(), OPERATOR));
  expect((await turn.env.exists('.', C)).ok).toBe(true);
  object(r).metadata.ownerReferences[0].uid = 'another-claim';
  r.fake.daemons.get(NAME)?.[0]?.kill('SIGKILL');
  await until(() => turn.lease.current() === null);
  expect((await turn.env.exists('.', C)).ok).toBe(false);
  await until(() => !r.fake.claims.has(NAME));
  expect(r.fake.sandboxes.has(NAME)).toBe(true);
  expect(r.fake.executorExecs).toHaveLength(1);
  expect(r.fake.tokenRequests).toHaveLength(1);
  await turn.lease.finish();
});

test('a finishing turn cannot renew a replacement claim with the same name', async () => {
  const r = rig();
  const turn = begin(r.executor.thread(THREAD, new Hooks(), OPERATOR));
  expect((await turn.env.exists('.', C)).ok).toBe(true);
  const claim = r.fake.claims.get(NAME) as Json;
  claim.metadata.uid = 'replacement';
  claim.spec.lifecycle.shutdownTime = '2035-01-01T00:00:00Z';
  await turn.lease.finish();
  expect(claim.spec.lifecycle.shutdownTime).toBe('2035-01-01T00:00:00Z');
});

test('a disconnected turn cannot remove a replacement claim with the same name', async () => {
  const r = rig();
  const turn = begin(r.executor.thread(THREAD, new Hooks(), OPERATOR));
  expect((await turn.env.exists('.', C)).ok).toBe(true);
  const claim = r.fake.claims.get(NAME) as Json;
  const previousUid = claim.metadata.uid;
  claim.metadata.uid = 'replacement';
  r.fake.daemons.get(NAME)?.[0]?.kill('SIGKILL');
  await until(() => turn.lease.current() === null);
  expect((await turn.env.exists('.', C)).ok).toBe(false);
  await until(() => r.fake.deletedClaimUids.length > 0);
  expect(r.fake.deletedClaimUids).toEqual([previousUid]);
  expect(r.fake.claims.get(NAME)).toBe(claim);
  expect(r.fake.executorExecs).toHaveLength(1);
  await turn.lease.finish();
});

describe('the manifest', () => {
  test('binds the thread claim to a worker with its profile and shape', async () => {
    const r = rig({ config: FULL });
    expect(await mint(r)).toMatchObject({
      source: 'fresh',
      sandbox: NAME,
      error: null,
    });

    const sandbox = object(r);
    expect(sandbox.apiVersion).toBe('agents.x-k8s.io/v1beta1');
    expect(sandbox.kind).toBe('Sandbox');
    const claim = r.fake.claims.get(NAME) as Json;
    expect(claim.metadata.labels).toEqual(
      sandboxLabels(THREAD, GUILD, OPERATOR),
    );
    expect(sandbox.spec.podTemplate.metadata.labels).toMatchObject({
      'app.kubernetes.io/name': 'mate-sandbox',
      'lolwtf.ca/profile': OPERATOR.id,
      [SHAPE_LABEL]: shapeKey(DEFAULT_SHAPE),
    });
    expect(
      sandbox.spec.podTemplate.metadata.labels['lolwtf.ca/thread'],
    ).toBeUndefined();
    expect(claim.spec.lifecycle.shutdownPolicy).toBe('Delete');
    const ttl = Date.parse(claim.spec.lifecycle.shutdownTime) - Date.now();
    expect(ttl).toBeGreaterThan(110 * 60_000);
    expect(ttl).toBeLessThanOrEqual(120 * 60_000);

    const pod = podTemplate(r);
    expect(pod.runtimeClassName).toBeUndefined();
    expect(
      pod.affinity.nodeAffinity.requiredDuringSchedulingIgnoredDuringExecution
        .nodeSelectorTerms,
    ).toEqual([
      {
        matchExpressions: [
          {
            key: 'node-role.kubernetes.io/control-plane',
            operator: 'DoesNotExist',
          },
        ],
      },
    ]);
    expect(pod.automountServiceAccountToken).toBe(false);
    expect(pod.securityContext).toMatchObject({
      runAsNonRoot: true,
      runAsUser: 1337,
      fsGroup: 1337,
    });
    expect(pod.initContainers[0].name).toBe('checkout');
    expect(pod.initContainers[0].command).toEqual([
      '/bin/sh',
      '-c',
      expect.any(String),
      'mate-checkout',
      WORKSPACE,
      '50',
      'main',
      'https://github.com/jonpulsifer/infra',
      '',
    ]);
    expect(pod.initContainers[0].securityContext.runAsUser).toBe(1337);
    expect(pod.initContainers[0].imagePullPolicy).toBe('IfNotPresent');

    const harness = pod.containers[0];
    expect(harness.name).toBe(HARNESS_CONTAINER);
    expect(harness.image).toBe(SANDBOX_IMAGE);
    expect(harness.imagePullPolicy).toBe('IfNotPresent');
    expect(harness.securityContext.capabilities.drop).toEqual(['ALL']);
    expect(harness.resources).toEqual({
      requests: { cpu: '250m', memory: '512Mi' },
      limits: { cpu: '2', memory: '4Gi' },
    });
    expect(pod.volumes.slice(0, 2)).toEqual([
      { name: 'home', emptyDir: { sizeLimit: '20Gi' } },
      { name: 'workspace', emptyDir: { sizeLimit: '20Gi' } },
    ]);
    const names = Object.keys(envOf(harness));
    expect(names.filter((n) => n.startsWith('OPENCODE_'))).toEqual([]);
    expect(names).not.toContain('KTHX_AGENT_TOKEN');
    expect(envOf(harness).KUBECONFIG.value).toBe('/home/agent/.kube/config');
  });

  test('mints the shape the owner set, and a new shape replaces the spare', async () => {
    let shape: SandboxShape = {
      runtime: 'kata-clh',
      cpuRequest: '500m',
      cpuLimit: null,
      memoryRequest: '1Gi',
      memoryLimit: '2Gi',
      scratchLimit: null,
    };
    const r = rig({ config: { spares: 1 }, deps: { shape: () => shape } });
    await r.executor.ensureSpares();
    const [first] = spareNames(r);
    const pod = podTemplate(r, first);
    expect(pod.runtimeClassName).toBe('kata-clh');
    expect(pod.containers[0].resources).toEqual({
      requests: { cpu: '500m', memory: '1Gi' },
      limits: { memory: '2Gi' },
    });
    expect(pod.volumes[0]).toEqual({ name: 'home', emptyDir: {} });
    expect(object(r, first).spec.podTemplate.metadata.labels[SHAPE_LABEL]).toBe(
      shapeKey(shape),
    );

    shape = { ...shape, runtime: 'runc', memoryLimit: '3Gi' };
    await r.executor.ensureSpares();
    await until(() => !r.fake.sandboxes.has(first ?? ''));
    const [second] = spareNames(r);
    expect(second).not.toBe(first);
    expect(podTemplate(r, second).runtimeClassName).toBeUndefined();
    expect(
      object(r, second).spec.podTemplate.metadata.labels[SHAPE_LABEL],
    ).toBe(shapeKey(shape));
  });

  test('selects the sandbox node and tolerates its taint when a label is named', async () => {
    const r = rig({
      config: {
        ...FULL,
        nodeLabel: { key: 'lolwtf.ca/sandbox', value: 'true' },
      },
    });
    await mint(r);
    const pod = podTemplate(r);
    expect(
      pod.affinity.nodeAffinity.requiredDuringSchedulingIgnoredDuringExecution
        .nodeSelectorTerms,
    ).toEqual([
      {
        matchExpressions: [
          {
            key: 'node-role.kubernetes.io/control-plane',
            operator: 'DoesNotExist',
          },
          { key: 'lolwtf.ca/sandbox', operator: 'In', values: ['true'] },
        ],
      },
    ]);
    expect(pod.tolerations).toEqual([
      {
        key: 'lolwtf.ca/sandbox',
        operator: 'Equal',
        value: 'true',
        effect: 'NoSchedule',
      },
    ]);
  });

  test('keeps mise offline without auto-installing repo tools in the sandbox image', async () => {
    const image = Bun.TOML.parse(
      await Bun.file(
        new URL('../../../images/mate-sandbox/mise.toml', import.meta.url),
      ).text(),
    ) as {
      settings: {
        trusted_config_paths: string[];
        offline: boolean;
        auto_install: boolean;
        exec_auto_install: boolean;
        not_found_auto_install: boolean;
        task?: { run_auto_install?: boolean };
        status?: { missing_tools?: string };
      };
    };

    expect(image.settings.trusted_config_paths).toContain('/workspace');
    expect(image.settings.offline).toBe(true);
    expect(image.settings.auto_install).toBe(false);
    expect(image.settings.exec_auto_install).toBe(false);
    expect(image.settings.not_found_auto_install).toBe(false);
    expect(image.settings.task?.run_auto_install).toBe(false);
    expect(image.settings.status?.missing_tools).toBe('never');
  });

  test('reruns checkout without touching a finished workspace', async () => {
    const r = rig();
    await mint(r);
    const { command } = podTemplate(r).initContainers[0];
    const dir = mkdtempSync(join(tmpdir(), 'mate-checkout-'));
    try {
      const source = join(dir, 'source');
      const workspace = join(dir, 'workspace');
      const tracked = join(workspace, 'tracked');
      const untracked = join(workspace, 'untracked');
      const run = (args: string[], cwd = dir) => Bun.spawnSync(args, { cwd });
      const checkout = () =>
        run(
          command.map((arg: string) => {
            if (arg === WORKSPACE) return workspace;
            if (arg === SANDBOX_CONFIG.checkoutRepo) return `file://${source}`;
            return arg;
          }),
        );

      expect(run(['git', 'init', '-b', 'main', source]).exitCode).toBe(0);
      writeFileSync(join(source, 'tracked'), 'original');
      expect(run(['git', 'add', 'tracked'], source).exitCode).toBe(0);
      expect(
        run(
          [
            'git',
            '-c',
            'user.name=Test',
            '-c',
            'user.email=test@example.test',
            '-c',
            'commit.gpgsign=false',
            'commit',
            '-m',
            'initial checkout',
          ],
          source,
        ).exitCode,
      ).toBe(0);

      mkdirSync(workspace);
      writeFileSync(untracked, 'existing content');
      expect(checkout().exitCode).not.toBe(0);
      expect(readFileSync(untracked, 'utf8')).toBe('existing content');
      rmSync(untracked);

      expect(checkout().exitCode).toBe(0);
      expect(readFileSync(tracked, 'utf8')).toBe('original');
      writeFileSync(tracked, 'local edit');
      writeFileSync(untracked, 'thread work');
      rmSync(source, { recursive: true });

      expect(checkout().exitCode).toBe(0);
      expect(readFileSync(tracked, 'utf8')).toBe('local edit');
      expect(readFileSync(untracked, 'utf8')).toBe('thread work');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('clones from the mirror and keeps origin on the repository', async () => {
    const mirrorUrl = 'file:///mate-git-mirror/infra.git';
    const r = rig({ config: { checkoutMirror: mirrorUrl } });
    await mint(r);
    const { command } = podTemplate(r).initContainers[0];
    const dir = mkdtempSync(join(tmpdir(), 'mate-mirror-'));
    try {
      const source = join(dir, 'source');
      const mirror = join(dir, 'mirror.git');
      const run = (args: string[], cwd = dir) => Bun.spawnSync(args, { cwd });
      const checkout = (workspace: string, mirrorPath: string) =>
        run(
          command.map((arg: string) => {
            if (arg === WORKSPACE) return workspace;
            if (arg === SANDBOX_CONFIG.checkoutRepo) return `file://${source}`;
            if (arg === mirrorUrl) return `file://${mirrorPath}`;
            return arg;
          }),
        );
      const git = ['git', '-c', 'user.name=Test', '-c', 'user.email=t@e.test'];
      expect(run(['git', 'init', '-b', 'main', source]).exitCode).toBe(0);
      writeFileSync(join(source, 'tracked'), 'from the repo');
      expect(run(['git', 'add', 'tracked'], source).exitCode).toBe(0);
      expect(
        run(
          [...git, '-c', 'commit.gpgsign=false', 'commit', '-m', 'one'],
          source,
        ).exitCode,
      ).toBe(0);
      expect(
        run(['git', 'clone', '--mirror', `file://${source}`, mirror]).exitCode,
      ).toBe(0);

      const fromMirror = join(dir, 'a');
      const cloned = checkout(fromMirror, mirror);
      expect(cloned.exitCode).toBe(0);
      expect(cloned.stdout.toString()).toContain('from the mirror');
      expect(
        run(['git', '-C', fromMirror, 'remote', 'get-url', 'origin'])
          .stdout.toString()
          .trim(),
      ).toBe(`file://${source}`);

      const fallback = join(dir, 'b');
      const fell = checkout(fallback, join(dir, 'missing.git'));
      expect(fell.exitCode).toBe(0);
      expect(fell.stderr.toString()).toContain('the mirror failed');
      expect(readFileSync(join(fallback, 'tracked'), 'utf8')).toBe(
        'from the repo',
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('hands both containers the git config the checkout needs', async () => {
    const r = rig({ config: FULL });
    await mint(r);
    const pod = podTemplate(r);

    for (const container of [pod.initContainers[0], pod.containers[0]]) {
      const env = envOf(container);
      expect(env.GIT_CONFIG_KEY_0.value).toBe('safe.directory');
      expect(env.GIT_CONFIG_VALUE_0.value).toBe(WORKSPACE);
    }
    const checkout = envOf(pod.initContainers[0]);
    expect(checkout.GIT_CONFIG_COUNT.value).toBe('1');
    expect(checkout.OP_CONNECT_TOKEN).toBeUndefined();
    expect(checkout.SWITCHBOARD_URL).toBeUndefined();
    expect(checkout.SWITCHBOARD_RING_TOKEN).toBeUndefined();
    const harness = envOf(pod.containers[0]);
    expect(harness.GIT_CONFIG_COUNT.value).toBe('4');
    expect(harness.GIT_CONFIG_KEY_1.value).toBe(
      'credential.https://github.com.helper',
    );
    expect(harness.GIT_CONFIG_VALUE_1.value).toBe('');
    expect(harness.GIT_CONFIG_KEY_2.value).toBe(
      'credential.https://github.com.useHttpPath',
    );
    expect(harness.GIT_CONFIG_VALUE_2.value).toBe('true');
    expect(harness.GIT_CONFIG_KEY_3.value).toBe(
      'credential.https://github.com.helper',
    );
  });

  test('hands the harness the switchboard address and an optional ring token', async () => {
    const r = rig({ config: FULL });
    await mint(r);
    const env = envOf(podTemplate(r).containers[0]);

    expect(env.SWITCHBOARD_URL.value).toBe(
      'http://switchboard.elevenlabs.svc.cluster.local:8080',
    );
    expect(env.SWITCHBOARD_RING_TOKEN.valueFrom.secretKeyRef).toEqual({
      name: 'mate-switchboard',
      key: 'SWITCHBOARD_RING_TOKEN',
      optional: true,
    });
    expect(env.SWITCHBOARD_RING_TOKEN.value).toBeUndefined();
    expect(env.SWITCHBOARD_MISSION_TOKEN.valueFrom.secretKeyRef).toEqual({
      name: 'mate-switchboard',
      key: 'SWITCHBOARD_MISSION_TOKEN',
      optional: true,
    });
    expect(env.SWITCHBOARD_MISSION_TOKEN.value).toBeUndefined();
  });

  test('points the harness at Connect and never at a service account', async () => {
    const r = rig({ config: FULL });
    await mint(r);
    const env = envOf(podTemplate(r).containers[0]);

    expect(env.OP_CONNECT_HOST.value).toBe(
      'http://onepassword-connect.external-secrets.svc.cluster.local:8080',
    );
    expect(env.OP_CONNECT_TOKEN.valueFrom.secretKeyRef).toEqual({
      name: 'mate-onepassword',
      key: 'OP_CONNECT_TOKEN',
      optional: true,
    });
    expect(env.MATE_GITHUB_TOKEN_FILE.value).toBe('/home/agent/.github-token');
    expect(env.OP_SERVICE_ACCOUNT_TOKEN).toBeUndefined();
    expect(env.GIT_TERMINAL_PROMPT.value).toBe('0');
  });

  test('hands the harness the kthx origin, and never the agent token', async () => {
    const r = rig({
      config: {
        kthx: { origin: 'https://kthx.example.test', gcp: null },
      },
    });
    await mint(r);
    const env = envOf(podTemplate(r).containers[0]);
    expect(env.KTHX_ORIGIN.value).toBe('https://kthx.example.test');
    expect(env.KTHX_AGENT_TOKEN).toBeUndefined();
  });

  describe('kthx deploys as a Google service account', () => {
    const GCP = {
      audience: '//iam.example.test/pools/fml-pool/providers/offsite',
      serviceAccount: 'mate-sandbox-kthx',
      credentialsConfigMap: 'mate-kthx-gcp',
    };
    const KTHX = { origin: 'https://kthx.example.test', gcp: GCP };

    function manifestFor(profile: Profile, kthx: KthxConfig = KTHX): Json {
      const spec = workerTemplate({
        name: NAME,
        namespace: 'mate',
        labels: sandboxLabels(THREAD, GUILD, profile),
        config: { ...SANDBOX_CONFIG, ...FULL, kthx },
        image: SANDBOX_IMAGE,
        profile,
        shape: DEFAULT_SHAPE,
      }) as Json;
      return spec.spec.podTemplate.spec;
    }

    test('a sandbox with the grant runs as the account, with a projected token and the credential file', async () => {
      const r = rig({ config: { ...FULL, kthx: KTHX } });
      await mint(r);
      const pod = podTemplate(r);
      const harness = pod.containers[0];

      expect(pod.serviceAccountName).toBe('mate-sandbox-kthx');
      expect(pod.automountServiceAccountToken).toBe(false);
      expect(pod.volumes).toContainEqual({
        name: 'kthx-gcp',
        projected: {
          sources: [
            {
              serviceAccountToken: {
                audience: GCP.audience,
                expirationSeconds: 3600,
                path: 'gcp-token',
              },
            },
            {
              configMap: {
                name: 'mate-kthx-gcp',
                items: [
                  { key: 'gcp-credentials.json', path: 'gcp-credentials.json' },
                ],
              },
            },
          ],
        },
      });
      expect(harness.volumeMounts).toContainEqual({
        name: 'kthx-gcp',
        mountPath: '/var/run/kthx',
        readOnly: true,
      });
      const env = envOf(harness);
      expect(env.GOOGLE_APPLICATION_CREDENTIALS.value).toBe(
        '/var/run/kthx/gcp-credentials.json',
      );
      expect(env.KTHX_ORIGIN.value).toBe('https://kthx.example.test');
    });

    test('a sandbox without the grant gets no account, token, file or variable', () => {
      const operatorWithout: Profile = {
        ...OPERATOR,
        grants: { ...OPERATOR.grants, kthxSites: false },
      };
      for (const profile of [INVESTIGATOR, operatorWithout]) {
        expect(profile.grants.kthxSites).toBe(false);
        const pod = manifestFor(profile);
        expect(pod.serviceAccountName).toBeUndefined();
        expect(pod.automountServiceAccountToken).toBe(false);
        expect(pod.volumes.map((v: Json) => v.name)).toEqual([
          'home',
          'workspace',
        ]);
        expect(pod.containers[0].volumeMounts.map((m: Json) => m.name)).toEqual(
          ['home', 'workspace'],
        );
        expect(envOf(pod.containers[0]).GOOGLE_APPLICATION_CREDENTIALS).toBe(
          undefined,
        );
      }
    });

    test('with apiUrl configured, omits gcp mount and sets KTHX_API_URL', () => {
      const pod = manifestFor(OPERATOR, {
        ...KTHX,
        apiUrl: 'http://kthx-sites.kthx-sites.svc.cluster.local',
      });
      expect(pod.serviceAccountName).toBeUndefined();
      expect(pod.volumes.map((v: Json) => v.name)).toEqual([
        'home',
        'workspace',
      ]);
      const env = envOf(pod.containers[0]);
      expect(env.KTHX_API_URL.value).toBe(
        'http://kthx-sites.kthx-sites.svc.cluster.local',
      );
      expect(env.GOOGLE_APPLICATION_CREDENTIALS).toBeUndefined();
    });

    test('with no audience configured, the grant adds none of it', () => {
      const pod = manifestFor(OPERATOR, { origin: KTHX.origin, gcp: null });
      expect(pod.serviceAccountName).toBeUndefined();
      expect(pod.volumes.map((v: Json) => v.name)).toEqual([
        'home',
        'workspace',
      ]);
      expect(envOf(pod.containers[0]).GOOGLE_APPLICATION_CREDENTIALS).toBe(
        undefined,
      );
    });
  });

  test('git fills a github.com credential from the file Crew stamped', async () => {
    const r = rig({ config: FULL });
    await mint(r);
    const token = tokenFile('ghs-a-token');

    const filled = credential(r, token, 'fill', 'github.com');
    expect(filled.stdout.toString()).toContain('username=x-access-token');
    expect(filled.stdout.toString()).toContain('password=ghs-a-token');

    const other = credential(r, token, 'fill', 'gitlab.com');
    expect(other.exitCode).not.toBe(0);
    expect(other.stdout.toString()).not.toContain('password=');

    const decoy = join(dirname(token), 'decoy.gitconfig');
    writeFileSync(
      decoy,
      '[credential]\n\thelper = "!echo username=somebody; echo password=not-the-token"\n',
    );
    const contested = credential(r, token, 'fill', 'github.com', decoy);
    expect(contested.stdout.toString()).toContain('username=x-access-token');
  });

  test('a token that is absent or blank fails the fill rather than answering', async () => {
    const r = rig({ config: FULL });
    await mint(r);

    for (const contents of [null, '']) {
      const missing = credential(r, tokenFile(contents), 'fill', 'github.com');
      expect(missing.exitCode).not.toBe(0);
      expect(missing.stdout.toString()).not.toContain('password=');
    }
  });

  test('storing and erasing a credential never read the token', async () => {
    const r = rig({ config: FULL });
    await mint(r);

    for (const operation of ['approve', 'reject'] as const) {
      const result = credential(r, tokenFile(null), operation, 'github.com');
      expect(result.exitCode).toBe(0);
      expect(result.stdout.toString()).not.toContain('password=');
    }
  });

  test('names the environment the image gh wrapper reads', async () => {
    const r = rig({ config: FULL });
    await mint(r);
    const env = envOf(podTemplate(r).containers[0]);
    const wrapper = await Bun.file(
      new URL('../../../images/mate-sandbox/gh', import.meta.url),
    ).text();

    const read = new Set<string>();
    for (const [, name] of wrapper.matchAll(/\$\{?((?:MATE|OP)_[A-Z_]+)/g)) {
      if (name && name !== 'MATE_HANDS_SOCKET') read.add(name);
    }
    expect(wrapper).toContain('MATE_HANDS_SOCKET');
    expect(read.size).toBeGreaterThan(0);
    for (const name of read) expect(env[name]).toBeDefined();

    expect(env.GH_TOKEN).toBeUndefined();
    expect(env.GITHUB_TOKEN).toBeUndefined();
  });

  test('hands the harness no credential path when none is configured', async () => {
    const r = rig();
    await mint(r);
    const env = envOf(podTemplate(r).containers[0]);

    expect(env.GIT_CONFIG_COUNT.value).toBe('1');
    expect(env.OP_CONNECT_HOST).toBeUndefined();
    expect(env.OP_CONNECT_TOKEN).toBeUndefined();
    expect(env.MATE_GITHUB_TOKEN_FILE).toBeUndefined();
    expect(env.SWITCHBOARD_URL).toBeUndefined();
    expect(env.SWITCHBOARD_RING_TOKEN).toBeUndefined();
    expect(env.KUBECONFIG).toBeUndefined();
    expect(env.KTHX_ORIGIN).toBeUndefined();
  });

  test('pulls on every mint when the image is a bare tag', async () => {
    const r = rig({
      deps: { image: async () => 'ghcr.io/jonpulsifer/mate-sandbox:latest' },
    });
    await mint(r);

    const pod = podTemplate(r);
    expect(pod.initContainers[0].imagePullPolicy).toBe('Always');
    expect(pod.containers[0].imagePullPolicy).toBe('Always');
  });

  test('refuses a thread id that is not a snowflake', () => {
    expect(() => sandboxName({ ...THREAD, thread: '../escape' })).toThrow(
      /not a snowflake/,
    );
  });

  test('names a web thread by its id, and refuses one that is not a web id', () => {
    const id = '0f8fad5b-d9cb-469f-a165-70867728950e';
    expect(sandboxName({ channel: 'web', chat: 'web', thread: id })).toBe(
      `crew-web-${id}`,
    );
    expect(() =>
      sandboxName({ channel: 'web', chat: 'web', thread: '../escape' }),
    ).toThrow(/not a web thread/);
  });
});

describe('the mint', () => {
  test('waits for the controller to report Ready', async () => {
    const r = rig();
    r.fake.readyOnCreate = false;
    const minted = mint(r);
    await until(() => r.fake.sandboxes.has(NAME));
    setTimeout(() => r.fake.markReady(NAME), 60);
    expect((await minted).error).toBeNull();
    expect(r.fake.pods.has(NAME)).toBe(true);
  });

  test('says so when it only claimed a sandbox that was already standing', async () => {
    const r = rig();
    await mint(r);
    expect((await mint(r)).source).toBe('reused');
    expect(
      r.fake.requests.filter(
        (q) => q.method === 'POST' && q.path.endsWith('/sandboxclaims'),
      ),
    ).toHaveLength(1);
  });

  test('gives up when Ready never arrives, saying why and taking the sandbox with it', async () => {
    const r = rig({ deps: { readyTimeoutMs: 300 } });
    r.fake.readyOnCreate = false;
    const failed = await mint(r);
    expect(failed.error).toMatch(/was not ready in time/);
    expect(failed.source).toBe('failed');
    await until(() => !r.fake.sandboxes.has(NAME));
  });

  test('ignores a pod with the expected selector but the wrong owner uid', async () => {
    const r = rig();
    expect((await mint(r)).error).toBeNull();
    const pod = r.fake.pods.get(NAME) as Json;
    pod.metadata.ownerReferences[0].uid = 'another-sandbox';
    r.executor = r.another();
    expect((await mint(r)).error).toMatch(/no running pod/);
  });
});

describe('release', () => {
  test('deletes the sandbox and waits for it to be gone', async () => {
    const r = rig();
    await mint(r);
    await r.executor.release(THREAD, 'quiet');
    expect(r.fake.sandboxes.has(NAME)).toBe(false);
    expect(r.fake.pods.has(NAME)).toBe(false);
    expect(r.fake.executorExecs.every((e) => e.clientClosed)).toBe(true);
  });

  test('a release of something already gone is not an error', async () => {
    const r = rig();
    await r.executor.release(THREAD, 'archived');
    expect(r.fake.sandboxes.size).toBe(0);
    expect(r.log.entries.filter((e) => e.level !== 'info')).toEqual([]);
  });
});

describe('the warm pool', () => {
  test('an adopted worker keeps its pod identity while the claim records the thread', async () => {
    const r = rig({ config: { spares: 1 } });
    await r.executor.ensureSpares();
    const [warm] = spareNames(r);
    const before = structuredClone(
      (r.fake.pods.get(warm as string) as Json).metadata,
    );
    expect(await mint(r)).toMatchObject({
      sandbox: NAME,
      source: 'spare',
      error: null,
    });
    const claim = r.fake.claims.get(NAME) as Json;
    expect(claim.status.sandbox.name).toBe(warm);
    expect(claim.metadata.labels).toMatchObject(
      sandboxLabels(THREAD, GUILD, OPERATOR),
    );
    expect((r.fake.pods.get(warm as string) as Json).metadata.uid).toEqual(
      before.uid,
    );
    const refresh = r.fake.execs.find((e) => e.command[0] === '/bin/sh');
    expect(refresh?.pod).toBe(warm);
    expect(refresh?.container).toBe(HARNESS_CONTAINER);
    expect(refresh?.command[2]).toContain('git fetch');
    expect(await mint(r)).toMatchObject({
      sandbox: NAME,
      source: 'reused',
      error: null,
    });
    expect(spareNames(r)).toHaveLength(1);
    expect(spareNames(r)).not.toContain(warm);
  });

  test('different threads receive independent claims and bound workers', async () => {
    const r = rig({ config: { spares: 1 } });
    await r.executor.ensureSpares();
    const results = await Promise.all([mint(r), mint(r, OTHER_THREAD)]);
    expect(results.map((result) => result.error)).toEqual([null, null]);
    const bindings = [...r.fake.claims.values()].map(
      (claim) => (claim.status as Json).sandbox.name,
    );
    expect(new Set(bindings).size).toBe(2);
  });

  test('reconciling unchanged templates and pools preserves their identities', async () => {
    const r = rig();
    await r.executor.ensureSpares();
    expect(r.fake.templates.size).toBeGreaterThan(0);
    for (const pool of r.fake.pools.values()) {
      expect(pool.spec).toMatchObject({
        replicas: 0,
        updateStrategy: { type: 'Recreate' },
      });
      expect(
        r.fake.templates.has((pool.spec as Json).sandboxTemplateRef.name),
      ).toBe(true);
    }
    const before = [...r.fake.pools.values(), ...r.fake.templates.values()].map(
      (value) => (value.metadata as Json).resourceVersion,
    );
    await r.executor.ensureSpares();
    expect(
      [...r.fake.pools.values(), ...r.fake.templates.values()].map(
        (value) => (value.metadata as Json).resourceVersion,
      ),
    ).toEqual(before);
    expect((await mint(r)).source).toBe('fresh');
  });

  test('an image change is applied to the template and unclaimed workers', async () => {
    let image = SANDBOX_IMAGE;
    const r = rig({
      config: { spares: 1 },
      deps: { image: async () => image },
    });
    await r.executor.ensureSpares();
    const [old] = spareNames(r);
    image = SANDBOX_IMAGE.replace(/[0-9a-f]{64}$/, '2'.repeat(64));
    await r.executor.ensureSpares();
    expect(r.fake.sandboxes.has(old as string)).toBe(false);
    const [fresh] = spareNames(r);
    expect(podTemplate(r, fresh).containers[0].image).toBe(image);
    expect(podTemplate(r, fresh).initContainers[0].image).toBe(image);
  });

  test('pool readiness reflects only ready, unclaimed workers', async () => {
    const r = rig({ config: { spares: 1 } });
    await r.executor.ensureSpares();
    expect(r.metrics.pool).toEqual({ ready: 1, wanted: 1 });
    r.fake.markNotReady(spareNames(r)[0] as string);
    await r.executor.ensureSpares();
    expect(r.metrics.pool).toEqual({ ready: 0, wanted: 1 });
  });

  test('a failed checkout refresh releases its claim before a tool can run', async () => {
    const r = rig({ config: { spares: 1 } });
    await r.executor.ensureSpares();
    const [spare] = spareNames(r);
    r.fake.commandFails = 'fetch failed';
    expect((await mint(r)).error).toContain(
      'could not bring a warm worker up to date',
    );
    expect(r.fake.claims.has(NAME)).toBe(false);
    expect(r.fake.sandboxes.has(spare as string)).toBe(false);
    expect(r.fake.executorExecs).toEqual([]);
  });
  test('a failed deletion after checkout failure cannot hand out a stale workspace on retry', async () => {
    const r = rig({ config: { spares: 1 } });
    await r.executor.ensureSpares();
    r.fake.commandFails = 'fetch failed';
    r.fake.deleteFails = true;
    expect((await mint(r)).error).toContain('fetch failed');
    expect(r.fake.claims.has(NAME)).toBe(true);

    r.executor = r.another();
    expect((await mint(r)).error).toContain('fetch failed');
    expect(r.fake.executorExecs).toEqual([]);

    r.fake.commandFails = null;
    expect((await mint(r)).error).toBeNull();
    const refreshes = r.fake.execs.filter((exec) =>
      exec.command[2]?.includes('git fetch'),
    );
    expect(refreshes).toHaveLength(3);
    expect((await mint(r)).error).toBeNull();
    expect(
      r.fake.execs.filter((exec) => exec.command[2]?.includes('git fetch')),
    ).toHaveLength(3);
  });
});

describe('profiles', () => {
  const READER = `${NAME}-r`;
  const ORIGIN = 'https://kthx.example.test';

  function reader(
    opts: {
      config?: Partial<SandboxConfig>;
      deps?: Partial<KubeExecutorDeps>;
    } = {},
  ): Rig {
    return rig({
      config: {
        ...FULL,
        kubeReaderServiceAccount: 'mate-sandbox-reader',
        kthx: { origin: ORIGIN, gcp: null },
        ...opts.config,
      },
      deps: opts.deps,
    });
  }

  async function mintAs(
    r: Rig,
    profile: Profile,
    thread: ThreadRef = THREAD,
  ): Promise<TurnLeaseSummary & { error: string | null }> {
    const turn = begin(r.executor.thread(thread, new Hooks(), profile));
    const result = await turn.env.exists('.', C);
    const summary = await turn.lease.finish();
    turn.end();
    return { ...summary, error: result.ok ? null : result.error.message };
  }

  function labelsOf(r: Rig, name: string): Json {
    return (r.fake.claims.get(name) as Json).metadata.labels;
  }

  test('an operator sandbox carries every credential path, and its profile', async () => {
    const r = reader();
    await mint(r);
    expect(labelsOf(r, NAME)['lolwtf.ca/profile']).toBe('operator');
    expect(Object.keys(envOf(podTemplate(r).containers[0]))).toEqual([
      'OP_CONNECT_HOST',
      'OP_CONNECT_TOKEN',
      'KTHX_ORIGIN',
      'SWITCHBOARD_URL',
      'SWITCHBOARD_RING_TOKEN',
      'SWITCHBOARD_MISSION_TOKEN',
      'SWITCHBOARD_PERSONA_TOKEN',
      'GIT_CONFIG_COUNT',
      'GIT_CONFIG_KEY_0',
      'GIT_CONFIG_VALUE_0',
      'GIT_CONFIG_KEY_1',
      'GIT_CONFIG_VALUE_1',
      'GIT_CONFIG_KEY_2',
      'GIT_CONFIG_VALUE_2',
      'GIT_CONFIG_KEY_3',
      'GIT_CONFIG_VALUE_3',
      'GIT_TERMINAL_PROMPT',
      'MATE_GITHUB_TOKEN_FILE',
      'KUBECONFIG',
      'BUN_INSTALL_CACHE_DIR',
      'TURBO_TELEMETRY_DISABLED',
    ]);
  });

  test('an investigator sandbox has its own name and network, and no write credential', async () => {
    const r = reader();
    expect(await mintAs(r, INVESTIGATOR)).toMatchObject({
      sandbox: READER,
      source: 'fresh',
      error: null,
    });
    expect(r.fake.sandboxes.has(NAME)).toBe(false);
    expect(labelsOf(r, READER)).toEqual(
      sandboxLabels(THREAD, GUILD, INVESTIGATOR),
    );
    const workerLabels = object(r, READER).spec.podTemplate.metadata.labels;
    expect(workerLabels['app.kubernetes.io/name']).toBe('mate-sandbox-reader');
    expect(workerLabels['lolwtf.ca/checkout']).toBeUndefined();
    const env = envOf(podTemplate(r, READER).containers[0]);
    for (const name of Object.keys(env)) {
      expect(name).not.toMatch(/^(SWITCHBOARD_|OP_)/);
    }
    expect(env.KTHX_ORIGIN).toBeUndefined();
    expect(env.MATE_GITHUB_TOKEN_FILE).toBeUndefined();
    expect(env.GIT_CONFIG_COUNT.value).toBe('1');
    expect(env.KUBECONFIG.value).toBe('/home/agent/.kube/config');

    const without = workerTemplate({
      name: READER,
      namespace: 'mate',
      labels: sandboxLabels(THREAD, GUILD, INVESTIGATOR),
      config: { ...SANDBOX_CONFIG, ...FULL, kubeReaderServiceAccount: null },
      image: SANDBOX_IMAGE,
      profile: INVESTIGATOR,
      shape: DEFAULT_SHAPE,
    }) as Json;
    expect(
      envOf(without.spec.podTemplate.spec.containers[0]).KUBECONFIG,
    ).toBeUndefined();
  });

  test('claim discovery includes both profile selectors and isolates the operator selector', async () => {
    const r = reader();
    await mint(r, OTHER_THREAD);
    await mintAs(r, INVESTIGATOR);
    const list = (selector: string) =>
      r.kube
        .json<{ items: Json[] }>(
          '/apis/extensions.agents.x-k8s.io/v1beta1/namespaces/mate/sandboxclaims',
          { query: { labelSelector: selector } },
        )
        .then(({ items }) => items.map((item) => item.metadata.name));
    expect(
      await list(
        `lolwtf.ca/minted-by in (mate,mate-reader),lolwtf.ca/guild=${GUILD}`,
      ),
    ).toEqual([sandboxName(OTHER_THREAD), READER]);
    expect(
      await list(`lolwtf.ca/minted-by=mate,lolwtf.ca/guild=${GUILD}`),
    ).toEqual([sandboxName(OTHER_THREAD)]);
    await r.executor.release(THREAD, 'quiet');
    expect(r.fake.sandboxes.has(READER)).toBe(false);
  });

  test('an investigator never adopts a spare', async () => {
    const r = reader({ config: { spares: 1 } });
    await r.executor.ensureSpares();
    const [spare] = spareNames(r);
    expect((await mintAs(r, INVESTIGATOR)).source).toBe('fresh');
    expect(spareNames(r)).toEqual([spare ?? '']);
  });

  test('a thread keeps its profile when another executor is requested', () => {
    const r = reader();
    r.executor.thread(THREAD, new Hooks(), OPERATOR);
    expect(() => r.executor.thread(THREAD, new Hooks(), INVESTIGATOR)).toThrow(
      /held under profile operator, not investigator/,
    );
  });

  test('a name collision with a different guild leaves its claim intact', async () => {
    const r = reader();
    expect((await mint(r)).error).toBeNull();
    const existing = r.fake.claims.get(NAME) as Json;
    existing.metadata.labels['lolwtf.ca/guild'] = 'another-guild';
    r.executor = r.another();
    expect((await mint(r)).error).toContain(
      'belongs to another thread or guild',
    );
    expect(r.fake.claims.get(NAME)).toEqual(existing);
    expect(r.fake.requests.some((q) => q.method === 'DELETE')).toBe(false);
  });

  test('a claim labelled for a different profile is replaced before reuse', async () => {
    const r = reader();
    expect((await mintAs(r, INVESTIGATOR)).error).toBeNull();
    const old = r.fake.claims.get(READER) as Json;
    old.metadata.labels['lolwtf.ca/profile'] = 'operator';
    r.executor = r.another();
    expect(await mintAs(r, INVESTIGATOR)).toMatchObject({
      source: 'fresh',
      error: null,
    });
    expect((r.fake.claims.get(READER) as Json).metadata.uid).not.toBe(
      old.metadata.uid,
    );
  });

  test('a standing scheduled sandbox counts in the automation lane', async () => {
    const clock = new FakeClock();
    const r = reader({ deps: { capacity: () => 1, clock } });
    expect((await mintAs(r, SCHEDULED_OPERATOR)).error).toBeNull();
    r.executor = r.another();
    await r.executor.start();
    expect(r.metrics.live).toBe(1);
    await clock.advance(PREEMPT_IDLE_MS);
    expect(
      (await mintAs(r, SCHEDULED_OPERATOR, OTHER_THREAD)).error,
    ).toBeNull();
    await until(() => !r.fake.sandboxes.has(NAME));
  });
});
