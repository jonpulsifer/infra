import { expect, test } from 'bun:test';
import { clusterUsage } from '../../src/adapters/deploy/kubernetes/usage.ts';
import { dispatch } from '../../src/commands/registry.ts';
import { unreachableContext } from '../harness/context.ts';

const now = new Date('2026-05-06T10:00:00Z');
const endpoint = {
  apiServer: 'https://cluster.example.test',
  token: () => 'test',
};
function node(name: string, status = 'True') {
  return {
    metadata: { name, annotations: { private: 'unrelated' } },
    status: {
      capacity: { cpu: '4', memory: '8388608Ki' },
      conditions: [{ type: 'Ready', status }],
    },
  };
}
function sample(name: string, cpu: string, age = 0) {
  return {
    metadata: { name },
    timestamp: new Date(now.getTime() - age).toISOString(),
    usage: { cpu, memory: '512Mi' },
  };
}

test('joins by node name and returns only readiness, capacity and fresh measurements in cores and bytes', async () => {
  const calls: string[] = [];
  const result = await clusterUsage(
    {
      ...endpoint,
      fetch: async (req) => {
        const path = new URL(req.url).pathname;
        calls.push(`${req.method} ${path} ${req.redirect}`);
        return Response.json({
          items:
            path === '/api/v1/nodes'
              ? [
                  node('a'),
                  node('b', 'Unknown'),
                  node('c'),
                  node('d'),
                  node('e'),
                ]
              : [
                  sample('c', '12xyz'),
                  sample('a', '250000000n'),
                  sample('d', '2', 121000),
                  sample('e', '125m'),
                  sample('gone', '4'),
                ],
        });
      },
    },
    now,
  );
  expect(calls.sort()).toEqual([
    'GET /api/v1/nodes error',
    'GET /apis/metrics.k8s.io/v1beta1/nodes error',
  ]);
  expect(result).toHaveLength(5);
  expect(result?.[0]).toEqual({
    name: 'a',
    ready: true,
    capacity: { cpu: 4, memory: 8 * 1024 ** 3 },
    usage: { cpu: 0.25, memory: 512 * 1024 ** 2 },
    sampledAt: now.toISOString(),
  });
  expect(result?.[1]).toMatchObject({
    ready: false,
    usage: null,
    sampledAt: null,
  });
  expect(result?.[2]?.usage).toBeNull();
  expect(result?.[3]?.usage).toBeNull();
  expect(result?.[4]?.usage?.cpu).toBe(0.125);
});

test('missing metrics do not erase readiness; failed node reads do not invent an empty cluster', async () => {
  const denied = () => new Response('denied', { status: 403 });
  const partial = await clusterUsage(
    {
      ...endpoint,
      fetch: async (req) =>
        req.url.endsWith('/api/v1/nodes')
          ? Response.json({ items: [node('a')] })
          : denied(),
    },
    now,
  );
  expect(partial?.[0]).toMatchObject({ ready: true, usage: null });
  expect(
    await clusterUsage({ ...endpoint, fetch: async () => denied() }, now),
  ).toBeNull();
});

test('neither an arbitrary endpoint, a member nor an agent can initiate node reads', async () => {
  const context = await unreachableContext();
  const input = { targetId: crypto.randomUUID() };
  expect(
    await dispatch(
      'getClusterUsage',
      { ...input, apiServer: endpoint.apiServer },
      context,
    ),
  ).toMatchObject({ ok: false, failure: { code: 'INVALID_INPUT' } });
  for (const principal of [
    { kind: 'human', role: 'member' },
    { kind: 'agent', role: 'admin' },
  ] as const) {
    expect(
      await dispatch('getClusterUsage', input, {
        ...context,
        principal: { ...context.principal, ...principal },
      }),
    ).toMatchObject({ ok: false, failure: { code: 'FORBIDDEN' } });
  }
});
