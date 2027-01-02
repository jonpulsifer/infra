import { describe, expect, test } from 'bun:test';
import {
  DEFAULT_MAX_TEAM_HOPS,
  extractMentions,
  teamTools,
} from '../src/team.ts';
import { MemoryTeamStore } from '../src/team-store.ts';
import {
  ALERTMANAGER_HOOK_PATH,
  GITHUB_HOOK_PATH,
  handleAlertmanagerWebhook,
  handleGithubWebhook,
} from '../src/triggers.ts';
import { FIXTURE_PROFILES } from './fixtures-profiles.ts';

const OWNER = FIXTURE_PROFILES.get('operator')!;
const MEMBER = FIXTURE_PROFILES.get('investigator')!;

describe('MemoryTeamStore and peer teamTools', () => {
  test('atomically claims open tasks and deduplicates open keys', async () => {
    const store = new MemoryTeamStore();
    const task = await store.createTask({
      title: 'Fix DNS',
      createdBy: 'lead',
      dedupeKey: 'alert:dns-1',
    });

    expect(await store.findOpenTaskByDedupeKey('alert:dns-1')).toMatchObject({
      id: task.id,
    });

    const [a, b] = await Promise.all([
      store.claimTask(task.id, 'sre'),
      store.claimTask(task.id, 'builder'),
    ]);
    expect([a, b].filter(Boolean)).toHaveLength(1);

    await store.updateTask(task.id, { status: 'done' });
    expect(await store.findOpenTaskByDedupeKey('alert:dns-1')).toBeNull();
  });

  test('enforces mention wakes, hop limit, member-cannot-wake-owner guard, and blocking human questions', async () => {
    const store = new MemoryTeamStore();
    const profiles = new Map([
      ['owner-agent', OWNER],
      ['peer-agent', MEMBER],
      ['member-agent', MEMBER],
    ]);
    const woke: string[] = [];

    expect(extractMentions('ping @Peer-Agent and @sre', ['lead'])).toEqual([
      'lead',
      'peer-agent',
      'sre',
    ]);

    const memberTools = new Map(
      teamTools({
        store,
        callerAgentId: 'member-agent',
        callerProfile: MEMBER,
        profiles,
        onWake: (ev) => {
          woke.push(ev.targetAgentId);
        },
      }).map((t) => [t.name, t]),
    );

    await expect(
      memberTools
        .get('team_post')!
        .execute(
          { body: '@owner-agent please merge' } as never,
          {} as never,
          undefined as never,
        ),
    ).rejects.toThrow('member agent cannot wake owner-tier agent');

    const task = await store.createTask({
      title: 'Investigate latency',
      createdBy: 'member-agent',
    });
    const okPost = await memberTools
      .get('team_post')!
      .execute(
        { task_id: task.id, body: '@peer-agent take a look' } as never,
        {} as never,
        undefined as never,
      );
    expect(
      JSON.parse((okPost.output![0] as { text: string }).text).woke,
    ).toEqual(['peer-agent']);
    expect(woke).toEqual(['peer-agent']);

    await store.updateTask(task.id, { hopCount: DEFAULT_MAX_TEAM_HOPS });
    const capped = await memberTools
      .get('team_post')!
      .execute(
        { task_id: task.id, body: '@peer-agent again' } as never,
        {} as never,
        undefined as never,
      );
    expect(
      JSON.parse((capped.output![0] as { text: string }).text).skippedHopLimit,
    ).toEqual(['peer-agent']);

    await expect(
      memberTools
        .get('team_spawn_sandbox')!
        .execute(
          { purpose: 'host shell', host: 'forge' } as never,
          {} as never,
          undefined as never,
        ),
    ).rejects.toThrow('only owner-tier agents');

    await memberTools.get('team_ask_human')!.execute(
      {
        task_id: task.id,
        summary: 'Approve restart?',
        options: ['yes', 'no'],
      } as never,
      {} as never,
      undefined as never,
    );
    expect((await store.getTask(task.id))?.status).toBe('blocked');
  });
});

describe('Alertmanager and GitHub webhook triggers', () => {
  test('enforces bearer auth, deduplicates firing alerts, resolves them, and creates PR/CI tasks', async () => {
    const store = new MemoryTeamStore();
    const wakes: string[] = [];
    const deps = {
      store,
      token: 'hook-token',
      onWake: (ev: { targetAgentId: string }) => {
        wakes.push(ev.targetAgentId);
      },
    };

    const unauth = await handleAlertmanagerWebhook(
      new Request(`http://localhost${ALERTMANAGER_HOOK_PATH}`, {
        method: 'POST',
        body: '{}',
      }),
      deps,
    );
    expect(unauth.status).toBe(401);

    const payload = {
      status: 'firing',
      alerts: [
        {
          status: 'firing',
          fingerprint: 'fp-1',
          labels: { alertname: 'HighCPU', namespace: 'crew' },
          annotations: { description: 'CPU above 90%' },
        },
      ],
    };
    const first = await handleAlertmanagerWebhook(
      new Request(`http://localhost${ALERTMANAGER_HOOK_PATH}`, {
        method: 'POST',
        headers: { authorization: 'Bearer hook-token' },
        body: JSON.stringify(payload),
      }),
      deps,
    );
    expect((await first.json()).created).toHaveLength(1);

    const dup = await handleAlertmanagerWebhook(
      new Request(`http://localhost${ALERTMANAGER_HOOK_PATH}`, {
        method: 'POST',
        headers: { authorization: 'Bearer hook-token' },
        body: JSON.stringify(payload),
      }),
      deps,
    );
    expect((await dup.json()).deduplicated).toHaveLength(1);

    await handleAlertmanagerWebhook(
      new Request(`http://localhost${ALERTMANAGER_HOOK_PATH}`, {
        method: 'POST',
        headers: { authorization: 'Bearer hook-token' },
        body: JSON.stringify({
          alerts: [
            {
              status: 'resolved',
              fingerprint: 'fp-1',
              labels: { alertname: 'HighCPU', namespace: 'crew' },
            },
          ],
        }),
      }),
      deps,
    );
    const tasks = await store.listTasks();
    expect(tasks[0]?.status).toBe('done');

    const pr = await handleGithubWebhook(
      new Request(`http://localhost${GITHUB_HOOK_PATH}`, {
        method: 'POST',
        headers: {
          authorization: 'Bearer hook-token',
          'x-github-event': 'pull_request',
        },
        body: JSON.stringify({
          action: 'opened',
          repository: { full_name: 'jonpulsifer/infra' },
          pull_request: {
            number: 42,
            title: 'Ship it',
            html_url: 'https://example.com/pr/42',
          },
        }),
      }),
      deps,
    );
    expect((await pr.json()).created).toHaveLength(1);

    const ci = await handleGithubWebhook(
      new Request(`http://localhost${GITHUB_HOOK_PATH}`, {
        method: 'POST',
        headers: {
          authorization: 'Bearer hook-token',
          'x-github-event': 'workflow_run',
        },
        body: JSON.stringify({
          repository: { full_name: 'jonpulsifer/infra' },
          workflow_run: {
            name: 'CI',
            conclusion: 'failure',
            head_branch: 'feat/x',
          },
        }),
      }),
      deps,
    );
    expect((await ci.json()).created).toHaveLength(1);
    expect(wakes).toEqual(['sre', 'reviewer', 'builder']);
  });
});
