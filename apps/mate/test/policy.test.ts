import { describe, expect, test } from 'bun:test';
import { readdirSync } from 'node:fs';
import { buildEgressRules } from '../src/substrate-sandboxes.ts';
import { INVESTIGATOR, OPERATOR, SANDBOX_CONFIG } from './executor-support.ts';

type Json = Record<string, any>;

const ROOT = new URL('../../../', import.meta.url);
const MATE_DIR = 'clusters/offsite/apps/mate/';
const READ_VERBS = ['get', 'list', 'watch'];

async function documents(path: string): Promise<Json[]> {
  const parsed = Bun.YAML.parse(await Bun.file(new URL(path, ROOT)).text());
  return [parsed].flat().filter(Boolean) as Json[];
}

async function one(path: string, kind: string, name: string): Promise<Json> {
  const found = (await documents(path)).find(
    (doc) => doc.kind === kind && doc.metadata?.name === name,
  );
  if (!found) throw new Error(`no ${kind} ${name} in ${path}`);
  return found;
}

async function policies(): Promise<{ file: string; policy: Json }[]> {
  const files = readdirSync(new URL(MATE_DIR, ROOT)).filter((file) =>
    file.endsWith('.yaml'),
  );
  const found: { file: string; policy: Json }[] = [];
  for (const file of files) {
    for (const doc of await documents(`${MATE_DIR}${file}`)) {
      if (doc.kind === 'CiliumNetworkPolicy') found.push({ file, policy: doc });
      if (doc.kind === 'HelmRelease' && doc.metadata?.name === 'mate') {
        const assistant = doc.spec?.values?.assistant;
        if (assistant?.networkPolicy?.enabled) {
          found.push({
            file,
            policy: {
              kind: 'CiliumNetworkPolicy',
              metadata: { name: 'mate' },
              spec: {
                ingress: assistant.networkPolicy.ingress,
                egress: assistant.networkPolicy.egress,
              },
            },
          });
        }
        if (assistant?.voice?.networkPolicy?.enabled) {
          found.push({
            file,
            policy: {
              kind: 'CiliumNetworkPolicy',
              metadata: { name: 'mate-voice' },
              spec: {
                ingress: assistant.voice.networkPolicy.ingress,
                egress: assistant.voice.networkPolicy.egress,
              },
            },
          });
        }
      }
    }
  }
  return found;
}

function policyNamed(all: { policy: Json }[], name: string): Json {
  const found = all.find((p) => p.policy.metadata.name === name)?.policy;
  if (!found) throw new Error(`no CiliumNetworkPolicy ${name}`);
  return found;
}

describe('substrate egress and network policies', () => {
  test("every policy file is in the kustomization's resources", async () => {
    const [kustomization] = await documents(`${MATE_DIR}kustomization.yaml`);
    const files = new Set((await policies()).map((p) => p.file));
    expect(files.size).toBeGreaterThan(0);
    for (const file of files) expect(kustomization?.resources).toContain(file);
  });

  test('the mate pod reaches ate-api-server and atenet-router, and no mate policy reaches Garage S3', async () => {
    const all = await policies();
    const matePolicy = policyNamed(all, 'mate');
    const mateRules = matePolicy.spec.egress as Json[];
    expect(mateRules).toContainEqual({
      toEndpoints: [
        {
          matchLabels: {
            'io.kubernetes.pod.namespace': 'ate-system',
            app: 'ate-api-server',
          },
        },
      ],
      toPorts: [{ ports: [{ port: '443', protocol: 'TCP' }] }],
    });
    expect(mateRules).toContainEqual({
      toEndpoints: [
        {
          matchLabels: {
            'io.kubernetes.pod.namespace': 'ate-system',
            app: 'atenet-router',
          },
        },
      ],
      toPorts: [{ ports: [{ port: '8444', protocol: 'TCP' }] }],
    });

    for (const { policy } of all) {
      for (const rule of (policy.spec.egress ?? []) as Json[]) {
        for (const to of (rule.toPorts ?? []) as Json[]) {
          for (const port of (to.ports ?? []) as Json[]) {
            expect(port.port).not.toBe('3900');
          }
        }
      }
    }
  });

  test('reader actor egress rules omit wildcards and RW turbo cache', () => {
    const rules = buildEgressRules(
      {
        ...SANDBOX_CONFIG,
        checkoutMirror:
          'http://mate-git-mirror.mate.svc.cluster.local:8080/infra.git',
        cache: {
          npmRegistry: 'http://mate-npm-cache.mate.svc.cluster.local:4873',
          turboApi: 'http://mate-turbo-cache.mate.svc.cluster.local:3000',
          turboReadOnlyApi:
            'http://mate-turbo-cache-ro.mate.svc.cluster.local:3001',
          turboTeam: 'infra',
          turboToken: 'crew-local',
          testDatabaseUrl: null,
        },
      },
      INVESTIGATOR,
    );
    expect(rules.flatMap((r) => r.hostnames)).not.toContain('*');
    expect(rules.flatMap((r) => r.hostnames)).not.toContain(
      'mate-turbo-cache.mate.svc.cluster.local',
    );
    expect(rules).toContainEqual({
      kind: 'http',
      hostnames: ['mate-git-mirror.mate.svc.cluster.local'],
      ports: { numbers: [8080] },
    });
    expect(rules).toContainEqual({
      kind: 'http',
      hostnames: ['mate-npm-cache.mate.svc.cluster.local'],
      ports: { numbers: [4873] },
    });
    expect(rules).toContainEqual({
      kind: 'http',
      hostnames: ['mate-turbo-cache-ro.mate.svc.cluster.local'],
      ports: { numbers: [3001] },
    });
    expect(rules).toContainEqual({
      kind: 'tls_passthrough',
      hostnames: ['github.com', 'kubernetes.default.svc'],
      ports: { numbers: [443] },
    });
    expect(rules).toContainEqual({
      kind: 'tls_passthrough',
      hostnames: ['folly.lolwtf.ca'],
      ports: { numbers: [6443] },
    });
  });
});

describe('the read-only sandbox account', () => {
  const FORBIDDEN = [
    'secrets',
    'nodes/proxy',
    'serviceaccounts/token',
    'pods/exec',
    'pods/attach',
    'pods/portforward',
  ];

  function checkRules(rules: Json[]): void {
    for (const rule of rules) {
      for (const verb of rule.verbs) expect(READ_VERBS).toContain(verb);
      for (const resource of rule.resources as string[]) {
        expect(FORBIDDEN).not.toContain(resource);
        expect(resource).not.toMatch(/\/(exec|attach|portforward)$/);
        if (rule.apiGroups.includes('')) expect(resource).not.toBe('*');
      }
      expect(rule.apiGroups).not.toContain('*');
    }
  }

  test('the ClusterRole reads, and never Secrets or exec', async () => {
    const role = await one(
      'clusters/base/apps/mate-sandbox-reader/rbac.yaml',
      'ClusterRole',
      'mate-sandbox-reader',
    );
    checkRules(role.rules);
  });

  test('the monitoring Role reserves POST for the query-only Grafana sidecar', async () => {
    const role = await one(
      'clusters/base/monitoring/mate-sandbox-reader.yaml',
      'Role',
      'mate-sandbox-reader',
    );
    checkRules(role.rules.slice(0, 1));
    expect(role.rules).toEqual([
      {
        apiGroups: [''],
        resources: ['services/proxy'],
        resourceNames: [
          'prom-stack-kube-prometheus-prometheus:9090',
          'prom-stack-kube-prometheus-alertmanager:9093',
        ],
        verbs: ['get'],
      },
      {
        apiGroups: [''],
        resources: ['services/proxy'],
        resourceNames: ['grafana-mate:8081'],
        verbs: ['get', 'create'],
      },
    ]);
  });

  test('mate may mint a token for the account its Deployment names', async () => {
    const release = await one(
      `${MATE_DIR}helm-release.yaml`,
      'HelmRelease',
      'mate',
    );
    const env = release.spec.values.assistant.env as {
      name: string;
      value?: string;
    }[];
    const reader = env.find(
      (entry) => entry.name === 'MATE_SANDBOX_KUBE_READER_SA',
    )?.value;
    const admin = env.find(
      (entry) => entry.name === 'MATE_SANDBOX_KUBE_SA',
    )?.value;
    expect(reader).toBeDefined();
    expect(reader).not.toBe(admin);
    const role = await one(`${MATE_DIR}rbac.yaml`, 'Role', 'mate');
    const minting = (role.rules as Json[]).find((rule) =>
      rule.resources.includes('serviceaccounts/token'),
    );
    expect(minting?.resourceNames).toContain(reader);
  });
});

describe("the operator's overrides", () => {
  test('claim an apply only the Atlantis policy grants', async () => {
    expect(OPERATOR.overrides(OPERATOR.grants)).toContain(
      'comment `atlantis apply`',
    );
    const appliers = await Bun.file(
      new URL('clusters/offsite/apps/atlantis/policies/appliers.rego', ROOT),
    ).text();
    const onlyMe = await Bun.file(
      new URL('clusters/offsite/apps/atlantis/policies/only-me.rego', ROOT),
    ).text();
    const set = /atlantis_appliers := \{([^}]*)\}/.exec(appliers)?.[1] ?? '';
    const users = /atlantis_users := \{([^}]*)\}/.exec(onlyMe)?.[1] ?? '';
    expect(set).toContain('"jonpulsifer[bot]"');
    expect(set).not.toContain('"clanky-bot[bot]"');
    expect(set).not.toContain('"rowbutt"');
    expect(users).toContain('"jonpulsifer[bot]"');
    expect(users).toContain('"homelab-ng[bot]"');
    expect(users).not.toContain('"clanky-bot[bot]"');
    expect(users).not.toContain('"rowbutt"');
  });
});

describe('sandbox cache and mirror ingress isolation', () => {
  test('git mirror, npm cache, and turbo cache admit atenet-egress and preserve egress boundaries', async () => {
    const all = await policies();
    const gitMirror = policyNamed(all, 'mate-git-mirror');
    const npmCache = policyNamed(all, 'mate-npm-cache');
    const turboCache = policyNamed(all, 'mate-turbo-cache');
    const egress = {
      matchLabels: {
        'io.kubernetes.pod.namespace': 'ate-system',
        app: 'atenet-egress',
      },
    };

    expect(gitMirror.spec.ingress).toEqual([
      {
        fromEndpoints: [egress],
        toPorts: [{ ports: [{ port: '8080', protocol: 'TCP' }] }],
      },
    ]);
    expect(npmCache.spec.ingress).toContainEqual({
      fromEndpoints: [egress],
      toPorts: [{ ports: [{ port: '4873', protocol: 'TCP' }] }],
    });
    expect(npmCache.spec.ingress).toContainEqual({
      fromEndpoints: [
        { matchLabels: { 'io.kubernetes.pod.namespace': 'arc' } },
      ],
      toPorts: [{ ports: [{ port: '4873', protocol: 'TCP' }] }],
    });
    expect(turboCache.spec.ingress).toEqual([
      {
        fromEndpoints: [egress],
        toPorts: [
          {
            ports: [
              { port: '3000', protocol: 'TCP' },
              { port: '3001', protocol: 'TCP' },
            ],
          },
        ],
      },
      {
        fromEndpoints: [
          { matchLabels: { 'io.kubernetes.pod.namespace': 'arc' } },
        ],
        toPorts: [{ ports: [{ port: '3000', protocol: 'TCP' }] }],
      },
    ]);

    expect(npmCache.spec.egress).toEqual([
      {
        toEndpoints: [
          {
            matchLabels: {
              'io.kubernetes.pod.namespace': 'kube-system',
              'k8s-app': 'kube-dns',
            },
          },
        ],
        toPorts: [
          {
            ports: [
              { port: '53', protocol: 'UDP' },
              { port: '53', protocol: 'TCP' },
            ],
            rules: {
              dns: [
                { matchPattern: '**.cluster.local' },
                { matchName: 'registry.npmjs.org' },
              ],
            },
          },
        ],
      },
      {
        toFQDNs: [{ matchName: 'registry.npmjs.org' }],
        toPorts: [{ ports: [{ port: '443', protocol: 'TCP' }] }],
      },
    ]);
    expect(turboCache.spec.egressDeny).toEqual([{ toEntities: ['all'] }]);
  });
});
