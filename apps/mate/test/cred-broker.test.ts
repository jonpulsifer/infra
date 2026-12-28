import { describe, expect, setSystemTime, test } from 'bun:test';
import type { TLSSocket } from 'node:tls';
import {
  encode,
  LineSplitter,
  PROTOCOL_VERSION,
} from '@repo/mate-hands/protocol';
import { authenticateAgent } from '../src/agent-tls.ts';
import { Credentials } from '../src/credentials.ts';
import { type CrewSample, crewShadowStream } from '../src/crew-shadow.ts';
import { ExecutorClient } from '../src/executor.ts';
import type { Log } from '../src/log.ts';
import type { KthxSitesClient } from '../src/site-tools.ts';
import { OPERATOR } from './executor-support.ts';
import { liveAssignment, withLivePeer } from './oldschool-live.ts';
import { agentPair, identityPair, withPeer } from './oldschool-peer.ts';
import { FakeClock } from './support.ts';

const quietLog: Log = {
  info() {},
  warn() {},
  error() {},
};

const certs = identityPair('spiffe://oldschool.lolwtf.ca/crew/agent');
type Link =
  | { peer: TLSSocket; worker: TLSSocket }
  | {
      peer?: undefined;
      worker: TLSSocket;
      raw: ReturnType<typeof agentPair>['raw'];
    };
function pipePair(clock: FakeClock, link?: Link) {
  let sendHost!: (line: string) => void;
  let closeHost!: () => void;
  let sendWorker!: (line: string) => void;
  const encoder = new TextEncoder();

  const stdout = new ReadableStream<Uint8Array>({
    start(ctrl) {
      if (link) {
        link.peer?.on('data', (chunk: Buffer) => ctrl.enqueue(chunk));
        sendHost = (line) => link.worker.write(`${line}\n`);
      } else sendHost = (line) => ctrl.enqueue(encoder.encode(`${line}\n`));
      closeHost = () => {
        try {
          ctrl.close();
        } catch {}
      };
    },
  });

  const workerSplitter = new LineSplitter(
    1024 * 1024,
    (line) => sendWorker(line),
    () => {},
  );
  link?.worker.on('data', (chunk: Buffer) => workerSplitter.push(chunk));
  const stdin = new WritableStream<Uint8Array>({
    write(chunk) {
      if (link?.peer) link.peer.write(chunk);
      else workerSplitter.push(chunk);
    },
  });

  const closed = new Promise<{
    code: number | null;
    reason: string;
    status: { status: string } | null;
  }>(() => {});

  const stream = {
    stdin,
    stdout,
    closed,
    close: closeHost,
  };

  let handleHostLine!: (line: string) => void;
  sendWorker = (line) => handleHostLine(line);

  const wireWorker = (opts: { credSocket?: string } = {}) => {
    handleHostLine = (raw) => {
      const msg = JSON.parse(raw) as { id?: number; method?: string };
      if (msg.method === 'hello') {
        sendHost(
          JSON.stringify({
            id: msg.id,
            result: {
              protocol: PROTOCOL_VERSION,
              version: '0.1.0',
              epoch: 1,
              pid: 1,
              cwd: '/workspace',
              home: '/home/agent',
              tmp: '/tmp',
              watchdogMs: 30_000,
              limits: {
                maxReadBytes: 1024,
                maxRequestBytes: 1024,
                maxCaptureBytes: 1024,
                maxCaptureLines: 100,
                maxSpillBytes: 1024,
                maxListEntries: 100,
                maxInflight: 8,
                maxRunning: 8,
                maxReaders: 8,
              },
              ...(opts.credSocket ? { credSocket: opts.credSocket } : {}),
            },
          }),
        );
      } else if (msg.id !== undefined) {
        sendHost(JSON.stringify({ id: msg.id, result: null }));
      }
    };
  };

  return {
    stream,
    sendHost,
    wireWorker,
    askFromWorker: (req: unknown) => {
      let resolve!: (res: unknown) => void;
      const done = new Promise((r) => {
        resolve = r;
      });
      const prev = handleHostLine;
      handleHostLine = (raw) => {
        const msg = JSON.parse(raw) as {
          type?: string;
          req?: string;
          result?: unknown;
        };
        if (msg.type === 'host.response') {
          handleHostLine = prev;
          resolve(msg.result);
          return;
        }
        prev(raw);
      };
      sendHost(
        encode({
          type: 'host.request',
          req: 'req-1',
          method: 'cred.request',
          params: req as never,
        }).trimEnd(),
      );
      return done;
    },
    clock,
  };
}

describe('TurnCredentials credential broker', () => {
  async function setup(
    wait?: () => Promise<void>,
    owner?: {
      human: string;
      agent: string;
      target?: { sandbox: string; pod: string };
    },
    link?: Link,
    shadow?: {
      samples: CrewSample[];
      podUID: string;
      enabled?: boolean;
    },
  ) {
    const writes: string[] = [];
    const clock = new FakeClock(1_700_000_000_000);
    const pair = pipePair(clock, link);
    const writtenFiles: string[] = [];
    const revokedTokens: string[] = [];
    const scopedCalls: { repo: string; permissions: Record<string, string> }[] =
      [];
    const mintedKthx: unknown[] = [];
    const revokedKthx: unknown[] = [];

    pair.wireWorker({ credSocket: '/tmp/cred.sock' });
    const creds = new Credentials({
      kube: {} as never,
      namespace: 'mate',
      config: {
        crewBrokerShadow: shadow?.enabled ?? !!shadow,
        imageFile: '/img',
        runtimeClasses: [],
        nodeLabel: null,
        namespace: 'mate',
        checkoutRepo: 'https://github.com/jonpulsifer/infra',
        checkoutRef: 'main',
        checkoutMirror: null,
        turnTimeoutMs: 60_000,
        spares: 0,
        vault: null,
        github: true,
        kubeServiceAccount: null,
        kubeReaderServiceAccount: null,
        kubeContext: 'cluster',
        kubePeers: [],
        labJump: 'capsule.lolwtf.ca',
        kthx: {
          origin: 'https://kthx.dev',
          apiUrl: 'http://kthx.internal',
          gcp: null,
        },
        switchboard: null,
      },
      log: quietLog,
      clock,
      metrics: {
        githubTokenMinted() {},
        crewBrokerDecision(sample: CrewSample) {
          shadow?.samples.push(sample);
        },
      } as never,
      credentialTtlMs: 300_000,
      githubApp: {
        author: { name: 'mate[bot]', email: 'mate@users.noreply.github.com' },
        token: async () => ({ token: 'unused' }),
        scopedToken: async (repo, permissions) => {
          await wait?.();
          scopedCalls.push({ repo, permissions: { ...permissions } });
          return {
            token: `ghs_${repo}_${scopedCalls.length}`,
            expiresAt: clock.now() + 3_600_000,
          };
        },
        revoke: async (token) => {
          revokedTokens.push(token);
        },
      },
      kthxSites: {
        mintToken: async (caller, input) => {
          await wait?.();
          mintedKthx.push({ caller, input });
          return {
            id: 'tok-1',
            token: 'kthx_st_brokered',
            subject: input.subject ?? caller.ownerLogin,
            allowedSites: input.allowedSites ?? null,
            maxRole: input.maxRole ?? 'editor',
            expiresAt: new Date(clock.now() + 300_000).toISOString(),
          };
        },
        revokeToken: async (_caller, target) => {
          revokedKthx.push(target);
          return { revoked: 1 };
        },
      } as Partial<KthxSitesClient> as KthxSitesClient,
    });

    const makeTurn = (agentId: string, repo: string) =>
      creds.turn(OPERATOR, {
        identity: {
          kind: 'agent',
          email: `${agentId}-agent@kthx.dev`,
          displayName: agentId,
          ...(owner ? { createdByHuman: owner.human } : {}),
          agentId,
        },
        githubPolicy: {
          mode: 'selected',
          repos: [{ repo, preset: 'read' }],
        },
        siteAccess: {
          allowedSites: ['demo'],
          maxRole: 'editor',
        },
      });

    const target = owner?.target ?? { sandbox: 'sb', pod: 'pod-1' };
    const turn = makeTurn(owner?.agent ?? 'coder', 'jonpulsifer/infra');
    const bound = {
      ...target,
      human: owner?.human ?? '',
      agent: owner?.agent ?? '',
      turn,
      claimUID: crypto.randomUUID(),
      workerUID: crypto.randomUUID(),
      podUID: shadow?.podUID ?? '',
    };
    const opts = { epoch: 1, log: quietLog, clock };
    const direct = link && !link.peer && shadow;
    const transport =
      direct && link && 'raw' in link
        ? crewShadowStream(
            await authenticateAgent(link.raw, certs.ca.toString()),
            bound,
            () => ({ ...bound, podUID: direct.podUID }),
          )
        : (pair.stream as never);
    const client = await ExecutorClient.connect(transport, opts);
    const origCall = client.call.bind(client);
    client.call = (async (method: string, params: unknown, opts?: unknown) => {
      if (method === 'writeFiles') {
        writes.push(JSON.stringify(params));
        const p = params as { files: { path: string; content: string }[] };
        for (const f of p.files) {
          if (f.content) writtenFiles.push(f.path);
        }
      }
      return origCall(method as never, params as never, opts as never);
    }) as typeof client.call;

    type Handler = NonNullable<
      Parameters<ExecutorClient['setHostRequestHandler']>[0]
    >;
    let stale: Handler | undefined;
    const set = client.setHostRequestHandler.bind(client);
    client.setHostRequestHandler = (handler, observer) => {
      if (handler) stale ??= handler;
      return set(handler, observer);
    };
    if (direct) turn['attachBroker'](client, target);
    else await turn.stamp(target, client);
    if (!stale) throw new Error('missing broker');
    return {
      clock,
      pair,
      turn,
      creds,
      client,
      target,
      makeTurn,
      stale,
      writtenFiles,
      writes,
      revokedTokens,
      revokedKthx,
      scopedCalls,
      mintedKthx,
    };
  }
  test('only a current private owner lease with vault access can request a Wi-Fi report', async () => {
    const { pair, client, target, turn, creds: base } = await setup();
    const req = { kind: 'unifi', item: 'a'.repeat(26) };
    expect(await pair.askFromWorker(req)).toMatchObject({ ok: false });
    turn.seal();
    const config = {
      ...base.deps.config,
      vault: { connectHost: 'https://connect.invalid', connectSecret: 'test' },
    };
    let requests = 0;
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const creds = new Credentials({
      ...base.deps,
      config,
      wifi: async () => {
        requests++;
        entered.resolve();
        await release.promise;
        return {
          controller: { model: 'test', version: '1', uptime: 1 },
          health: [],
          wlans: [],
          devices: [],
          activeClients: 3,
        };
      },
    });
    const profile = { ...OPERATOR, personalChat: true as const };
    const lease = {
      signal: new AbortController().signal,
      privateOwner: async () => true,
    };
    for (const restricted of [
      { ...profile, personalChat: undefined },
      { ...profile, mode: 'job' as const },
      { ...profile, grants: { ...profile.grants, vault: false } },
      {
        ...profile,
        sandbox: {
          ...profile.sandbox,
          network: 'mate-sandbox-reader' as const,
        },
      },
      { ...profile, installationAuthority: false },
    ]) {
      const active = creds.turn(restricted, undefined, lease);
      await active.stamp(target, client);
      expect(await pair.askFromWorker(req)).toMatchObject({ ok: false });
      active.seal();
    }
    const delegated = creds.turn(profile);
    await delegated.stamp(target, client);
    expect(await pair.askFromWorker(req)).toMatchObject({ ok: false });
    delegated.seal();
    let privateNow = false;
    const active = creds.turn(profile, undefined, {
      ...lease,
      privateOwner: async () => privateNow,
    });
    await active.stamp(target, client);
    expect(await pair.askFromWorker(req)).toMatchObject({ ok: false });
    privateNow = true;
    expect(await pair.askFromWorker({ ...req, item: '../bad' })).toMatchObject({
      ok: false,
    });
    expect(requests).toBe(0);
    const first = pair.askFromWorker(req);
    await entered.promise;
    expect(await pair.askFromWorker(req)).toMatchObject({ ok: false });
    release.resolve();
    expect(await first).toMatchObject({
      ok: true,
      report: { activeClients: 3 },
    });
    expect(await pair.askFromWorker(req)).toMatchObject({
      ok: true,
      report: { activeClients: 3 },
    });
    expect(
      await pair.askFromWorker({ ...req, item: 'b'.repeat(26) }),
    ).toMatchObject({ ok: false });
    privateNow = false;
    expect(await pair.askFromWorker(req)).toMatchObject({ ok: false });
    active.seal();
    expect(await pair.askFromWorker(req)).toMatchObject({ ok: false });
    expect(requests).toBe(1);
    client.close();
  });

  test('skips GitHub disk writes when credSocket is present and revokes short-TTL tokens actively', async () => {
    const {
      clock,
      pair,
      turn,
      writtenFiles,
      revokedTokens,
      revokedKthx,
      scopedCalls,
      mintedKthx,
    } = await setup();
    expect(writtenFiles).toEqual(['/home/agent/.gitconfig']);

    const denied = await pair.askFromWorker({
      kind: 'git',
      host: 'github.com',
      repo: 'jonpulsifer/secret',
    });
    expect(denied).toMatchObject({
      ok: false,
      error: 'Repository jonpulsifer/secret is not granted to this principal',
    });

    const granted = await pair.askFromWorker({
      kind: 'git',
      host: 'github.com',
      repo: 'jonpulsifer/infra',
    });
    expect(granted).toMatchObject({
      ok: true,
      token: 'ghs_jonpulsifer/infra_1',
      username: 'x-access-token',
    });
    expect(scopedCalls[0]?.permissions).toEqual({
      contents: 'read',
      metadata: 'read',
      issues: 'read',
      pull_requests: 'read',
    });

    await clock.advance(300_000);
    await Promise.resolve();
    expect(revokedTokens).toEqual(['ghs_jonpulsifer/infra_1']);

    const second = await pair.askFromWorker({
      kind: 'github',
      repo: 'jonpulsifer/infra',
    });
    expect(second).toMatchObject({
      ok: true,
      token: 'ghs_jonpulsifer/infra_2',
    });

    const kthxRes = await pair.askFromWorker({
      kind: 'kthx',
      site: 'demo',
      role: 'admin',
    });
    expect(kthxRes).toMatchObject({
      ok: true,
      token: 'kthx_st_brokered',
      apiUrl: 'http://kthx.internal',
    });
    expect(mintedKthx[0]).toMatchObject({
      caller: { ownerLogin: 'coder-agent@kthx.dev', principalKind: 'agent' },
      input: {
        subject: 'coder-agent@kthx.dev',
        allowedSites: ['demo'],
        maxRole: 'editor',
      },
    });

    turn.seal();
    await turn.revoke();
    expect(revokedTokens).toEqual([
      'ghs_jonpulsifer/infra_1',
      'ghs_jonpulsifer/infra_2',
    ]);
    expect(revokedKthx).toEqual([{ id: 'tok-1' }]);
  });
  const github = { kind: 'github', repo: 'jonpulsifer/infra' } as const;
  const site = { kind: 'kthx', site: 'demo', role: 'editor' } as const;
  const ended = { ok: false, error: 'credential lease has ended' };
  test('exec cannot supply shadow evidence even via worker parameters', async () => {
    const samples: CrewSample[] = [];
    const { pair, turn, client } = await setup(
      undefined,
      undefined,
      undefined,
      { samples, podUID: 'ignored' },
    );
    await pair.askFromWorker({ ...github, shadow: 'would-match' });
    await pair.askFromWorker(site);
    await turn.withCheckoutCredentials(client, github.repo, async () => {
      await pair.askFromWorker({ ...github, kind: 'git' });
    });
    await pair.askFromWorker({ kind: 'unbounded' });
    expect(samples).toEqual(
      (['github', 'kthx', 'checkout', 'other'] as const).map((provider) => ({
        provider,
        actual: provider === 'other' ? 'deny' : 'allow',
        shadow: 'unavailable',
      })),
    );
    turn.seal();
    await turn.revoke();
    await client.close();
  });
  test('disabled shadow produces no samples', async () => {
    const samples: CrewSample[] = [];
    const { pair, turn, client } = await setup(
      undefined,
      undefined,
      undefined,
      { samples, podUID: 'ignored', enabled: false },
    );
    await pair.askFromWorker(site);
    expect(samples).toEqual([]);
    turn.seal();
    await turn.revoke();
    await client.close();
  });
  test('refuses a forged stream', () => {
    expect(() =>
      crewShadowStream(
        { isCurrent: () => true } as never,
        {} as never,
        () => undefined,
      ),
    ).toThrow('authenticated');
  });
  for (const stale of ['assignment', 'handler', 'seal', 'expiry'])
    test(`generic Crew peer rechecks late ${stale}`, async () => {
      const { raw, server: worker } = agentPair(certs);
      const samples: CrewSample[] = [];
      const shadow = { samples, podUID: crypto.randomUUID() };
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      let pending = false;
      const { pair, turn, client } = await setup(
        async () => {
          if (pending) {
            entered.resolve();
            await release.promise;
          }
        },
        { agent: 'coder', human: 'owner' },
        { raw, worker },
        shadow,
      );
      try {
        await pair.askFromWorker(site);
        await pair.askFromWorker({ ...github, repo: 'other/repo' });
        pending = true;
        const reply = pair.askFromWorker(github);
        await entered.promise;
        if (stale === 'assignment') shadow.podUID = crypto.randomUUID();
        else if (stale === 'handler') client.setHostRequestHandler(null);
        else if (stale === 'expiry')
          setSystemTime(new Date(Date.now() + 172800000));
        else turn.seal();
        release.resolve();
        if (stale === 'expiry') {
          try {
            expect((await client.closed).reason).toBe('agent TLS expired');
            expect(samples.at(-1)?.shadow).toBe('deny');
          } finally {
            setSystemTime();
          }
          return;
        }
        expect(await reply).toMatchObject({ ok: stale === 'assignment' });
        turn.seal();
        expect(await pair.askFromWorker(site)).toMatchObject({ ok: false });
        expect(samples).toEqual([
          { provider: 'kthx', actual: 'allow', shadow: 'would-match' },
          { provider: 'github', actual: 'deny', shadow: 'would-match' },
          {
            provider: 'github',
            actual: stale === 'assignment' ? 'allow' : 'deny',
            shadow: 'deny',
          },
        ]);
      } finally {
        turn.seal();
        await turn.revoke();
        await client.close();
      }
    });
  test.skipIf(process.env.CREW_ROTATION_PROOF !== '1')(
    'Oldschool broker transport rotates mutual trust',
    async () => {
      const uri = `spiffe://oldschool.lolwtf.ca/test/crew/pod/${crypto.randomUUID()}`;
      const old = identityPair(uri);
      const fresh = identityPair(uri);
      const overlap = [old.ca, fresh.ca];
      const exercise = async (peer: TLSSocket, worker: TLSSocket) => {
        expect(peer.getPeerCertificate().subjectaltname).toBe(`URI:${uri}`);
        const {
          pair,
          turn,
          makeTurn,
          client,
          target,
          scopedCalls,
          revokedTokens,
        } = await setup(
          undefined,
          { human: 'operator@example.test', agent: 'coder' },
          { peer, worker },
        );
        const next = makeTurn('reviewer', 'example/other');
        try {
          expect(await pair.askFromWorker(github)).toMatchObject({
            ok: true,
            token: `ghs_${github.repo}_1`,
          });
          turn.seal();
          expect(await pair.askFromWorker(github)).toMatchObject({ ok: false });
          await turn.revoke();
          expect(revokedTokens).toHaveLength(1);
          await next.stamp(target, client);
          expect(await pair.askFromWorker(github)).toMatchObject({ ok: false });
          expect(scopedCalls).toHaveLength(1);
        } finally {
          turn.seal();
          next.seal();
          await turn.revoke();
          await next.revoke();
          await client.close();
        }
      };
      await withPeer(uri, exercise, { ...old, ca: [old.ca] });
      await withPeer(uri, exercise, {
        host: old.host,
        worker: fresh.worker,
        ca: overlap,
      });
      await withPeer(uri, exercise, {
        host: fresh.host,
        worker: old.worker,
        ca: overlap,
      });
      await withPeer(uri, exercise, { ...fresh, ca: [fresh.ca] });
      for (const retired of [{ host: old.host }, { worker: old.worker }]) {
        await expect(
          withPeer(uri, async () => {}, {
            ...fresh,
            ...retired,
            ca: [fresh.ca],
          }),
        ).rejects.toThrow(/certificate|issuer|unknown ca/i);
      }
    },
    15000,
  );
  test('Oldschool mTLS binds a warm pod to one Crew assignment', () => proof());
  const port = process.env.CREW_PROOF_PORT;
  test.skipIf(port === undefined)(
    'live Oldschool Crew assignment',
    async () => {
      await proof({ ...liveAssignment(), port: Number(port) });
    },
    45000,
  );
  async function proof(
    live?: ReturnType<typeof liveAssignment> & { port: number },
  ) {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const owner = {
      human: 'operator@example.test',
      agent: 'coder',
      uid: live?.uid ?? crypto.randomUUID(),
      target: live?.target,
    };
    const {
      turn,
      stale,
      scopedCalls,
      mintedKthx,
      revokedTokens,
      makeTurn,
      client,
      target,
    } = await setup(() => {
      if (!mintedKthx.length) return Promise.resolve();
      entered.resolve();
      return release.promise;
    }, owner);
    const assignment = { ...owner, turn };
    let current = assignment;
    const uri =
      live?.uri ?? `spiffe://oldschool.lolwtf.ca/test/crew/pod/${owner.uid}`;
    try {
      const exercise = async (presented: string, peer: TLSSocket) => {
        const request = (req: Parameters<typeof stale>[0]) => {
          if (
            peer.destroyed ||
            !peer.authorized ||
            peer.getPeerCertificate().subjectaltname !== `URI:${uri}` ||
            current.uid !== assignment.uid ||
            current.human !== assignment.human ||
            current.agent !== assignment.agent ||
            current.turn !== assignment.turn
          )
            return Promise.resolve(ended);
          return stale(req);
        };
        if (presented !== uri) {
          expect(await request(github)).toEqual(ended);
          return;
        }
        const next = makeTurn('coder', github.repo);
        for (const change of [
          { uid: crypto.randomUUID() },
          { agent: 'other' },
          { human: 'other@example.test' },
          { turn: next },
        ]) {
          current = { ...assignment, ...change };
          expect(await request(github)).toEqual(ended);
        }
        expect(scopedCalls).toHaveLength(0);
        current = assignment;
        expect(await request(site)).toMatchObject({ ok: true });
        expect(mintedKthx).toMatchObject([
          { caller: { ownerLogin: 'coder-agent@kthx.dev' } },
        ]);
        const pending = request(github);
        await entered.promise;
        turn.seal();
        expect(await request(site)).toEqual(ended);
        current = { ...assignment, turn: next };
        await next.stamp(target, client);
        try {
          expect(await request(site)).toEqual(ended);
          release.resolve();
          expect(await pending).toEqual(ended);
          expect(revokedTokens).toHaveLength(1);
          expect(mintedKthx).toHaveLength(1);
        } finally {
          next.seal();
          await next.revoke();
        }
      };
      if (live) await withLivePeer(live, (peer) => exercise(uri, peer));
      else
        for (const presented of ['spiffe://oldschool.lolwtf.ca/smoke', uri])
          await withPeer(presented, (peer) => exercise(presented, peer));
    } finally {
      release.resolve();
      turn.seal();
      await turn.revoke();
    }
  }

  test('a sealed broker cannot mint or reclaim a warm executor from another identity', async () => {
    const {
      pair,
      turn,
      client,
      target,
      makeTurn,
      stale,
      scopedCalls,
      mintedKthx,
      writes,
      writtenFiles,
    } = await setup();
    turn.seal();
    await turn.revoke();
    expect(await pair.askFromWorker(github)).toMatchObject({ ok: false });
    const next = makeTurn('reviewer', 'example/other');
    await next.stamp(target, client);
    await turn.stamp(target, client);
    expect(await stale(github)).toEqual(ended);
    expect(await stale(site)).toEqual(ended);
    expect(await pair.askFromWorker(github)).toMatchObject({ ok: false });
    expect(scopedCalls).toHaveLength(0);
    expect(mintedKthx).toHaveLength(0);
    expect(
      await pair.askFromWorker({ ...github, repo: 'example/other' }),
    ).toMatchObject({ ok: true, token: 'ghs_example/other_1' });
    expect(await pair.askFromWorker(site)).toMatchObject({ ok: true });
    expect(mintedKthx).toMatchObject([
      { caller: { ownerLogin: 'reviewer-agent@kthx.dev' } },
    ]);
    next.seal();
    await next.revoke();
    expect(writtenFiles).toEqual([
      '/home/agent/.gitconfig',
      '/home/agent/.gitconfig',
    ]);
    expect(writes.join('')).not.toMatch(/ghs_|kthx_st_/);
  });

  test('executor fences late success even when the same handler is reinstalled', async () => {
    const { client, pair } = await setup();
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const handler = async () => {
      entered.resolve();
      await release.promise;
      return { ok: true, token: 'fixture' };
    };
    client.setHostRequestHandler(handler);
    const response = pair.askFromWorker(github);
    await entered.promise;
    client.setHostRequestHandler(handler);
    release.resolve();
    expect(await response).toEqual(ended);
  });

  test('moving a turn detaches the previous executor', async () => {
    const { turn, target, stale, pair, scopedCalls, mintedKthx } =
      await setup();
    const other = await setup();
    await turn.stamp(target, other.client);
    expect(await pair.askFromWorker(github)).toMatchObject({ ok: false });
    expect(await stale(site)).toEqual(ended);
    expect(scopedCalls.length + mintedKthx.length).toBe(0);
    expect(await other.pair.askFromWorker(site)).toMatchObject({ ok: true });
    turn.seal();
    await turn.revoke();
  });

  test('checkout completion and old cleanup preserve a successor', async () => {
    const { turn, target, client, pair, makeTurn, mintedKthx } = await setup();
    const next = makeTurn('reviewer', 'example/other');
    await turn.withCheckoutCredentials(client, github.repo, async () => {
      await next.stamp(target, client);
    });
    expect(await pair.askFromWorker(github)).toMatchObject({ ok: false });
    turn.seal();
    await turn.revoke();
    expect(await pair.askFromWorker(site)).toMatchObject({ ok: true });
    expect(mintedKthx).toMatchObject([
      { caller: { ownerLogin: 'reviewer-agent@kthx.dev' } },
    ]);
    next.seal();
    await next.revoke();
  });

  for (const request of [github, site]) {
    test(`handoff revokes pending ${request.kind} before old cleanup`, async () => {
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const {
        turn,
        target,
        client,
        pair,
        makeTurn,
        revokedTokens,
        revokedKthx,
        stale,
      } = await setup(() => {
        entered.resolve();
        return release.promise;
      });
      const response = pair.askFromWorker(request);
      await entered.promise;
      const next = makeTurn('reviewer', 'example/other');
      await next.stamp(target, client);
      release.resolve();
      expect(await response).toEqual(ended);
      expect(
        request.kind === 'github' ? revokedTokens : revokedKthx,
      ).toHaveLength(1);
      expect(await stale(request)).toEqual(ended);
      turn.seal();
      await turn.revoke();
      expect(await pair.askFromWorker(site)).toMatchObject({ ok: true });
      next.seal();
      await next.revoke();
    });
  }
  for (const request of [github, site]) {
    test(`seal revokes pending ${request.kind} issuance without returning a token`, async () => {
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const { turn, pair, revokedTokens, revokedKthx, writes } = await setup(
        () => {
          entered.resolve();
          return release.promise;
        },
      );
      const response = pair.askFromWorker(request);
      await entered.promise;
      turn.seal();
      release.resolve();
      expect(await response).toEqual(ended);
      expect(revokedTokens).toEqual(
        request.kind === 'github' ? ['ghs_jonpulsifer/infra_1'] : [],
      );
      expect(revokedKthx).toEqual(
        request.kind === 'kthx' ? [{ id: 'tok-1' }] : [],
      );
      expect(writes.join('')).not.toMatch(/ghs_|kthx_st_/);
      await turn.revoke();
    });
  }
});
