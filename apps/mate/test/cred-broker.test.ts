import { describe, expect, test } from 'bun:test';
import {
  encode,
  LineSplitter,
  PROTOCOL_VERSION,
} from '@repo/mate-hands/protocol';
import { Credentials } from '../src/credentials.ts';
import { ExecutorClient } from '../src/executor.ts';
import type { Log } from '../src/log.ts';
import type { KthxSitesClient } from '../src/site-tools.ts';
import { OPERATOR } from './executor-support.ts';
import { FakeClock } from './support.ts';

const quietLog: Log = {
  info() {},
  warn() {},
  error() {},
};

function pipePair(clock: FakeClock) {
  let sendHost!: (line: string) => void;
  let closeHost!: () => void;
  let sendWorker!: (line: string) => void;
  const encoder = new TextEncoder();

  const stdout = new ReadableStream<Uint8Array>({
    start(ctrl) {
      sendHost = (line) => ctrl.enqueue(encoder.encode(`${line}\n`));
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
  const stdin = new WritableStream<Uint8Array>({
    write(chunk) {
      workerSplitter.push(chunk);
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
  test('skips GitHub disk writes when credSocket is present and revokes short-TTL tokens actively', async () => {
    const clock = new FakeClock(1_700_000_000_000);
    const pair = pipePair(clock);
    const writtenFiles: string[] = [];
    const revokedTokens: string[] = [];
    const scopedCalls: { repo: string; permissions: Record<string, string> }[] =
      [];
    const mintedKthx: unknown[] = [];
    const revokedKthx: unknown[] = [];

    pair.wireWorker({ credSocket: '/tmp/cred.sock' });
    const client = await ExecutorClient.connect(pair.stream as never, {
      epoch: 1,
      log: quietLog,
      clock,
    });
    const origCall = client.call.bind(client);
    client.call = (async (method: string, params: unknown, opts?: unknown) => {
      if (method === 'writeFiles') {
        const p = params as { files: { path: string; content: string }[] };
        for (const f of p.files) {
          if (f.content) writtenFiles.push(f.path);
        }
      }
      return origCall(method as never, params as never, opts as never);
    }) as typeof client.call;

    const creds = new Credentials({
      kube: {} as never,
      namespace: 'mate',
      config: {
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
      credentialTtlMs: 300_000,
      githubApp: {
        author: { name: 'mate[bot]', email: 'mate@users.noreply.github.com' },
        token: async () => ({ token: 'unused' }),
        scopedToken: async (repo, permissions) => {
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

    const turn = creds.turn(OPERATOR, {
      identity: {
        kind: 'agent',
        email: 'coder-agent@kthx.dev',
        displayName: 'coder',
        agentId: 'coder',
      },
      githubPolicy: {
        mode: 'selected',
        repos: [{ repo: 'jonpulsifer/infra', preset: 'read' }],
      },
      siteAccess: {
        allowedSites: ['demo'],
        maxRole: 'editor',
      },
    });

    await turn.stamp({ sandbox: 'sb', pod: 'pod-1' }, client);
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
});
