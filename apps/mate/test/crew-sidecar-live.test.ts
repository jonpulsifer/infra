import { expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { Readable, Writable } from 'node:stream';
import { authenticateAgent } from '../src/agent-tls.ts';
import { Credentials, TurnCredentials } from '../src/credentials.ts';
import {
  assignedSandbox,
  assignedSelector,
  crewAssignment,
} from '../src/crew-assignment.ts';
import {
  type CrewSample,
  crewShadowStream,
  matchesAssignment,
  measureCrewShadow,
} from '../src/crew-shadow.ts';
import { ExecutorClient } from '../src/executor.ts';
import type { ExecStream } from '../src/kube.ts';
import { identityScript, taskScript } from './crew-sidecar.ts';
import { liveBundle, offsite } from './oldschool-live.ts';
import { identityPair } from './oldschool-peer.ts';
import { RecordingLog } from './support.ts';

function ownership(uid: string) {
  const ref = {
    namespace: 'spire-smoke',
    name: 'sandbox-check',
    uid,
    serviceAccount: 'sandbox-check',
    container: 'identity',
  };
  const claim = offsite.claim();
  const worker = offsite.worker(assignedSandbox(ref, claim));
  const items = completePods(
    offsite.pods(assignedSelector(ref, claim, worker)),
  );
  crewAssignment({ ...ref, container: 'task' }, claim, worker, items);
  return crewAssignment(ref, claim, worker, items);
}

async function proof(
  read: () => ReturnType<typeof ownership>,
  bundle: () => string,
  root = '',
  drift = false,
) {
  const log = new RecordingLog();
  const samples: CrewSample[] = [];
  let minted = 0;
  let revoked = 0;
  const human = 'owner@example.invalid';
  const agent = 'synthetic';
  const creds = new Credentials({
    kube: {} as never,
    namespace: 'spire-smoke',
    log,
    config: {
      crewBrokerShadow: true,
      github: true,
      checkoutRepo: 'https://github.com/example/synthetic',
    } as never,
    metrics: {
      githubTokenMinted() {},
      crewBrokerDecision(sample: CrewSample) {
        samples.push(sample);
      },
    } as never,
    githubApp: {
      author: { name: 'fixture', email: human },
      token: async () => {
        throw Error('no fallback');
      },
      scopedToken: async (repo) => {
        if (repo !== 'example/synthetic') throw Error('unexpected repository');
        minted++;
        return { token: 'fixture', expiresAt: Date.now() + 3600000 };
      },
      revoke: async () => {
        revoked++;
      },
    },
  });
  const turn = new TurnCredentials(
    creds,
    {
      github: true,
      kube: null,
      ssh: false,
      talos: false,
      kthxSites: false,
      vault: false,
      switchboard: false,
    },
    60000,
    undefined,
    undefined,
    {
      identity: {
        kind: 'agent',
        email: 'fixture@example.invalid',
        displayName: 'Fixture',
        agentId: agent,
        createdByHuman: human,
      },
      githubPolicy: {
        mode: 'selected',
        repos: [{ repo: 'example/synthetic', preset: 'read' }],
      },
    },
  );
  const current = () => ({ ...read(), human, agent, turn });
  const bound = current();
  function run(container: 'task' | 'identity', script: string) {
    if (!matchesAssignment(bound, current())) throw Error('assignment changed');
    const cmd = ['bun', '-e', script];
    if (!root)
      cmd.unshift(
        'kubectl',
        '--context',
        'offsite',
        'exec',
        '-i',
        '-n',
        'spire-smoke',
        `pod/${bound.pod}`,
        '-c',
        container,
        '--',
      );
    const child = spawn(cmd[0]!, cmd.slice(1), {
      stdio: ['pipe', 'pipe', 'ignore'],
      timeout: 65000,
      killSignal: 'SIGKILL',
    });
    child.stdin.on('error', () => {});
    const closed = new Promise<number | null>((resolve) => {
      child.once('error', () => resolve(null));
      child.once('close', resolve);
    });
    return { child, closed };
  }
  const { child, closed } = run('identity', identityScript(root));
  const raw: ExecStream = {
    stdin: Writable.toWeb(child.stdin) as ExecStream['stdin'],
    stdout: Readable.toWeb(child.stdout) as unknown as ExecStream['stdout'],
    closed: closed.then((code) => ({
      code: code ?? 1006,
      status: null,
      reason: 'identity exit',
    })),
    close() {
      child.stdin.end();
      child.kill();
    },
  };
  let client: ExecutorClient | undefined;
  try {
    const stream = crewShadowStream(
      await authenticateAgent(raw, bundle, 15000),
      bound,
      current,
    );
    client = await ExecutorClient.connect(stream, { epoch: 1, log });
    const set = client.setHostRequestHandler.bind(client);
    let requests = 0;
    client.setHostRequestHandler = (handler, observer) => {
      if (!handler) return set(null);
      if (!observer) throw Error('missing turn observer');
      const owns = () => measureCrewShadow(stream, observer) === 'would-match';
      return set(async (req) => {
        requests++;
        const denied = { ok: false, error: 'stale assignment' } as const;
        if (!owns()) return denied;
        const result = await handler(req);
        return owns() ? result : denied;
      }, observer);
    };
    turn['attachBroker'](client, bound);
    const task = run('task', taskScript(root));
    let output = '';
    task.child.stdout.on('data', (chunk) => {
      if (output.length <= 4) output += chunk;
      if (output === (drift ? 'NNN' : 'NYN')) {
        turn.seal();
        task.child.stdin.end('!');
      } else if (output.length >= 3 && !turn.isSealed) task.child.kill();
    });
    expect(await task.closed).toBe(0);
    expect(await closed).toBe(0);
    expect(output).toBe(drift ? 'NNNN' : 'NYNN');
    expect(requests).toBe(1);
    expect(samples).toEqual([
      {
        provider: 'github',
        actual: drift ? 'deny' : 'allow',
        shadow: drift ? 'deny' : 'would-match',
      },
    ]);
    expect(turn.stamped).toBe(false);
    expect(turn.isSealed).toBe(true);
    expect(minted).toBe(drift ? 0 : 1);
  } finally {
    turn.seal();
    raw.close();
    await client?.close();
    await turn.revoke();
    await closed;
  }
  expect(revoked).toBe(minted);
}

for (const drift of [false, true])
  test(`one-shot TLS sidecar rejects forgery, replay and sealed turns (ownership drift: ${drift})`, async () => {
    const pair = identityPair('spiffe://oldschool.lolwtf.ca/crew/agent');
    const root = mkdtempSync(`${tmpdir()}/crew-`);
    try {
      const dir = `${root}/run/mate-hands/tls`;
      mkdirSync(dir, { recursive: true });
      mkdirSync(`${root}/bridge`);
      writeFileSync(`${dir}/tls.crt`, pair.worker.cert);
      writeFileSync(`${dir}/tls.key`, pair.worker.key, { mode: 0o600 });
      const assignment = {
        sandbox: 'fixture',
        pod: 'fixture',
        claimUID: crypto.randomUUID(),
        workerUID: crypto.randomUUID(),
        podUID: crypto.randomUUID(),
      };
      let reads = 0;
      await proof(
        () =>
          drift && ++reads > 3
            ? { ...assignment, podUID: crypto.randomUUID() }
            : assignment,
        () => pair.ca.toString(),
        root,
        drift,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 20000);
const uid = process.env.CREW_SIDECAR_CLAIM_UID;
test.skipIf(uid === undefined)(
  'offsite disposable isolated identity and task',
  async () => {
    if (!uid?.trim()) throw Error('Trusted claim UID required');
    await proof(() => ownership(uid), liveBundle);
  },
  90000,
);
function completePods(
  pods: ReturnType<typeof offsite.pods> & {
    kind?: string;
    apiVersion?: string;
    metadata?: { continue?: string };
  },
) {
  if (pods.metadata?.continue) throw Error('Incomplete pod list');
  return pods.kind === 'PodList' && pods.apiVersion === 'v1'
    ? pods.items.map((pod) => ({ ...pod, kind: pod.kind ?? 'Pod' }))
    : pods.items;
}

test('only typed v1 PodLists supply an omitted Pod kind', () => {
  const items = JSON.parse('[{"metadata":{"name":"fixture"},"spec":{}}]');
  expect(
    completePods({ items, kind: 'PodList', apiVersion: 'v1' })[0]?.kind,
  ).toBe('Pod');
  expect(
    completePods({ items, kind: 'List', apiVersion: 'v1' })[0]?.kind,
  ).toBeUndefined();
  expect(() => completePods({ items, metadata: { continue: 'next' } })).toThrow(
    'Incomplete',
  );
});
