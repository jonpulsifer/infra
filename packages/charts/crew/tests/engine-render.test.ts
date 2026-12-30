import { describe, expect, test } from 'bun:test';
import { one, type RenderedObject, render } from './render.ts';

function renderEngine(
  overrides: Record<string, unknown> = {},
): Promise<RenderedObject[]> {
  const { fullnameOverride, namespaceOverride, ...engineOverrides } = overrides;
  const values: Record<string, unknown> = {
    ...(fullnameOverride !== undefined ? { fullnameOverride } : {}),
    ...(namespaceOverride !== undefined ? { namespaceOverride } : {}),
    engine: {
      enabled: true,
      image: 'registry.example.test/spindrift@sha256:feed',
      ...engineOverrides,
    },
  };
  return render(values, 'spindrift', 'spindrift');
}

describe('process topology', () => {
  test('renders the reconciler as an opt-in second process from the same image', async () => {
    const defaultDeployments = (await renderEngine())
      .filter((object) => object.kind === 'Deployment')
      .map((object) => object.metadata.name);
    expect(defaultDeployments).toEqual(['spindrift-web']);

    const objects = await renderEngine({ reconciler: { enabled: true } });
    const web = one(objects, 'Deployment', 'spindrift-web').spec.template.spec
      .containers[0];
    const reconciler = one(objects, 'Deployment', 'spindrift-reconciler').spec
      .template.spec.containers[0];

    expect(reconciler.image).toBe(web.image);
    expect(web.command).toEqual(['bun', 'run', 'src/web/server.ts']);
    expect(reconciler.command).toEqual([
      'bun',
      'run',
      'src/reconciler/main.ts',
    ]);
  });
});

describe('the database keep policy', () => {
  test('keeps the Cluster on uninstall by default, because the PVC dies with it', async () => {
    const objects = await renderEngine({ database: { enabled: true } });
    expect(
      one(objects, 'Cluster', 'spindrift-db').metadata.annotations?.[
        'helm.sh/resource-policy'
      ],
    ).toBe('keep');
  });

  test('lets a release opt into a real teardown', async () => {
    const objects = await renderEngine({
      database: { enabled: true, keepOnDelete: false },
    });
    expect(
      one(objects, 'Cluster', 'spindrift-db').metadata.annotations?.[
        'helm.sh/resource-policy'
      ],
    ).toBeUndefined();
  });
});

describe('declarative schema ordering', () => {
  test('renders the database, migration Job, and both gated healthy processes', async () => {
    const objects = await renderEngine({
      database: { enabled: true },
      reconciler: { enabled: true },
    });
    one(objects, 'Cluster', 'spindrift-db');
    const migration = one(objects, 'Job');
    expect(migration.metadata.labels?.['app.kubernetes.io/component']).toBe(
      'migration',
    );
    expect(migration.spec.backoffLimit).toBe(2147483647);
    expect(migration.spec.ttlSecondsAfterFinished).toBeUndefined();
    expect(migration.spec.template.spec.containers[0].command).toEqual([
      'bun',
      'run',
      'src/db/migrate.ts',
    ]);

    for (const name of ['spindrift-web', 'spindrift-reconciler']) {
      const deployment = one(objects, 'Deployment', name);
      expect(deployment.spec.template.spec.initContainers[0].command).toEqual([
        'bun',
        'run',
        'src/db/wait-for-schema.ts',
      ]);
      expect(
        deployment.spec.template.spec.initContainers[0].env,
      ).toContainEqual({
        name: 'DATABASE_URL',
        valueFrom: {
          secretKeyRef: { name: 'spindrift-db-app', key: 'uri' },
        },
      });
    }
    const web = one(objects, 'Deployment', 'spindrift-web');
    expect(
      web.spec.template.spec.containers[0].readinessProbe.httpGet.path,
    ).toBe('/readyz');
  });
});

describe('workload identity', () => {
  test('both processes receive the identities their adapter reads require', async () => {
    const objects = await renderEngine({
      reconciler: { enabled: true },
      serviceAccount: {
        token: {
          gcpAudience:
            '//iam.googleapis.com/projects/629296473058/locations/global/workloadIdentityPools/fml-pool/providers/offsite',
        },
      },
    });
    const account = one(objects, 'ServiceAccount', 'spindrift');
    expect(account.automountServiceAccountToken).toBe(false);

    const web = one(objects, 'Deployment', 'spindrift-web').spec.template.spec;
    const reconciler = one(objects, 'Deployment', 'spindrift-reconciler').spec
      .template.spec;

    expect(web.serviceAccountName).toBe('spindrift');
    expect(reconciler.serviceAccountName).toBe('spindrift');
    for (const process of [web, reconciler]) {
      expect(process.automountServiceAccountToken).toBe(false);
      expect(process.volumes).toContainEqual({
        name: 'federated-identity',
        projected: {
          sources: [
            {
              serviceAccountToken: {
                audience: 'api',
                expirationSeconds: 3600,
                path: 'token',
              },
            },
            {
              configMap: {
                name: 'kube-root-ca.crt',
                items: [{ key: 'ca.crt', path: 'ca.crt' }],
              },
            },
            {
              serviceAccountToken: {
                audience:
                  '//iam.googleapis.com/projects/629296473058/locations/global/workloadIdentityPools/fml-pool/providers/offsite',
                expirationSeconds: 3600,
                path: 'gcp-token',
              },
            },
            {
              configMap: {
                name: 'spindrift-federated-identity',
                items: [
                  {
                    key: 'gcp-credentials.json',
                    path: 'gcp-credentials.json',
                  },
                ],
              },
            },
          ],
        },
      });
      expect(process.containers[0].volumeMounts).toContainEqual({
        name: 'federated-identity',
        mountPath: '/var/run/secrets/spindrift',
        readOnly: true,
      });
      expect(process.containers[0].env).toContainEqual({
        name: 'GOOGLE_APPLICATION_CREDENTIALS',
        value: '/var/run/secrets/spindrift/gcp-credentials.json',
      });
      expect(process.containers[0].env).toContainEqual({
        name: 'NODE_EXTRA_CA_CERTS',
        value: '/var/run/secrets/spindrift/ca.crt',
      });
    }
  });
});

describe('Secret-backed authentication configuration', () => {
  test('rotating the enrolment token rolls every process reading the Secret', async () => {
    const deployments = (
      await renderEngine({ envFromSecret: 'spindrift-env' })
    ).filter((object) => object.kind === 'Deployment');
    expect(deployments).not.toHaveLength(0);
    for (const deployment of deployments) {
      expect(
        deployment.metadata.annotations?.[
          'secret.reloader.stakater.com/reload'
        ],
      ).toBe('spindrift-env');
    }
  });
});

describe('migration Job identity', () => {
  const database = { enabled: true, migration: { enabled: true } };

  test('is stable for the same execution inputs and excludes chart revision labels', async () => {
    const first = one(await renderEngine({ database }), 'Job');
    const second = one(await renderEngine({ database }), 'Job');

    expect(first.metadata.name).toBe(second.metadata.name);
    expect(first.metadata.name).toMatch(/^spindrift-migrate-[a-f0-9]{20}$/);
    expect(first.spec.template.metadata.labels).toEqual({
      'app.kubernetes.io/name': 'spindrift',
      'app.kubernetes.io/component': 'migration',
    });
  });

  test('changes when an immutable execution input changes', async () => {
    const first = one(await renderEngine({ database }), 'Job');
    const changed = one(
      await renderEngine({
        database,
        image: 'ghcr.io/jonpulsifer/kthx-engine:next',
      }),
      'Job',
    );

    expect(changed.metadata.name).not.toBe(first.metadata.name);
  });
});

describe('read-only installation ConfigMap', () => {
  test('omits the installation ConfigMap and mount when installation is empty', async () => {
    const objects = await renderEngine({
      reconciler: { enabled: true },
      envFromSecret: 'spindrift-env',
    });
    expect(
      objects.some(
        (object) => object.metadata.name === 'spindrift-installation',
      ),
    ).toBe(false);
    const web = one(objects, 'Deployment', 'spindrift-web');
    expect(
      web.spec.template.spec.containers[0].env.some(
        (item: { name: string }) =>
          item.name === 'KTHX_ENGINE_INSTALLATION_PATH',
      ),
    ).toBe(false);
  });

  test('mounts the installation ConfigMap read-only and configures reloader', async () => {
    const objects = await renderEngine({
      reconciler: { enabled: true },
      envFromSecret: 'spindrift-env',
      installation: {
        name: 'offsite',
        clusters: [{ name: 'offsite', controlPlane: true }],
        build: { routes: [{ name: 'hosted', adapter: 'github-actions' }] },
      },
    });
    const configMap = one(objects, 'ConfigMap', 'spindrift-installation');
    expect(configMap.data?.['installation.yaml']).toContain('name: offsite');

    const deployments = objects.filter(
      (object) => object.kind === 'Deployment',
    );
    expect(deployments).toHaveLength(2);
    for (const deployment of deployments) {
      expect(
        deployment.metadata.annotations?.[
          'configmap.reloader.stakater.com/reload'
        ],
      ).toContain('spindrift-installation');
      const pod = deployment.spec.template.spec;
      expect(pod.containers[0].env).toContainEqual({
        name: 'KTHX_ENGINE_INSTALLATION_PATH',
        value: '/etc/kthx/installation.yaml',
      });
      expect(pod.volumes).toContainEqual({
        name: 'installation',
        configMap: {
          name: 'spindrift-installation',
          items: [{ key: 'installation.yaml', path: 'installation.yaml' }],
        },
      });
      expect(pod.containers[0].volumeMounts).toContainEqual({
        name: 'installation',
        mountPath: '/etc/kthx',
        readOnly: true,
      });
    }
  });
});

describe('the credential is the only copy of the federation', () => {
  const audience =
    '//iam.example.test/projects/1/locations/global/workloadIdentityPools/example/providers/cluster';
  const impersonation =
    'https://iamcredentials.example.test/v1/projects/-/serviceAccounts/spindrift@example-home.example.test:generateAccessToken';

  test('renders a complete external_account document the process reads back', async () => {
    const objects = await renderEngine({
      serviceAccount: {
        token: { gcpAudience: audience, gcpImpersonationUrl: impersonation },
      },
    });
    const credential = one(
      objects,
      'ConfigMap',
      'spindrift-federated-identity',
    );
    expect(JSON.parse(credential.data?.['gcp-credentials.json'] ?? '')).toEqual(
      {
        type: 'external_account',
        audience,
        subject_token_type: 'urn:ietf:params:oauth:token-type:jwt',
        token_url: 'https://sts.googleapis.com/v1/token',
        service_account_impersonation_url: impersonation,
        credential_source: { file: '/var/run/secrets/spindrift/gcp-token' },
      },
    );

    const web = one(objects, 'Deployment', 'spindrift-web');
    expect(web.spec.template.spec.containers[0].env).toContainEqual({
      name: 'GOOGLE_APPLICATION_CREDENTIALS',
      value: '/var/run/secrets/spindrift/gcp-credentials.json',
    });
  });

  test('omits impersonation when the identity holds its own grants', async () => {
    const objects = await renderEngine({
      serviceAccount: { token: { gcpAudience: audience } },
    });
    const credential = JSON.parse(
      one(objects, 'ConfigMap', 'spindrift-federated-identity').data?.[
        'gcp-credentials.json'
      ] ?? '',
    );
    expect(credential).not.toHaveProperty('service_account_impersonation_url');
  });
});

const envOf = (objects: RenderedObject[], name: string) =>
  one(objects, 'Deployment', name).spec.template.spec.containers[0].env as {
    name: string;
    value?: string;
  }[];

describe('the relying party is the front door', () => {
  test('is the hostname this release serves, not a manifest key', async () => {
    const objects = await renderEngine({ hostname: 'spindrift.example.test' });
    expect(
      envOf(objects, 'spindrift-web').find(
        (item) => item.name === 'KTHX_ENGINE_HOSTNAME',
      )?.value,
    ).toBe('spindrift.example.test');
    expect(
      one(objects, 'HTTPRoute', 'spindrift-http-route').spec.hostnames,
    ).toEqual(['spindrift.example.test']);
  });

  test('is unset for a release that serves no origin', async () => {
    const objects = await renderEngine();
    expect(objects.some((object) => object.kind === 'HTTPRoute')).toBe(false);
    expect(
      envOf(objects, 'spindrift-web').some(
        (item) => item.name === 'KTHX_ENGINE_HOSTNAME',
      ),
    ).toBe(false);
  });
});

describe('the machine routes answer on the Service', () => {
  test('the web process is told the Service in front of it', async () => {
    const objects = await renderEngine({
      reconciler: { enabled: true },
      fullnameOverride: 'kthx',
      namespaceOverride: 'platform',
    });
    const service = one(objects, 'Service', 'kthx');
    const web = envOf(objects, 'kthx-web');
    expect(web).toContainEqual({
      name: 'KTHX_ENGINE_SERVICE_NAME',
      value: service.metadata.name,
    });
    expect(web).toContainEqual({
      name: 'KTHX_ENGINE_SERVICE_NAMESPACE',
      value: service.metadata.namespace,
    });
    expect(
      envOf(objects, 'kthx-reconciler').some((item) =>
        item.name.startsWith('KTHX_ENGINE_SERVICE_'),
      ),
    ).toBe(false);
  });
});

describe('the trust store', () => {
  const federated = (caConfigMap?: string) => ({
    reconciler: { enabled: true },
    serviceAccount: {
      token: {
        gcpAudience:
          '//iam.googleapis.com/projects/629296473058/locations/global/workloadIdentityPools/fml-pool/providers/offsite',
        ...(caConfigMap === undefined ? {} : { caConfigMap }),
      },
    },
  });

  const trustSource = (objects: RenderedObject[], name: string) =>
    objects
      .filter((object) => object.kind === 'Deployment')
      .find((object) => object.metadata.name === name)
      ?.spec.template.spec.volumes.find(
        (volume: { name: string }) => volume.name === 'federated-identity',
      ).projected.sources;

  test('the projected ca.crt follows the configured ConfigMap', async () => {
    const objects = await renderEngine(federated('spindrift-ca-bundle'));
    for (const name of ['spindrift-web', 'spindrift-reconciler']) {
      expect(trustSource(objects, name)).toContainEqual({
        configMap: {
          name: 'spindrift-ca-bundle',
          items: [{ key: 'ca.crt', path: 'ca.crt' }],
        },
      });
    }
  });

  const projectedBundle = (objects: RenderedObject[], name: string) =>
    trustSource(objects, name)?.find(
      (source: { configMap?: { items?: { path: string }[] } }) =>
        source.configMap?.items?.some((item) => item.path === 'ca.crt'),
    )?.configMap.name;

  const reloadsFor = (objects: RenderedObject[], name: string) =>
    objects
      .filter((object) => object.kind === 'Deployment')
      .find((object) => object.metadata.name === name)?.metadata.annotations?.[
      'configmap.reloader.stakater.com/reload'
    ];

  test('both processes roll when the bundle they project changes', async () => {
    for (const values of [federated(), federated('spindrift-ca-bundle')]) {
      const objects = await renderEngine(values);
      for (const name of ['spindrift-web', 'spindrift-reconciler']) {
        expect(projectedBundle(objects, name)).toBeString();
        expect(reloadsFor(objects, name)).toBe(projectedBundle(objects, name));
      }
    }
  });

  test('it defaults to the cluster’s own published root', async () => {
    expect(
      trustSource(await renderEngine(federated()), 'spindrift-web'),
    ).toContainEqual({
      configMap: {
        name: 'kube-root-ca.crt',
        items: [{ key: 'ca.crt', path: 'ca.crt' }],
      },
    });
  });
});

describe('the kthx credential', () => {
  const tokenSources = (objects: RenderedObject[], name: string) =>
    (
      one(objects, 'Deployment', name).spec.template.spec.volumes.find(
        (volume: { name: string }) => volume.name === 'federated-identity',
      ).projected.sources as { serviceAccountToken?: unknown }[]
    ).flatMap((source) =>
      source.serviceAccountToken ? [source.serviceAccountToken] : [],
    );

  test('both processes get a third token, for kthx alone, and its path', async () => {
    const objects = await renderEngine({
      reconciler: { enabled: true },
      serviceAccount: {
        token: {
          gcpAudience: '//iam.example.test/providers/cluster',
          kthxAudience: 'kthx',
        },
      },
    });
    for (const name of ['spindrift-web', 'spindrift-reconciler']) {
      expect(tokenSources(objects, name)).toEqual([
        { audience: 'api', expirationSeconds: 3600, path: 'token' },
        {
          audience: '//iam.example.test/providers/cluster',
          expirationSeconds: 3600,
          path: 'gcp-token',
        },
        { audience: 'kthx', expirationSeconds: 3600, path: 'kthx-token' },
      ]);
      expect(envOf(objects, name)).toContainEqual({
        name: 'KTHX_ENGINE_KTHX_TOKEN_PATH',
        value: '/var/run/secrets/spindrift/kthx-token',
      });
    }
  });

  test('renders neither the token nor its path when the audience is unset', async () => {
    const objects = await renderEngine({ reconciler: { enabled: true } });
    for (const name of ['spindrift-web', 'spindrift-reconciler']) {
      expect(tokenSources(objects, name)).toEqual([
        { audience: 'api', expirationSeconds: 3600, path: 'token' },
      ]);
      expect(
        envOf(objects, name).some(
          (item) => item.name === 'KTHX_ENGINE_KTHX_TOKEN_PATH',
        ),
      ).toBe(false);
    }
  });
});

describe('engine variables carry the kthx-engine names', () => {
  const engineVariables = (env: { name: string; value?: string }[]) =>
    env.filter(
      (item) =>
        item.name.startsWith('KTHX_ENGINE_') ||
        item.name.startsWith('SPINDRIFT_'),
    );

  test('every variable the chart sets is a KTHX_ENGINE_* name, and none is mirrored', async () => {
    const renders = [
      await renderEngine(),
      await renderEngine({
        reconciler: { enabled: true },
        hostname: 'kthx.example.test',
        installation: {
          name: 'test',
          clusters: [{ name: 'test', controlPlane: true }],
          build: { routes: [{ name: 'hosted', adapter: 'github-actions' }] },
        },
        serviceAccount: { token: { kthxAudience: 'kthx' } },
        env: [
          { name: 'KTHX_ENGINE_KTHX_ZONE', value: 'kthx.test' },
          { name: 'OTEL_SERVICE_NAME', value: 'engine' },
        ],
      }),
    ];
    for (const objects of renders) {
      for (const deployment of objects.filter(
        (object) => object.kind === 'Deployment',
      )) {
        const env = engineVariables(envOf(objects, deployment.metadata.name));
        expect(env.length).toBeGreaterThan(0);
        expect(env.every((item) => item.name.startsWith('KTHX_ENGINE_'))).toBe(
          true,
        );
      }
    }

    const web = envOf(renders[1] ?? [], 'spindrift-web');
    for (const name of [
      'KTHX_ENGINE_SERVICE_NAME',
      'KTHX_ENGINE_SERVICE_NAMESPACE',
      'KTHX_ENGINE_VERSION',
      'KTHX_ENGINE_IDENTITY_TOKEN_PATH',
      'KTHX_ENGINE_KTHX_TOKEN_PATH',
      'KTHX_ENGINE_HOSTNAME',
      'KTHX_ENGINE_INSTALLATION_PATH',
    ]) {
      expect(web.some((item) => item.name === name)).toBe(true);
    }
    expect(web).toContainEqual({
      name: 'KTHX_ENGINE_KTHX_ZONE',
      value: 'kthx.test',
    });
    expect(web).toContainEqual({ name: 'OTEL_SERVICE_NAME', value: 'engine' });
    expect(
      web.some((item) => item.name === 'SPINDRIFT_OTEL_SERVICE_NAME'),
    ).toBe(false);
  });
});

describe('unified crew console wiring', () => {
  test('projects mateAudience token and offline jwksConfigMap when configured', async () => {
    const objects = await renderEngine({
      serviceAccount: {
        token: {
          mateAudience: 'mate',
          jwksConfigMap: 'kthx-engine-oidc-jwks',
        },
      },
    });
    const pod = one(objects, 'Deployment', 'spindrift-web').spec.template.spec;
    const sources = pod.volumes.find(
      (v: { name: string }) => v.name === 'federated-identity',
    ).projected.sources;
    expect(sources).toContainEqual({
      serviceAccountToken: {
        audience: 'mate',
        expirationSeconds: 3600,
        path: 'mate-token',
      },
    });
    expect(sources).toContainEqual({
      configMap: {
        name: 'kthx-engine-oidc-jwks',
        items: [{ key: 'jwks.json', path: 'jwks.json' }],
      },
    });
    expect(envOf(objects, 'spindrift-web')).toContainEqual({
      name: 'KTHX_ENGINE_MATE_TOKEN_PATH',
      value: '/var/run/secrets/spindrift/mate-token',
    });
    expect(envOf(objects, 'spindrift-web')).toContainEqual({
      name: 'KTHX_ENGINE_PROXY_JWKS_FILE',
      value: '/var/run/secrets/spindrift/jwks.json',
    });
  });

  test('binds HTTPRoute to external gatewayRef with dnsControllerHoldout without creating a Gateway', async () => {
    const objects = await renderEngine({
      hostname: 'crew.example.test',
      ingress: {
        enabled: true,
        gatewayRef: {
          name: 'kthx-apps',
          namespace: 'kthx-apps',
          sectionName: 'kthx-apps-tls-kthx-dev',
        },
        dnsControllerHoldout: 'none',
      },
    });
    expect(objects.some((object) => object.kind === 'Gateway')).toBe(false);
    const route = one(objects, 'HTTPRoute', 'spindrift-http-route');
    expect(route.spec.hostnames).toEqual(['crew.example.test']);
    expect(route.spec.parentRefs).toEqual([
      {
        name: 'kthx-apps',
        namespace: 'kthx-apps',
        sectionName: 'kthx-apps-tls-kthx-dev',
      },
    ]);
    expect(
      route.metadata.annotations?.[
        'external-dns.alpha.kubernetes.io/controller'
      ],
    ).toBe('none');
    expect(
      route.metadata.annotations?.['external-dns.kubernetes.io/controller'],
    ).toBe('none');
  });
});
