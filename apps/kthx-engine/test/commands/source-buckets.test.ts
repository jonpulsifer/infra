import { describe, expect, test } from 'bun:test';
import { listSourceBuckets } from '../../src/commands/storage/list-buckets.ts';
import type {
  AdapterRegistry,
  CommandContext,
} from '../../src/commands/types.ts';
import { withIsolatedDatabase } from '../harness/db.ts';
import { fixtureManifest } from '../harness/installation.ts';

const database = withIsolatedDatabase();

const NOW = new Date('2026-08-02T12:00:00.000Z');

function cloud(bucketStatus: number): typeof fetch {
  return (async (input: Request | string) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.includes('generateAccessToken')) {
      return Response.json({
        accessToken: 'impersonated',
        expireTime: '2099-01-01T00:00:00Z',
      });
    }
    if (url.includes('sts.')) {
      return Response.json({ access_token: 'federated', expires_in: 3600 });
    }
    if (url.includes('storage.googleapis.com')) {
      return bucketStatus === 200
        ? Response.json({ name: 'a bucket' })
        : new Response('no', { status: bucketStatus });
    }
    throw new Error(`the test far side was asked for ${url}`);
  }) as unknown as typeof fetch;
}

const adapters: AdapterRegistry = {
  deploy: () => null,
  build: () => null,
  store: () => null,
  repository: () => null,
  supplyChain: () => {
    throw new Error('listing buckets reached the supply chain');
  },
};

async function context(bucketStatus = 200): Promise<CommandContext> {
  const base = await fixtureManifest();
  const manifest = {
    ...base,
    cloud: {
      ...base.cloud,
      federation: {
        audience: '//iam.example/pool',
        tokenUrl: 'https://sts.example/v1/token',
        tokenPath: '/var/run/secrets/token',
        impersonationUrl:
          'https://iamcredentials.example/v1/projects/-/serviceAccounts/c@p.iam.gserviceaccount.com:generateAccessToken',
        fetch: cloud(bucketStatus),
        readToken: async () => 'a-projected-token',
      },
    },
  } as CommandContext['manifest'];

  return {
    principal: { id: 'user-1', displayName: 'Operator' },
    clock: { now: () => NOW },
    db: database().db,
    adapters,
    manifest,
  };
}

describe('listing source buckets', () => {
  test('the list says whether anything here can be checked at all', async () => {
    const base = await context();

    const withFederation = await listSourceBuckets({}, base);
    expect(withFederation.ok && withFederation.value.canVerify).toBe(true);

    const without = await listSourceBuckets(
      {},
      {
        ...base,
        manifest: {
          ...base.manifest,
          cloud: { ...base.manifest.cloud, federation: null },
        } as CommandContext['manifest'],
      },
    );
    expect(without.ok && without.value.canVerify).toBe(false);
  });
});
