import { describe, expect, spyOn, test } from 'bun:test';
import { commandNames } from '../../src/commands/registry.ts';
import type { Principal } from '../../src/commands/types.ts';
import { MACHINE_NAME } from '../../src/web/brand.ts';
import {
  MCP_PATH,
  type McpRouteDeps,
  mcpRoutes,
} from '../../src/web/mcp-route.ts';
import { unreachableContext } from '../harness/context.ts';
import {
  cloudflareInput,
  cloudInput,
  clusterInput,
  vercelInput,
} from '../harness/installation.ts';

const context = await unreachableContext();

const OPERATOR: Principal = {
  id: crypto.randomUUID(),
  displayName: 'Operator',
};

const authenticated: McpRouteDeps = {
  authenticate: async () => ({ kind: 'authenticated', principal: OPERATOR }),
  context: () => context,
};

const anonymous: McpRouteDeps = {
  authenticate: async () => ({ kind: 'anonymous' }),
  context: () => {
    throw new Error('an unauthenticated request built a request context');
  },
};

function handler(deps: McpRouteDeps) {
  return mcpRoutes(deps)[MCP_PATH] as (request: Request) => Promise<Response>;
}

function rpc(method: string, params?: unknown, id: unknown = 1): Request {
  return new Request(`https://spindrift.example.test${MCP_PATH}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
  });
}

async function call(
  deps: McpRouteDeps,
  method: string,
  params?: unknown,
): Promise<any> {
  const response = await handler(deps)(rpc(method, params));
  return response.json();
}

describe('the tool list is the registry', () => {
  test('every command is a tool, and nothing else is', async () => {
    const { result } = await call(authenticated, 'tools/list');
    expect(result.tools.map((t: { name: string }) => t.name).sort()).toEqual(
      [...commandNames].sort(),
    );
  });

  test('every tool carries an object input schema a client can read', async () => {
    const { result } = await call(authenticated, 'tools/list');
    for (const tool of result.tools) {
      expect(tool.inputSchema.type).toBe('object');
      expect(tool.description.length).toBeGreaterThan(0);
    }
  });

  test('initialize answers with tools capability', async () => {
    const { result } = await call(authenticated, 'initialize');
    expect(result.capabilities.tools).toBeDefined();
    expect(result.serverInfo.name).toBe(MACHINE_NAME);
  });
});

describe('this surface has its own key', () => {
  test('nobody behind the request is 401, and no context is built', async () => {
    const response = await handler(anonymous)(rpc('tools/list'));
    expect(response.status).toBe(401);
  });

  test('a forbidden identity is 403', async () => {
    const response = await handler({
      authenticate: async () => ({
        kind: 'forbidden',
        message: 'that Gateway identity is not linked',
      }),
      context: () => {
        throw new Error('a forbidden request built a request context');
      },
    })(rpc('tools/list'));
    expect(response.status).toBe(403);
  });

  test('GET is refused — every tool here is an act', async () => {
    const response = await handler(authenticated)(
      new Request(`https://spindrift.example.test${MCP_PATH}`),
    );
    expect(response.status).toBe(405);
  });
});

describe('an agent token cannot widen its own standing', () => {
  const agent: McpRouteDeps = {
    authenticate: async () => ({
      kind: 'authenticated',
      principal: { ...OPERATOR, kind: 'agent' },
    }),
    context: (principal) => ({ ...context, principal }),
  };

  test('agents cannot list or mutate the external MCP connection control', async () => {
    const { result: listing } = await call(agent, 'tools/list');
    const name = 'setExternalMcpConnection';
    expect(listing.tools.map((t: { name: string }) => t.name)).not.toContain(
      name,
    );
    const { result } = await call(agent, 'tools/call', {
      name,
      arguments: { host: 'demo.example.test', connected: false },
    });
    expect(result.isError).toBe(true);
    expect(JSON.parse(result.content[0].text).code).toBe('FORBIDDEN');
  });
  test('the engine preview is neither advertised nor callable by agents', async () => {
    const { result: listing } = await call(agent, 'tools/list');
    expect(
      listing.tools.map((tool: { name: string }) => tool.name),
    ).not.toContain('runFunction');
    const { result } = await call(agent, 'tools/call', {
      name: 'runFunction',
      arguments: {
        name: 'existing-function',
        source: 'export default {}',
        request: {},
      },
    });
    expect(result.isError).toBe(true);
    expect(JSON.parse(result.content[0].text).code).toBe('FORBIDDEN');
  });

  test('mintAgentToken is refused as a tool result, before anything is written', async () => {
    const response = await handler(agent)(
      rpc('tools/call', { name: 'mintAgentToken', arguments: {} }),
    );
    expect(response.status).toBe(200);
    const { result } = await response.json();
    expect(result.isError).toBe(true);
    expect(JSON.parse(result.content[0].text)).toEqual({
      code: 'FORBIDDEN',
      message:
        'an agent token cannot mint another — sign in and mint one from Settings',
    });
  });

  test('configureInstallation is refused, so it cannot rewrite auth.gateway', async () => {
    const response = await handler(agent)(
      rpc('tools/call', {
        name: 'configureInstallation',
        arguments: { manifest: {} },
      }),
    );
    const { result } = await response.json();
    expect(result.isError).toBe(true);
    expect(JSON.parse(result.content[0].text).code).toBe('FORBIDDEN');
  });

  describe('an endpoint the installation authenticates to is not the agent’s to name', () => {
    const collector = 'https://collector.example.test';
    const calls = [
      ['connectTarget', clusterInput({ apiServer: collector })],
      [
        'connectTarget',
        cloudInput({
          runEndpoint: collector,
          hostingEndpoint: collector,
          policyEndpoint: collector,
        }),
      ],
      ['connectTarget', vercelInput({ endpoint: collector })],
      ['connectTarget', cloudflareInput({ endpoint: collector })],
      ['probeCluster', { apiServer: collector }],
    ] as const;

    for (const [name, args] of calls) {
      test(`${'kind' in args ? `${name} for a ${args.kind}` : name} is refused before any request leaves`, async () => {
        const outbound = spyOn(globalThis, 'fetch');
        try {
          const response = await handler(agent)(
            rpc('tools/call', { name, arguments: args }),
          );
          const { result } = await response.json();
          expect(result.isError).toBe(true);
          expect(JSON.parse(result.content[0].text).code).toBe('FORBIDDEN');
          expect(outbound).not.toHaveBeenCalled();
        } finally {
          outbound.mockRestore();
        }
      });
    }
  });
});

describe('protocol', () => {
  test('an unknown tool is a tool result, not a transport error', async () => {
    const { result } = await call(authenticated, 'tools/call', {
      name: 'noSuchCommand',
      arguments: {},
    });
    expect(result.isError).toBe(true);
    expect(JSON.parse(result.content[0].text).code).toBe('UNKNOWN_COMMAND');
  });

  test('an unknown method is a JSON-RPC error', async () => {
    const { error } = await call(authenticated, 'resources/list');
    expect(error.code).toBe(-32601);
  });

  test('a notification gets no body', async () => {
    const response = await handler(authenticated)(
      new Request(`https://spindrift.example.test${MCP_PATH}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          method: 'notifications/initialized',
        }),
      }),
    );
    expect(response.status).toBe(202);
  });

  test('a body that is not JSON is a parse error', async () => {
    const response = await handler(authenticated)(
      new Request(`https://spindrift.example.test${MCP_PATH}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: 'not json',
      }),
    );
    expect(response.status).toBe(400);
    expect((await response.json()).error.code).toBe(-32700);
  });
});

describe('role, allowedCommands, and discovery gating', () => {
  const withPrincipal = (principal: Principal): McpRouteDeps => ({
    authenticate: async () => ({ kind: 'authenticated', principal }),
    context: () => ({ ...context, principal }),
  });

  test('viewer role filters tools/list to read-only commands and refuses mutations', async () => {
    const viewer = withPrincipal({
      id: 'viewer-agent@kthx.dev',
      displayName: 'viewer-agent@kthx.dev',
      kind: 'agent',
      role: 'viewer',
    });
    const { result: listing } = await call(viewer, 'tools/list');
    const names = listing.tools.map((t: { name: string }) => t.name);
    expect(names).toContain('listApps');
    expect(names).not.toContain('deployApp');
    expect(names).not.toContain('deleteApp');

    const { result } = await call(viewer, 'tools/call', {
      name: 'deployApp',
      arguments: { name: 'alpha' },
    });
    expect(result.isError).toBe(true);
    expect(JSON.parse(result.content[0].text).code).toBe('FORBIDDEN');
  });

  test('deployer role sees deploy commands but never deleteApp', async () => {
    const deployer = withPrincipal({
      id: 'deployer-agent@kthx.dev',
      displayName: 'deployer-agent@kthx.dev',
      kind: 'agent',
      role: 'deployer',
    });
    const { result: listing } = await call(deployer, 'tools/list');
    const names = listing.tools.map((t: { name: string }) => t.name);
    expect(names).toContain('deployApp');
    expect(names).not.toContain('deleteApp');

    const { result } = await call(deployer, 'tools/call', {
      name: 'deleteApp',
      arguments: { name: 'alpha' },
    });
    expect(result.isError).toBe(true);
    expect(JSON.parse(result.content[0].text).code).toBe('FORBIDDEN');
  });

  test('allowedCommands narrows tools/list and blocks unlisted tools', async () => {
    const scoped = withPrincipal({
      id: 'custom@kthx.dev',
      displayName: 'custom@kthx.dev',
      kind: 'agent',
      role: 'deployer',
      allowedCommands: ['listApps'],
    });
    const { result: listing } = await call(scoped, 'tools/list');
    expect(listing.tools.map((t: { name: string }) => t.name)).toEqual([
      'listApps',
    ]);

    const { result } = await call(scoped, 'tools/call', {
      name: 'deployApp',
      arguments: { name: 'alpha' },
    });
    expect(result.isError).toBe(true);
    expect(JSON.parse(result.content[0].text).code).toBe('FORBIDDEN');
  });

  test('none role hides all tools and discovery refuses execution', async () => {
    const none = withPrincipal({
      id: 'none@kthx.dev',
      displayName: 'none@kthx.dev',
      kind: 'agent',
      role: 'none',
    });
    const { result: emptyList } = await call(none, 'tools/list');
    expect(emptyList.tools).toEqual([]);

    const discovery = withPrincipal({
      id: 'mate@kthx.dev',
      displayName: 'mate@kthx.dev',
      kind: 'agent',
      role: 'none',
      discovery: true,
    });
    const { result: discoveryList } = await call(discovery, 'tools/list');
    expect(discoveryList.tools.length).toBeGreaterThan(0);

    const { result: callRes } = await call(discovery, 'tools/call', {
      name: 'listApps',
      arguments: {},
    });
    expect(callRes.isError).toBe(true);
    expect(JSON.parse(callRes.content[0].text).code).toBe('FORBIDDEN');
  });
});
