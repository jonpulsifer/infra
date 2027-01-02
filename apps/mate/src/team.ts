import { randomUUID } from 'node:crypto';
import type { ToolRegistration } from '@earendil-works/pi-durable';
import { Type } from 'typebox';
import type { Executor } from './lease.ts';
import type { Profile } from './profiles.ts';
import type { RemoteHands } from './remote-hands.ts';
import type { TeamMessage, TeamStore, TeamTask } from './team-store.ts';

export const TEAM_TOOLS = [
  'team_tasks',
  'team_post',
  'team_spawn_sandbox',
  'team_ask_human',
] as const;

export const DEFAULT_MAX_TEAM_HOPS = 12;

export interface TeamWakeEvent {
  readonly targetAgentId: string;
  readonly callerAgentId: string;
  readonly task: TeamTask | null;
  readonly message: TeamMessage;
}

export interface TeamToolsDeps {
  readonly store: TeamStore;
  readonly callerAgentId: string;
  readonly callerProfile: Profile;
  readonly profiles: ReadonlyMap<string, Profile>;
  readonly executor?: Executor;
  readonly remoteHands?: RemoteHands;
  readonly maxHops?: number;
  readonly onWake?: (event: TeamWakeEvent) => Promise<void> | void;
}

function isOwnerTier(profile: Profile | undefined): boolean {
  if (!profile) return false;
  return Boolean(
    profile.grants.kube === 'admin' ||
      profile.grants.ssh ||
      profile.grants.talos ||
      profile.grants.github,
  );
}

const TaskStatusSchema = Type.Union([
  Type.Literal('open'),
  Type.Literal('claimed'),
  Type.Literal('blocked'),
  Type.Literal('review'),
  Type.Literal('done'),
  Type.Literal('failed'),
]);

const TasksParams = Type.Object({
  action: Type.Union([
    Type.Literal('create'),
    Type.Literal('list'),
    Type.Literal('claim'),
    Type.Literal('update'),
  ]),
  id: Type.Optional(Type.String()),
  title: Type.Optional(Type.String()),
  description: Type.Optional(Type.String()),
  status: Type.Optional(TaskStatusSchema),
  owner_agent_id: Type.Optional(Type.String()),
  branch: Type.Optional(Type.String()),
  pr_url: Type.Optional(Type.String()),
  parent_task_id: Type.Optional(Type.String()),
  limit: Type.Optional(Type.Number({ minimum: 1, maximum: 200 })),
});

const PostParams = Type.Object({
  task_id: Type.Optional(Type.String()),
  body: Type.String(),
  mentions: Type.Optional(Type.Array(Type.String())),
  artifacts: Type.Optional(Type.Array(Type.String())),
});

const SpawnSandboxParams = Type.Object({
  purpose: Type.String(),
  host: Type.Optional(Type.String()),
  branch: Type.Optional(Type.String()),
});

const AskHumanParams = Type.Object({
  task_id: Type.Optional(Type.String()),
  summary: Type.String(),
  options: Type.Optional(Type.Array(Type.String())),
  blocking: Type.Optional(Type.Boolean()),
});

export function extractMentions(
  body: string,
  explicit: readonly string[] = [],
): string[] {
  const out = new Set<string>();
  for (const m of explicit) {
    const clean = m.trim().replace(/^@/, '').toLowerCase();
    if (clean) out.add(clean);
  }
  for (const match of body.matchAll(/@([a-z][a-z0-9-]{0,30})\b/gi)) {
    if (match[1]) out.add(match[1].toLowerCase());
  }
  return [...out];
}

export function teamTools(deps: TeamToolsDeps): ToolRegistration[] {
  const maxHops = deps.maxHops ?? DEFAULT_MAX_TEAM_HOPS;
  const callerIsOwner = isOwnerTier(deps.callerProfile);

  const tasksTool: ToolRegistration<typeof TasksParams> = {
    name: 'team_tasks',
    description:
      'Create, list, atomically claim, or update tasks on the shared team board.',
    parameters: TasksParams,
    execute: async (args) => {
      if (args.action === 'list') {
        const tasks = await deps.store.listTasks({
          ...(args.status ? { status: args.status } : {}),
          ...(args.owner_agent_id ? { ownerAgentId: args.owner_agent_id } : {}),
          ...(args.limit ? { limit: args.limit } : {}),
        });
        return {
          output: [{ type: 'text', text: JSON.stringify(tasks, null, 2) }],
        };
      }
      if (args.action === 'create') {
        if (!args.title?.trim()) {
          throw new Error('title is required to create a team task');
        }
        const task = await deps.store.createTask({
          title: args.title.trim(),
          description: args.description ?? '',
          createdBy: deps.callerAgentId,
          ownerAgentId: args.owner_agent_id ?? null,
          parentTaskId: args.parent_task_id ?? null,
        });
        return {
          output: [{ type: 'text', text: JSON.stringify(task, null, 2) }],
        };
      }
      if (args.action === 'claim') {
        if (!args.id?.trim()) throw new Error('id is required to claim a task');
        const claimed = await deps.store.claimTask(
          args.id.trim(),
          args.owner_agent_id?.trim() || deps.callerAgentId,
        );
        if (!claimed) {
          return {
            output: [
              {
                type: 'text',
                text: `task ${args.id} could not be claimed (missing or already claimed)`,
              },
            ],
          };
        }
        return {
          output: [{ type: 'text', text: JSON.stringify(claimed, null, 2) }],
        };
      }
      if (!args.id?.trim()) throw new Error('id is required to update a task');
      const updated = await deps.store.updateTask(args.id.trim(), {
        ...(args.title ? { title: args.title } : {}),
        ...(args.description !== undefined
          ? { description: args.description }
          : {}),
        ...(args.status ? { status: args.status } : {}),
        ...(args.owner_agent_id !== undefined
          ? { ownerAgentId: args.owner_agent_id }
          : {}),
        ...(args.branch !== undefined ? { branch: args.branch } : {}),
        ...(args.pr_url !== undefined ? { prUrl: args.pr_url } : {}),
      });
      if (!updated) {
        throw new Error(`task ${args.id} not found`);
      }
      return {
        output: [{ type: 'text', text: JSON.stringify(updated, null, 2) }],
      };
    },
  };

  const postTool: ToolRegistration<typeof PostParams> = {
    name: 'team_post',
    description:
      'Post a message to the shared team board and wake @mentioned peer agents.',
    parameters: PostParams,
    execute: async (args) => {
      const mentions = extractMentions(args.body, args.mentions);
      const task = args.task_id ? await deps.store.getTask(args.task_id) : null;
      const refused: string[] = [];
      const wakeTargets: string[] = [];
      for (const targetId of mentions) {
        if (targetId === deps.callerAgentId) continue;
        const targetProfile = deps.profiles.get(targetId);
        if (!targetProfile) continue;
        if (!callerIsOwner && isOwnerTier(targetProfile)) {
          refused.push(targetId);
          continue;
        }
        wakeTargets.push(targetId);
      }
      if (refused.length > 0 && wakeTargets.length === 0) {
        throw new Error(
          `member agent cannot wake owner-tier agent(s): ${refused.join(', ')}`,
        );
      }
      const message = await deps.store.postMessage({
        taskId: task?.id ?? args.task_id ?? null,
        author: deps.callerAgentId,
        mentions: wakeTargets,
        body: args.body,
        artifacts: args.artifacts ?? [],
      });
      const woke: string[] = [];
      const skippedHopLimit: string[] = [];
      if (wakeTargets.length > 0 && deps.onWake) {
        let nextTask = task;
        if (task && task.hopCount >= maxHops) {
          skippedHopLimit.push(...wakeTargets);
        } else {
          if (task) {
            nextTask =
              (await deps.store.updateTask(task.id, {
                hopCount: task.hopCount + 1,
              })) ?? task;
          }
          for (const targetAgentId of wakeTargets) {
            await deps.onWake({
              targetAgentId,
              callerAgentId: deps.callerAgentId,
              task: nextTask,
              message,
            });
            woke.push(targetAgentId);
          }
        }
      }
      return {
        output: [
          {
            type: 'text',
            text: JSON.stringify(
              { message, woke, refused, skippedHopLimit },
              null,
              2,
            ),
          },
        ],
      };
    },
  };

  const spawnTool: ToolRegistration<typeof SpawnSandboxParams> = {
    name: 'team_spawn_sandbox',
    description:
      'Claim an ephemeral agent-sandbox workspace or attach a registered remote sandboxd host for parallel work.',
    parameters: SpawnSandboxParams,
    execute: async (args) => {
      if (args.host) {
        if (!callerIsOwner) {
          throw new Error(
            'only owner-tier agents may attach remote sandboxd hosts',
          );
        }
        if (!deps.remoteHands) {
          throw new Error('no remote sandboxd hosts are configured');
        }
        const healthy = await deps.remoteHands.client(args.host).health();
        return {
          output: [
            {
              type: 'text',
              text: JSON.stringify({
                mode: 'remote-sandboxd',
                host: args.host,
                healthy,
                purpose: args.purpose,
              }),
            },
          ],
        };
      }
      if (!deps.executor?.ephemeralSandbox) {
        throw new Error('ephemeral sandbox allocation is unavailable');
      }
      const id = randomUUID().slice(0, 8);
      const handle = await deps.executor.ephemeralSandbox({
        parentRef: { channel: 'web', chat: 'web', thread: randomUUID() },
        subagentId: `team-${id}`,
        profile: deps.callerProfile,
      });
      return {
        output: [
          {
            type: 'text',
            text: JSON.stringify({
              mode: 'agent-sandbox',
              sandboxName: handle.sandboxName,
              purpose: args.purpose,
              branch: args.branch ?? null,
            }),
          },
        ],
      };
    },
  };

  const askHumanTool: ToolRegistration<typeof AskHumanParams> = {
    name: 'team_ask_human',
    description:
      'Surface a decision or approval request to the owner on the Team Board.',
    parameters: AskHumanParams,
    execute: async (args) => {
      const blocking = args.blocking ?? true;
      const task = args.task_id
        ? await deps.store.updateTask(args.task_id, {
            ...(blocking ? { status: 'blocked' } : {}),
            metadata: {
              pendingQuestion: args.summary,
              options: args.options ?? [],
            },
          })
        : null;
      const body = [
        `Decision requested: ${args.summary}`,
        ...(args.options?.length
          ? args.options.map((opt, idx) => `${idx + 1}. ${opt}`)
          : []),
      ].join('\n');
      const message = await deps.store.postMessage({
        taskId: task?.id ?? args.task_id ?? null,
        author: deps.callerAgentId,
        body,
      });
      return {
        output: [{ type: 'text', text: JSON.stringify({ task, message }) }],
      };
    },
  };

  return [tasksTool, postTool, spawnTool, askHumanTool];
}
