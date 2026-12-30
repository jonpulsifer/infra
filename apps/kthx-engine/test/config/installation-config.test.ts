import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { GcpDiscovery } from '../../src/adapters/cloud-discovery.ts';
import { listCloudflareAccounts } from '../../src/adapters/cloudflare.ts';
import { KubernetesDeployAdapter } from '../../src/adapters/deploy/kubernetes/index.ts';
import {
  buildPolicyFromConfig,
  compileInstallationConfig,
  inferProjectFromFederation,
  parseInstallationConfig,
} from '../../src/config/manifest.ts';

describe('installation ConfigMap schema and compilation', () => {
  test('parses a minimal ConfigMap YAML with sensible defaults and preserves bosun', () => {
    const config = parseInstallationConfig(
      `
name: homelab
clusters:
  - name: offsite
    controlPlane: true
    tunnelHostname: tunnel.cfargotunnel.com
    externalAuth:
      name: oauth2-proxy-authz
      namespace: oauth2-proxy
      port: 4181
  - name: folly
    apiServer: https://folly.lolwtf.ca:6443
gcp:
  region: northamerica-northeast1
  artifactsProject: trusted-builds
cloudflare: true
vercel: true
github:
  appSlug: kthx-bot
  buildWorkflow: jonpulsifer/infra/.github/workflows/kthx-engine-build.yml@main
build:
  routes:
    - name: hosted
      adapter: github-actions
    - name: managed
      adapter: cloud-build
      project: trusted-builds
      region: northamerica-northeast1
      image: moby/buildkit:v0.32.2
    - name: pool
      adapter: bosun
      class: skiff-build-xl
      provenanceBuilderId: https://bosun.lolwtf.ca/skiff
    - name: offsite
      adapter: in-cluster
      image: docker.io/moby/buildkit:v0.34.0-rootless
policy:
  targetOrder:
    - offsite/kubernetes
    - folly/kubernetes
    - bluenose/cloudrun
    - bluenose/static
`,
      'installation.yaml',
    );

    const federation = {
      audience:
        '//iam.googleapis.com/projects/1/locations/global/workloadIdentityPools/p/providers/c',
      tokenUrl: 'https://sts.googleapis.com/v1/token',
      tokenPath: '/tmp/token',
      impersonationUrl:
        'https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/kthx-engine-controller@bluenose.iam.gserviceaccount.com:generateAccessToken',
    };

    expect(inferProjectFromFederation(federation)).toBe('bluenose');

    const manifest = compileInstallationConfig(config, {
      env: { KTHX_HOOKS_HOSTNAME: 'hooks.kthx.dev' },
      federation,
    });

    expect(manifest.installation).toEqual({
      name: 'homelab',
      controlPlaneVessel: 'offsite',
      homeVessel: 'bluenose',
    });
    expect(manifest.github.webBaseUrl).toBe('https://github.com');
    expect(manifest.github.apiBaseUrl).toBe('https://api.github.com');
    expect(manifest.github.webhookUrl).toBe('https://hooks.kthx.dev/github');
    expect(manifest.secretStore.adapter).toBe('gcp-secret-manager');
    expect(manifest.build.routes.map((r) => r.adapter)).toEqual([
      'github-actions',
      'cloud-build',
      'bosun',
      'in-cluster',
    ]);
    expect(
      manifest.targets.map((t) => `${t.vessel}/${t.adapter}`).slice(0, 4),
    ).toEqual([
      'offsite/kubernetes',
      'folly/kubernetes',
      'bluenose/cloudrun',
      'bluenose/static',
    ]);

    const policy = buildPolicyFromConfig(config, federation);
    expect(policy.cloudflareEnabled).toBe(true);
    expect(policy.vercelEnabled).toBe(true);
    expect(policy.gcpSourceBucketExplicit).toBe(false);
    expect(policy.gcpSignerExplicit).toBe(false);
  });

  test('fails loudly on invalid YAML', () => {
    expect(() =>
      parseInstallationConfig('name: [unclosed', 'installation.yaml'),
    ).toThrow(/not valid YAML/);
  });

  test('rejects unknown top-level keys', () => {
    expect(() =>
      parseInstallationConfig(
        'name: x\nclusters: [{name: a}]\nbuild: {routes: []}\nauth: {gateway: null}\n',
        'installation.yaml',
      ),
    ).toThrow(/invalid installation configuration/);
  });

  test('parses and compiles the live offsite HelmRelease installation ConfigMap', async () => {
    const releasePath = join(
      import.meta.dir,
      '../../../../clusters/offsite/apps/kthx-engine/helm-release.yaml',
    );
    const release = Bun.YAML.parse(await Bun.file(releasePath).text()) as {
      spec: { values: { engine: { installation: Record<string, unknown> } } };
    };
    const config = parseInstallationConfig(
      Bun.YAML.stringify(release.spec.values.engine.installation),
      releasePath,
    );
    const federation = {
      audience:
        '//iam.googleapis.com/projects/629296473058/locations/global/workloadIdentityPools/fml-pool/providers/offsite',
      tokenUrl: 'https://sts.googleapis.com/v1/token',
      tokenPath: '/var/run/secrets/gcp/token',
      impersonationUrl:
        'https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/kthx-engine-controller@bluenose.iam.gserviceaccount.com:generateAccessToken',
    };
    const policy = buildPolicyFromConfig(config, federation);
    const manifest = compileInstallationConfig(config, {
      env: { KTHX_HOOKS_HOSTNAME: 'hooks.kthx.dev' },
      federation,
    });

    expect(manifest.installation).toEqual({
      name: 'offsite',
      controlPlaneVessel: 'offsite',
      homeVessel: 'bluenose',
    });
    expect(manifest.supplyChain.signer).toContain('trusted-builds');
    expect(manifest.supplyChain.attestor).toContain('trusted-builds');
    expect(manifest.targets.map((t) => `${t.vessel}/${t.adapter}`)).toEqual([
      ...policy.targetOrder,
    ]);
    expect(manifest.targets).toHaveLength(6);
  });
});

describe('rich remote connector discovery', () => {
  test('Kubernetes discoverConnection synthesizes Flux sourceRef, Gateway, SecretStores, and reaches', async () => {
    const adapter = new KubernetesDeployAdapter({
      chart: 'oci://ghcr.io/jonpulsifer/charts/kthx-app',
      token: async () => 'tok',
      fetch: async (input) => {
        const url = new URL(
          input instanceof Request ? input.url : String(input),
        );
        const body = (data: unknown) =>
          new Response(JSON.stringify(data), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        if (url.pathname === '/apis/helm.toolkit.fluxcd.io/v2') {
          return body({
            resources: [{ kind: 'HelmRelease', name: 'helmreleases' }],
          });
        }
        if (url.pathname === '/api/v1/namespaces') {
          return body({ items: [{ metadata: { name: 'kthx-apps' } }] });
        }
        if (
          url.pathname === '/apis/source.toolkit.fluxcd.io/v1/ocirepositories'
        ) {
          return body({
            items: [{ metadata: { name: 'kthx-app', namespace: 'kthx-apps' } }],
          });
        }
        if (
          url.pathname === '/apis/external-secrets.io/v1/clustersecretstores'
        ) {
          return body({
            items: [
              { metadata: { name: 'onepassword-connect' } },
              { metadata: { name: 'gcp-secret-manager' } },
              { metadata: { name: 'kthx-datastores' } },
            ],
          });
        }
        if (url.pathname === '/apis/gateway.networking.k8s.io/v1/gateways') {
          return body({
            items: [
              {
                metadata: { name: 'kthx-apps', namespace: 'kthx-apps' },
                status: { addresses: [{ value: '10.89.0.69' }] },
              },
            ],
          });
        }
        return new Response('not found', { status: 404 });
      },
    });

    const result = await adapter.discoverConnection({
      apiServer: 'https://kubernetes.default.svc',
      namespace: 'kthx-apps',
      appNamespace: 'app-{app}',
      datastoreNamespace: 'kthx-datastores',
      tunnelHostname: 'abc.cfargotunnel.com',
      externalAuth: {
        name: 'oauth2-proxy-authz',
        namespace: 'oauth2-proxy',
        port: 4181,
      },
    });

    expect(result).not.toBeNull();
    expect(result?.reaches).toEqual(['none', 'private', 'public']);
    expect(result?.authReaches).toEqual(['private']);
    expect(result?.connection.delivery).toEqual({
      flavour: 'flux-helmrelease',
      namespace: 'kthx-apps',
      sourceRef: { name: 'kthx-app', namespace: 'kthx-apps' },
    });
    expect(result?.connection.chartValues).toEqual({
      platform: {
        gateway: { name: 'kthx-apps', namespace: 'kthx-apps' },
        externalAuth: {
          name: 'oauth2-proxy-authz',
          namespace: 'oauth2-proxy',
          port: 4181,
        },
        secretStore: {
          kind: 'ClusterSecretStore',
          name: 'gcp-secret-manager',
        },
        datastoreSecretStore: {
          kind: 'ClusterSecretStore',
          name: 'kthx-datastores',
        },
        dns: {
          privateAddress: '10.89.0.69',
          tunnelHostname: 'abc.cfargotunnel.com',
        },
        networkPolicy: { allowedNamespaces: ['oauth2-proxy'] },
      },
    });
  });

  test('GcpDiscovery.artifactRegistries lists DOCKER repositories', async () => {
    const discovery = new GcpDiscovery({
      token: async () => 'tok',
      fetch: async () =>
        new Response(
          JSON.stringify({
            repositories: [
              {
                name: 'projects/trusted-builds/locations/northamerica-northeast1/repositories/i',
                format: 'DOCKER',
              },
              {
                name: 'projects/trusted-builds/locations/northamerica-northeast1/repositories/py',
                format: 'PYTHON',
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
    });

    const repos = await discovery.artifactRegistries(
      'trusted-builds',
      'northamerica-northeast1',
    );
    expect(repos).toEqual({
      kind: 'found',
      candidates: ['northamerica-northeast1-docker.pkg.dev/trusted-builds/i'],
      suggested: 'northamerica-northeast1-docker.pkg.dev/trusted-builds/i',
    });
  });

  test('listCloudflareAccounts returns account summaries', async () => {
    const accounts = await listCloudflareAccounts({
      token: async () => 'tok',
      fetch: async () =>
        new Response(
          JSON.stringify({
            success: true,
            result: [{ id: 'acct-1', name: 'FML' }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
    });
    expect(accounts).toEqual([{ id: 'acct-1', name: 'FML' }]);
  });
});
