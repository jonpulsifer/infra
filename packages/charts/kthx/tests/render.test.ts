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
      control: {
        host: 'crew.example.test',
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
  const CONTROL = { host: 'crew.lab.test' };

  test('sets KTHX_CONTROL_HOST and KTHX_CONSOLE_URL without adding a second HTTPRoute', async () => {
    const objects = await render({ ...VALUES, control: CONTROL });
    const routes = objects.filter((o) => o.kind === 'HTTPRoute');
    expect(routes).toHaveLength(1);
    const zone = routes[0] as Rendered;
    expect(zone.metadata.name).toBe('kthx');
    expect(Object.keys((zone.metadata as any).annotations)).not.toHaveLength(0);

    const env = one(objects, 'Deployment').spec.template.spec.containers[0].env;
    expect(env.find((e: any) => e.name === 'KTHX_CONTROL_HOST').value).toBe(
      CONTROL.host,
    );
    expect(env.find((e: any) => e.name === 'KTHX_CONSOLE_URL').value).toBe(
      `https://${CONTROL.host}`,
    );
  });

  test('is absent when unset', async () => {
    const objects = await render();
    expect(objects.filter((o) => o.kind === 'HTTPRoute')).toHaveLength(1);
    const env = one(objects, 'Deployment').spec.template.spec.containers[0].env;
    expect(
      env.find((e: any) => e.name === 'KTHX_CONTROL_HOST'),
    ).toBeUndefined();
    expect(env.find((e: any) => e.name === 'KTHX_CONSOLE_URL')).toBeUndefined();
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

describe('ingress isolation and offline JWKS', () => {
  test('never renders a Tailscale Ingress or admits the tailscale namespace', async () => {
    const objects = await render();
    expect(objects.some((o) => o.kind === 'Ingress')).toBe(false);

    const env: { name: string }[] = one(objects, 'Deployment').spec.template
      .spec.containers[0].env;
    const names = env.map((entry) => entry.name);
    expect(names).not.toContain('KTHX_IDENTITY_HOST');
    expect(names).not.toContain('KTHX_TAILNET_PROXIES');

    const from = one(objects, 'NetworkPolicy').spec.ingress[0].from;
    expect(from).toHaveLength(5);
    expect(
      from.some(
        (entry: any) =>
          entry.namespaceSelector?.matchLabels[
            'kubernetes.io/metadata.name'
          ] === 'kthx-sites' &&
          entry.podSelector?.matchLabels['app.kubernetes.io/name'] ===
            'kthx-sites',
      ),
    ).toBe(true);
    expect(
      from.some(
        (entry: any) =>
          entry.namespaceSelector?.matchLabels[
            'kubernetes.io/metadata.name'
          ] === 'kthx-engine' &&
          entry.podSelector?.matchLabels['app.kubernetes.io/name'] ===
            'kthx-engine' &&
          entry.podSelector?.matchLabels['app.kubernetes.io/component'] ===
            'web',
      ),
    ).toBe(true);
    expect(
      from.some(
        (entry: any) =>
          entry.namespaceSelector?.matchLabels[
            'kubernetes.io/metadata.name'
          ] === 'mate' &&
          entry.podSelector?.matchLabels['app.kubernetes.io/name'] === 'mate',
      ),
    ).toBe(true);
    expect(
      from.some(
        (entry: any) =>
          entry.namespaceSelector?.matchLabels[
            'kubernetes.io/metadata.name'
          ] === 'crew' &&
          entry.podSelector?.matchLabels['app.kubernetes.io/name'] === 'crew',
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
    expect(
      from.some(
        (entry: any) =>
          entry.podSelector?.matchLabels?.['app.kubernetes.io/name'] ===
          'kthx-proxy',
      ),
    ).toBe(false);
  });

  test('admits gateway ingress entity via CiliumNetworkPolicy', async () => {
    const objects = await render();
    const policy = one(objects, 'CiliumNetworkPolicy');
    expect(policy.spec.ingress[0].fromEntities).toContain('ingress');
  });
});

describe('the engine surface', () => {
  const ENGINE = {
    issuer: 'https://oidc.example.test/offsite',
    audience: 'kthx',
    subject: 'system:serviceaccount:spindrift:spindrift',
  };
  const CONTROL = { host: 'kthx.lab.test' };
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

  test('mounts the offline JWKS ConfigMap and sets KTHX_ENGINE_JWKS_FILE', async () => {
    const objects = await render({
      ...VALUES,
      control: CONTROL,
      engine: { ...ENGINE, jwksConfigMap: 'kthx-oidc-jwks' },
    });
    const pod = one(objects, 'Deployment').spec.template.spec;
    expect(pod.containers[0].env).toContainEqual({
      name: 'KTHX_ENGINE_JWKS_FILE',
      value: '/var/run/secrets/engine-jwks/jwks.json',
    });
    expect(pod.containers[0].volumeMounts).toContainEqual({
      name: 'engine-jwks',
      mountPath: '/var/run/secrets/engine-jwks',
      readOnly: true,
    });
    expect(pod.volumes).toContainEqual({
      name: 'engine-jwks',
      configMap: {
        name: 'kthx-oidc-jwks',
        items: [{ key: 'jwks.json', path: 'jwks.json' }],
      },
    });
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
