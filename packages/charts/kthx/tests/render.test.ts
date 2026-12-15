import { describe, expect, test } from 'bun:test';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const CHART = dirname(import.meta.dir);

interface Rendered {
  kind: string;
  metadata: {
    name: string;
    labels?: Record<string, string>;
    annotations?: Record<string, string>;
  };
  data?: Record<string, string>;
  spec?: any;
}

const VALUES = {
  image: 'ghcr.io/jonpulsifer/kthx@sha256:feed',
  bucket: 'bluenose-kthx',
  sitesBucket: 'bluenose-kthx-sites',
  envFromSecret: 'kthx-env',
  node: 'oldschool',
  gcp: {
    audience: '//iam.googleapis.com/projects/1/locations/global/x',
    impersonationUrl: 'https://iamcredentials.googleapis.com/v1/x',
  },
};

async function render(
  values: Record<string, unknown> = VALUES,
): Promise<Rendered[]> {
  const file = join(tmpdir(), `kthx-values-${crypto.randomUUID()}.json`);
  await Bun.write(file, JSON.stringify(values));
  try {
    const helm = Bun.spawn(
      [
        'helm',
        'template',
        'kthx',
        CHART,
        '--namespace',
        'kthx',
        '--values',
        file,
      ],
      { stdout: 'pipe', stderr: 'pipe' },
    );
    const [stdout, stderr, code] = await Promise.all([
      new Response(helm.stdout).text(),
      new Response(helm.stderr).text(),
      helm.exited,
    ]);
    if (code !== 0)
      throw new Error(`helm template failed (${code}): ${stderr}`);
    const documents = Bun.YAML.parse(stdout) as unknown;
    return (Array.isArray(documents) ? documents : [documents]).filter(
      (d): d is Rendered =>
        typeof d === 'object' &&
        d !== null &&
        typeof (d as any).kind === 'string',
    );
  } finally {
    await Bun.file(file)
      .delete()
      .catch(() => {});
  }
}

function one(objects: Rendered[], kind: string): Rendered {
  const matches = objects.filter((o) => o.kind === kind);
  if (matches.length !== 1)
    throw new Error(`expected exactly one ${kind}, got ${matches.length}`);
  return matches[0] as Rendered;
}

describe('the Service selector', () => {
  test('does not also match the nightly dump pod', async () => {
    const objects = await render();
    const selector: Record<string, string> = one(objects, 'Service').spec
      .selector;
    const dumpPod: Record<string, string> = one(objects, 'CronJob').spec
      .jobTemplate.spec.template.metadata.labels;

    expect(Object.keys(selector).length).toBeGreaterThan(0);
    const matched = Object.entries(selector).every(
      ([key, value]) => dumpPod[key] === value,
    );
    expect(matched).toBe(false);

    const serverPod: Record<string, string> = one(objects, 'Deployment').spec
      .template.metadata.labels;
    for (const [key, value] of Object.entries(selector)) {
      expect(serverPod[key]).toBe(value);
    }
  });
});

describe('the GCP credential', () => {
  test('is an external_account document pointing at the projected token', async () => {
    const objects = await render();
    const configMap = objects.find(
      (o) => o.kind === 'ConfigMap' && o.metadata.name === 'kthx-gcp',
    );
    const document = JSON.parse(
      configMap?.data?.['gcp-credentials.json'] ?? '{}',
    );
    expect(document.type).toBe('external_account');
    expect(document.audience).toBe(VALUES.gcp.audience);

    const pod = one(objects, 'Deployment').spec.template.spec;
    const projected = pod.volumes.find((v: any) => v.name === 'gcp-federation');
    const mount = pod.containers[0].volumeMounts.find(
      (m: any) => m.name === 'gcp-federation',
    );
    const tokenPath = projected.projected.sources.find(
      (s: any) => s.serviceAccountToken,
    ).serviceAccountToken.path;
    expect(document.credential_source.file).toBe(
      `${mount.mountPath}/${tokenPath}`,
    );
  });
});

describe('who opens the zone', () => {
  const env = async (values?: Record<string, unknown>) =>
    (
      one(await render(values), 'Deployment').spec.template.spec
        .containers[0] as { env: { name: string; value?: string }[] }
    ).env;

  test('is nobody unless the installation names somebody', async () => {
    expect((await env()).map((e) => e.name)).not.toContain('KTHX_ADMIN_LOGINS');
  });

  test('is a list of people, not a credential', async () => {
    const rendered = await env({
      ...VALUES,
      identity: {
        host: 'kthx.example-tailnet.ts.net',
        tag: 'tag:kthx-ingress',
        proxies: '10.101.0.0/20',
        admins: 'someone@example.test',
      },
    });
    expect(rendered.find((e) => e.name === 'KTHX_ADMIN_LOGINS')?.value).toBe(
      'someone@example.test',
    );
  });

  test('leaves one envFrom, because there is no second Secret any more', async () => {
    const envFrom = one(await render(), 'Deployment').spec.template.spec
      .containers[0].envFrom;
    expect(envFrom).toHaveLength(1);
    expect(envFrom[0].secretRef.name).toBe('kthx-env');
    expect(envFrom[0].secretRef.optional).toBeUndefined();
  });
});

describe('the readiness probe', () => {
  test('sends the zone as Host, which is the only name the process answers', async () => {
    const objects = await render({ ...VALUES, zone: 'example.test' });
    const probe = one(objects, 'Deployment').spec.template.spec.containers[0]
      .readinessProbe;
    const host = probe.httpGet.httpHeaders.find(
      (h: any) => h.name === 'Host',
    ).value;
    expect(host).toBe('example.test');
  });
});

describe('the load-bearing values', () => {
  test.each(['bucket', 'sitesBucket', 'image', 'envFromSecret'])(
    'refuses to render without %s',
    async (key) => {
      const values = { ...VALUES, [key]: '' };
      expect(render(values)).rejects.toThrow(key);
    },
  );
});

describe('the site hosts', () => {
  test('are served by the sites namespace, not this route', async () => {
    const zone = (await render({ ...VALUES, zone: 'example.test' })).find(
      (o) => o.kind === 'HTTPRoute',
    ) as Rendered;
    expect(zone.spec.hostnames).toEqual(['example.test']);
  });

  test('may proxy to the server from the site pods only', async () => {
    const from = one(await render(), 'NetworkPolicy').spec.ingress[0].from;
    const sites = from.find(
      (entry: any) =>
        entry.namespaceSelector?.matchLabels['kubernetes.io/metadata.name'] ===
        'kthx-sites',
    );
    expect(sites.podSelector.matchLabels['app.kubernetes.io/name']).toBe(
      'kthx-sites',
    );
  });
});

describe('the private host', () => {
  const CONTROL = { host: 'kthx.lab.test', listener: 'lab-tls' };

  test('is a second route on the named TLS listener, published to DNS', async () => {
    const objects = await render({ ...VALUES, control: CONTROL });
    const routes = objects.filter((o) => o.kind === 'HTTPRoute');
    expect(routes).toHaveLength(2);
    const control = routes.find(
      (r) => r.metadata.name === 'kthx-control',
    ) as Rendered;
    expect(control.spec.hostnames).toEqual([CONTROL.host]);
    expect(control.spec.parentRefs[0].sectionName).toBe(CONTROL.listener);
    expect((control.metadata as any).annotations).toBeUndefined();
    const zone = routes.find((r) => r.metadata.name === 'kthx') as Rendered;
    expect(Object.keys((zone.metadata as any).annotations)).not.toHaveLength(0);

    const env = one(objects, 'Deployment').spec.template.spec.containers[0].env;
    expect(env.find((e: any) => e.name === 'KTHX_CONTROL_HOST').value).toBe(
      CONTROL.host,
    );
  });

  test('is absent when unset, and refuses a host with no listener', async () => {
    const objects = await render();
    expect(objects.filter((o) => o.kind === 'HTTPRoute')).toHaveLength(1);
    const env = one(objects, 'Deployment').spec.template.spec.containers[0].env;
    expect(
      env.find((e: any) => e.name === 'KTHX_CONTROL_HOST'),
    ).toBeUndefined();
    expect(
      render({ ...VALUES, control: { host: CONTROL.host, listener: '' } }),
    ).rejects.toThrow('control.listener');
  });
});

describe('the console on the private host', () => {
  const CONSOLE = { name: 'console', namespace: 'console-ns', port: 3000 };
  const CONTROL = {
    host: 'kthx.lab.test',
    listener: 'lab-tls',
    console: CONSOLE,
  };
  const routes = async () =>
    (await render({ ...VALUES, control: CONTROL })).filter(
      (o) => o.kind === 'HTTPRoute',
    );

  test('shares the one control route, with kthx keeping /api and /cli', async () => {
    const all = await routes();
    expect(all).toHaveLength(2);
    const control = all.find(
      (r) => r.metadata.name === 'kthx-control',
    ) as Rendered;
    expect(control.spec.parentRefs[0].sectionName).toBe(CONTROL.listener);
    expect(control.spec.hostnames).toEqual([CONTROL.host]);

    const rules: { matches: any[]; backendRefs: any[] }[] = control.spec.rules;
    expect(rules).toHaveLength(2);
    const paths = rules.flatMap((rule) =>
      rule.matches.map((m) => `${m.path.type} ${m.path.value}`),
    );
    expect(paths).toEqual([
      'PathPrefix /api/mate',
      'PathPrefix /api/kthx-sites',
      'PathPrefix /',
      'PathPrefix /api',
      'PathPrefix /cli',
    ]);

    expect(rules.map((rule) => rule.backendRefs)).toEqual([
      [CONSOLE],
      [{ name: 'kthx', port: 8080 }],
    ]);
  });

  test('never reaches the public route', async () => {
    const zone = (await routes()).find(
      (r) => r.metadata.name === 'kthx',
    ) as Rendered;
    expect(JSON.stringify(zone.spec)).not.toContain(CONSOLE.name);
    expect(JSON.stringify(zone.spec)).not.toContain(CONSOLE.namespace);
    expect(zone.spec.rules).toEqual([
      { backendRefs: [{ name: 'kthx', port: 8080 }] },
    ]);
  });

  test('is linked from the landing only when there is one', async () => {
    const consoleUrl = async (values: Record<string, unknown>) =>
      (
        one(await render(values), 'Deployment').spec.template.spec
          .containers[0] as { env: { name: string; value?: string }[] }
      ).env.find((e) => e.name === 'KTHX_CONSOLE_URL')?.value;

    expect(await consoleUrl({ ...VALUES, control: CONTROL })).toBe(
      `https://${CONTROL.host}`,
    );
    const { console: _, ...bare } = CONTROL;
    expect(await consoleUrl({ ...VALUES, control: bare })).toBeUndefined();
    expect(await consoleUrl(VALUES)).toBeUndefined();
  });

  test('refuses a console with no namespace', async () => {
    await expect(
      render({
        ...VALUES,
        control: { ...CONTROL, console: { ...CONSOLE, namespace: '' } },
      }),
    ).rejects.toThrow('control.console.namespace');
  });
});

describe('the nightly dump', () => {
  const dumpPodSpec = async () =>
    one(await render(), 'CronJob').spec.jobTemplate.spec.template.spec;

  test('hands the child pg_dump processes a password', async () => {
    const env = (await dumpPodSpec()).initContainers[0].env;
    const password = env.find((e: any) => e.name === 'PGPASSWORD');
    expect(password.valueFrom.secretKeyRef).toEqual({
      name: 'kthx-db-app',
      key: 'password',
    });
  });

  test('dumps every database, naming no subset', async () => {
    const command = (await dumpPodSpec()).initContainers[0].command.at(-1);
    expect(command).toContain('pg_dumpall');
    expect(command).not.toMatch(/(^|\s)(-l|--database)/);
    expect(command).not.toContain('--exclude-database');
  });

  test('leaves a readable pod behind when it fails', async () => {
    expect((await dumpPodSpec()).restartPolicy).toBe('Never');
  });
});

describe('the AI passthrough values', () => {
  test('name a default model the allow-list also names', async () => {
    const objects = await render();
    const env: { name: string; value?: string }[] = one(objects, 'Deployment')
      .spec.template.spec.containers[0].env;
    const value = (name: string): string =>
      env.find((entry) => entry.name === name)?.value ?? '';

    const models = value('KTHX_AI_MODELS')
      .split(',')
      .map((entry) => entry.trim())
      .filter((entry) => entry !== '');

    expect(models.length).toBeGreaterThan(0);
    expect(models).toContain(value('KTHX_AI_MODEL'));
    expect(models).toContain(value('KTHX_AI_BUILD_MODEL'));
    const fallback = env.find(
      (entry) => entry.name === 'KTHX_AI_BUILD_FALLBACK_MODEL',
    )?.value;
    if (fallback !== undefined) expect(models).toContain(fallback);
  });

  test('leave the second attempt out when there is to be none', async () => {
    const objects = await render({ ...VALUES, ai: { buildFallbackModel: '' } });
    const env: { name: string; value?: string }[] = one(objects, 'Deployment')
      .spec.template.spec.containers[0].env;
    expect(
      env.find((entry) => entry.name === 'KTHX_AI_BUILD_FALLBACK_MODEL'),
    ).toBeUndefined();
    expect(
      env.find((entry) => entry.name === 'KTHX_AI_BUILD_MODEL')?.value,
    ).toBeString();
  });

  test('give the builder a ceiling of its own', async () => {
    const objects = await render();
    const env: { name: string; value?: string }[] = one(objects, 'Deployment')
      .spec.template.spec.containers[0].env;
    const value = (name: string): number =>
      Number(env.find((entry) => entry.name === name)?.value ?? '');

    expect(value('KTHX_AI_BUILD_MAX_TOKENS')).toBeGreaterThan(
      value('KTHX_AI_MAX_TOKENS'),
    );
  });

  test('point at a base that takes the models named beside it', async () => {
    const objects = await render();
    const env: { name: string; value?: string }[] = one(objects, 'Deployment')
      .spec.template.spec.containers[0].env;
    const url = env.find((entry) => entry.name === 'KTHX_AI_URL')?.value ?? '';

    expect(url).toBe('https://opencode.ai/zen/go/v1');
  });
});

describe('the tailnet identity host', () => {
  test('renders nothing at all when no host is named', async () => {
    const objects = await render();
    expect(objects.some((o) => o.kind === 'Ingress')).toBe(false);

    const env: { name: string }[] = one(objects, 'Deployment').spec.template
      .spec.containers[0].env;
    const names = env.map((entry) => entry.name);
    expect(names).not.toContain('KTHX_IDENTITY_HOST');
    expect(names).not.toContain('KTHX_TAILNET_PROXIES');

    const from = one(objects, 'NetworkPolicy').spec.ingress[0].from;
    expect(from).toHaveLength(3);
    expect(
      from.some(
        (entry: any) =>
          entry.namespaceSelector?.matchLabels[
            'kubernetes.io/metadata.name'
          ] === 'mate',
      ),
    ).toBe(true);
    expect(
      from.some(
        (entry: any) =>
          entry.namespaceSelector?.matchLabels[
            'kubernetes.io/metadata.name'
          ] === 'tailscale',
      ),
    ).toBe(false);
  });

  test('serves the label the server is told to expect, not the fqdn', async () => {
    const host = 'kthx.example-tailnet.ts.net';
    const objects = await render({
      ...VALUES,
      identity: { host, tag: 'tag:kthx-ingress', proxies: '10.101.0.0/20' },
    });
    const ingress = one(objects, 'Ingress');

    expect(ingress.spec.tls[0].hosts).toEqual(['kthx']);
    expect(ingress.spec.ingressClassName).toBe('tailscale');
    const annotations = ingress.metadata.annotations ?? {};
    expect(annotations['tailscale.com/tags']).toBe('tag:kthx-ingress');
    expect(Object.keys(annotations)).not.toContain('tailscale.com/funnel');

    const backend = ingress.spec.defaultBackend.service;
    const service = one(objects, 'Service');
    expect(backend.name).toBe(service.metadata.name);
    expect(backend.port.number).toBe(service.spec.ports[0].port);

    const env: { name: string; value?: string }[] = one(objects, 'Deployment')
      .spec.template.spec.containers[0].env;
    expect(env.find((e) => e.name === 'KTHX_IDENTITY_HOST')?.value).toBe(host);
  });

  test('routes the household console while preserving quick-site APIs and CLI downloads', async () => {
    const objects = await render({
      ...VALUES,
      identity: {
        host: 'kthx.example-tailnet.ts.net',
        tag: 'tag:kthx-ingress',
        proxies: '10.101.0.0/20',
        consoleService: 'kthx-proxy',
      },
    });
    const paths = one(objects, 'Ingress').spec.rules[0].http.paths;
    const targets = Object.fromEntries(
      paths.map((entry: any) => [entry.path, entry.backend.service.name]),
    );
    expect(targets).toEqual({
      '/': 'kthx-proxy',
      '/api/mate': 'kthx-proxy',
      '/api/kthx-sites': 'kthx-proxy',
      '/api': 'kthx',
      '/cli': 'kthx',
      '/sdk.js': 'kthx',
      '/skill.md': 'kthx',
    });
  });

  test('refuses to render a host with no hop to believe', async () => {
    await expect(
      render({
        ...VALUES,
        identity: {
          host: 'kthx.example-tailnet.ts.net',
          tag: 'tag:kthx-ingress',
          proxies: '',
        },
      }),
    ).rejects.toThrow('identity.proxies');
  });

  test('admits the proxy created for this ingress and no other', async () => {
    const objects = await render({
      ...VALUES,
      identity: {
        host: 'kthx.example-tailnet.ts.net',
        tag: 'tag:kthx-ingress',
        proxies: '10.101.0.0/20',
      },
    });
    const from = one(objects, 'NetworkPolicy').spec.ingress[0].from;
    const proxy = from.find(
      (entry: any) =>
        entry.namespaceSelector?.matchLabels['kubernetes.io/metadata.name'] ===
        'tailscale',
    );

    expect(
      proxy.namespaceSelector.matchLabels['kubernetes.io/metadata.name'],
    ).toBe('tailscale');
    expect(proxy.podSelector.matchLabels['tailscale.com/parent-resource']).toBe(
      one(objects, 'Ingress').metadata.name,
    );
    expect(
      proxy.podSelector.matchLabels['tailscale.com/parent-resource-type'],
    ).toBe('ingress');
  });
});

describe('the engine surface', () => {
  const ENGINE = {
    issuer: 'https://oidc.example.test/offsite',
    audience: 'kthx',
    subject: 'system:serviceaccount:spindrift:spindrift',
  };
  const CONTROL = { host: 'kthx.lab.test', listener: 'lab-tls' };
  const env = async (values: Record<string, unknown>) =>
    (
      one(await render(values), 'Deployment').spec.template.spec
        .containers[0] as { env: { name: string; value?: string }[] }
    ).env;

  test('renders no engine env unless the issuer is set', async () => {
    const names = (await env({ ...VALUES, control: CONTROL })).map(
      (e) => e.name,
    );
    expect(names.filter((name) => name.startsWith('KTHX_ENGINE_'))).toEqual([]);
  });

  test('names the issuer, audience and subject together', async () => {
    const rendered = await env({ ...VALUES, control: CONTROL, engine: ENGINE });
    const value = (name: string) =>
      rendered.find((e) => e.name === name)?.value;
    expect(value('KTHX_ENGINE_ISSUER')).toBe(ENGINE.issuer);
    expect(value('KTHX_ENGINE_AUDIENCE')).toBe(ENGINE.audience);
    expect(value('KTHX_ENGINE_SUBJECT')).toBe(ENGINE.subject);
  });

  test('refuses to render an issuer the server would refuse to boot with', async () => {
    await expect(render({ ...VALUES, engine: ENGINE })).rejects.toThrow(
      'control.host',
    );
    for (const key of ['audience', 'subject']) {
      await expect(
        render({
          ...VALUES,
          control: CONTROL,
          engine: { ...ENGINE, [key]: '' },
        }),
      ).rejects.toThrow(`engine.${key}`);
    }
  });

  test('admits kthx-proxy from control.console.namespace when set', async () => {
    const objects = await render({
      ...VALUES,
      control: {
        ...CONTROL,
        console: { name: 'kthx-engine', namespace: 'kthx-engine', port: 3000 },
      },
    });
    const from = one(objects, 'NetworkPolicy').spec.ingress[0].from;
    expect(
      from.some(
        (entry: any) =>
          entry.namespaceSelector?.matchLabels[
            'kubernetes.io/metadata.name'
          ] === 'kthx-engine' &&
          entry.podSelector?.matchLabels['app.kubernetes.io/name'] ===
            'kthx-proxy',
      ),
    ).toBe(true);
  });
});

describe('the database cluster', () => {
  test('defaults to one instance and honours database.instances and omitted node', async () => {
    const defaultCluster = one(await render(), 'Cluster');
    expect(defaultCluster.spec.instances).toBe(1);
    expect(defaultCluster.spec.affinity).toEqual({
      nodeSelector: { 'kubernetes.io/hostname': 'oldschool' },
    });

    const haCluster = one(
      await render({ ...VALUES, node: '', database: { instances: 2 } }),
      'Cluster',
    );
    expect(haCluster.spec.instances).toBe(2);
    expect(haCluster.spec.affinity).toBeUndefined();
  });
});
