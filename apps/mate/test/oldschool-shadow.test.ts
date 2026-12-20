import { expect, test } from 'bun:test';
import { TurnCredentials } from '../src/credentials.ts';
import { withPeer } from './oldschool-peer.ts';
import { agentURI, liveShadow, shadowSession } from './oldschool-shadow.ts';

function owner() {
  return {
    human: 'operator@example.test',
    agent: 'coder',
    turn: new TurnCredentials(
      {} as never,
      {
        github: false,
        ssh: false,
        kube: null,
        talos: false,
        switchboard: false,
        vault: false,
        kthxSites: false,
      },
      60000,
    ),
  };
}
test('shared agent URI is insufficient without the same owned connection and open turn', async () => {
  const assignment = {
    claimUID: 'claim',
    workerUID: 'worker',
    uid: 'pod',
    target: { pod: 'assigned', sandbox: 'worker' },
    uri: agentURI,
  };
  await withPeer(agentURI, (peer) =>
    withPeer(agentURI, async (spare) => {
      for (const change of [
        'spare',
        'released',
        'claimUID',
        'workerUID',
        'uid',
        'human',
        'agent',
        'turn',
        'sealed',
        'unknown',
      ]) {
        const initial = owner();
        let current: ReturnType<typeof owner> | undefined = initial;
        let live = assignment;
        await shadowSession(
          initial,
          () => current,
          () => {
            if (!live.uid) throw new Error('offline');
            return live;
          },
          (_, run) => run(peer),
          async (decide) => {
            expect(decide(peer)).toBe('would-match');
            switch (change) {
              case 'spare':
                expect(decide(spare)).toBe('deny');
                break;
              case 'released':
                current = undefined;
                break;
              case 'sealed':
                initial.turn.seal();
                break;
              case 'turn':
                current = owner();
                break;
              case 'agent':
              case 'human':
                current = { ...initial, [change]: 'other' };
                break;
              case 'unknown':
                live = { ...assignment, uid: '' };
                break;
              default:
                live = { ...assignment, [change]: 'reassigned' };
            }
            expect(decide(peer)).toBe('deny');
            current = initial;
            live = assignment;
            expect(decide(peer)).toBe('deny');
          },
        );
      }
    }),
  );
});
const claim = process.env.CREW_SHADOW_CLAIM_UID;
test.skipIf(claim === undefined)(
  'Oldschool direct generic agent shadow',
  async () => {
    const initial = owner();
    await liveShadow(
      claim ?? '',
      initial,
      () => initial,
      async (decide, peer) => {
        expect(decide(peer)).toBe('would-match');
        initial.turn.seal();
        expect(decide(peer)).toBe('deny');
      },
    );
  },
  90000,
);

test('the assigned connection still needs the generic agent SAN', async () => {
  const initial = owner();
  const uri = 'spiffe://oldschool.lolwtf.ca/smoke';
  await withPeer(uri, (peer) =>
    shadowSession(
      initial,
      () => initial,
      () => ({
        claimUID: 'claim',
        workerUID: 'worker',
        uid: 'pod',
        target: { pod: 'assigned', sandbox: 'worker' },
        uri,
      }),
      (_, run) => run(peer),
      async (decide) => {
        expect(decide(peer)).toBe('deny');
      },
    ),
  );
});
