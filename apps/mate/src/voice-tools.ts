import { randomInt } from 'node:crypto';
import {
  BACKGROUND_CONTEXT,
  withAbortSignal,
} from '@earendil-works/chord/context';
import type { ToolRegistration } from '@earendil-works/pi-durable';
import type { RealtimeToolDefinition } from '@repo/mate-voice-speech';
import { type Static, type TSchema, Type } from 'typebox';
import type { BridgedTool } from './brain-inputs.ts';
import type { Clock, Handle } from './clock.ts';
import {
  LEETIFY_MATCH_TOOL,
  LEETIFY_MATCHES_TOOL,
  LEETIFY_PROFILE_TOOL,
  type LeetifyClient,
} from './leetify.ts';
import { type Log, plain } from './log.ts';
import type { RecallSource } from './recall.ts';
import { recallTools } from './recall.ts';
import type { VoicePolicy } from './settings.ts';
import type { ThreadState } from './threads.ts';
import { formatVoiceList, resolveVoice, type VoiceOption } from './voices.ts';
import type { RepoReader } from './wakes.ts';

export const START_TASK_TOOL = 'start_task';
export const TASK_STATUS_TOOL = 'task_status';
export const CHANNEL_MEMBERS_TOOL = 'channel_members';
export const CURRENT_TIME_TOOL = 'current_time';
export const ROLL_OR_PICK_TOOL = 'roll_or_pick';
export const SET_TIMER_TOOL = 'set_timer';
export const CANCEL_TIMER_TOOL = 'cancel_timer';
export const GITHUB_PR_STATUS_TOOL = 'github_pr_status';
export const SWITCH_VOICE_TOOL = 'switch_voice';
export const VOICE_TOOL_OUTPUT_MAX = 3_000;
export const MAX_VOICE_TIMERS = 5;

const MCP_CALL_TIMEOUT_MS = 15_000;
const TIMER_MIN_SECONDS = 5;
const TIMER_MAX_SECONDS = 7_200;
const TIMER_LABEL_MAX = 80;
const DICE_PATTERN = /^(\d{1,2})?d(\d{1,4})$/i;
const YES =
  /^(yes|yeah|yep|yup|do it|go ahead|go for it|sure|confirm|confirmed|please do|ok|okay)\b/i;

export type VoiceToolScope = 'room' | 'private';

export interface VoiceTool<TParameters extends TSchema = TSchema> {
  readonly name: string;
  readonly description: string;
  readonly parameters: TParameters;
  readonly sideEffect: boolean;
  available?(): boolean;
  readonly scope?: VoiceToolScope;
  execute(args: Static<TParameters>): Promise<string>;
}

export interface StartedTask {
  readonly key: string;
  readonly task: string;
  result: string | null | undefined;
}

export interface VoiceWork {
  voicePolicy?: () => VoicePolicy;
  privacyEpoch?: () => number;
  shared?: () => boolean;
  startTask?: (
    task: string,
    onResult: (result: string | null) => void,
  ) => Promise<string>;
  threadState(key: string): ThreadState | undefined;
  recall: RecallSource | null;
  now(): number;
  people(): Promise<string>;
  ownerName?: string;
  realtime?: boolean;
  mcpTools?: readonly BridgedTool[];
  allowsMcp?(name: string): boolean;
  github?: RepoReader | null;
  leetify?: LeetifyClient | null;
  timers?: VoiceTimers | null;
  voices?: readonly VoiceOption[];
  defaultVoiceId?: string;
  switchVoice?: (voice: VoiceOption) => Promise<string> | string;
}

export interface VoiceToolContext {
  lastHeard(): string;
  started: StartedTask[];
  settled?(task: string, result: string): void;
}

function formatSeconds(seconds: number): string {
  const hrs = Math.floor(seconds / 3_600);
  const mins = Math.floor((seconds % 3_600) / 60);
  const secs = seconds % 60;
  const parts = [
    hrs > 0 ? `${hrs}h` : '',
    mins > 0 ? `${mins}m` : '',
    secs > 0 || (hrs === 0 && mins === 0) ? `${secs}s` : '',
  ].filter(Boolean);
  return parts.join(' ');
}

export class VoiceTimers {
  private readonly active = new Map<
    string,
    { label: string; dueAt: number; handle: Handle }
  >();

  constructor(
    private readonly clock: Clock,
    private readonly onFire: (label: string) => void,
  ) {}

  get size(): number {
    return this.active.size;
  }

  schedule(seconds: number, label: string): string {
    const clean = label.replace(/\s+/g, ' ').trim().slice(0, TIMER_LABEL_MAX);
    if (!clean) return 'Give the timer a short label.';
    if (
      !Number.isInteger(seconds) ||
      seconds < TIMER_MIN_SECONDS ||
      seconds > TIMER_MAX_SECONDS
    ) {
      return `Timer duration must be between ${TIMER_MIN_SECONDS} seconds and ${TIMER_MAX_SECONDS / 3_600} hours.`;
    }
    const key = clean.toLowerCase();
    const existing = this.active.get(key);
    if (existing) {
      this.clock.cancel(existing.handle);
      this.active.delete(key);
    } else if (this.active.size >= MAX_VOICE_TIMERS) {
      return `At most ${MAX_VOICE_TIMERS} timers can run at once.`;
    }
    const handle = this.clock.after(seconds * 1_000, () => {
      this.active.delete(key);
      this.onFire(clean);
    });
    this.active.set(key, {
      label: clean,
      dueAt: this.clock.now() + seconds * 1_000,
      handle,
    });
    return `Timer "${clean}" set for ${formatSeconds(seconds)}.`;
  }

  cancel(label?: string): string {
    if (this.active.size === 0) return 'No timers are running.';
    const needle = label?.trim().toLowerCase();
    if (!needle) {
      const count = this.active.size;
      for (const entry of this.active.values()) {
        this.clock.cancel(entry.handle);
      }
      this.active.clear();
      return `Cancelled ${count} timer${count === 1 ? '' : 's'}.`;
    }
    const exact = this.active.get(needle);
    if (exact) {
      this.clock.cancel(exact.handle);
      this.active.delete(needle);
      return `Cancelled timer "${exact.label}".`;
    }
    const matches = [...this.active.entries()].filter(([key]) =>
      key.includes(needle),
    );
    if (matches.length === 1) {
      const [key, entry] = matches[0]!;
      this.clock.cancel(entry.handle);
      this.active.delete(key);
      return `Cancelled timer "${entry.label}".`;
    }
    const names = [...this.active.values()].map((entry) => entry.label);
    return `No single timer matched "${label?.trim()}". Active: ${names.join(', ')}.`;
  }

  stop(): void {
    for (const entry of this.active.values()) {
      this.clock.cancel(entry.handle);
    }
    this.active.clear();
  }
}

const START_PARAMETERS = Type.Object({
  task: Type.String({
    description:
      'The work, in the caller’s own words, as the opening message of a text thread.',
  }),
  readOnly: Type.Optional(
    Type.Boolean({
      description:
        'True when the task only looks things up and reports, changing nothing.',
    }),
  ),
});

const STATUS_PARAMETERS = Type.Object({});

const TIME_PARAMETERS = Type.Object({
  timeZone: Type.Optional(
    Type.String({
      description:
        'Optional IANA time zone such as America/Halifax or UTC. Defaults to America/Halifax.',
    }),
  ),
});

const ROLL_PARAMETERS = Type.Object({
  options: Type.Optional(
    Type.Array(Type.String(), {
      minItems: 2,
      maxItems: 30,
      description:
        'Choices to pick randomly from, such as Verdansk drop spots or CS2 maps.',
    }),
  ),
  count: Type.Optional(
    Type.Integer({
      minimum: 1,
      maximum: 5,
      description: 'How many distinct choices to pick; defaults to 1.',
    }),
  ),
  dice: Type.Optional(
    Type.String({
      description: 'Dice expression such as d20, 2d6, or 1d100.',
    }),
  ),
  coin: Type.Optional(
    Type.Boolean({
      description: 'True to flip a coin.',
    }),
  ),
});

const SET_TIMER_PARAMETERS = Type.Object({
  seconds: Type.Integer({
    minimum: TIMER_MIN_SECONDS,
    maximum: TIMER_MAX_SECONDS,
    description: 'Seconds until the timer fires (5 to 7200).',
  }),
  label: Type.String({
    description: 'Short label for the timer, such as "rotate" or "pizza".',
  }),
});

const CANCEL_TIMER_PARAMETERS = Type.Object({
  label: Type.Optional(
    Type.String({
      description: 'Label of the timer to cancel, or omit to cancel all.',
    }),
  ),
});

const PR_STATUS_PARAMETERS = Type.Object({
  pr: Type.Optional(
    Type.Integer({
      minimum: 1,
      description:
        'Pull request number. Omit to list the latest open pull requests.',
    }),
  ),
});

const LEETIFY_PLAYER_PARAMETERS = Type.Object({
  steam64Id: Type.Optional(
    Type.String({
      description:
        'Player in any usual form: Steam64 ID, Steam32/account ID, STEAM_0:y:z, [U:1:n], a vanity name, or a steamcommunity.com profile URL.',
    }),
  ),
  id: Type.Optional(
    Type.String({
      description: 'Leetify User ID when Steam64 ID is not known.',
    }),
  ),
});

const LEETIFY_MATCHES_PARAMETERS = Type.Object({
  steam64Id: Type.Optional(
    Type.String({
      description:
        'Player in any usual form: Steam64 ID, Steam32/account ID, STEAM_0:y:z, [U:1:n], a vanity name, or a steamcommunity.com profile URL.',
    }),
  ),
  id: Type.Optional(
    Type.String({
      description: 'Leetify User ID when Steam64 ID is not known.',
    }),
  ),
  limit: Type.Optional(
    Type.Integer({
      minimum: 1,
      maximum: 10,
      description: 'Number of recent matches to show (defaults to 5).',
    }),
  ),
});

const LEETIFY_MATCH_PARAMETERS = Type.Object({
  gameId: Type.Optional(
    Type.String({
      description: 'Leetify game ID from recent matches.',
    }),
  ),
  dataSource: Type.Optional(
    Type.String({
      description: 'Match data source such as faceit or matchmaking.',
    }),
  ),
  dataSourceId: Type.Optional(
    Type.String({
      description: 'Platform match ID when using dataSource.',
    }),
  ),
  steam64Id: Type.Optional(
    Type.String({
      description:
        'Optional player to focus stats on: Steam64, Steam32, STEAM_0:y:z, vanity name, or profile URL.',
    }),
  ),
});

interface PullSummary {
  number?: number;
  title?: string;
  state?: string;
  draft?: boolean;
  merged?: boolean;
  user?: { login?: string };
  head?: { sha?: string };
}

interface WorkflowRuns {
  workflow_runs?: {
    name?: string;
    status?: string;
    conclusion?: string | null;
  }[];
}

function state(work: VoiceWork, task: StartedTask): string {
  const s = work.threadState(task.key);
  if (s === 'turn' || s === 'opening' || s === 'waiting')
    return 'still running';
  if (s === 'idle' || s === 'closed' || s === 'releasing') return 'finished';
  if (s === undefined) return 'finished';
  return s;
}

function clip(text: string, max = 80): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

function clipOutput(text: string, max = VOICE_TOOL_OUTPUT_MAX): string {
  const trimmed = text.trim();
  if (trimmed.length <= max) return trimmed;
  return `${trimmed.slice(0, max - 1)}…`;
}

function pickRandom(items: readonly string[], count: number): string[] {
  const pool = [...items];
  const picks: string[] = [];
  const limit = Math.min(count, pool.length);
  for (let i = 0; i < limit; i++) {
    const idx = randomInt(pool.length);
    picks.push(pool.splice(idx, 1)[0]!);
  }
  return picks;
}

function rollDice(expr: string): string {
  const match = DICE_PATTERN.exec(expr.trim());
  if (!match) return `Could not parse dice "${expr}". Use something like 2d6.`;
  const count = match[1] ? Number(match[1]) : 1;
  const sides = Number(match[2]);
  if (count < 1 || count > 20 || sides < 2 || sides > 1_000) {
    return 'Dice must be 1-20 dice with 2-1000 sides.';
  }
  const rolls = Array.from({ length: count }, () => randomInt(1, sides + 1));
  if (count === 1) return `Rolled d${sides}: ${rolls[0]}.`;
  const sum = rolls.reduce((acc, n) => acc + n, 0);
  return `Rolled ${count}d${sides}: ${rolls.join(' + ')} = ${sum}.`;
}

async function readPullStatus(
  github: RepoReader,
  pr?: number,
): Promise<string> {
  if (pr === undefined) {
    const pulls = await github.read<PullSummary[]>(
      '/pulls?state=open&per_page=10',
    );
    if (pulls.length === 0) return 'There are no open pull requests.';
    return pulls
      .slice(0, 10)
      .map((item) => {
        const tag = item.draft ? 'draft' : (item.state ?? 'open');
        const by = item.user?.login ? ` by ${item.user.login}` : '';
        return `#${item.number ?? '?'}: ${clip(item.title ?? 'untitled', 70)} (${tag}${by})`;
      })
      .join('\n');
  }
  const pull = await github.read<PullSummary>(`/pulls/${pr}`);
  const title = clip(pull.title ?? 'untitled', 80);
  if (pull.merged) return `PR #${pr} "${title}" is merged.`;
  if (pull.state === 'closed') {
    return `PR #${pr} "${title}" is closed without merging.`;
  }
  const sha = pull.head?.sha;
  const tag = pull.draft ? 'draft' : (pull.state ?? 'open');
  if (!sha) return `PR #${pr} "${title}" is ${tag}.`;
  const { workflow_runs: runs = [] } = await github.read<WorkflowRuns>(
    `/actions/runs?head_sha=${sha}&per_page=100`,
  );
  if (runs.length === 0) {
    return `PR #${pr} "${title}" (${tag}) has no Actions runs on ${sha.slice(0, 7)}.`;
  }
  const running = runs.filter((run) => run.status !== 'completed').length;
  const failed = runs
    .filter(
      (run) =>
        run.status === 'completed' &&
        !['success', 'skipped', 'neutral'].includes(run.conclusion ?? ''),
    )
    .map((run) => run.name ?? 'unnamed');
  const passed = runs.length - running - failed.length;
  const bits = [
    passed > 0 ? `${passed} passed` : '',
    running > 0 ? `${running} running` : '',
    failed.length > 0
      ? `${failed.length} failed (${failed.slice(0, 4).join(', ')})`
      : '',
  ].filter(Boolean);
  return `PR #${pr} "${title}" (${tag}): ${bits.join(', ')}.`;
}

export function switchVoiceTool(
  voices: readonly VoiceOption[],
  switchVoice: (voice: VoiceOption) => Promise<string> | string,
  defaultVoiceId?: string,
): VoiceTool {
  const parameters = Type.Object({
    voice: Type.String({
      description: `Voice name or id to switch to: ${voices.map((v) => v.id).join(', ')}.`,
    }),
  });
  const tool: VoiceTool<typeof parameters> = {
    name: SWITCH_VOICE_TOOL,
    description: `Switch the speaking voice immediately for this call. Available voices: ${formatVoiceList(voices)}. Call this right away whenever anyone asks to switch voices, change voices, or speak as one of these voices.`,
    parameters,
    sideEffect: true,
    scope: 'room',
    execute: async ({ voice }) => {
      const found = resolveVoice(voices, voice, defaultVoiceId);
      if (!found) {
        return `Unknown voice "${voice.trim()}". Available voices: ${formatVoiceList(voices)}.`;
      }
      return await switchVoice(found);
    },
  };
  return tool as VoiceTool;
}

export function voiceTools(
  work: VoiceWork,
  context: VoiceToolContext,
): VoiceTool[] {
  const who = work.ownerName?.trim() || 'the owner';
  const realtime = work.realtime === true;
  let pending: string | null = null;
  const tools: VoiceTool[] = [];

  let challenge:
    | { task: string; code: string; expires: number; epoch?: number }
    | undefined;

  if (work.startTask) {
    const startTask = work.startTask;
    const start: VoiceTool<typeof START_PARAMETERS> = {
      name: START_TASK_TOOL,
      description: work.voicePolicy?.().voiceConfirmTasks
        ? 'Request a task in the text thread. Read back the task and request the exact confirmation phrase returned by the tool. Retry with the identical task only after confirmation.'
        : realtime
          ? 'Delegate any homelab, infrastructure, cluster, pod, host, IP address, system spec, NetBox, DNS, Flux, logs, kthx app, repo, code, PR, or investigation request to the full sandbox agent (bash, kubectl on folly and offsite, ssh, git, GitHub, NetBox, kthx, and all repo skills). Call this immediately whenever the caller asks for real data or action not covered by a direct quick tool. Never ask permission first unless the request is clearly destructive or irreversible. The result is read aloud when it finishes.'
          : "Start work in the call's text thread using the available tools. A read-only task (readOnly true: look something up, check, report) starts at once. Anything that changes something is read back first: the first call only records the task, you read it back in one sentence and ask for a yes, and the work starts on a second call after a yes. The result is announced on the call when the work settles.",
      parameters: START_PARAMETERS,
      sideEffect: true,
      scope: 'private',
      execute: async ({ task, readOnly }) => {
        const words = task.trim();
        if (!words) return 'No task was given.';
        let confirmed = words;
        if (work.voicePolicy?.().voiceConfirmTasks) {
          pending = null;
          const heard = context
            .lastHeard()
            .trim()
            .toLowerCase()
            .replace(/[.!]$/, '')
            .replace(/[, ]+/g, '');
          if (
            !challenge ||
            challenge.task !== words ||
            challenge.epoch !== work.privacyEpoch?.() ||
            work.now() >= challenge.expires ||
            heard !== `confirm${challenge.code}`
          ) {
            let code: string;
            do {
              code = String(randomInt(1000, 10000));
            } while (heard === `confirm${code}` || code === challenge?.code);
            challenge = {
              task: words,
              code,
              epoch: work.privacyEpoch?.(),
              expires: work.now() + 60_000,
            };
            return `Not started yet. Read back the full task: "${words}". Ask ${who} to say "confirm ${code}" within one minute. Call start_task with exactly the same task after they confirm.`;
          }
          challenge = undefined;
        } else if (!realtime) {
          challenge = undefined;
          if (readOnly) pending = words;
          if (
            pending === null ||
            (!readOnly && !YES.test(context.lastHeard().trim()))
          ) {
            pending = words;
            return `Not started yet. Read the task back to ${who} in one sentence and ask whether to go ahead: "${clip(words)}". Call start_task again once they say yes.`;
          }
          confirmed = pending;
          pending = null;
        }
        let key: string;
        let result: string | null | undefined;
        let started: StartedTask | undefined;
        try {
          key = await startTask(confirmed, (answer) => {
            result = answer;
            if (started) started.result = answer;
            if (answer) context.settled?.(confirmed, answer);
          });
        } catch (error) {
          return `The thread could not be started: ${(error as Error).message}. Tell ${who} to type it instead.`;
        }
        started = { key, task: confirmed, result };
        context.started.push(started);
        return realtime
          ? 'Started in the background thread. Say briefly that it is running and you will report back when it finishes.'
          : `Started in the call's thread. Tell ${who} in a few words that it is under way and that you will say when it is done.`;
      },
    };
    const status: VoiceTool<typeof STATUS_PARAMETERS> = {
      name: TASK_STATUS_TOOL,
      description: `How work started from this call is going. For finished tasks, includes the actual result when available. Tell ${who} the result aloud; do not direct them to the thread.`,
      parameters: STATUS_PARAMETERS,
      sideEffect: false,
      scope: 'private',
      execute: async () => {
        if (context.started.length === 0)
          return 'No work has been started from this call.';
        return context.started
          .map((task) => {
            const progress =
              task.result === undefined ? state(work, task) : 'finished';
            const detail = task.result?.slice(0, 1_500);
            return `- "${clip(task.task)}": ${progress}${detail ? ` — ${detail}` : ''}`;
          })
          .join('\n');
      },
    };
    tools.push(start as VoiceTool, status as VoiceTool);
  }

  const members: VoiceTool<typeof STATUS_PARAMETERS> = {
    name: CHANNEL_MEMBERS_TOOL,
    description: realtime
      ? 'Who is in the Discord voice channel right now: display name, username, roles, and who is talking or spoke recently. Everyone in the channel is heard live.'
      : 'Who is in the voice channel with you: display name, username, roles, and who is talking or spoke last. Only the owner is heard; the rest are names.',
    parameters: STATUS_PARAMETERS,
    sideEffect: false,
    scope: 'room',
    execute: () => work.people(),
  };

  const currentTime: VoiceTool<typeof TIME_PARAMETERS> = {
    name: CURRENT_TIME_TOOL,
    description:
      'Get the exact current local date and time (defaults to America/Halifax) plus UTC ISO timestamp.',
    parameters: TIME_PARAMETERS,
    sideEffect: false,
    scope: 'room',
    execute: async ({ timeZone }) => {
      const zone = timeZone?.trim() || 'America/Halifax';
      const now = work.now();
      try {
        const formatted = new Intl.DateTimeFormat('en-CA', {
          timeZone: zone,
          weekday: 'long',
          year: 'numeric',
          month: 'short',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
          hourCycle: 'h23',
        }).format(now);
        return `${formatted} (${zone}); UTC ${new Date(now).toISOString()}`;
      } catch {
        return `Unknown time zone "${zone}". UTC ${new Date(now).toISOString()}`;
      }
    },
  };

  const rollOrPick: VoiceTool<typeof ROLL_PARAMETERS> = {
    name: ROLL_OR_PICK_TOOL,
    description:
      'Pick randomly from a list of options (drop POIs, maps, strat roulette, tie-breakers), flip a coin, or roll dice.',
    parameters: ROLL_PARAMETERS,
    sideEffect: false,
    scope: 'room',
    execute: async ({ options, count, dice, coin }) => {
      if (coin) {
        return `Coin flip: ${randomInt(2) === 0 ? 'heads' : 'tails'}.`;
      }
      if (options && options.length > 0) {
        const clean = options.map((one) => one.trim()).filter(Boolean);
        if (clean.length === 0) return 'No valid options were given.';
        const picked = pickRandom(clean, count ?? 1);
        return `Picked: ${picked.join(', ')}.`;
      }
      if (dice) return rollDice(dice);
      return 'Pass options to pick from, a dice expression like 2d6, or coin: true.';
    },
  };

  tools.push(
    members as VoiceTool,
    currentTime as VoiceTool,
    rollOrPick as VoiceTool,
  );

  if (work.timers) {
    const timers = work.timers;
    const setTimer: VoiceTool<typeof SET_TIMER_PARAMETERS> = {
      name: SET_TIMER_TOOL,
      description:
        'Set a spoken voice timer or reminder in seconds (5s to 2h). Announces aloud when it fires.',
      parameters: SET_TIMER_PARAMETERS,
      sideEffect: true,
      scope: 'room',
      execute: async ({ seconds, label }) => timers.schedule(seconds, label),
    };
    const cancelTimer: VoiceTool<typeof CANCEL_TIMER_PARAMETERS> = {
      name: CANCEL_TIMER_TOOL,
      description:
        'Cancel a running voice timer by label, or omit label to cancel all active timers.',
      parameters: CANCEL_TIMER_PARAMETERS,
      sideEffect: true,
      scope: 'room',
      execute: async ({ label }) => timers.cancel(label),
    };
    tools.push(setTimer as VoiceTool, cancelTimer as VoiceTool);
  }

  if (work.voices && work.voices.length > 0 && work.switchVoice) {
    tools.push(
      switchVoiceTool(work.voices, work.switchVoice, work.defaultVoiceId),
    );
  }

  if (work.github) {
    const github = work.github;
    const prStatus: VoiceTool<typeof PR_STATUS_PARAMETERS> = {
      name: GITHUB_PR_STATUS_TOOL,
      description:
        'Check open pull requests or the CI and merge status of a specific pull request number in the infra repo.',
      parameters: PR_STATUS_PARAMETERS,
      sideEffect: false,
      scope: 'private',
      execute: async ({ pr }) => clipOutput(await readPullStatus(github, pr)),
    };

    tools.push(prStatus as VoiceTool);
  }

  if (work.leetify) {
    const leetify = work.leetify;
    const profile: VoiceTool<typeof LEETIFY_PLAYER_PARAMETERS> = {
      name: LEETIFY_PROFILE_TOOL,
      description:
        'Look up a Counter-Strike 2 player profile on Leetify: Premier/Faceit/Leetify ranks, Aim/Positioning/Utility ratings, preaim, reaction time, trade kills, and recent matches.',
      parameters: LEETIFY_PLAYER_PARAMETERS,
      sideEffect: false,
      scope: 'room',
      execute: async ({ steam64Id, id }) =>
        clipOutput(await leetify.profile({ steam64Id, id })),
    };
    const matches: VoiceTool<typeof LEETIFY_MATCHES_PARAMETERS> = {
      name: LEETIFY_MATCHES_TOOL,
      description:
        'List recent Counter-Strike 2 matches for a player on Leetify with map, score, K/D/A, rating, and game IDs.',
      parameters: LEETIFY_MATCHES_PARAMETERS,
      sideEffect: false,
      scope: 'room',
      execute: async ({ steam64Id, id, limit }) =>
        clipOutput(await leetify.matches({ steam64Id, id, limit })),
    };
    const match: VoiceTool<typeof LEETIFY_MATCH_PARAMETERS> = {
      name: LEETIFY_MATCH_TOOL,
      description:
        'Get detailed Counter-Strike 2 match stats and scoreboard from Leetify by gameId or dataSource + dataSourceId.',
      parameters: LEETIFY_MATCH_PARAMETERS,
      sideEffect: false,
      scope: 'room',
      execute: async ({ gameId, dataSource, dataSourceId, steam64Id }) =>
        clipOutput(
          await leetify.match({ gameId, dataSource, dataSourceId, steam64Id }),
        ),
    };
    tools.push(profile as VoiceTool, matches as VoiceTool, match as VoiceTool);
  }

  if (work.recall) {
    for (const tool of recallTools(work.recall, work.now)) {
      tools.push(
        fromRegistration(
          tool,
          'private',
          realtime ? VOICE_TOOL_OUTPUT_MAX : undefined,
        ),
      );
    }
  }

  const mcp = new Set<string>();
  const seen = new Set(tools.map((tool) => tool.name));
  seen.add(START_TASK_TOOL);
  seen.add(TASK_STATUS_TOOL);
  for (const tool of work.mcpTools ?? []) {
    if (seen.has(tool.name) || !tool.voice || !work.allowsMcp?.(tool.name))
      continue;
    mcp.add(tool.name);
    seen.add(tool.name);
    const voice = fromRegistration(tool, 'room', VOICE_TOOL_OUTPUT_MAX);
    tools.push({
      ...voice,
      execute: async (args) => {
        if (!work.allowsMcp?.(tool.name))
          throw new Error('MCP permission revoked');
        return voice.execute(args);
      },
    });
  }

  function allowed(tool: VoiceTool, live: boolean) {
    const policy = work.voicePolicy?.();
    const { name, scope } = tool;
    if (policy?.voiceToolsDisabled) return false;
    if (
      live &&
      work.shared?.() &&
      (scope !== 'room' || policy?.voiceSharedToolsDisabled)
    )
      return false;
    if (mcp.has(name) && policy?.voiceMcpDisabled) return false;
    if (name === START_TASK_TOOL || name === TASK_STATUS_TOOL)
      return !policy?.voiceDelegationDisabled;
    if (scope === 'private' && policy?.voicePrivateLookupsDisabled)
      return false;
    return true;
  }
  return tools
    .filter((tool) => allowed(tool, false))
    .map((tool) => ({
      ...tool,
      available: () => allowed(tool, true),
      execute: (args) =>
        allowed(tool, true)
          ? tool.execute(args)
          : Promise.resolve('Disabled by voice policy.'),
    }));
}

export function speakerTools(tools: readonly BridgedTool[]): VoiceTool[] {
  return tools
    .filter((tool) => tool.speaker)
    .map((tool) => fromRegistration(tool, 'room', VOICE_TOOL_OUTPUT_MAX));
}

export function realtimeToolDefs(
  tools: readonly VoiceTool[],
): RealtimeToolDefinition[] {
  return tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters as Record<string, unknown>,
  }));
}

export async function executeVoiceTool(
  tools: readonly VoiceTool[],
  name: string,
  args: Record<string, unknown>,
  log: Log,
): Promise<string> {
  const tool = tools.find((one) => one.name === name);
  if (!tool) {
    log.info('voice realtime: tool', { name, isError: true });
    return `There is no tool named ${name}.`;
  }
  try {
    const text = await tool.execute(args as never);
    log.info('voice realtime: tool', { name, isError: false });
    return text;
  } catch (error) {
    log.info('voice realtime: tool', {
      name,
      isError: true,
      error: plain(error),
    });
    return `${name} failed: ${(error as Error).message}`;
  }
}

function fromRegistration(
  tool: ToolRegistration,
  scope: VoiceToolScope,
  maxChars?: number,
  sideEffect = false,
): VoiceTool {
  return {
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
    sideEffect,
    scope,
    execute: async (args) => {
      const ctx = withAbortSignal(
        AbortSignal.timeout(MCP_CALL_TIMEOUT_MS),
        BACKGROUND_CONTEXT,
      );
      const result = await tool.execute(args, {} as never, ctx);
      const text = (result.output ?? [])
        .map((part) => (part.type === 'text' ? part.text : ''))
        .join('\n')
        .trim();
      return maxChars ? clipOutput(text, maxChars) : text;
    },
  };
}
