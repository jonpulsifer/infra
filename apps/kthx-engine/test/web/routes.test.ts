import { describe, expect, test } from 'bun:test';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { EnrolmentDeps } from '../../src/auth/enrol.ts';
import type { GatewayDeps } from '../../src/auth/gateway.ts';
import { AUTH_ACTS, authPathFor } from '../../src/auth/routes.ts';
import { commandNames } from '../../src/commands/registry.ts';
import type { Database } from '../../src/db/client.ts';
import { BOSUN_PATHS, type BosunRouteDeps } from '../../src/web/bosun-route.ts';
import { BundleMissingError, bundleRoutes } from '../../src/web/bundle.ts';
import { pathFor } from '../../src/web/dispatch.ts';
import { GITHUB_SETUP_PATH } from '../../src/web/github-setup-route.ts';
import { MCP_PATH } from '../../src/web/mcp-route.ts';
import { routePath } from '../../src/web/router.ts';
import { HEALTH_PATH, READY_PATH, webRoutes } from '../../src/web/routes.ts';
import {
  STATUS_PATH,
  type StatusRouteDeps,
} from '../../src/web/status-route.ts';
import { ATTEMPT_LOG_TEXT_PATH, STREAM_PATHS } from '../../src/web/streams.ts';
import { UPLOAD_PATH } from '../../src/web/upload.ts';
import {
  WEBHOOK_PATH,
  type WebhookRouteDeps,
} from '../../src/web/webhook-route.ts';

const APP = join(import.meta.dir, '../..');

const noSession = {
  authenticate: async () => ({ kind: 'anonymous' as const }),
  context: () => {
    throw new Error('unreachable in a route-table test');
  },
};

const noAuth: EnrolmentDeps & GatewayDeps = {
  db: new Proxy(
    {},
    {
      get: () => {
        throw new Error('a route-table test reached the database');
      },
    },
  ) as Database,
  clock: {
    now: () => {
      throw new Error('a route-table test read the clock');
    },
  },
  relyingParty: {
    id: 'spindrift.example.test',
    name: 'example',
    origin: 'https://spindrift.example.test',
  },
  enrolmentToken: null,
  gateway: null,
};

const noWebhook: WebhookRouteDeps = {
  db: new Proxy(
    {},
    {
      get: () => {
        throw new Error('a route-table test reached the database');
      },
    },
  ) as Database,
  clock: {
    now: () => {
      throw new Error('a route-table test read the clock');
    },
  },
  secret: async () => null,
  current: () => {
    throw new Error('a route-table test read installation state');
  },
};

const noBosun: BosunRouteDeps = {
  db: new Proxy(
    {},
    {
      get: () => {
        throw new Error('a route-table test reached the database');
      },
    },
  ) as Database,
  clock: {
    now: () => {
      throw new Error('a route-table test read the clock');
    },
  },
  secret: null,
};

const CLIENT = { '/': new Response('the client document') };

const noGitHubSetup = {
  authenticate: () => {
    throw new Error('a route-table test authenticated a request');
  },
  auth: () => {
    throw new Error('a route-table test reached the GitHub App identity');
  },
};

const noStatus: StatusRouteDeps = {
  db: noAuth.db,
  current: () => {
    throw new Error('a route-table test read the installation');
  },
};

const served = webRoutes(
  CLIENT,
  noSession,
  noAuth,
  noWebhook,
  noBosun,
  noGitHubSetup,
  noStatus,
  noSession,
);

const AUTH_PATHS = AUTH_ACTS.map(authPathFor);

const KTHX_SEGMENTS = ['api', 'cli'];

function underKthx(path: string): boolean {
  return KTHX_SEGMENTS.includes(path.split('/')[1] ?? '');
}

describe('what the web process serves', () => {
  test('is the client, the probes, auth, and commands — nothing else', () => {
    expect(Object.keys(served).sort()).toEqual(
      [
        ...Object.keys(CLIENT),
        HEALTH_PATH,
        READY_PATH,
        ...AUTH_PATHS,
        ...commandNames.map(pathFor),
        ...STREAM_PATHS,
        ATTEMPT_LOG_TEXT_PATH,
        UPLOAD_PATH,
        WEBHOOK_PATH,
        ...BOSUN_PATHS,
        GITHUB_SETUP_PATH,
        MCP_PATH,
        STATUS_PATH,
      ].sort(),
    );
  });

  test('the hand-authored surface is the probes and auth, and stops there', () => {
    const generated = new Set<string>(commandNames.map(pathFor));
    const handAuthored = Object.keys(served).filter(
      (path) => !generated.has(path) && !(path in CLIENT),
    );
    expect(handAuthored.sort()).toEqual(
      [
        HEALTH_PATH,
        READY_PATH,
        ...AUTH_PATHS,
        ...STREAM_PATHS,
        ATTEMPT_LOG_TEXT_PATH,
        UPLOAD_PATH,
        WEBHOOK_PATH,
        ...BOSUN_PATHS,
        GITHUB_SETUP_PATH,
        MCP_PATH,
        STATUS_PATH,
      ].sort(),
    );
  });

  test('pre-session acts remain on the closed auth surface', () => {
    for (const path of AUTH_PATHS) {
      expect(path.startsWith('/internal/auth/')).toBe(true);
    }
    expect(AUTH_PATHS).toHaveLength(AUTH_ACTS.length);
  });

  test('the health probe reaches nothing', async () => {
    const probe = served[HEALTH_PATH];
    expect(probe).toBeInstanceOf(Response);
    expect(await (probe as Response).clone().text()).toBe('ok\n');
  });

  test('no route sits under a path kthx owns on the shared host', () => {
    expect(['/api', '/cli/kthx.tgz', '/apix'].map(underKthx)).toEqual([
      true,
      true,
      false,
    ]);
    expect(Object.keys(served).filter(underKthx)).toEqual([]);
  });

  test('the client is served at the root and nowhere else', () => {
    expect(served['/']).toBe(CLIENT['/']);
    expect(served[STATUS_PATH]).not.toBe(CLIENT['/']);
  });
});

describe('the production client comes from a built bundle', () => {
  test('a missing bundle is a named failure, not a 404 at request time', async () => {
    await expect(
      bundleRoutes(join(APP, 'dist-does-not-exist')),
    ).rejects.toThrow(BundleMissingError);
  });

  test('every emitted file has a route and /mate serves the client document', async () => {
    const dist = join(APP, 'dist');
    const entries = await readdir(dist, {
      withFileTypes: true,
      recursive: true,
    }).catch(() => null);
    if (entries === null) {
      return;
    }
    const files = entries
      .filter((entry) => entry.isFile() && entry.parentPath === dist)
      .map((entry) => entry.name);

    const routes = await bundleRoutes(dist);
    expect(Object.keys(routes)).toHaveLength(
      entries.filter((entry) => entry.isFile()).length + 3,
    );
    expect(routes['/']).toBeDefined();
    const document = await routes['/']?.text();
    for (const path of ['/mate', '/agents', '/settings/mate/agents']) {
      expect(await routes[path]?.text()).toBe(document);
    }
    for (const file of files.filter((name) => name !== 'index.html')) {
      expect(routes[`/${file}`]).toBeDefined();
    }
  });

  test('no emitted file sits under a path kthx owns on the shared host', async () => {
    const dist = join(APP, 'dist');
    if ((await readdir(dist).catch(() => null)) === null) return;

    const routes = await bundleRoutes(dist);
    expect(Object.keys(routes).filter(underKthx)).toEqual([]);
  });

  test('hashed assets are immutable and the document is not', async () => {
    const dist = join(APP, 'dist');
    if ((await readdir(dist).catch(() => null)) === null) return;

    const routes = await bundleRoutes(dist);
    expect(routes['/']!.headers.get('cache-control')).toBe('no-cache');

    for (const path of ['/mate', '/agents', '/settings/mate/agents']) {
      expect(routes[path]?.headers.get('cache-control')).toBe('no-cache');
    }
    const asset = Object.entries(routes).find(
      ([path]) =>
        !['/', '/mate', '/agents', '/settings/mate/agents'].includes(path),
    );
    expect(asset).toBeDefined();
    expect(asset![1].headers.get('cache-control')).toContain('immutable');
  });
});

describe('the production entry carries no build toolchain', () => {
  const ABSENT_FROM_PRODUCTION = [
    'tailwindcss',
    'bun-plugin-tailwind',
    'drizzle-kit',
    'react',
    'react-dom',
    'lucide-react',
    '@radix-ui/react-slot',
    'monaco-editor',
  ];

  async function importsOf(entry: string): Promise<string[]> {
    const built = await Bun.build({
      entrypoints: [join(APP, entry)],
      target: 'bun',
      packages: 'external',
    });
    expect(built.success).toBe(true);
    const source = await built.outputs[0]!.text();
    return [
      ...source.matchAll(/(?:^|\s)(?:import|export)[^;]*?from\s*"([^"]+)"/gm),
    ]
      .map((match) => match[1]!)
      .concat(
        [...source.matchAll(/(?:^|\s)import\s*"([^"]+)"/gm)].map((m) => m[1]!),
      );
  }

  test('server.ts imports no HTML module', async () => {
    const specifiers = await importsOf('src/web/server.ts');
    expect(specifiers.filter((s) => s.endsWith('.html'))).toEqual([]);
  });

  test('and no package that production does not install', async () => {
    const specifiers = await importsOf('src/web/server.ts');
    const offenders = specifiers.filter((specifier) =>
      ABSENT_FROM_PRODUCTION.some(
        (dependency) =>
          specifier === dependency || specifier.startsWith(`${dependency}/`),
      ),
    );
    expect(offenders).toEqual([]);
  });

  test('the graph it does have is small and boring', async () => {
    const specifiers = await importsOf('src/web/server.ts');
    expect(specifiers).toContain('zod');
    expect(specifiers.some((s) => s.startsWith('drizzle-orm'))).toBe(true);
  });

  test('and dev.ts is the entry that does', async () => {
    const packageJson = await Bun.file(join(APP, 'package.json')).json();
    expect(packageJson.scripts.dev).toContain('dev.ts');
    expect(packageJson.scripts.start).toContain('server.ts');

    const entry = await Bun.file(join(APP, 'src/web/dev.ts')).text();
    expect(entry).toContain('client/index.html');
  });
});

test('Crew bookmarks keep threads and settings through the console redirect', () => {
  expect(routePath('/mate', '')).toBe('/mate');
  expect(routePath('/mate', '#abc')).toBe('/mate/abc');
  expect(routePath('/mate', '#slack%3A123')).toBe('/mate/slack%3A123');
  expect(routePath('/mate', '#settings/controls')).toBe(
    '/settings/mate/controls',
  );
  expect(routePath('/mate', '#/apps')).toBe('/apps');
  expect(routePath('/', '')).toBe('/');
});

test('agent bookmarks resolve to the workspace without rewriting query values', () => {
  const query = '?agent=docs%2Freviewer&section=subagents';
  expect(routePath('/', `#/agents${query}`)).toBe(`/agents${query}`);
  expect(routePath('/', `#/settings/mate/agents${query}`)).toBe(
    `/agents${query}`,
  );
  expect(routePath('/mate', `#settings/agents${query}`)).toBe(
    `/agents${query}`,
  );
  expect(routePath('/agents', '', query)).toBe(`/agents${query}`);
  expect(routePath('/settings/mate/agents', '', query)).toBe(`/agents${query}`);
  expect(routePath('/agents', '#/mate', query)).toBe('/mate');
});
