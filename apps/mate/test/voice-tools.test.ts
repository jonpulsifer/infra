import { describe, expect, test } from 'bun:test';
import { Type } from 'typebox';
import type { BridgedTool } from '../src/brain-inputs.ts';
import {
  LEETIFY_MATCH_TOOL,
  LEETIFY_MATCHES_TOOL,
  LEETIFY_PROFILE_TOOL,
  LeetifyClient,
} from '../src/leetify.ts';
import type { RecallSource } from '../src/recall.ts';
import { voiceDefaults } from '../src/settings.ts';
import type { ThreadState } from '../src/threads.ts';
import {
  CANCEL_TIMER_TOOL,
  CHANNEL_MEMBERS_TOOL,
  CURRENT_TIME_TOOL,
  executeVoiceTool,
  GITHUB_PR_STATUS_TOOL,
  ROLL_OR_PICK_TOOL,
  SET_TIMER_TOOL,
  START_TASK_TOOL,
  TASK_STATUS_TOOL,
  VOICE_TOOL_OUTPUT_MAX,
  VoiceTimers,
  type VoiceToolContext,
  voiceTools,
} from '../src/voice-tools.ts';
import type { RepoReader } from '../src/wakes.ts';
import { FakeClock, RecordingLog } from './support.ts';

function harness(options: { recall?: RecallSource | null } = {}) {
  const started: string[] = [];
  const states = new Map<string, ThreadState>();
  const results: ((result: string | null) => void)[] = [];
  let heard = '';
  const context: VoiceToolContext = {
    lastHeard: () => heard,
    started: [],
  };
  const tools = voiceTools(
    {
      startTask: async (task, result) => {
        results.push(result);
        started.push(task);
        const key = `k${started.length}`;
        states.set(key, 'turn');
        return key;
      },
      threadState: (key) => states.get(key),
      recall: options.recall ?? null,
      now: () => 1_000,
      people: async () => '- the owner',
    },
    context,
  );
  const tool = (name: string) => {
    const found = tools.find((one) => one.name === name);
    if (!found) throw new Error(`no ${name}`);
    return found;
  };
  return {
    tools,
    tool,
    started,
    states,
    results,
    context,
    say: (words: string) => {
      heard = words;
    },
  };
}

describe('the voice tools', () => {
  test.each([true, false])(
    'strict task confirmation binds a single task and expires (realtime=%s)',
    async (realtime) => {
      let heard = 'yes';
      let now = 0;
      let epoch = 0;
      const started: string[] = [];
      const tools = voiceTools(
        {
          realtime,
          voicePolicy: () => ({ ...voiceDefaults, voiceConfirmTasks: true }),
          privacyEpoch: () => epoch,
          now: () => now,
          people: async () => '',
          recall: null,
          threadState: () => undefined,
          startTask: async (task) => {
            started.push(task);
            return 'key';
          },
        },
        { lastHeard: () => heard, started: [] },
      );
      const run = (task: string) =>
        tools
          .find((t) => t.name === START_TASK_TOOL)!
          .execute({ task, readOnly: true });
      const challenge = async (task: string) => {
        const result = await run(task);
        expect(result).toContain('Not started yet');
        heard = result.match(/confirm \d{4}/)![0];
      };
      await challenge('check');
      await challenge('change');
      epoch++;
      await challenge('change');
      now = 60_001;
      await challenge('change');
      expect(started).toEqual([]);
      await run('change');
      await challenge('change');
      expect(started).toEqual(['change']);
    },
  );

  test('policy narrows discovery and blocks stale cached tools when permissions or channel change', async () => {
    const policy = { ...voiceDefaults };
    let shared = false;
    const build = () =>
      voiceTools(
        {
          voicePolicy: () => policy,
          shared: () => shared,
          now: () => 0,
          people: async () => '',
          recall: null,
          threadState: () => undefined,
          startTask: async () => 'key',
          github: { read: async <T>() => [] as T },
          mcpTools: [
            {
              name: 'weather',
              voice: true,
              description: 'weather',
              parameters: Type.Object({}),
              replay: 'unsafe',
              execute: async () => ({ output: [] }),
            },
          ],
          allowsMcp: () => true,
        },
        { lastHeard: () => '', started: [] },
      );
    const cached = build();
    const execute = (name: string) =>
      cached
        .find((t) => t.name === name)!
        .execute({ task: 'test', readOnly: true });
    shared = true;
    expect(await execute(START_TASK_TOOL)).toContain('Disabled');
    expect(await execute(GITHUB_PR_STATUS_TOOL)).toContain('Disabled');
    expect(await execute(CURRENT_TIME_TOOL)).toContain('UTC');
    shared = false;
    policy.voicePrivateLookupsDisabled = true;
    policy.voiceDelegationDisabled = true;
    policy.voiceMcpDisabled = true;
    for (const name of [
      START_TASK_TOOL,
      TASK_STATUS_TOOL,
      GITHUB_PR_STATUS_TOOL,
      'weather',
    ]) {
      expect(build().some((t) => t.name === name)).toBe(false);
      expect(await execute(name)).toContain('Disabled');
    }
    policy.voiceSharedToolsDisabled = true;
    expect(await execute(CURRENT_TIME_TOOL)).toContain('UTC');
    shared = true;
    expect(await execute(CURRENT_TIME_TOOL)).toContain('Disabled');
    shared = false;
    policy.voiceToolsDisabled = true;
    expect(build()).toEqual([]);
    expect(await execute(CURRENT_TIME_TOOL)).toContain('Disabled');
  });
  test('start_task records the task first, then starts it once the owner said yes', async () => {
    const h = harness();
    const start = h.tool(START_TASK_TOOL);
    expect(start.sideEffect).toBe(true);
    const first = await start.execute({ task: 'rotate the mate token' });
    expect(first).toContain('Not started yet');
    expect(first).toContain('rotate the mate token');
    expect(h.started).toEqual([]);
    h.say('no, leave it');
    expect(await start.execute({ task: 'rotate the mate token' })).toContain(
      'Not started yet',
    );
    h.say('yes please');
    const second = await start.execute({ task: 'rotate the token' });
    expect(second).toContain('Started');
    expect(h.started).toEqual(['rotate the mate token']);
    expect(h.context.started.map((t) => t.key)).toEqual(['k1']);
    expect(await start.execute({ task: 'another' })).toContain(
      'Not started yet',
    );
  });

  test('a read-only task starts at once, with no read-back', async () => {
    const h = harness();
    const start = h.tool(START_TASK_TOOL);
    expect(
      await start.execute({
        task: 'see whether the backups ran',
        readOnly: true,
      }),
    ).toContain('Started');
    expect(h.started).toEqual(['see whether the backups ran']);
    expect(
      await start.execute({ task: 'rotate the key', readOnly: false }),
    ).toContain('Not started yet');
  });

  test('start_task reports a thread that could not start', async () => {
    const context: VoiceToolContext = {
      lastHeard: () => 'yes',
      started: [],
    };
    const [start] = voiceTools(
      {
        startTask: async () => {
          throw new Error('the call has no text channel');
        },
        threadState: () => undefined,
        recall: null,
        now: () => 0,
        people: async () => '- the owner',
      },
      context,
    );
    if (!start) throw new Error('no tool');
    await start.execute({ task: 'x' });
    expect(await start.execute({ task: 'x' })).toContain(
      'could not be started',
    );
    expect(context.started).toEqual([]);
  });

  test('task_status names each task and whether it still runs', async () => {
    const h = harness();
    const status = h.tool(TASK_STATUS_TOOL);
    expect(status.sideEffect).toBe(false);
    expect(await status.execute({})).toContain('No work');
    const start = h.tool(START_TASK_TOOL);
    await start.execute({ task: 'check the backups' });
    h.say('yes');
    await start.execute({ task: 'check the backups' });
    expect(await status.execute({})).toBe(
      '- "check the backups": still running',
    );
    h.states.set('k1', 'idle');
    expect(await status.execute({})).toBe('- "check the backups": finished');
  });

  test('task_status uses each task’s own result even when another turn is running', async () => {
    const h = harness();
    await h
      .tool(START_TASK_TOOL)
      .execute({ task: 'check Halifax weather', readOnly: true });
    expect(await h.tool(TASK_STATUS_TOOL).execute({})).toContain(
      'still running',
    );
    h.results[0]?.('Halifax is 2°C, gusting to 55 km/h.');
    expect(await h.tool(TASK_STATUS_TOOL).execute({})).toBe(
      '- "check Halifax weather": finished — Halifax is 2°C, gusting to 55 km/h.',
    );
  });

  test('recall tools come along when Crew has a store, answering in text', async () => {
    const recall: RecallSource = {
      threads: async () => [
        {
          key: 'discord:1',
          channel: 'discord',
          profile: 'operator',
          turns: 2,
          updatedAt: 500,
          title: 'fix the fence',
        },
      ],
      messages: async () => null,
    };
    const h = harness({ recall });
    expect(h.tools.map((t) => t.name)).toEqual([
      START_TASK_TOOL,
      TASK_STATUS_TOOL,
      CHANNEL_MEMBERS_TOOL,
      CURRENT_TIME_TOOL,
      ROLL_OR_PICK_TOOL,
      'recall_threads',
      'recall_thread',
    ]);
    const list = await h.tool('recall_threads').execute({
      since: '1970-01-01T00:00:00Z',
    });
    expect(list).toContain('fix the fence');
    expect(h.tool('recall_threads').sideEffect).toBe(false);
  });

  test('realtime mode starts tasks directly, formats time, picks drops, runs timers, checks PRs, and bridges MCP tools', async () => {
    const clock = new FakeClock(Date.parse('2026-12-05T22:00:00Z'));
    const fired: string[] = [];
    const timers = new VoiceTimers(clock, (label) => fired.push(label));
    const started: string[] = [];
    const github: RepoReader = {
      read: async <T>(path: string): Promise<T> => {
        if (path.startsWith('/pulls?')) {
          return [
            {
              number: 42,
              title: 'fix realtime voice',
              state: 'open',
              draft: false,
              user: { login: 'jonpulsifer' },
            },
          ] as T;
        }
        if (path === '/pulls/42') {
          return {
            number: 42,
            title: 'fix realtime voice',
            state: 'open',
            draft: false,
            merged: false,
            head: { sha: 'abcdef123456' },
          } as T;
        }
        return {
          workflow_runs: [
            { name: 'ci', status: 'completed', conclusion: 'success' },
            { name: 'lint', status: 'completed', conclusion: 'failure' },
          ],
        } as T;
      },
    };
    let allowed = true;
    const mcpTools: BridgedTool[] = [
      {
        name: 'weather_current',
        voice: true,
        description: 'Current weather',
        parameters: Type.Object({}),
        replay: 'unsafe',
        execute: async () => ({
          output: [{ type: 'text', text: 'Halifax: -2 C, clear.' }],
        }),
      },
      {
        name: 'kthx_list_apps',
        description: 'List kthx apps',
        parameters: Type.Object({}),
        replay: 'unsafe',
        execute: async () => ({
          output: [
            { type: 'text', text: 'x'.repeat(VOICE_TOOL_OUTPUT_MAX + 50) },
          ],
        }),
      },
    ];
    const leetify = new LeetifyClient({
      api: 'https://leetify.test',
      readKey: async () => 'k',
      fetchImpl: (async () =>
        Response.json({
          name: 'Jon',
          privacy_mode: 'public',
          winrate: 0.55,
          total_matches: 100,
          ranks: { premier: 19000 },
        })) as unknown as typeof fetch,
    });
    const tools = voiceTools(
      {
        ownerName: 'Jon',
        realtime: true,
        startTask: async (task) => {
          started.push(task);
          return 'k1';
        },
        threadState: () => 'turn',
        recall: null,
        now: () => clock.now(),
        people: async () => '- Jon (owner)',
        timers,
        github,
        leetify,
        mcpTools,
        allowsMcp: () => allowed,
      },
      { lastHeard: () => 'do something', started: [] },
    );
    const byName = (name: string) => {
      const found = tools.find((one) => one.name === name);
      if (!found) throw new Error(`missing ${name}`);
      return found;
    };

    const startRes = await byName(START_TASK_TOOL).execute({
      task: 'deploy the change',
    });
    expect(startRes).toContain('Started in the background thread');
    expect(started).toEqual(['deploy the change']);

    expect(await byName(CURRENT_TIME_TOOL).execute({})).toContain(
      'America/Halifax',
    );
    expect(
      await byName(ROLL_OR_PICK_TOOL).execute({
        options: ['Superstore', 'Storage Town'],
      }),
    ).toMatch(/^Picked: (Superstore|Storage Town)\.$/);
    expect(await byName(ROLL_OR_PICK_TOOL).execute({ dice: '2d6' })).toMatch(
      /^Rolled 2d6: \d+ \+ \d+ = \d+\.$/,
    );

    expect(
      await byName(SET_TIMER_TOOL).execute({ seconds: 30, label: 'rotate' }),
    ).toBe('Timer "rotate" set for 30s.');
    await clock.advance(30_000);
    expect(fired).toEqual(['rotate']);
    expect(
      await byName(SET_TIMER_TOOL).execute({ seconds: 60, label: 'smoke' }),
    ).toBe('Timer "smoke" set for 1m.');
    expect(await byName(CANCEL_TIMER_TOOL).execute({ label: 'smoke' })).toBe(
      'Cancelled timer "smoke".',
    );

    expect(await byName(GITHUB_PR_STATUS_TOOL).execute({})).toContain('#42');
    expect(await byName(GITHUB_PR_STATUS_TOOL).execute({ pr: 42 })).toContain(
      '1 passed, 1 failed (lint)',
    );

    expect(byName(START_TASK_TOOL).description).toContain('IP address');
    expect(byName(START_TASK_TOOL).description).toContain('kthx app');
    expect(byName('weather_current').scope).toBe('room');
    expect(byName(LEETIFY_PROFILE_TOOL).scope).toBe('room');
    expect(byName(LEETIFY_MATCHES_TOOL).scope).toBe('room');
    expect(byName(LEETIFY_MATCH_TOOL).scope).toBe('room');
    expect(
      await byName(LEETIFY_PROFILE_TOOL).execute({ steam64Id: '765' }),
    ).toContain('Premier 19000');
    expect(tools.find((one) => one.name === 'kthx_list_apps')).toBeUndefined();
    expect(await byName('weather_current').execute({})).toBe(
      'Halifax: -2 C, clear.',
    );
    allowed = false;
    await expect(byName('weather_current').execute({})).rejects.toThrow(
      /revoked/,
    );
    timers.stop();
  });

  test('executeVoiceTool logs the error reason when a tool throws', async () => {
    const log = new RecordingLog();
    const out = await executeVoiceTool(
      [
        {
          name: 'leetify_profile',
          description: 'Leetify',
          parameters: Type.Object({}),
          sideEffect: false,
          execute: async () => {
            throw new Error('Provide steam64Id or id.');
          },
        },
      ],
      'leetify_profile',
      {},
      log,
    );
    expect(out).toBe('leetify_profile failed: Provide steam64Id or id.');
    expect(log.of('voice realtime: tool')[0]?.fields).toEqual({
      name: 'leetify_profile',
      isError: true,
      error: 'Provide steam64Id or id.',
    });
  });
});
