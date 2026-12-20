import { expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { Readable, Writable } from 'node:stream';
import { PROTOCOL_VERSION } from '@repo/mate-hands/protocol';
import { Credentials, TurnCredentials } from '../src/credentials.ts';
import { resolveCrewAssignment } from '../src/crew-assignment.ts';
import { EXECUTOR_BINARY } from '../src/executor.ts';
import {
  type ExecOptions,
  type ExecStream,
  Kube,
  kubeconfigConfig,
} from '../src/kube.ts';
import { liveAssignment, liveBundle, offsite } from './oldschool-live.ts';
import { RecordingLog } from './support.ts';

const expected = process.env.CREW_PROBE_CLAIM_UID;
test.skipIf(expected === undefined)(
  'disposable offsite harness TLS shadow',
  async () => {
    if (!expected?.trim())
      throw Error('Trusted sandbox-check claim UID required');
    const kube = new Kube(
      await kubeconfigConfig(
        process.env.KUBECONFIG?.split(':').find(Boolean) ??
          `${process.env.HOME}/.kube/config`,
        'offsite',
      ),
    );
    const epoch = Date.now();
    const namespace = 'spire-smoke';
    const container = 'harness';
    let assignedPod: string | undefined;
    let exited: Promise<void> | undefined;
    async function exec(input: ExecOptions): Promise<ExecStream> {
      if (
        !assignedPod ||
        input.pod !== assignedPod ||
        input.namespace !== namespace ||
        input.container !== container ||
        exited
      )
        throw Error('Unexpected exec target');
      expect(input.command).toEqual([
        EXECUTOR_BINARY,
        '--epoch',
        String(epoch),
        '--tls-stdio',
      ]);
      const child = spawn(
        'kubectl',
        [
          '--context',
          'offsite',
          'exec',
          '-i',
          '-n',
          namespace,
          `pod/${assignedPod}`,
          '-c',
          container,
          '--',
          'env',
          'XDG_STATE_HOME=/tmp/state',
          ...input.command,
          '--cwd',
          '/tmp',
        ],
        {
          stdio: ['pipe', 'pipe', 'ignore'],
          timeout: 12000,
          killSignal: 'SIGKILL',
        },
      );
      exited = new Promise<void>((resolve) => {
        child.once('error', () => resolve());
        child.once('close', () => resolve());
      });
      return {
        stdout: Readable.toWeb(child.stdout) as unknown as ExecStream['stdout'],
        stdin: Writable.toWeb(child.stdin) as ExecStream['stdin'],
        closed: exited.then(() => ({
          code: 1000,
          reason: 'kubectl exited',
          status: null,
        })),
        close() {
          child.stdin.end();
          child.kill();
        },
      };
    }
    const creds = new Credentials({
      kube: { exec } as never,
      namespace,
      config: { crewBrokerShadow: true } as never,
      log: new RecordingLog(),
    });
    const human = 'probe@example.invalid';
    const agent = 'synthetic-probe';
    const turn = new TurnCredentials(
      creds,
      {
        kube: null,
        github: false,
        ssh: false,
        talos: false,
        kthxSites: false,
        switchboard: false,
        vault: false,
      },
      10000,
      undefined,
      undefined,
      {
        identity: {
          kind: 'agent',
          email: 'probe-agent@example.invalid',
          displayName: 'Probe',
          agentId: agent,
          createdByHuman: human,
        },
      },
    );
    const read = () => {
      const { target, claimUID, workerUID, uid } = liveAssignment(
        offsite,
        expected,
        'harness',
      );
      return {
        ...target,
        claimUID,
        workerUID,
        podUID: uid,
        turn,
        human,
        agent,
      };
    };
    try {
      const result = await turn.probeCrewShadow({
        epoch,
        container,
        bundle: liveBundle(),
        readAssignment: async () => {
          const assignment = await resolveCrewAssignment(kube, {
            namespace,
            name: 'sandbox-check',
            uid: expected,
            serviceAccount: 'sandbox-check',
            container,
          });
          assignedPod ??= assignment.pod;
          return { ...assignment, turn, human, agent };
        },
        current: read,
      });
      expect(result).toEqual({
        epoch,
        protocol: PROTOCOL_VERSION,
        shadow: 'would-match',
      });
      expect(turn.stamped).toBe(false);
    } finally {
      turn.seal();
      await exited;
    }
  },
  60000,
);
