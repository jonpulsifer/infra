import type { ToolRegistration } from '@earendil-works/pi-durable';
import type { RealtimeToolDefinition } from '@repo/mate-voice-speech';
import { type Static, type TSchema, Type } from 'typebox';
import type { Log } from './log.ts';
import type { RecallSource } from './recall.ts';
import { recallTools } from './recall.ts';
import type { ThreadState } from './threads.ts';

export const START_TASK_TOOL = 'start_task';
export const TASK_STATUS_TOOL = 'task_status';
export const CHANNEL_MEMBERS_TOOL = 'channel_members';
const YES =
  /^(yes|yeah|yep|yup|do it|go ahead|go for it|sure|confirm|confirmed|please do|ok|okay)\b/i;

export interface VoiceTool<TParameters extends TSchema = TSchema> {
  readonly name: string;
  readonly description: string;
  readonly parameters: TParameters;
  readonly sideEffect: boolean;
  execute(args: Static<TParameters>): Promise<string>;
}

export interface StartedTask {
  readonly key: string;
  readonly task: string;
  result: string | null | undefined;
}

export interface VoiceWork {
  startTask(
    task: string,
    onResult: (result: string | null) => void,
  ): Promise<string>;
  threadState(key: string): ThreadState | undefined;
  recall: RecallSource | null;
  now(): number;
  people(): Promise<string>;
}

export interface VoiceToolContext {
  lastHeard(): string;
  started: StartedTask[];
  settled?(task: string, result: string): void;
}

const START_PARAMETERS = Type.Object({
  task: Type.String({
    description:
      'The work, in the words the owner used, as the opening message of a text thread.',
  }),
  readOnly: Type.Optional(
    Type.Boolean({
      description:
        'True when the task only looks things up and reports, changing nothing; it then starts at once, with no read-back.',
    }),
  ),
});

const STATUS_PARAMETERS = Type.Object({});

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

export function voiceTools(
  work: VoiceWork,
  context: VoiceToolContext,
): VoiceTool[] {
  let pending: string | null = null;
  const start: VoiceTool<typeof START_PARAMETERS> = {
    name: START_TASK_TOOL,
    description:
      "Start work in the call's text thread, where mate has its tools. A read-only task (readOnly true: look something up, check, report) starts at once. Anything that changes something is read back first: the first call only records the task, you read it back to the owner in one sentence and ask for a yes, and the work starts on a second call after the owner says yes. The result is announced on the call when the work settles.",
    parameters: START_PARAMETERS,
    sideEffect: true,
    execute: async ({ task, readOnly }) => {
      const words = task.trim();
      if (!words) return 'No task was given.';
      if (readOnly) pending = words;
      if (
        pending === null ||
        (!readOnly && !YES.test(context.lastHeard().trim()))
      ) {
        pending = words;
        return `Not started yet. Read the task back to the owner in one sentence and ask whether to go ahead: "${clip(words)}". Call start_task again once they say yes.`;
      }
      const confirmed = pending;
      pending = null;
      let key: string;
      let result: string | null | undefined;
      let started: StartedTask | undefined;
      try {
        key = await work.startTask(confirmed, (answer) => {
          result = answer;
          if (started) started.result = answer;
          if (answer) context.settled?.(confirmed, answer);
        });
      } catch (error) {
        return `The thread could not be started: ${(error as Error).message}. Tell the owner to type it instead.`;
      }
      started = { key, task: confirmed, result };
      context.started.push(started);
      return "Started in the call's thread. Tell the owner in a few words that it is under way and that you will say when it is done.";
    },
  };
  const status: VoiceTool<typeof STATUS_PARAMETERS> = {
    name: TASK_STATUS_TOOL,
    description:
      'How work started from this call is going. For finished tasks, includes the actual result when available. Tell the owner the result aloud; do not direct them to the thread.',
    parameters: STATUS_PARAMETERS,
    sideEffect: false,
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
  const members: VoiceTool<typeof STATUS_PARAMETERS> = {
    name: CHANNEL_MEMBERS_TOOL,
    description:
      'Who is in the voice channel with you: display name, username, roles, and who is talking or spoke last. Only the owner is heard; the rest are names.',
    parameters: STATUS_PARAMETERS,
    sideEffect: false,
    execute: () => work.people(),
  };
  const tools: VoiceTool[] = [
    start as VoiceTool,
    status as VoiceTool,
    members as VoiceTool,
  ];
  if (work.recall) {
    for (const tool of recallTools(work.recall, work.now)) {
      tools.push(fromRegistration(tool));
    }
  }
  return tools;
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
    log.info('voice realtime: tool', { name, isError: true });
    return `${name} failed: ${(error as Error).message}`;
  }
}

function fromRegistration(tool: ToolRegistration): VoiceTool {
  return {
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
    sideEffect: false,
    execute: async (args) => {
      const result = await tool.execute(args, {} as never, {} as never);
      return (result.output ?? [])
        .map((part) => (part.type === 'text' ? part.text : ''))
        .join('\n')
        .trim();
    },
  };
}
