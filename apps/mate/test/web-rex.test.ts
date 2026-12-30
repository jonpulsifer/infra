import { expect, test } from 'bun:test';
import { REX_PROTOCOL } from '@repo/rex-client';
import RexSocket from 'rex-ws';
import { readWebConfig } from '../src/config.ts';
import { parsePeople } from '../src/people.ts';
import { type RexRows, registry } from '../src/rex-hosts.ts';
import { grantKioskReload, grantRex } from '../src/rex-tool.ts';
import { WebApi, type WebApiDeps } from '../src/web-api.ts';
import { consoleSockets, dialRex } from '../src/web-rex.ts';
import { FIXTURE_PROFILES as PROFILES } from './fixtures-profiles.ts';

const host = 'rex.example.ts.net';
const tallboy = 'tallboy-rex.example.ts.net';
const fleet = ['spore', 'capsule'];
const headers = {
  'x-mate-person': 'jo',
  'x-mate-login': 'owner@example.test',
  'x-mate-proxy-auth': 'Bearer valid',
};
function fixture(dial?: (host: string) => RexSocket, allowed = () => true) {
  const people = parsePeople(
    {
      people: ['jo', 'second', 'member'].map((id) => ({
        id,
        name: id,
        logins:
          id === 'jo'
            ? ['owner@example.test', 'alias@example.test']
            : [`${id}@example.test`],
        profile: 'operator',
        superAdmin: id !== 'member',
        voiceId: null,
        dailyTurns: 1,
      })),
    },
    undefined,
    'owner@example.test',
  );
  let rows: RexRows | null = null;
  const api = new WebApi({
    profiles: PROFILES,
    people,
    rexHost: host,
    rexTallboyHost: tallboy,
    rexFleetHosts: fleet,
    rows: { personTurns: async () => 0 },
    clock: { now: () => 0 },
    fallback: () => false,
    log: { warn() {} },
    admin: {
      canManageAgents: allowed,
      rexHosts: () => rows,
      saveRexHosts: async (next: RexRows) => {
        rows = next;
      },
      isAdmin: (person: { superAdmin?: boolean }) => Boolean(person.superAdmin),
    },
    proxyAuth: { verify: async (token: string | null) => token === 'valid' },
  } as unknown as WebApiDeps);
  return Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: (r, server) =>
      !new URL(r.url).pathname.startsWith('/api/rex')
        ? api.fetch(r, server)
        : api.rex(r, server),
    websocket: consoleSockets({ maxPayloadLength: 65536, message() {} }, dial),
  });
}

test('Rex requires a verified owner on the same console origin and refuses the old bridge', async () => {
  const server = fixture();
  try {
    const origin = server.url.origin;
    const status = async (extra: Record<string, string>) =>
      (
        await fetch(new URL('/api/rex', server.url), {
          headers: { ...headers, ...extra },
        })
      ).status;
    expect(await status({ origin, 'x-mate-proxy-auth': 'invalid' })).toBe(403);
    expect(await status({ origin, 'x-mate-person': 'member' })).toBe(403);
    expect(await status({ origin, 'x-mate-person': 'second' })).toBe(403);
    expect(await status({ origin: 'https://foreign.example' })).toBe(403);
    expect(await status({})).toBe(403);
    expect(await status({ origin, 'x-kthx-rex': 'host' })).toBe(403);
    expect(await status({ origin })).toBe(426);
    for (const [path, code] of [
      ['/api/rex/tallboy', 426],
      ['/api/rex/other', 403],
      ['/api/rex?host=other', 400],
    ] as const) {
      expect(
        (
          await fetch(new URL(path, server.url), {
            headers: { ...headers, origin },
          })
        ).status,
      ).toBe(code);
    }
    expect(await status({ 'x-kthx-rex': 'host' })).toBe(403);
  } finally {
    await server.stop(true);
  }
});

function echoUpstream() {
  let count = 0;
  return Bun.serve<{ id: number }>({
    hostname: '127.0.0.1',
    port: 0,
    fetch(req, s) {
      if (
        !s.upgrade(req, {
          data: { id: ++count },
          headers: { 'sec-websocket-protocol': REX_PROTOCOL },
        })
      )
        return new Response('No upgrade');
    },
    websocket: {
      message(ws: Bun.ServerWebSocket<{ id: number }>, data) {
        ws.send(`${ws.data.id}:${data}`);
      },
    },
  });
}

test('Crew Rex upgrades relay only the direct owner to configured targets', async () => {
  const upstream = echoUpstream();
  const hosts: string[] = [];
  const server = fixture((target) => {
    hosts.push(target);
    return new RexSocket(
      upstream.url.href.replace('http:', 'ws:'),
      REX_PROTOCOL,
    );
  });
  const crew = {
    host: 'crew.kthx.dev',
    origin: 'https://crew.kthx.dev',
    'x-mate-proxy-auth': 'Bearer valid',
    'x-mate-person': 'jo',
    'x-mate-login': 'owner@example.test',
  };
  const connect = (path: string, extra: Record<string, string> = {}) =>
    new Promise<string | number>((resolve, reject) => {
      const ws = new RexSocket(
        `ws://127.0.0.1:${server.port}${path}`,
        REX_PROTOCOL,
        {
          headers: { ...crew, ...extra },
        },
      );
      ws.once('error', reject);
      ws.once('unexpected-response', (_req, response) => {
        resolve(response.statusCode ?? 0);
        response.destroy();
        ws.terminate();
      });
      ws.once('open', () => ws.send('hello'));
      ws.once('message', (data) => {
        resolve(data.toString());
        ws.close();
      });
    });
  try {
    expect(await connect('/api/rex')).toBe('1:hello');
    expect(await connect('/api/rex/spore')).toBe('2:hello');
    expect(await connect('/api/rex/tallboy')).toBe('3:hello');
    const denied: Record<string, string>[] = [
      { origin: 'https://foreign.example' },
      { host: 'foreign.example', origin: 'https://crew.kthx.dev' },
      { 'x-mate-proxy-auth': 'Bearer crew' },
      {
        'x-mate-person': 'member',
        'x-mate-login': 'member@example.test',
      },
      { 'x-mate-member-view': '1' },
      { 'x-mate-login': 'alias@example.test' },
      { 'x-mate-person': 'second', 'x-mate-login': 'second@example.test' },
      { 'x-mate-proxy-auth': 'Bearer invalid' },
    ];
    for (const extra of denied) {
      expect(await connect('/api/rex', extra)).toBe(403);
    }
    for (const path of [
      '/api/rex/unknown',
      '/api/rex-local',
      '/api/rex/spore/nested',
    ]) {
      expect(await connect(path)).toBe(403);
    }
    expect(
      (await fetch(new URL('/api/rex', server.url), { headers: crew })).status,
    ).toBe(426);
    expect(hosts).toEqual([host, 'spore.example.ts.net', tallboy]);
  } finally {
    await server.stop(true);
    await upstream.stop(true);
  }
});

test('each tab gets an isolated, fixed destination connection and loses it on revocation', async () => {
  let allowed = true;
  const hosts: string[] = [];
  const upstream = echoUpstream();
  const server = fixture(
    (h) => {
      hosts.push(h);
      return new RexSocket(
        upstream.url.href.replace('http:', 'ws:'),
        REX_PROTOCOL,
      );
    },
    () => allowed,
  );
  const tab = async (path = 'api/rex') => {
    const ws = new WebSocket(
      `${server.url.href.replace('http:', 'ws:')}${path}`,
      {
        protocols: [REX_PROTOCOL],
        headers: { ...headers, origin: server.url.origin },
      } as never,
    );
    const closed = new Promise<number>((r) => {
      ws.onclose = (e) => r(e.code);
    });
    const reply = await new Promise<string>((resolve, reject) => {
      ws.onopen = () => ws.send('hello');
      ws.onmessage = (e) => resolve(e.data);
      ws.onerror = reject;
    });
    return { ws, reply, closed };
  };
  try {
    const first = await tab();
    const second = await tab('api/rex/tallboy');
    expect(first.reply).toBe('1:hello');
    expect(second.reply).toBe('2:hello');
    expect(hosts).toEqual([host, tallboy]);
    first.ws.close();
    await first.closed;
    allowed = false;
    second.ws.send('input');
    expect(await second.closed).toBe(1008);
  } finally {
    await server.stop(true);
    await upstream.stop(true);
  }
});

test('one exact kiosk approval pins homepi4, rechecks after attach and submits only the guarded display action', async () => {
  const config = { rexHost: host, rexFleetHosts: ['homepi4', 'spore'] };
  const rows = registry(config).rows;
  const kiosk = rows.find((r) => r.name === 'homepi4')!;
  kiosk.name = 'radio';
  rows.find((r) => r.name === 'spore')!.name = 'homepi4';
  const targets: string[] = [];
  const writes: string[] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(req, s) {
      if (
        !s.upgrade(req, { headers: { 'sec-websocket-protocol': REX_PROTOCOL } })
      )
        return new Response(null, { status: 400 });
    },
    websocket: {
      message(ws, raw) {
        const m = JSON.parse(String(raw));
        if (m.type === 'hello') {
          ws.send(
            JSON.stringify({
              type: 'welcome',
              protocol: REX_PROTOCOL,
              api_revision: m.api_revision,
            }),
          );
          return;
        }
        if (m.method === 'block.method') writes.push(m.payload.args.data);
        const payload =
          m.method === 'session.create'
            ? {
                session_id: 'test',
                initial_windows: [{ block_ids: ['display'] }],
              }
            : {};
        ws.send(JSON.stringify({ type: 'response', id: m.id, payload }));
      },
    },
  });
  try {
    let allowed = true;
    const grant = (text = '/reload-radio') =>
      grantKioskReload(
        text,
        config,
        () => rows,
        () => allowed,
        (target) => {
          targets.push(target);
          return new RexSocket(
            server.url.href.replace('http:', 'ws:'),
            REX_PROTOCOL,
          );
        },
      );
    for (const text of [
      '/rex @homepi4 pwd',
      '/reload-radio now',
      'please /reload-radio',
      '/reload-radio\nls',
    ])
      expect(grant(text)).toBeUndefined();
    const signal = AbortSignal.timeout(5000);
    const revoked = grant()!;
    kiosk.enabled = false;
    expect(grant()).toBeUndefined();
    await expect(revoked(signal)).rejects.toThrow('expired');
    kiosk.enabled = true;
    await expect(
      grant()!(signal, async () => {
        allowed = false;
      }),
    ).rejects.toThrow('expired');
    expect(writes).toEqual([]);
    allowed = true;
    const once = grant()!;
    expect(once.kiosk).toBe(true);
    expect(await once(signal, async () => {})).toBe('test');
    await expect(once(signal)).rejects.toThrow('expired');
    expect(targets).toEqual([
      'homepi4.example.ts.net',
      'homepi4.example.ts.net',
    ]);
    expect(writes).toHaveLength(1);
    expect(writes[0]).toContain('http://radiopi0.lolwtf.ca:8077/studio');
    expect(writes[0]).toContain(
      '&& sudo -n systemctl try-restart cage-tty1.service',
    );
    expect(writes[0]).not.toMatch(/radio-folly.service|\/cmd\/|reboot|ssh /);
  } finally {
    await server.stop(true);
  }
});

test('web approval binds one exact /rex line and cannot be replayed, inferred or used after revocation', async () => {
  const signal = new AbortController().signal;
  let authorized = true;
  let calls = 0;
  const grant = (text: string) =>
    grantRex(
      text,
      { rexHost: host },
      () => authorized,
      () => {
        calls++;
        throw Error('offline');
      },
    );
  for (const text of [
    'ls',
    'mention /rex ls',
    '/rex @tallboy pwd',
    '/rex @other pwd',
    '/rex  ',
    '/rex echo ok\nls',
    '[jo]: /rex ls',
  ])
    expect(grant(text)).toBeUndefined();
  const once = grant('/rex pwd');
  expect(once).toBeDefined();
  await expect(once!(signal)).rejects.toThrow('offline');
  await expect(once!(signal)).rejects.toThrow('expired');
  const revoked = grant('/rex pwd');
  authorized = false;
  await expect(revoked!(signal)).rejects.toThrow('expired');
  expect(grant('/rex pwd')).toBeUndefined();
  expect(calls).toBe(1);
});

test('Tallboy requires the dedicated Windows Rex device on the same tailnet', () => {
  const config = (name: string) =>
    readWebConfig({ MATE_REX_HOST: host, MATE_REX_TALLBOY_HOST: name });
  expect(config(tallboy).rexTallboyHost).toBe(tallboy);
  for (const name of [
    'tallboy.example.ts.net',
    'tallboy-rex.other.ts.net',
    host,
    `${tallboy}/other`,
  ])
    expect(() => config(name)).toThrow('MATE_REX_TALLBOY_HOST');
});

test('explicit @tallboy selects only the Windows Rex device and never falls back', async () => {
  const targets: string[] = [];
  const approve = (text: string) =>
    grantRex(
      text,
      { rexHost: host, rexTallboyHost: tallboy },
      () => true,
      (target) => {
        targets.push(target);
        throw Error('offline');
      },
    );
  expect(approve('/rex @unknown whoami')).toBeUndefined();
  expect(approve('/rex @tallboy')).toBeUndefined();
  const signal = new AbortController().signal;
  await expect(approve('/rex @tallboy whoami')!(signal)).rejects.toThrow(
    'offline',
  );
  expect(targets).toEqual([tallboy]);
  await expect(approve('/rex whoami')!(signal)).rejects.toThrow('offline');
  expect(targets).toEqual([tallboy, host]);
});

test('Server distinguishes a refused Rex identity from an unreachable host without forwarding details', async () => {
  const upstream = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: (req) =>
      new Response('private upstream details', {
        status: new URL(req.url).pathname === '/tallboy' ? 403 : 503,
      }),
  });
  const server = fixture(
    (name) =>
      new RexSocket(
        upstream.url.href.replace('http:', 'ws:') +
          (name === tallboy ? 'tallboy' : ''),
        REX_PROTOCOL,
      ),
  );
  try {
    for (const [suffix, code] of [
      ['/tallboy', 4403],
      ['', 4404],
    ] as const) {
      const ws = new WebSocket(
        `${server.url.href.replace('http:', 'ws:')}api/rex${suffix}`,
        {
          protocols: [REX_PROTOCOL],
          headers: { ...headers, origin: server.url.origin },
        } as never,
      );
      const close = await new Promise<CloseEvent>((resolve) => {
        ws.onclose = resolve;
      });
      expect(close.code).toBe(code);
      expect(close.reason).not.toContain('private');
    }
  } finally {
    await server.stop(true);
    await upstream.stop(true);
  }
});

test('MATE_REX_FLEET_HOSTS validates, deduplicates, and dials fleet hosts over ws port 7298', () => {
  const config = readWebConfig({
    MATE_REX_HOST: host,
    MATE_REX_FLEET_HOSTS: ' spore , CAPSULE , spore ',
  });
  expect(config.rexFleetHosts).toEqual(['spore', 'capsule']);
  expect(() => readWebConfig({ MATE_REX_FLEET_HOSTS: 'spore' })).toThrow(
    'MATE_REX_FLEET_HOSTS requires MATE_REX_HOST',
  );
  for (const bad of ['rex', 'tallboy', 'spore.example', '-bad']) {
    expect(() =>
      readWebConfig({ MATE_REX_HOST: host, MATE_REX_FLEET_HOSTS: bad }),
    ).toThrow('MATE_REX_FLEET_HOSTS');
  }
  const fleetSocket = dialRex('spore.example.ts.net');
  fleetSocket.on('error', () => {});
  expect(fleetSocket.url).toBe(
    'ws://rex-spore.tailscale.svc.cluster.local:7298/api/control',
  );
  fleetSocket.terminate();
  const rootSocket = dialRex(host);
  rootSocket.on('error', () => {});
  expect(rootSocket.url).toBe(
    'wss://rex.tailscale.svc.cluster.local/api/control',
  );
  rootSocket.terminate();
});

test('fleet Rex targets route /api/rex/<host>, /rex @<host>, and /api/me rexTargets cleanly', async () => {
  const dialed: string[] = [];
  const server = fixture((target) => {
    dialed.push(target);
    return new RexSocket('ws://127.0.0.1:1', REX_PROTOCOL);
  });
  try {
    const origin = server.url.origin;
    expect(
      (
        await fetch(new URL('/api/rex/spore', server.url), {
          headers: { ...headers, origin },
        })
      ).status,
    ).toBe(426);
    expect(
      (
        await fetch(new URL('/api/rex/unknown', server.url), {
          headers: { ...headers, origin },
        })
      ).status,
    ).toBe(403);
    const ownerMe = (await (
      await fetch(new URL('/api/me', server.url), { headers })
    ).json()) as {
      rexTargets?: {
        id: string;
        label: string;
        host: string;
        directPort?: number;
        direct?: boolean;
      }[];
    };
    expect(ownerMe.rexTargets).toEqual([
      { id: 'rex', label: 'Rex', host, direct: true },
      { id: 'tallboy', label: 'Tallboy', host: tallboy, direct: true },
      {
        id: 'spore',
        label: 'spore',
        host: 'spore.example.ts.net',
        directPort: 7297,
        direct: false,
      },
      {
        id: 'capsule',
        label: 'capsule',
        host: 'capsule.example.ts.net',
        directPort: 7297,
        direct: false,
      },
    ]);
    const memberMe = (await (
      await fetch(new URL('/api/me', server.url), {
        headers: { ...headers, 'x-mate-person': 'member' },
      })
    ).json()) as { rexTargets?: unknown };
    expect(memberMe.rexTargets).toBeUndefined();
  } finally {
    await server.stop(true);
  }
  const signal = new AbortController().signal;
  const approve = (text: string) =>
    grantRex(
      text,
      { rexHost: host, rexTallboyHost: tallboy, rexFleetHosts: fleet },
      () => true,
      (target) => {
        dialed.push(target);
        throw Error('offline');
      },
    );
  expect(approve('/rex @unknown uname')).toBeUndefined();
  await expect(approve('/rex @spore uname -a')!(signal)).rejects.toThrow(
    'offline',
  );
  expect(dialed).toEqual(['spore.example.ts.net']);
});
test('Rex management restricts edits and probes to the owner and approved devices', async () => {
  const server = fixture();
  try {
    const origin = server.url.origin;
    const request = async (body: unknown, person = 'jo', probe = false) =>
      (
        await fetch(`${origin}/api/admin/rex-hosts${probe ? '/test' : ''}`, {
          method: probe ? 'POST' : 'PATCH',
          headers: {
            ...headers,
            origin,
            'x-mate-person': person,
            'content-type': 'application/json',
          },
          body: JSON.stringify(body),
        })
      ).status;
    const row = {
      name: 'Desk',
      host: tallboy,
      enabled: true,
      isDefault: true,
      platform: 'Windows',
    };
    expect(await request([row], 'second')).toBe(403);
    expect(await request({ host: 'other' }, 'jo', true)).toBe(400);
    expect(await request([{ ...row, host: 'other' }])).toBe(400);
    expect(
      await request([row, { ...row, name: 'desk', host, isDefault: false }]),
    ).toBe(400);
    expect(await request([row])).toBe(200);
    expect(
      (await fetch(`${origin}/api/rex`, { headers: { ...headers, origin } }))
        .status,
    ).toBe(403);
    expect(
      (
        await fetch(`${origin}/api/rex/tallboy`, {
          headers: { ...headers, origin },
        })
      ).status,
    ).toBe(426);
  } finally {
    server.stop(true);
  }
});
test('chat binds the chosen default and alias and rejects a later destination change', async () => {
  const extra = 'desk.example.ts.net';
  const config = readWebConfig({
    MATE_REX_HOST: host,
    MATE_REX_FLEET_HOSTS: 'desk',
  });
  expect(() =>
    readWebConfig({
      MATE_REX_HOST: host,
      MATE_REX_FLEET_HOSTS: 'desk-rex.other.ts.net',
    }),
  ).toThrow();
  let rows: RexRows = [
    {
      name: 'Desk',
      host: extra,
      enabled: true,
      isDefault: true,
      platform: 'Linux',
    },
  ];
  const approve = (text: string) =>
    grantRex(
      text,
      () => registry(config, rows).rows,
      () => true,
      (h) => {
        throw Error(h);
      },
    );
  const signal = new AbortController().signal;
  await expect(approve('/rex pwd')!(signal)).rejects.toThrow(extra);
  const grant = approve('/rex @desk pwd')!;
  rows = [];
  await expect(grant(signal)).rejects.toThrow('expired');
});
