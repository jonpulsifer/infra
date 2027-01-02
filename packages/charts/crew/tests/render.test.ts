import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { one, render } from './render.ts';

const REPO_ROOT = join(import.meta.dir, '../../../..');

describe('crew chart modes', () => {
  test('renders nothing when both engine and assistant are disabled', async () => {
    const objects = await render();
    expect(objects).toHaveLength(0);
  });

  test('renders engine-only mode with reconciler, database, installation ConfigMap, and external gateway', async () => {
    const objects = await render({
      engine: {
        enabled: true,
        image: 'ghcr.io/jonpulsifer/kthx-engine@sha256:feed',
        hostname: 'crew.example.test',
        envFromSecret: 'crew-env',
        reconciler: { enabled: true },
        database: { enabled: true },
        installation: {
          name: 'offsite',
          clusters: [{ name: 'offsite', controlPlane: true }],
        },
        serviceAccount: {
          token: {
            gcpAudience: '//iam.example.test/providers/offsite',
            kthxAudience: 'kthx',
            mateAudience: 'mate',
            jwksConfigMap: 'oidc-jwks',
          },
        },
        ingress: {
          enabled: true,
          gatewayRef: {
            name: 'kthx-apps',
            namespace: 'kthx-apps',
            sectionName: 'kthx-apps-tls-kthx-dev',
          },
          dnsControllerHoldout: 'lolwtf.ca/kthx-dnsendpoint',
        },
      },
    });

    one(objects, 'ServiceAccount', 'crew');
    one(objects, 'Service', 'crew');
    one(objects, 'Cluster', 'crew-db');
    one(objects, 'Job');
    one(objects, 'ConfigMap', 'crew-installation');
    one(objects, 'ConfigMap', 'crew-federated-identity');
    one(objects, 'HTTPRoute', 'crew-http-route');
    expect(objects.some((o) => o.kind === 'Gateway')).toBe(false);

    const web = one(objects, 'Deployment', 'crew-web');
    const reconciler = one(objects, 'Deployment', 'crew-reconciler');
    for (const dep of [web, reconciler]) {
      expect(
        dep.metadata.annotations?.['configmap.reloader.stakater.com/reload'],
      ).toContain('crew-installation');
      expect(
        dep.metadata.annotations?.['secret.reloader.stakater.com/reload'],
      ).toBe('crew-env');
      const env = dep.spec.template.spec.containers[0].env;
      expect(env).toContainEqual({
        name: 'KTHX_ENGINE_INSTALLATION_PATH',
        value: '/etc/kthx/installation.yaml',
      });
      expect(env).toContainEqual({
        name: 'KTHX_ENGINE_MATE_TOKEN_PATH',
        value: '/var/run/secrets/spindrift/mate-token',
      });
      expect(env).toContainEqual({
        name: 'KTHX_ENGINE_PROXY_JWKS_FILE',
        value: '/var/run/secrets/spindrift/jwks.json',
      });
    }
  });

  test('renders unified mode without duplicate kind/name objects', async () => {
    const objects = await render({
      engine: {
        enabled: true,
        image: 'ghcr.io/jonpulsifer/kthx-engine@sha256:feed',
        reconciler: { enabled: true },
        database: { enabled: true },
      },
      assistant: {
        enabled: true,
        image: 'ghcr.io/jonpulsifer/mate@sha256:beef',
        sandboxImage: 'ghcr.io/jonpulsifer/mate-sandbox@sha256:cafe',
        voice: {
          enabled: true,
          image: 'ghcr.io/jonpulsifer/mate-voice@sha256:deed',
        },
      },
    });

    const keys = objects.map((o) => `${o.kind}/${o.metadata.name}`);
    expect(new Set(keys).size).toBe(keys.length);
    one(objects, 'ServiceAccount', 'crew');
    one(objects, 'Service', 'crew');
    one(objects, 'Service', 'crew-assistant');
    one(objects, 'Deployment', 'crew-web');
    one(objects, 'Deployment', 'crew-reconciler');
    one(objects, 'Deployment', 'crew');
    one(objects, 'Deployment', 'crew-voice');
    one(objects, 'ConfigMap', 'crew-sandbox-image');
    one(objects, 'CiliumNetworkPolicy', 'crew');
    one(objects, 'CiliumNetworkPolicy', 'crew-voice');

    const crewAssistant = one(objects, 'Deployment', 'crew');
    expect(crewAssistant.spec.selector.matchLabels).toEqual({
      'app.kubernetes.io/name': 'crew',
      'app.kubernetes.io/component': 'assistant',
    });
    const assistantSvc = one(objects, 'Service', 'crew-assistant');
    expect(assistantSvc.spec.selector).toEqual({
      'app.kubernetes.io/name': 'crew',
      'app.kubernetes.io/component': 'assistant',
    });
    const assistantNetpol = one(objects, 'CiliumNetworkPolicy', 'crew');
    expect(assistantNetpol.spec.endpointSelector.matchLabels).toEqual({
      'app.kubernetes.io/name': 'crew',
      'app.kubernetes.io/component': 'assistant',
    });
    const web = one(objects, 'Deployment', 'crew-web');
    expect(web.spec.template.spec.enableServiceLinks).toBe(false);
    expect(web.spec.selector.matchLabels).toEqual({
      'app.kubernetes.io/name': 'crew',
      'app.kubernetes.io/component': 'web',
    });
  });

  test('renders live unified offsite crew HelmRelease values with isolated selectors and policies', async () => {
    const releaseFile = join(
      REPO_ROOT,
      'clusters/offsite/apps/crew/helm-release.yaml',
    );
    const release = Bun.YAML.parse(await Bun.file(releaseFile).text()) as {
      spec: { values: Record<string, unknown> };
    };
    const objects = await render(release.spec.values, 'crew', 'crew');

    expect(
      objects.some(
        (o) => o.kind === 'ExternalSecret' && o.metadata.name === 'garage-cnpg',
      ),
    ).toBe(false);

    one(objects, 'ServiceAccount', 'crew');
    one(objects, 'Service', 'crew');
    one(objects, 'Service', 'crew-assistant');
    const db = one(objects, 'Cluster', 'crew-db');
    expect(db.spec.imageName).toBe(
      'ghcr.io/cloudnative-pg/postgresql:18.7-system-trixie',
    );
    one(objects, 'ObjectStore', 'garage');
    expect(
      objects.some(
        (o) => o.kind === 'ObjectStore' && o.metadata.name === 'garage-origin',
      ),
    ).toBe(false);
    one(objects, 'ScheduledBackup', 'crew-db');
    one(objects, 'ConfigMap', 'crew-installation');
    one(objects, 'ConfigMap', 'crew-federated-identity');
    one(objects, 'ConfigMap', 'crew-sandbox-image');
    one(objects, 'HTTPRoute', 'crew-http-route');
    const migration = one(objects, 'Job');
    expect(migration.metadata.name).toMatch(/^crew-migrate-[a-f0-9]{20}$/);

    const web = one(objects, 'Deployment', 'crew-web');
    expect(web.spec.template.spec.enableServiceLinks).toBe(false);
    expect(web.spec.selector.matchLabels).toEqual({
      'app.kubernetes.io/name': 'crew',
      'app.kubernetes.io/component': 'web',
    });
    const reconciler = one(objects, 'Deployment', 'crew-reconciler');
    expect(reconciler.spec.selector.matchLabels).toEqual({
      'app.kubernetes.io/name': 'crew',
      'app.kubernetes.io/component': 'reconciler',
    });
    const assistant = one(objects, 'Deployment', 'crew');
    expect(assistant.spec.template.spec.enableServiceLinks).toBe(false);
    expect(assistant.spec.strategy.type).toBe('Recreate');
    expect(assistant.spec.selector.matchLabels).toEqual({
      'app.kubernetes.io/name': 'crew',
      'app.kubernetes.io/component': 'assistant',
    });
    expect(assistant.spec.template.spec.securityContext).toEqual({
      runAsNonRoot: true,
      runAsUser: 65532,
      runAsGroup: 65532,
      seccompProfile: { type: 'RuntimeDefault' },
    });
    expect(
      assistant.spec.template.spec.containers[0].readinessProbe.httpGet.path,
    ).toBe('/healthz');
    expect(
      assistant.spec.template.spec.containers[0].securityContext
        .readOnlyRootFilesystem,
    ).toBe(true);
    expect(
      assistant.spec.template.spec.containers[0].securityContext
        .allowPrivilegeEscalation,
    ).toBe(false);

    const voice = one(objects, 'Deployment', 'crew-voice');
    expect(voice.spec.template.spec.enableServiceLinks).toBe(false);
    expect(voice.spec.strategy.type).toBe('Recreate');
    expect(voice.spec.selector.matchLabels).toEqual({
      'app.kubernetes.io/name': 'crew-voice',
    });
    expect(voice.spec.template.spec.automountServiceAccountToken).toBe(false);
    expect(
      voice.spec.template.spec.containers[0].readinessProbe.httpGet.path,
    ).toBe('/healthz');

    const engineService = one(objects, 'Service', 'crew');
    expect(engineService.spec.selector).toEqual({
      'app.kubernetes.io/name': 'crew',
      'app.kubernetes.io/component': 'web',
    });
    const assistantService = one(objects, 'Service', 'crew-assistant');
    expect(assistantService.spec.selector).toEqual({
      'app.kubernetes.io/name': 'crew',
      'app.kubernetes.io/component': 'assistant',
    });
    expect(assistantService.spec.ports).toHaveLength(2);

    const sandbox = one(objects, 'ConfigMap', 'crew-sandbox-image');
    expect(sandbox.data?.image).toStartWith(
      'ghcr.io/jonpulsifer/mate-sandbox:latest@sha256:',
    );

    const netpol = one(objects, 'CiliumNetworkPolicy', 'crew');
    expect(netpol.spec.endpointSelector.matchLabels).toEqual({
      'app.kubernetes.io/name': 'crew',
      'app.kubernetes.io/component': 'assistant',
    });
    expect(netpol.spec.ingress).toHaveLength(5);
    expect(netpol.spec.egress).toHaveLength(16);

    const voiceNetpol = one(objects, 'CiliumNetworkPolicy', 'crew-voice');
    expect(voiceNetpol.spec.ingress).toHaveLength(1);
    expect(voiceNetpol.spec.egress).toHaveLength(5);
  });
});
