import { describe, expect, test } from 'bun:test';
import { listArtifactRegistries } from '../../src/commands/storage/list-registries.ts';
import { testRegistryReachability } from '../../src/commands/storage/test-registry.ts';
import type {
  AdapterRegistry,
  CommandContext,
} from '../../src/commands/types.ts';
import { withIsolatedDatabase } from '../harness/db.ts';
import { fixtureManifest } from '../harness/installation.ts';

const database = withIsolatedDatabase();

const NOW = new Date('2026-08-02T12:00:00.000Z');

const DECLARED = 'registry.example.test/artifacts';

function registryAnswering(status: number) {
  const asked: string[] = [];
  const send = async (request: Request): Promise<Response> => {
    asked.push(request.url);
    return status === 200
      ? Response.json({})
      : new Response('', {
          status,
          headers:
            status === 401 ? { 'www-authenticate': 'Bearer realm="x"' } : {},
        });
  };
  return { send, asked };
}

async function context(
  status = 200,
): Promise<{ ctx: CommandContext; asked: string[] }> {
  const manifest = await fixtureManifest();
  const registry = registryAnswering(status);
  const adapters: AdapterRegistry = {
    deploy: () => null,
    build: () => null,
    store: () => null,
    repository: () => null,
    registryTransport: () => registry.send,
    supplyChain: () => {
      throw new Error('listing registries reached the supply chain');
    },
  };

  return {
    asked: registry.asked,
    ctx: {
      principal: { id: 'user-1', displayName: 'Operator' },
      clock: { now: () => NOW },
      db: database().db,
      adapters,
      manifest,
    },
  };
}

describe('listing the registries', () => {
  test('says which one an unqualified Target pulls from', async () => {
    const { ctx } = await context();
    const result = await listArtifactRegistries({}, ctx);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.registries).toEqual([
      {
        namespace: DECLARED,
        host: 'registry.example.test',
        flavour: 'other',
        first: true,
      },
    ]);
  });
});

describe('probing a registry', () => {
  test('an anonymous answer is reachable', async () => {
    const { ctx } = await context(200);
    const result = await testRegistryReachability({ namespace: DECLARED }, ctx);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.answers).toBe(true);
    expect(result.value.requiresAuth).toBe(false);
  });

  test('a challenge is reachable and closed, not unreachable', async () => {
    const { ctx } = await context(401);
    const result = await testRegistryReachability({ namespace: DECLARED }, ctx);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.answers).toBe(true);
    expect(result.value.requiresAuth).toBe(true);
  });

  test('anything that is not the distribution API is not reachable', async () => {
    const { ctx } = await context(404);
    const result = await testRegistryReachability({ namespace: DECLARED }, ctx);

    expect(result.ok && result.value.answers).toBe(false);
  });

  test('asks Docker Hub at the registry rather than at the index', async () => {
    const { ctx, asked } = await context(401);
    const result = await testRegistryReachability(
      { namespace: 'docker.io/an-owner' },
      ctx,
    );

    expect(result.ok && result.value.flavour).toBe('dockerHub');
    expect(asked).toEqual(['https://registry-1.docker.io/v2/']);
  });

  test('refuses a namespace that is not one, before asking anybody', async () => {
    const { ctx, asked } = await context(200);
    const result = await testRegistryReachability(
      { namespace: 'registry.example.test' },
      ctx,
    );

    expect(result.ok && result.value.answers).toBe(false);
    expect(asked).toEqual([]);
  });
});
