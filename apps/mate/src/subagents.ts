import { posix } from 'node:path';
import type { Context } from '@earendil-works/chord/context';
import type { JsonValue } from '@earendil-works/chord/json';
import type { ModelThinkingLevel as ThinkingLevel } from '@earendil-works/pi-ai';
import { calculateCost } from '@earendil-works/pi-ai';
import { openaiCodexProvider } from '@earendil-works/pi-ai/providers/openai-codex';
import {
  AssistantEntry,
  type ConversationId,
  configure,
  defineDoc,
  defineSignal,
  defineTask,
  type EntryRecord,
  type RegistrySnapshot,
  type SettledSubmissionRecord,
  type SignalResult,
  type SubmissionId,
  SubmissionSettled,
  type TaskId,
  type ToolExecutionApi,
  type ToolExecutionResult,
  type ToolRegistration,
  type Tx,
  UsageDoc,
  type UsageState,
} from '@earendil-works/pi-durable';
import { Type } from 'typebox';
import type { BrainProfile, ModelSetup } from './brain-inputs.ts';
import { WORKSPACE } from './lease.ts';
import {
  BASE_TOOLS,
  lists,
  type Profile,
  REPORT_HANDOFF_TOOL,
  SUBAGENT_MANAGE_TOOL,
  SUBAGENT_MESSAGE_TOOL,
  SUBAGENT_RUN_TOOL,
  SUBAGENT_SPAWN_TOOL,
  SUBAGENT_TOOLS,
  SUBAGENT_WAIT_TOOL,
  WORKTREE_TOOL,
} from './profiles.ts';
import type { PromptLookup } from './prompt-catalog.ts';
import { RECALL_TOOLS } from './recall.ts';
import { redact } from './redact.ts';
import { spec } from './route.ts';
import { SKILL_TOOL_NAMES } from './skill-tools.ts';
import {
  enabledSubagentRoles,
  needsIsolatedSandbox,
  peerToolBoundaryFingerprint,
  resolveSubagentModel,
  roleInstructions,
  SUBAGENT_ROLE_IDS,
  SUBAGENT_THINKING_LEVELS,
  SUBAGENT_TURN_LIMITS,
  type SubagentIsolation,
  type SubagentRoleSpec,
  validateSubagentDelegation,
} from './subagent-roles.ts';
import {
  createWorktree,
  inspectWorktree,
  integrateWorktree,
  listWorktrees,
  removeWorktree,
  sanitizeWorktreeSlug,
  type WorktreeInfo,
  type WorktreeInspection,
  type WorktreeIntegrateStrategy,
} from './worktrees.ts';

export type SubagentStatus = 'running' | 'idle' | 'done' | 'failed' | 'aborted';

export type SubagentHandoff = {
  summary: string;
  status: 'complete' | 'partial' | 'blocked' | 'failed';
  findings?: string[];
  filesChanged?: string[];
  verification?: string[];
  nextSteps?: string[];
  artifacts?: string[];
  rawText?: string;
  source: 'structured' | 'text-fallback';
};

export type SubagentWorktreeRef = {
  id: string;
  path: string;
  branch: string;
  baseSha: string;
  repoRoot: string;
};

export type SubagentRecord = {
  id: string;
  parentConversationId: ConversationId;
  conversationId: ConversationId;
  ownerTaskId: TaskId;
  anchorTaskId?: TaskId;
  reporterTaskId?: TaskId;
  mode: 'foreground' | 'background';
  role: string;
  agent?: string;
  title: string;
  model: string;
  thinking: ThinkingLevel;
  isolation: SubagentIsolation;
  cwd: string;
  worktree?: SubagentWorktreeRef;
  ephemeralProfileId?: string;
  status: SubagentStatus;
  notifyParentOnDone: boolean;
  reporterRunSeq: number;
  maxTurns?: number;
  toolsHeld?: boolean;
  gateRevision?: number;
  waitingMessage?: boolean;
  messageRun?: number;
  activeSubmissionId?: SubmissionId;
  createdAt: number;
  updatedAt: number;
  finishedAt?: number;
  turns: number;
  toolCount: number;
  currentTool?: string | null;
  costUsd: number;
  costEstimated?: boolean;
  totalTokens?: number;
  handoff?: SubagentHandoff;
  error?: string;
};

export type SubagentWaiter = {
  taskId: TaskId;
  key: string;
  targetIds: string[];
  mode: 'all' | 'any';
};

export type SubagentRegistryState = {
  nextId: number;
  items: Record<string, SubagentRecord>;
  waiters: Record<string, SubagentWaiter>;
};

export const SubagentRegistryDoc = defineDoc<SubagentRegistryState>({
  kind: 'mate.subagents',
  version: 1,
  scope: 'session',
  initial: () => ({ nextId: 1, items: {}, waiters: {} }),
  checkpointWhen: () => true,
});

export type SubagentMetaState = {
  readOnly?: boolean;
  subagentId: string;
  role: string;
  agent?: string;
  title: string;
  isolation: SubagentIsolation;
  cwd: string;
  worktree?: SubagentWorktreeRef;
  ephemeralProfileId?: string;
  peerToolBoundaryFingerprint?: string;
  instructions: string;
  latestHandoff?: SubagentHandoff;
};

export function matchesWorker(item: SubagentRecord, meta: SubagentMetaState) {
  return (
    meta.subagentId === item.id &&
    meta.role === item.role &&
    meta.agent === item.agent &&
    meta.ephemeralProfileId === item.agent &&
    item.ephemeralProfileId ===
      (item.isolation === 'ephemeral-sandbox' ? item.agent : undefined) &&
    meta.isolation === item.isolation
  );
}

export const SubagentMetaDoc = defineDoc<SubagentMetaState>({
  kind: 'mate.subagent.meta',
  version: 1,
  scope: 'conversation',
  history: 'latest',
  fork: 'initial',
  initial: () => ({
    subagentId: '',
    role: 'researcher',
    title: '',
    isolation: 'shared',
    cwd: WORKSPACE,
    instructions: '',
  }),
  checkpointWhen: () => true,
});

export const StopAnchorSignal = defineSignal({
  name: 'mate.subagent.stop',
  version: 1,
  schema: Type.Object({
    reason: Type.String(),
  }),
});

export const SubagentDoneSignal = defineSignal({
  name: 'mate.subagent.done',
  version: 1,
  schema: Type.Object({
    subagentId: Type.String(),
    status: Type.String(),
  }),
});

const FALLBACK_TEXT_MAX = 8_000;
const SUMMARY_MAX = 300;
const DEFAULT_WAIT_TIMEOUT_S = 300;
const STOP_KEY = 'stop';

function clonePlain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

const codexCatalog = new Map(
  openaiCodexProvider()
    .getModels()
    .map((model) => [spec(model), model]),
);

export function subagentUsage(usage: UsageState | undefined) {
  let costUsd = 0;
  let totalTokens = 0;
  let costEstimated = false;
  for (const [key, item] of Object.entries(usage?.models ?? {})) {
    costUsd += item.cost.total;
    totalTokens +=
      item.totalTokens ||
      item.input + item.output + item.cacheRead + item.cacheWrite;
    const model = codexCatalog.get(key);
    if (!model || item.cost.total || item.cost.totalFromProvider) continue;
    const baseRate = { ...model, cost: { ...model.cost, tiers: [] } };
    const amount = calculateCost(baseRate, {
      ...item,
      cost: { ...item.cost },
    }).total;
    if (amount > 0) {
      costUsd += amount;
      costEstimated = true;
    }
  }
  for (const item of Object.values(usage?.tools ?? {})) {
    costUsd += item.cost.total;
    totalTokens += item.totalTokens;
  }
  return { costUsd, totalTokens, costEstimated };
}

function usageLabel(
  record: Pick<SubagentRecord, 'costUsd' | 'costEstimated' | 'totalTokens'>,
) {
  if (record.costUsd > 0)
    return (
      (record.costEstimated ? 'est. ' : '') +
      (record.costUsd < 0.0001 ? '<$0.0001' : `$${record.costUsd.toFixed(4)}`)
    );
  return record.totalTokens
    ? `${record.totalTokens} tokens`
    : 'usage unavailable';
}

export function countAssistantTurns(entries: readonly EntryRecord[]): number {
  let turns = 0;
  for (const entry of entries) {
    if (entry.model?.[0]?.role === 'assistant') turns += 1;
  }
  return turns;
}

export function countToolCalls(entries: readonly EntryRecord[]): number {
  let count = 0;
  for (const entry of entries) {
    const message = entry.model?.[0];
    if (message?.role !== 'assistant') continue;
    for (const block of message.content) {
      if (block.type === 'toolCall') count += 1;
    }
  }
  return count;
}

function assistantTextFromEntries(entries: readonly EntryRecord[]): string {
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i];
    if (!entry) continue;
    const message = AssistantEntry.is(entry)
      ? entry.model?.[0]
      : entry.model?.[0];
    if (message?.role !== 'assistant') continue;
    const text = message.content
      .filter((block) => block.type === 'text')
      .map((block) => block.text)
      .join('\n')
      .trim();
    if (text) return redact(text);
  }
  return '';
}

function firstSummaryLine(text: string): string {
  const line =
    text
      .split('\n')
      .map((item) => item.trim())
      .find(Boolean) ?? '';
  if (!line) return 'Completed with no text output.';
  return line.length > SUMMARY_MAX
    ? `${line.slice(0, SUMMARY_MAX - 1)}…`
    : line;
}

export function extractHandoffFromConversation(options: {
  readonly meta: SubagentMetaState | undefined;
  readonly entries: readonly EntryRecord[];
  readonly settled: SettledSubmissionRecord | undefined;
  readonly worktree?: WorktreeInspection | null;
}): SubagentHandoff {
  const { meta, entries, settled, worktree } = options;
  const base: SubagentHandoff = meta?.latestHandoff
    ? {
        ...meta.latestHandoff,
        summary: redact(meta.latestHandoff.summary),
      }
    : (() => {
        const raw = assistantTextFromEntries(entries);
        const clipped =
          raw.length > FALLBACK_TEXT_MAX
            ? `${raw.slice(0, FALLBACK_TEXT_MAX - 1)}…`
            : raw;
        const status: SubagentHandoff['status'] =
          settled?.status === 'done' ? 'complete' : 'failed';
        return {
          summary: raw
            ? firstSummaryLine(raw)
            : settled?.status === 'unanswered'
              ? `Failed (${settled.reason}${typeof settled.detail === 'string' && settled.detail ? `: ${redact(settled.detail)}` : ''})`
              : 'Completed with no report_handoff output.',
          status,
          ...(clipped ? { rawText: clipped } : {}),
          source: 'text-fallback' as const,
        };
      })();

  if (!worktree) return base;
  const worktreeNotes: string[] = [];
  if (worktree.commitsAhead > 0) {
    worktreeNotes.push(
      `${worktree.commitsAhead} commit(s) on branch ${worktree.branch}`,
    );
  }
  if (worktree.dirtyFiles.length > 0) {
    worktreeNotes.push(
      `uncommitted changes in ${worktree.dirtyFiles.length} file(s)`,
    );
  }
  if (worktreeNotes.length === 0) return base;
  const extraArtifact = `worktree:${worktree.branch} (${worktreeNotes.join(', ')})`;
  const artifacts = [...(base.artifacts ?? [])];
  if (!artifacts.includes(extraArtifact)) artifacts.push(extraArtifact);
  return {
    ...base,
    artifacts,
  };
}

export function resolveChildTools(
  snapshot: RegistrySnapshot,
  coreExtensionName: string,
  parentProfile: Profile,
  roleSpec: SubagentRoleSpec,
  agentProfile: Profile | null,
): ToolRegistration[] {
  const coreExt = snapshot.extension(coreExtensionName);
  if (!coreExt?.tools) return [];
  const effectiveProfile = agentProfile ?? parentProfile;
  const restricted = roleSpec.readOnly;
  const allowedBase = new Set<string>(
    roleSpec.baseTools.filter((name) => {
      if (restricted && name !== 'read') return false;
      if (roleSpec.readOnly && (name === 'write' || name === 'edit')) {
        return false;
      }
      return lists(parentProfile, name) && lists(effectiveProfile, name);
    }),
  );
  const allowRecall =
    roleSpec.allowRecall &&
    parentProfile.tools.recall &&
    effectiveProfile.tools.recall;
  const allowSite =
    !roleSpec.readOnly &&
    parentProfile.grants.kthxSites &&
    effectiveProfile.grants.kthxSites &&
    effectiveProfile.siteTools !== false;

  const selected: ToolRegistration[] = [];
  for (const tool of coreExt.tools) {
    if (SUBAGENT_TOOLS.includes(tool.name)) continue;
    if (
      tool.name === REPORT_HANDOFF_TOOL ||
      SKILL_TOOL_NAMES.some((name) => name === tool.name)
    ) {
      selected.push(tool);
      continue;
    }
    if ((BASE_TOOLS as readonly string[]).includes(tool.name)) {
      if (allowedBase.has(tool.name)) selected.push(tool);
      continue;
    }
    if (agentProfile && agentProfile.id !== parentProfile.id) continue;
    if (RECALL_TOOLS.includes(tool.name)) {
      if (allowRecall && lists(effectiveProfile, tool.name)) {
        selected.push(tool);
      }
      continue;
    }
    if (restricted) continue;
    if (tool.name.startsWith('site_')) {
      if (allowSite && lists(effectiveProfile, tool.name)) {
        selected.push(tool);
      }
      continue;
    }
    if (tool.name === 'attach_image') continue;
    if (lists(effectiveProfile, tool.name)) {
      selected.push(tool);
    }
  }
  return selected;
}

export function buildChildInstructions(options: {
  readonly extraInstructions?: string | undefined;
  readonly roleSpec: SubagentRoleSpec;
  readonly roleGuidance?: string | undefined;
  readonly agentProfile: Profile | null;
  readonly isolation: SubagentIsolation;
  readonly cwd: string;
  readonly worktree?: WorktreeInfo | null;
}): string {
  const { roleSpec, agentProfile, isolation, cwd, worktree } = options;
  const parts: string[] = [options.roleGuidance ?? roleSpec.instructions];
  if (options.extraInstructions)
    parts.push(`Additional role instructions:\n${options.extraInstructions}`);
  if (isolation === 'worktree' && worktree) {
    parts.push(
      `Workspace isolation: You are working in an isolated git worktree at \`${worktree.path}\` on branch \`${worktree.branch}\` (base commit \`${worktree.baseSha.slice(0, 12)}\`). Keep all file edits inside \`${worktree.path}\`, run targeted verification commands, and commit your completed changes cleanly to \`${worktree.branch}\` so the coordinator can integrate them.`,
    );
  } else if (isolation === 'ephemeral-sandbox') {
    parts.push(
      `Workspace isolation: You are running inside an isolated ephemeral sandbox rooted at \`${cwd}\` scoped to the \`${agentProfile?.id ?? roleSpec.id}\` profile grants.`,
    );
  } else {
    parts.push(`Working directory: \`${cwd}\`.`);
  }
  parts.push(
    `When your task is finished (or blocked), call \`${REPORT_HANDOFF_TOOL}\` with a concise summary, findings, files_changed, verification results, and next_steps.`,
  );
  return parts.join('\n\n');
}

function resolveWithin(root: string, candidate?: string): string {
  if (!candidate?.trim()) return root;
  const resolved = posix.isAbsolute(candidate)
    ? posix.normalize(candidate)
    : posix.resolve(root, candidate);
  if (resolved !== root && !resolved.startsWith(`${root}/`)) {
    throw new Error(`cwd ${resolved} is outside workspace root ${root}`);
  }
  return resolved;
}

function formatHandoffForCoordinator(
  record: Pick<
    SubagentRecord,
    | 'id'
    | 'role'
    | 'agent'
    | 'model'
    | 'isolation'
    | 'worktree'
    | 'turns'
    | 'costUsd'
    | 'costEstimated'
    | 'totalTokens'
  >,
  status: SubagentStatus,
  handoff: SubagentHandoff,
  worktreeInspection?: WorktreeInspection | null,
): string {
  const lines = [
    `Subagent \`${record.id}\` (${record.role}${record.agent ? `/${record.agent}` : ''}) finished with status \`${status}\` (handoff: ${handoff.status}, model: ${record.model}, turns: ${record.turns}, usage: ${usageLabel(record)}).`,
    `Summary: ${handoff.summary}`,
  ];
  if (record.worktree) {
    const ahead = worktreeInspection?.commitsAhead ?? 0;
    const dirty = worktreeInspection?.dirtyFiles.length ?? 0;
    lines.push(
      `Worktree: branch \`${record.worktree.branch}\` at \`${record.worktree.path}\` (${ahead} commit(s) ahead, ${dirty} dirty file(s)).`,
    );
  }
  if (handoff.findings && handoff.findings.length > 0) {
    lines.push(
      `Findings:\n${handoff.findings.map((f) => `- ${f}`).join('\n')}`,
    );
  }
  if (handoff.filesChanged && handoff.filesChanged.length > 0) {
    lines.push(
      `Files changed:\n${handoff.filesChanged.map((f) => `- ${f}`).join('\n')}`,
    );
  }
  if (handoff.verification && handoff.verification.length > 0) {
    lines.push(
      `Verification:\n${handoff.verification.map((v) => `- ${v}`).join('\n')}`,
    );
  }
  if (handoff.nextSteps && handoff.nextSteps.length > 0) {
    lines.push(
      `Next steps:\n${handoff.nextSteps.map((s) => `- ${s}`).join('\n')}`,
    );
  }
  if (handoff.artifacts && handoff.artifacts.length > 0) {
    lines.push(
      `Artifacts:\n${handoff.artifacts.map((a) => `- ${a}`).join('\n')}`,
    );
  }
  if (handoff.rawText && handoff.source === 'text-fallback') {
    lines.push(`Raw output:\n${handoff.rawText}`);
  }
  return redact(lines.join('\n\n'));
}

function formatSubagentParentUpdate(
  record: SubagentRecord,
  status: SubagentStatus,
  handoff: SubagentHandoff,
  worktreeInspection?: WorktreeInspection | null,
): string {
  return `[Subagent update: ${record.id}]\n${formatHandoffForCoordinator(record, status, handoff, worktreeInspection)}`;
}

async function deliverSignalsViaCommit(
  runSignal: (
    fn: (tx: Tx) => Promise<SignalResult>,
    context: Context,
  ) => Promise<unknown>,
  waiters: readonly SubagentWaiter[],
  subagentId: string,
  status: string,
  context: Context,
): Promise<void> {
  for (const waiter of waiters) {
    if (waiter.targetIds.length > 0 && !waiter.targetIds.includes(subagentId)) {
      continue;
    }
    await runSignal(
      (tx) =>
        tx.signal(waiter.taskId, SubagentDoneSignal, waiter.key, {
          subagentId,
          status,
        }),
      context,
    ).catch(() => {});
  }
}

export const SubagentAnchorTask = defineTask<
  { subagentId: string },
  { phase: 'hold' },
  { stopped: boolean }
>({
  name: 'mate.subagent.anchor',
  version: 1,
  initial: () => ({ phase: 'hold' }),
  phases: {
    hold: async (task, runtime, context) => {
      if (task.state.wake?.reason === 'signal') {
        await runtime.commit(
          () => ({
            status: 'terminal',
            outcome: { status: 'completed', result: { stopped: true } },
          }),
          context,
        );
        return;
      }
      await runtime.commit(
        () => ({
          status: 'sleeping',
          checkpoint: { phase: 'hold' },
          signals: [StopAnchorSignal.key(STOP_KEY)],
        }),
        context,
      );
    },
  },
  abort: async (_task, runtime, context) => {
    await runtime.commit(
      () => ({
        status: 'terminal',
        outcome: { status: 'aborted', reason: 'stopped' },
      }),
      context,
    );
  },
});

export interface ReporterTaskInput {
  readonly subagentId: string;
  readonly parentConversationId: ConversationId;
  readonly childConversationId: ConversationId;
  readonly anchorTaskId: TaskId;
  readonly notifyParentOnDone: boolean;
}

export type ReporterTaskState = {
  phase: 'watch';
  nextSeq: number;
  lastReportedAnswerId?: number;
};

export const SubagentReporterTask = defineTask<
  ReporterTaskInput,
  ReporterTaskState,
  { reportedRuns: number }
>({
  name: 'mate.subagent.reporter',
  version: 1,
  initial: () => ({ phase: 'watch', nextSeq: 1 }),
  phases: {
    watch: async (task, runtime, context) => {
      const {
        subagentId,
        parentConversationId,
        childConversationId,
        notifyParentOnDone,
      } = task.input;
      const { nextSeq, lastReportedAnswerId } = task.state.checkpoint;
      if (task.state.wake === undefined) {
        await runtime.commit(
          () => ({
            status: 'sleeping',
            checkpoint: { phase: 'watch', nextSeq },
            signals: [
              SubmissionSettled.key(`run-${nextSeq}`),
              StopAnchorSignal.key(STOP_KEY),
            ],
          }),
          context,
        );
        return;
      }
      if (
        task.state.wake.reason === 'signal' &&
        task.state.wake.signal === StopAnchorSignal.name
      ) {
        await runtime.commit(
          () => ({
            status: 'terminal',
            outcome: {
              status: 'completed',
              result: { reportedRuns: nextSeq - 1 },
            },
          }),
          context,
        );
        return;
      }

      const signalState = await runtime.readSignal(
        SubmissionSettled,
        `run-${nextSeq}`,
        context,
      );
      const settled =
        signalState?.kind === 'value' ? signalState.value : undefined;
      const [meta, usage, ctxView] = await Promise.all([
        runtime.snapshot(SubagentMetaDoc, childConversationId, context),
        runtime.snapshot(UsageDoc, childConversationId, context),
        runtime.context(childConversationId, context),
      ]);
      const env = meta?.worktree
        ? await runtime.env(context).catch(() => undefined)
        : undefined;
      const worktreeInspection =
        meta?.worktree && env
          ? await inspectWorktree(env, meta.worktree, context).catch(() => null)
          : null;
      const handoff = extractHandoffFromConversation({
        meta,
        entries: ctxView.entries,
        settled,
        worktree: worktreeInspection,
      });
      const turns = countAssistantTurns(ctxView.entries);
      const toolCount = countToolCalls(ctxView.entries);
      const totals = subagentUsage(usage);
      const now = runtime.now();
      let nextStatus: SubagentStatus =
        settled?.status === 'done'
          ? 'idle'
          : settled?.reason === 'aborted'
            ? 'aborted'
            : 'failed';
      const error =
        settled?.status === 'unanswered'
          ? redact(
              `${settled.reason}${typeof settled.detail === 'string' && settled.detail ? `: ${settled.detail}` : ''}`,
            )
          : undefined;

      const regSnap = await runtime.snapshot(SubagentRegistryDoc, context);
      const existingRecord = regSnap?.items[subagentId];
      const previewRecord: SubagentRecord | null = existingRecord
        ? {
            ...existingRecord,
            status: nextStatus,
            handoff,
            turns,
            toolCount,
            ...totals,
            currentTool: null,
            updatedAt: now,
            finishedAt: now,
            ...(error ? { error } : {}),
          }
        : null;

      const duplicateAnswer =
        settled?.status === 'done' && settled.answer === lastReportedAnswerId;
      if (notifyParentOnDone && previewRecord && !duplicateAnswer) {
        const notifiedMemoKey = `notified-${nextSeq}`;
        const alreadyNotified = await runtime.memo<boolean>(
          notifiedMemoKey,
          context,
        );
        if (!alreadyNotified) {
          const parent = await runtime.conversation(
            parentConversationId,
            context,
          );
          if (parent) {
            await parent
              .submit(
                {
                  type: 'input',
                  content: formatSubagentParentUpdate(
                    previewRecord,
                    nextStatus,
                    handoff,
                    worktreeInspection,
                  ),
                  whenBusy: 'followUp',
                  onAbort: 'withdraw',
                },
                context,
              )
              .catch(() => {});
          }
          await runtime.memo(notifiedMemoKey, true, context);
        }
      }

      let matchingWaiters: SubagentWaiter[] = [];
      await runtime.commit(async (tx) => {
        const reg = await tx.doc(SubagentRegistryDoc);
        const current = reg.items[subagentId];
        if (
          current &&
          (current.reporterRunSeq !== nextSeq || current.waitingMessage)
        )
          return;
        matchingWaiters = clonePlain(Object.values(reg.waiters));
        if (current) {
          if (current.status === 'aborted') nextStatus = 'aborted';
          current.status = nextStatus;
          delete current.toolsHeld;
          current.handoff = handoff;
          current.turns = turns;
          current.toolCount = toolCount;
          Object.assign(current, totals);
          current.currentTool = null;
          current.updatedAt = now;
          current.finishedAt = now;
          delete current.activeSubmissionId;
          if (error) current.error = error;
          else delete current.error;
        }
        return undefined;
      }, context);

      if (matchingWaiters.length > 0) {
        await deliverSignalsViaCommit(
          async (fn, ctx) => {
            await runtime.commit(async (tx) => {
              await fn(tx);
              return undefined;
            }, ctx);
          },
          matchingWaiters,
          subagentId,
          nextStatus,
          context,
        );
      }

      const nextAnswerId =
        settled?.status === 'done' ? settled.answer : lastReportedAnswerId;
      await runtime.commit(
        () =>
          nextStatus === 'aborted'
            ? {
                status: 'terminal',
                outcome: {
                  status: 'completed',
                  result: { reportedRuns: nextSeq },
                },
              }
            : {
                status: 'sleeping',
                checkpoint: {
                  phase: 'watch',
                  nextSeq: nextSeq + 1,
                  ...(nextAnswerId !== undefined
                    ? { lastReportedAnswerId: nextAnswerId }
                    : {}),
                },
                signals: [
                  SubmissionSettled.key(`run-${nextSeq + 1}`),
                  StopAnchorSignal.key(STOP_KEY),
                ],
              },
        context,
      );
    },
  },
  abort: async (task, runtime, context) => {
    const { subagentId } = task.input;
    const now = runtime.now();
    let waiters: SubagentWaiter[] = [];
    await runtime.commit(async (tx) => {
      const reg = await tx.doc(SubagentRegistryDoc);
      waiters = clonePlain(Object.values(reg.waiters));
      const item = reg.items[subagentId];
      if (item && (item.status === 'running' || item.status === 'idle')) {
        item.status = 'aborted';
        delete item.toolsHeld;
        item.currentTool = null;
        item.updatedAt = now;
        item.finishedAt = now;
        delete item.activeSubmissionId;
      }
      return undefined;
    }, context);
    if (waiters.length > 0) {
      await deliverSignalsViaCommit(
        async (fn, ctx) => {
          await runtime.commit(async (tx) => {
            await fn(tx);
            return undefined;
          }, ctx);
        },
        waiters,
        subagentId,
        'aborted',
        context,
      );
    }
    await runtime.commit(
      () => ({
        status: 'terminal',
        outcome: { status: 'aborted', reason: 'stopped' },
      }),
      context,
    );
  },
});

const REPORT_HANDOFF_PARAMETERS = Type.Object({
  summary: Type.String({
    description: 'Concise 1-3 sentence summary of outcome and conclusions.',
  }),
  status: Type.Optional(
    Type.Union([
      Type.Literal('complete'),
      Type.Literal('partial'),
      Type.Literal('blocked'),
      Type.Literal('failed'),
    ]),
  ),
  findings: Type.Optional(Type.Array(Type.String())),
  files_changed: Type.Optional(Type.Array(Type.String())),
  verification: Type.Optional(Type.Array(Type.String())),
  next_steps: Type.Optional(Type.Array(Type.String())),
  artifacts: Type.Optional(Type.Array(Type.String())),
});

export function reportHandoffTool(): ToolRegistration<
  typeof REPORT_HANDOFF_PARAMETERS
> {
  return {
    name: REPORT_HANDOFF_TOOL,
    description:
      'Report structured results back to the coordinator subagent and end this turn cleanly.',
    parameters: REPORT_HANDOFF_PARAMETERS,
    deferred: true,
    replay: 'safe',
    execute: async (args, api, context) => {
      const handoff: SubagentHandoff = {
        summary: redact(args.summary),
        status: args.status ?? 'complete',
        ...(args.findings && args.findings.length > 0
          ? { findings: args.findings.map((f) => redact(f)) }
          : {}),
        ...(args.files_changed && args.files_changed.length > 0
          ? { filesChanged: args.files_changed.map((f) => redact(f)) }
          : {}),
        ...(args.verification && args.verification.length > 0
          ? { verification: args.verification.map((v) => redact(v)) }
          : {}),
        ...(args.next_steps && args.next_steps.length > 0
          ? { nextSteps: args.next_steps.map((s) => redact(s)) }
          : {}),
        ...(args.artifacts && args.artifacts.length > 0
          ? { artifacts: args.artifacts.map((a) => redact(a)) }
          : {}),
        source: 'structured',
      };
      await api.commit(async (tx) => {
        const meta = await tx.doc(SubagentMetaDoc, api.conversationId);
        meta.latestHandoff = handoff;
      }, context);
      return {
        output: [{ type: 'text', text: 'Handoff reported.' }],
        details: handoff as unknown as JsonValue,
        control: { terminate: true },
      };
    },
  };
}

const THINKING_ENUM = Type.Union(
  SUBAGENT_THINKING_LEVELS.map((level) => Type.Literal(level)),
);

const ISOLATION_ENUM = Type.Union([
  Type.Literal('auto'),
  Type.Literal('shared'),
  Type.Literal('worktree'),
  Type.Literal('ephemeral-sandbox'),
]);

function launchParameters(ids: string[]) {
  const role = Type.Union(ids.map((id) => Type.Literal(id)));
  const run = Type.Object({
    role,
    prompt: Type.String({
      description: 'Concrete assignment, scope, and done criteria.',
    }),
    title: Type.Optional(Type.String({ description: 'Short label for UI.' })),
    agent: Type.Optional(
      Type.String({
        description:
          'Optional Crew teammate ID. Omit to delegate to an ordinary role on your own profile. Unavailable launches can suggest eligible names for explicit teams.',
      }),
    ),
    model: Type.Optional(
      Type.String({
        description: 'Optional explicit provider/modelId override.',
      }),
    ),
    thinking: Type.Optional(THINKING_ENUM),
    isolation: Type.Optional(ISOLATION_ENUM),
    cwd: Type.Optional(
      Type.String({ description: 'Working directory inside /workspace.' }),
    ),
    max_turns: Type.Optional(Type.Integer(SUBAGENT_TURN_LIMITS)),
    timeout_seconds: Type.Optional(
      Type.Integer({ minimum: 10, maximum: 2_400 }),
    ),
    base_ref: Type.Optional(
      Type.String({ description: 'Git base ref for worktree isolation.' }),
    ),
  });

  const spawn = Type.Object({
    role,
    prompt: Type.String({
      description: 'Initial assignment for the persistent background subagent.',
    }),
    title: Type.Optional(Type.String()),
    agent: Type.Optional(Type.String()),
    model: Type.Optional(Type.String()),
    thinking: Type.Optional(THINKING_ENUM),
    isolation: Type.Optional(ISOLATION_ENUM),
    cwd: Type.Optional(Type.String()),
    max_turns: Type.Optional(Type.Integer(SUBAGENT_TURN_LIMITS)),
    base_ref: Type.Optional(Type.String()),
    notify_on_done: Type.Optional(Type.Boolean()),
  });

  return { run, spawn };
}

const SUBAGENT_MESSAGE_PARAMETERS = Type.Object({
  id: Type.String({ description: 'Target background subagent ID.' }),
  message: Type.String({ description: 'Message or steering instruction.' }),
  steer: Type.Optional(
    Type.Boolean({
      description: 'Inject mid-run at the next tool boundary when true.',
    }),
  ),
  wait: Type.Optional(
    Type.Boolean({
      description: 'Block this tool call until the child settles.',
    }),
  ),
  timeout_seconds: Type.Optional(Type.Integer({ minimum: 10, maximum: 2_400 })),
});

const SUBAGENT_WAIT_PARAMETERS = Type.Object({
  ids: Type.Optional(
    Type.Array(Type.String(), {
      description:
        'Subagent IDs to await; all running background ones if omitted.',
    }),
  ),
  mode: Type.Optional(Type.Union([Type.Literal('all'), Type.Literal('any')])),
  timeout_seconds: Type.Optional(Type.Integer({ minimum: 5, maximum: 1_800 })),
});

const SUBAGENT_MANAGE_PARAMETERS = Type.Object({
  action: Type.Union([
    Type.Literal('list'),
    Type.Literal('inspect'),
    Type.Literal('stop'),
  ]),
  id: Type.Optional(Type.String()),
});

const WORKTREE_PARAMETERS = Type.Object({
  action: Type.Union([
    Type.Literal('list'),
    Type.Literal('inspect'),
    Type.Literal('integrate'),
    Type.Literal('cleanup'),
    Type.Literal('cleanup_all'),
  ]),
  id: Type.Optional(Type.String()),
  strategy: Type.Optional(
    Type.Union([
      Type.Literal('merge'),
      Type.Literal('squash'),
      Type.Literal('cherry-pick'),
    ]),
  ),
  delete_branch: Type.Optional(Type.Boolean()),
});

type RunCheckpoint = {
  messageRun?: number;
  subagentId: string;
  conversationId: ConversationId;
  notifyKey: string;
  isolation: SubagentIsolation;
  worktree?: SubagentWorktreeRef;
  until?: number;
};

type WaitCheckpoint = {
  attempt: number;
  waitKey: string;
  targetIds: string[];
  until: number;
};

export interface SubagentToolsDeps {
  readonly promptOverride?: PromptLookup | undefined;
  readonly installedProfile?: Profile;
  readonly parentProfile: () => BrainProfile;
  readonly currentPeer?: (meta: Readonly<SubagentMetaState>) => Profile | null;
  readonly profiles: ReadonlyMap<string, BrainProfile>;
  readonly setup: ModelSetup;
  readonly availableModels?: readonly string[];
  readonly workspaceRoot?: string;
  readonly coreExtensionName: string;
  readonly releaseEphemeral?: (subagentId: string) => Promise<void>;
  readonly onRegistryHint?: () => void;
}

function errorToolResult(message: string): ToolExecutionResult {
  return {
    output: [{ type: 'text', text: message }],
    isError: true,
  };
}

function eligibleTeammates(
  parentProfile: Profile,
  profiles: ReadonlyMap<string, BrainProfile>,
  roleSpec: SubagentRoleSpec,
  requestedIsolation?: SubagentIsolation | 'auto',
): string[] {
  const eligible = new Set<string>();
  for (const id of parentProfile.teammates ?? []) {
    if (id === parentProfile.id || !/^[a-z][a-z0-9-]{0,30}$/.test(id)) continue;
    const candidate = profiles.get(id)?.profile;
    if (
      candidate?.id === id &&
      !validateSubagentDelegation({
        parentProfile,
        roleSpec,
        agentProfile: candidate,
        ...(requestedIsolation ? { requestedIsolation } : {}),
      })
    ) {
      eligible.add(id);
      if (eligible.size === 10) break;
    }
  }
  return [...eligible];
}

async function resolveLaunchPlan(
  deps: SubagentToolsDeps,
  api: ToolExecutionApi,
  args: {
    readonly role: string;
    readonly title?: string;
    readonly agent?: string;
    readonly model?: string;
    readonly thinking?: ThinkingLevel;
    readonly isolation?: SubagentIsolation | 'auto';
    readonly cwd?: string;
    readonly base_ref?: string;
  },
  context: Context,
): Promise<
  | {
      readonly ok: true;
      readonly roleSpec: SubagentRoleSpec;
      readonly parent: BrainProfile;
      readonly agentBrainProfile: BrainProfile | null;
      readonly model: { readonly provider: string; readonly modelId: string };
      readonly thinking: ThinkingLevel;
      readonly isolation: SubagentIsolation;
      readonly subagentId: string;
      readonly title: string;
      readonly cwd: string;
      readonly worktree: WorktreeInfo | null;
      readonly instructions: string;
      readonly allowedTools: ToolRegistration[];
      readonly peerToolBoundaryFingerprint: string | undefined;
    }
  | { readonly ok: false; readonly error: string }
> {
  const parent = deps.parentProfile();
  const selected = enabledSubagentRoles(parent.profile).find(
    ({ roleSpec }) => roleSpec.id === args.role,
  );
  if (!selected) {
    return { ok: false, error: `Unknown subagent role ${args.role}` };
  }
  const { defaults, roleSpec } = selected;
  const peerId = args.agent;
  const agentBrainProfile =
    peerId !== undefined &&
    (peerId === parent.profile.id ||
      parent.profile.teammates === undefined ||
      parent.profile.teammates.includes(peerId))
      ? (deps.profiles.get(peerId) ?? null)
      : null;
  const denial = validateSubagentDelegation({
    parentProfile: parent.profile,
    roleSpec,
    agentProfile: agentBrainProfile?.profile ?? null,
    requestedIsolation: args.isolation,
  });
  if (
    peerId !== undefined &&
    (agentBrainProfile?.profile.id !== peerId || denial)
  ) {
    const eligible = eligibleTeammates(
      parent.profile,
      deps.profiles,
      roleSpec,
      args.isolation,
    );
    return {
      ok: false,
      error:
        eligible.length > 0
          ? `Named agent unavailable. Eligible teammates: ${eligible.join(', ')}.`
          : 'Named agent unavailable.',
    };
  }
  if (denial) return { ok: false, error: denial };

  let resolvedModel: {
    readonly model: BrainProfile['model'];
    readonly thinking: ThinkingLevel;
  };
  try {
    resolvedModel = resolveSubagentModel({
      roleSpec,
      routing: defaults?.routing,
      requestedModel: args.model,
      requestedThinking: args.thinking ?? defaults?.thinking,
      agentDefaultModel:
        agentBrainProfile?.profile.defaultModel ?? defaults?.model ?? null,
      parentModel: parent.model,
      parentThinking: parent.thinking,
      setup: deps.setup,
      availableModels: deps.availableModels,
    });
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }

  const crossBoundary = agentBrainProfile
    ? needsIsolatedSandbox(parent.profile, agentBrainProfile.profile)
    : false;
  let isolation: SubagentIsolation;
  if (crossBoundary) {
    isolation = 'ephemeral-sandbox';
  } else if (args.isolation && args.isolation !== 'auto') {
    if (
      parent.profile.tools.subagents === 'readonly' &&
      args.isolation === 'worktree'
    ) {
      return {
        ok: false,
        error: `Read-only profile ${parent.profile.id} cannot create writable worktrees`,
      };
    }
    isolation = args.isolation;
  } else {
    isolation =
      parent.profile.tools.subagents === 'readonly' &&
      roleSpec.defaultIsolation === 'worktree'
        ? 'shared'
        : roleSpec.defaultIsolation;
  }

  const snapshot = await api.commit(async (tx) => {
    const reg = await tx.doc(SubagentRegistryDoc);
    const seq = reg.nextId;
    reg.nextId = seq + 1;
    return seq;
  }, context);
  const title = (args.title?.trim() || `${roleSpec.id}-${snapshot}`).slice(
    0,
    80,
  );
  const subagentId = sanitizeWorktreeSlug(`${snapshot}-${title}`);
  const repoRoot = deps.workspaceRoot ?? WORKSPACE;

  let cwd: string;
  let worktree: WorktreeInfo | null = null;
  if (isolation === 'worktree') {
    if (!api.env) {
      return {
        ok: false,
        error: 'Worktree isolation requires an execution environment',
      };
    }
    worktree = await createWorktree(
      api.env,
      {
        repoRoot,
        slug: subagentId,
        baseRef: args.base_ref,
        id: subagentId,
      },
      context,
    );
    cwd = worktree.path;
  } else if (isolation === 'ephemeral-sandbox') {
    cwd = repoRoot;
  } else {
    cwd = resolveWithin(repoRoot, args.cwd);
  }

  const allowedTools = resolveChildTools(
    api.registry,
    deps.coreExtensionName,
    parent.profile,
    roleSpec,
    agentBrainProfile?.profile ?? null,
  );
  const builtInRole = SUBAGENT_ROLE_IDS.find((id) => id === roleSpec.id);
  const instructions = buildChildInstructions({
    extraInstructions: defaults?.instructions,
    roleGuidance: builtInRole
      ? roleInstructions(builtInRole, deps.promptOverride)
      : undefined,
    roleSpec,
    agentProfile: agentBrainProfile?.profile ?? null,
    isolation,
    cwd,
    worktree,
  });

  const fingerprint =
    agentBrainProfile && agentBrainProfile.profile.id !== parent.profile.id
      ? peerToolBoundaryFingerprint(
          parent.profile,
          agentBrainProfile.profile,
          roleSpec,
        )
      : undefined;
  if (fingerprint && agentBrainProfile) {
    const agent = agentBrainProfile.profile.id;
    try {
      const current = deps.currentPeer?.({
        subagentId,
        role: roleSpec.id,
        readOnly: roleSpec.readOnly,
        agent,
        title,
        isolation,
        cwd,
        ephemeralProfileId: agent,
        instructions,
        peerToolBoundaryFingerprint: fingerprint,
      });
      if (current !== agentBrainProfile.profile)
        return { ok: false, error: 'Named agent unavailable.' };
    } catch {
      return { ok: false, error: 'Named agent unavailable.' };
    }
  }
  return {
    ok: true,
    roleSpec: defaults?.maxTurns
      ? { ...roleSpec, defaultMaxTurns: defaults.maxTurns }
      : roleSpec,
    parent,
    agentBrainProfile,
    model: {
      provider: resolvedModel.model.provider,
      modelId: resolvedModel.model.id,
    },
    thinking: resolvedModel.thinking,
    isolation,
    subagentId,
    title,
    cwd,
    worktree,
    instructions,
    allowedTools,
    peerToolBoundaryFingerprint: fingerprint,
  };
}

async function readChildEntries(
  api: ToolExecutionApi,
  conversationId: ConversationId,
  context: Context,
): Promise<readonly EntryRecord[]> {
  const page = await api.commit(
    (tx) => tx.scanEntries({ conversationId, order: 'ascending' }, 200),
    context,
  );
  return page.items;
}

export function subagentTools(deps: SubagentToolsDeps): ToolRegistration[] {
  const parent = deps.installedProfile ?? deps.parentProfile().profile;
  const roles = enabledSubagentRoles(parent);
  const choices = roles
    .map(({ roleSpec }) => `${roleSpec.id}: ${roleSpec.label}`)
    .join('; ');
  const roleIds = roles.map(({ roleSpec }) => roleSpec.id);
  const parameters = launchParameters(roleIds);
  const teammateDescription = () => {
    const current = deps.parentProfile().profile;
    if (!current.teammates?.length) return '';
    const groups = new Map<string, string[]>();
    for (const { roleSpec } of enabledSubagentRoles(current)) {
      if (!roleIds.includes(roleSpec.id)) continue;
      const names = eligibleTeammates(current, deps.profiles, roleSpec);
      if (!names.length) continue;
      const label = names.join(', ');
      const group = groups.get(label) ?? [];
      group.push(roleSpec.id);
      groups.set(label, group);
      if (group.length === 10 || groups.size === 10) break;
    }
    if (!groups.size) return '';
    const byRole = [...groups].map(
      ([names, ids]) => `${ids.join(', ')}: ${names}`,
    );
    return ` Eligible teammates by role (ephemeral-sandbox): ${byRole.join('; ')}.`;
  };
  const runTool: ToolRegistration<typeof parameters.run> = {
    name: SUBAGENT_RUN_TOOL,
    get description() {
      return (
        'Delegate a task to a durable child subagent and wait for its structured handoff. Safe to call in parallel for multiple independent subtasks. Roles: ' +
        choices +
        teammateDescription()
      );
    },
    parameters: parameters.run,
    replay: 'safe',
    execute: async (args, api, context) => {
      const finalizeRun = async (
        checkpoint: RunCheckpoint,
        timedOut: boolean,
      ) => {
        try {
          if (timedOut) {
            const child = await api.conversation(
              checkpoint.conversationId,
              context,
            );
            await child?.abort(context);
          }
          const settledSignal = timedOut
            ? undefined
            : await api.readSignal(
                SubmissionSettled,
                checkpoint.notifyKey,
                context,
              );
          const settled =
            settledSignal?.kind === 'value' ? settledSignal.value : undefined;
          const [meta, usage, entries] = await Promise.all([
            api.snapshot(SubagentMetaDoc, checkpoint.conversationId, context),
            api.snapshot(UsageDoc, checkpoint.conversationId, context),
            readChildEntries(api, checkpoint.conversationId, context),
          ]);
          const worktreeInspection =
            checkpoint.worktree && api.env
              ? await inspectWorktree(
                  api.env,
                  checkpoint.worktree,
                  context,
                ).catch(() => null)
              : null;
          const handoff = extractHandoffFromConversation({
            meta,
            entries,
            settled,
            worktree: worktreeInspection,
          });
          const turns = countAssistantTurns(entries);
          const toolCount = countToolCalls(entries);
          const totals = subagentUsage(usage);
          const now = api.now();
          let finalStatus: SubagentStatus = timedOut
            ? 'aborted'
            : settled?.status === 'done'
              ? 'done'
              : settled?.reason === 'aborted'
                ? 'aborted'
                : 'failed';
          const error = timedOut
            ? 'subagent timed out'
            : settled?.status === 'unanswered'
              ? redact(
                  `${settled.reason}${typeof settled.detail === 'string' && settled.detail ? `: ${settled.detail}` : ''}`,
                )
              : undefined;

          let snapshotRecord: SubagentRecord | null = null;
          await api.commit(async (tx) => {
            const reg = await tx.doc(SubagentRegistryDoc);
            const item = reg.items[checkpoint.subagentId];
            if (item) {
              if (item.status === 'aborted') finalStatus = 'aborted';
              item.status = finalStatus;
              item.handoff = handoff;
              item.turns = turns;
              item.toolCount = toolCount;
              Object.assign(item, totals);
              item.currentTool = null;
              item.updatedAt = now;
              item.finishedAt = now;
              delete item.activeSubmissionId;
              if (error) item.error = error;
              snapshotRecord = clonePlain(item);
            }
          }, context);
          deps.onRegistryHint?.();

          const summaryText = snapshotRecord
            ? formatHandoffForCoordinator(
                snapshotRecord,
                finalStatus,
                handoff,
                worktreeInspection,
              )
            : handoff.summary;
          return {
            output: [{ type: 'text' as const, text: summaryText }],
            isError: finalStatus !== 'done',
            details: {
              subagentId: checkpoint.subagentId,
              status: finalStatus,
              handoff,
              turns,
              ...totals,
              ...(worktreeInspection ? { worktree: worktreeInspection } : {}),
            } as unknown as JsonValue,
          };
        } finally {
          if (checkpoint.isolation === 'ephemeral-sandbox') {
            await deps.releaseEphemeral?.(checkpoint.subagentId);
          }
        }
      };

      const checkpoint = api.checkpoint as RunCheckpoint | undefined;
      if (api.wake !== undefined && checkpoint) {
        return finalizeRun(checkpoint, api.wake.reason === 'expired');
      }

      const existing = await api.memo<RunCheckpoint>('started', context);
      if (existing) {
        return {
          kind: 'sleep',
          signals: [SubmissionSettled.key(existing.notifyKey)],
          ...(existing.until !== undefined ? { until: existing.until } : {}),
          checkpoint: existing,
        };
      }

      let plan: Awaited<ReturnType<typeof resolveLaunchPlan>>;
      try {
        plan = await resolveLaunchPlan(deps, api, args, context);
      } catch (error) {
        return errorToolResult(
          error instanceof Error ? error.message : String(error),
        );
      }
      if (!plan.ok) return errorToolResult(plan.error);

      const coreExt = api.registry.extension(deps.coreExtensionName);
      const notifyKey = `run-${api.callId}`;
      const maxTurns = args.max_turns ?? plan.roleSpec.defaultMaxTurns;
      const now = api.now();
      const until = args.timeout_seconds
        ? now + args.timeout_seconds * 1_000
        : undefined;
      const worktreeRef: SubagentWorktreeRef | undefined = plan.worktree
        ? {
            id: plan.worktree.id,
            path: plan.worktree.path,
            branch: plan.worktree.branch,
            baseSha: plan.worktree.baseSha,
            repoRoot: plan.worktree.repoRoot,
          }
        : undefined;

      const conversationId = await api.commit(async (tx) => {
        const childRec = await tx.createConversation({
          ownership: { kind: 'task', taskId: api.taskId },
        });
        await configure(tx, childRec.id, {
          model: plan.model,
          thinkingLevel: plan.thinking,
          extensions: coreExt ? [coreExt] : [],
          tools: plan.allowedTools,
          modelTools: plan.allowedTools,
          cwd: plan.cwd,
          maxTurns,
        });
        const meta = await tx.doc(SubagentMetaDoc, childRec.id);
        meta.subagentId = plan.subagentId;
        meta.role = plan.roleSpec.id;
        meta.readOnly = plan.roleSpec.readOnly;
        if (plan.agentBrainProfile) {
          meta.agent = plan.agentBrainProfile.profile.id;
          meta.ephemeralProfileId = plan.agentBrainProfile.profile.id;
        }
        if (plan.peerToolBoundaryFingerprint) {
          meta.peerToolBoundaryFingerprint = plan.peerToolBoundaryFingerprint;
        }
        meta.title = plan.title;
        meta.isolation = plan.isolation;
        meta.cwd = plan.cwd;
        if (worktreeRef) meta.worktree = worktreeRef;
        meta.instructions = plan.instructions;

        const reg = await tx.doc(SubagentRegistryDoc);
        reg.items[plan.subagentId] = {
          id: plan.subagentId,
          parentConversationId: api.conversationId,
          conversationId: childRec.id,
          ownerTaskId: api.taskId,
          mode: 'foreground',
          role: plan.roleSpec.id,
          ...(plan.agentBrainProfile
            ? { agent: plan.agentBrainProfile.profile.id }
            : {}),
          title: plan.title,
          model: `${plan.model.provider}/${plan.model.modelId}`,
          thinking: plan.thinking,
          isolation: plan.isolation,
          cwd: plan.cwd,
          ...(worktreeRef ? { worktree: worktreeRef } : {}),
          ...(plan.isolation === 'ephemeral-sandbox' && plan.agentBrainProfile
            ? { ephemeralProfileId: plan.agentBrainProfile.profile.id }
            : {}),
          status: 'running',
          notifyParentOnDone: false,
          reporterRunSeq: 0,
          maxTurns,
          createdAt: now,
          updatedAt: now,
          turns: 0,
          toolCount: 0,
          costUsd: 0,
        };
        return childRec.id;
      }, context);

      deps.onRegistryHint?.();

      const child = await api.conversation(conversationId, context);
      if (!child) {
        return errorToolResult('Failed to open child conversation handle');
      }
      const submission = await child.submit(
        {
          type: 'input',
          content: args.prompt,
          notify: { taskId: api.taskId, key: notifyKey },
        },
        context,
      );
      await api.commit(async (tx) => {
        const reg = await tx.doc(SubagentRegistryDoc);
        const item = reg.items[plan.subagentId];
        if (item) {
          item.activeSubmissionId = submission.id;
          item.updatedAt = api.now();
        }
      }, context);

      const nextCheckpoint: RunCheckpoint = {
        subagentId: plan.subagentId,
        conversationId,
        notifyKey,
        isolation: plan.isolation,
        ...(worktreeRef ? { worktree: worktreeRef } : {}),
        ...(until !== undefined ? { until } : {}),
      };
      const saved = await api.memo<RunCheckpoint>(
        'started',
        nextCheckpoint,
        context,
      );
      return {
        kind: 'sleep',
        signals: [SubmissionSettled.key(saved.notifyKey)],
        ...(saved.until !== undefined ? { until: saved.until } : {}),
        checkpoint: saved,
      };
    },
    cancel: async (_args, api, context) => {
      const checkpoint = api.checkpoint as RunCheckpoint | undefined;
      if (!checkpoint) return;
      const now = api.now();
      await api.commit(async (tx) => {
        const reg = await tx.doc(SubagentRegistryDoc);
        const item = reg.items[checkpoint.subagentId];
        if (item && item.status === 'running') {
          item.status = 'aborted';
          item.currentTool = null;
          item.updatedAt = now;
          item.finishedAt = now;
          delete item.activeSubmissionId;
        }
      }, context);
      deps.onRegistryHint?.();
      if (checkpoint.isolation === 'ephemeral-sandbox') {
        await deps.releaseEphemeral?.(checkpoint.subagentId);
      }
    },
  };

  const spawnTool: ToolRegistration<typeof parameters.spawn> = {
    name: SUBAGENT_SPAWN_TOOL,
    get description() {
      return (
        'Spawn a persistent background subagent that stays alive across turns so you can steer, follow up, wait, or stop it. Roles: ' +
        choices +
        teammateDescription()
      );
    },
    parameters: parameters.spawn,
    replay: 'unsafe',
    execute: async (args, api, context) => {
      let plan: Awaited<ReturnType<typeof resolveLaunchPlan>>;
      try {
        plan = await resolveLaunchPlan(deps, api, args, context);
      } catch (error) {
        return errorToolResult(
          error instanceof Error ? error.message : String(error),
        );
      }
      if (!plan.ok) return errorToolResult(plan.error);

      const coreExt = api.registry.extension(deps.coreExtensionName);
      const notifyParentOnDone = args.notify_on_done ?? true;
      const maxTurns = args.max_turns ?? plan.roleSpec.defaultMaxTurns;
      const now = api.now();
      const worktreeRef: SubagentWorktreeRef | undefined = plan.worktree
        ? {
            id: plan.worktree.id,
            path: plan.worktree.path,
            branch: plan.worktree.branch,
            baseSha: plan.worktree.baseSha,
            repoRoot: plan.worktree.repoRoot,
          }
        : undefined;

      const created = await api.commit(async (tx) => {
        const anchorTaskId = await tx.createTask(
          SubagentAnchorTask,
          { subagentId: plan.subagentId },
          {
            ownership: { kind: 'conversation' },
            conversationId: api.conversationId,
            background: true,
          },
        );
        const childRec = await tx.createConversation({
          ownership: { kind: 'task', taskId: anchorTaskId },
        });
        const reporterTaskId = await tx.createTask(
          SubagentReporterTask,
          {
            subagentId: plan.subagentId,
            parentConversationId: api.conversationId,
            childConversationId: childRec.id,
            anchorTaskId,
            notifyParentOnDone,
          },
          {
            ownership: { kind: 'conversation' },
            conversationId: api.conversationId,
            background: true,
          },
        );
        await configure(tx, childRec.id, {
          model: plan.model,
          thinkingLevel: plan.thinking,
          extensions: coreExt ? [coreExt] : [],
          tools: plan.allowedTools,
          modelTools: plan.allowedTools,
          cwd: plan.cwd,
          maxTurns,
        });
        const meta = await tx.doc(SubagentMetaDoc, childRec.id);
        meta.subagentId = plan.subagentId;
        meta.role = plan.roleSpec.id;
        meta.readOnly = plan.roleSpec.readOnly;
        if (plan.agentBrainProfile) {
          meta.agent = plan.agentBrainProfile.profile.id;
          meta.ephemeralProfileId = plan.agentBrainProfile.profile.id;
        }
        if (plan.peerToolBoundaryFingerprint) {
          meta.peerToolBoundaryFingerprint = plan.peerToolBoundaryFingerprint;
        }
        meta.title = plan.title;
        meta.isolation = plan.isolation;
        meta.cwd = plan.cwd;
        if (worktreeRef) meta.worktree = worktreeRef;
        meta.instructions = plan.instructions;

        const reg = await tx.doc(SubagentRegistryDoc);
        reg.items[plan.subagentId] = {
          id: plan.subagentId,
          parentConversationId: api.conversationId,
          conversationId: childRec.id,
          ownerTaskId: anchorTaskId,
          anchorTaskId,
          reporterTaskId,
          mode: 'background',
          role: plan.roleSpec.id,
          ...(plan.agentBrainProfile
            ? { agent: plan.agentBrainProfile.profile.id }
            : {}),
          title: plan.title,
          model: `${plan.model.provider}/${plan.model.modelId}`,
          thinking: plan.thinking,
          isolation: plan.isolation,
          cwd: plan.cwd,
          ...(worktreeRef ? { worktree: worktreeRef } : {}),
          ...(plan.isolation === 'ephemeral-sandbox' && plan.agentBrainProfile
            ? { ephemeralProfileId: plan.agentBrainProfile.profile.id }
            : {}),
          status: 'running',
          notifyParentOnDone,
          reporterRunSeq: 1,
          maxTurns,
          createdAt: now,
          updatedAt: now,
          turns: 0,
          toolCount: 0,
          costUsd: 0,
        };
        return {
          conversationId: childRec.id,
          reporterTaskId,
        };
      }, context);

      deps.onRegistryHint?.();

      const child = await api.conversation(created.conversationId, context);
      if (!child) {
        return errorToolResult(
          'Failed to open background subagent conversation',
        );
      }
      const submission = await child.submit(
        {
          type: 'input',
          content: args.prompt,
          notify: { taskId: created.reporterTaskId, key: 'run-1' },
        },
        context,
      );
      await api.commit(async (tx) => {
        const reg = await tx.doc(SubagentRegistryDoc);
        const item = reg.items[plan.subagentId];
        if (item?.status === 'running' && !item.messageRun) {
          item.activeSubmissionId = submission.id;
          item.updatedAt = api.now();
        }
      }, context);

      const info = {
        subagent_id: plan.subagentId,
        status: 'running',
        role: plan.roleSpec.id,
        ...(plan.agentBrainProfile
          ? { agent: plan.agentBrainProfile.profile.id }
          : {}),
        model: `${plan.model.provider}/${plan.model.modelId}`,
        isolation: plan.isolation,
        ...(worktreeRef
          ? { branch: worktreeRef.branch, worktree_path: worktreeRef.path }
          : {}),
      };
      return {
        output: [
          {
            type: 'text',
            text: `Spawned background subagent \`${plan.subagentId}\` (${plan.roleSpec.id}, model \`${info.model}\`, isolation \`${plan.isolation}\`${worktreeRef ? `, branch \`${worktreeRef.branch}\`` : ''}).`,
          },
        ],
        details: info as unknown as JsonValue,
      };
    },
  };

  const messageTool: ToolRegistration<typeof SUBAGENT_MESSAGE_PARAMETERS> = {
    name: SUBAGENT_MESSAGE_TOOL,
    description:
      'Send a steer (mid-turn) or follow-up message to an existing background subagent, optionally waiting for it to finish.',
    parameters: SUBAGENT_MESSAGE_PARAMETERS,
    replay: 'unsafe',
    execute: async (args, api, context) => {
      const checkpoint = api.checkpoint as RunCheckpoint | undefined;
      if (api.wake !== undefined && checkpoint) {
        const timedOut = api.wake.reason === 'expired';
        if (timedOut) {
          const child = await api.conversation(
            checkpoint.conversationId,
            context,
          );
          await child?.abort(context);
        }
        const settledSignal = timedOut
          ? undefined
          : await api.readSignal(
              SubmissionSettled,
              checkpoint.notifyKey,
              context,
            );
        const settled =
          settledSignal?.kind === 'value' ? settledSignal.value : undefined;
        const [meta, usage, entries] = await Promise.all([
          api.snapshot(SubagentMetaDoc, checkpoint.conversationId, context),
          api.snapshot(UsageDoc, checkpoint.conversationId, context),
          readChildEntries(api, checkpoint.conversationId, context),
        ]);
        const worktreeInspection =
          checkpoint.worktree && api.env
            ? await inspectWorktree(
                api.env,
                checkpoint.worktree,
                context,
              ).catch(() => null)
            : null;
        const handoff = extractHandoffFromConversation({
          meta,
          entries,
          settled,
          worktree: worktreeInspection,
        });
        const turns = countAssistantTurns(entries);
        const toolCount = countToolCalls(entries);
        const totals = subagentUsage(usage);
        const now = api.now();
        let nextStatus: SubagentStatus = timedOut
          ? 'aborted'
          : settled?.status === 'done'
            ? 'idle'
            : settled?.reason === 'aborted'
              ? 'aborted'
              : 'failed';
        let snapshotRecord: SubagentRecord | null = null;
        let waiters: SubagentWaiter[] = [];
        await api.commit(async (tx) => {
          const reg = await tx.doc(SubagentRegistryDoc);
          const item = reg.items[checkpoint.subagentId];
          if (
            checkpoint.messageRun !== undefined &&
            item?.messageRun !== checkpoint.messageRun
          )
            return;
          waiters = clonePlain(Object.values(reg.waiters));
          if (item) {
            if (item.status === 'aborted') nextStatus = 'aborted';
            item.status = nextStatus;
            delete item.toolsHeld;
            item.handoff = handoff;
            item.turns = turns;
            item.toolCount = toolCount;
            Object.assign(item, totals);
            item.currentTool = null;
            item.updatedAt = now;
            item.finishedAt = now;
            delete item.activeSubmissionId;
            snapshotRecord = clonePlain(item);
          }
        }, context);
        if (waiters.length > 0) {
          await deliverSignalsViaCommit(
            (fn, ctx) => api.commit(fn, ctx),
            waiters,
            checkpoint.subagentId,
            nextStatus,
            context,
          );
        }
        deps.onRegistryHint?.();
        const text = snapshotRecord
          ? formatHandoffForCoordinator(
              snapshotRecord,
              nextStatus,
              handoff,
              worktreeInspection,
            )
          : handoff.summary;
        return {
          output: [{ type: 'text', text }],
          isError: nextStatus === 'failed' || nextStatus === 'aborted',
          details: {
            subagentId: checkpoint.subagentId,
            status: nextStatus,
            handoff,
            turns,
            ...totals,
          } as unknown as JsonValue,
        };
      }

      const wait = args.wait ?? false;
      const steer = args.steer ?? false;
      const lookup = await api.commit(async (tx) => {
        const reg = await tx.doc(SubagentRegistryDoc);
        const item = reg.items[args.id];
        if (!item)
          return { ok: false as const, error: `Unknown subagent ${args.id}` };
        if (item.mode !== 'background' || !item.reporterTaskId) {
          return {
            ok: false as const,
            error: `Subagent ${args.id} is not a background subagent`,
          };
        }
        if (item.status === 'aborted') {
          return {
            ok: false as const,
            error: `Subagent ${args.id} was stopped and cannot accept new messages`,
          };
        }
        const meta = await tx.doc(SubagentMetaDoc, item.conversationId);
        const denied = {
          ok: false as const,
          error: `Child delegation unavailable for subagent ${args.id}`,
        };
        if (!matchesWorker(item, meta)) return denied;
        if (item.agent !== undefined && item.agent !== parent.id) {
          if (!item.agent || item.isolation !== 'ephemeral-sandbox') {
            return denied;
          }
          try {
            if (deps.currentPeer?.(meta)?.id !== item.agent) return denied;
          } catch {
            return denied;
          }
        }
        if (item.toolsHeld)
          return { ok: false as const, error: 'Worker tools are on hold' };
        item.waitingMessage = wait;
        item.messageRun = (item.messageRun ?? item.reporterRunSeq) + 1;
        if (!wait) {
          item.reporterRunSeq += 1;
        }
        item.status = 'running';
        item.updatedAt = api.now();
        return {
          ok: true as const,
          record: clonePlain(item),
        };
      }, context);
      if (!lookup.ok) return errorToolResult(lookup.error);

      deps.onRegistryHint?.();

      const child = await api.conversation(
        lookup.record.conversationId,
        context,
      );
      if (!child) {
        return errorToolResult(`Conversation missing for subagent ${args.id}`);
      }

      if (!wait) {
        const submission = await child.submit(
          {
            type: 'input',
            content: args.message,
            whenBusy: steer ? 'steer' : 'followUp',
            notify: {
              taskId: lookup.record.reporterTaskId!,
              key: `run-${lookup.record.reporterRunSeq}`,
            },
          },
          context,
        );
        await api.commit(async (tx) => {
          const reg = await tx.doc(SubagentRegistryDoc);
          const item = reg.items[args.id];
          if (
            item?.status === 'running' &&
            item.messageRun === lookup.record.messageRun
          ) {
            item.activeSubmissionId = submission.id;
            item.updatedAt = api.now();
          }
        }, context);
        return {
          output: [
            {
              type: 'text',
              text: `Delivered ${steer ? 'steer' : 'follow-up'} message to subagent \`${args.id}\` (submission ${submission.id}).`,
            },
          ],
          details: {
            subagent_id: args.id,
            status: 'running',
            mode: steer ? 'steer' : 'followUp',
            submission_id: submission.id,
          } as unknown as JsonValue,
        };
      }

      const notifyKey = `msg-${api.callId}`;
      const submission = await child.submit(
        {
          type: 'input',
          content: args.message,
          whenBusy: steer ? 'steer' : 'followUp',
          notify: { taskId: api.taskId, key: notifyKey },
        },
        context,
      );
      await api.commit(async (tx) => {
        const reg = await tx.doc(SubagentRegistryDoc);
        const item = reg.items[args.id];
        if (
          item?.status === 'running' &&
          item.messageRun === lookup.record.messageRun
        ) {
          item.activeSubmissionId = submission.id;
          item.updatedAt = api.now();
        }
      }, context);
      const until = args.timeout_seconds
        ? api.now() + args.timeout_seconds * 1_000
        : undefined;
      const nextCheckpoint: RunCheckpoint = {
        subagentId: args.id,
        messageRun: lookup.record.messageRun,
        conversationId: lookup.record.conversationId,
        notifyKey,
        isolation: lookup.record.isolation,
        ...(lookup.record.worktree ? { worktree: lookup.record.worktree } : {}),
        ...(until !== undefined ? { until } : {}),
      };
      return {
        kind: 'sleep',
        signals: [SubmissionSettled.key(notifyKey)],
        ...(until !== undefined ? { until } : {}),
        checkpoint: nextCheckpoint,
      };
    },
  };

  const waitTool: ToolRegistration<typeof SUBAGENT_WAIT_PARAMETERS> = {
    name: SUBAGENT_WAIT_TOOL,
    description:
      'Wait for background subagents to reach a settled state (all or any), returning their handoffs.',
    parameters: SUBAGENT_WAIT_PARAMETERS,
    replay: 'safe',
    execute: async (args, api, context) => {
      const prevCheckpoint = api.checkpoint as WaitCheckpoint | undefined;
      const mode = args.mode ?? 'all';
      const now = api.now();
      const targetIdsFromArgs =
        args.ids && args.ids.length > 0 ? args.ids : undefined;

      const evalWait = async () => {
        const reg = await api.snapshot(SubagentRegistryDoc, context);
        const items = reg?.items ?? {};
        const targets =
          prevCheckpoint?.targetIds ??
          targetIdsFromArgs ??
          Object.values(items)
            .filter(
              (item) => item.mode === 'background' && item.status === 'running',
            )
            .map((item) => item.id);
        if (targets.length === 0) {
          return {
            satisfied: true,
            targets: Object.values(items).map((item) => item.id),
            items,
          };
        }
        const resolved = targets
          .map((id) => items[id])
          .filter((item): item is SubagentRecord => item !== undefined);
        const satisfied =
          resolved.length === 0 ||
          (mode === 'any'
            ? resolved.some((item) => item.status !== 'running')
            : resolved.every((item) => item.status !== 'running'));
        return { satisfied, targets, items };
      };

      const { satisfied, targets, items } = await evalWait();
      const timedOut = api.wake?.reason === 'expired';
      if (satisfied || timedOut) {
        if (prevCheckpoint?.waitKey) {
          await api.commit(async (tx) => {
            const reg = await tx.doc(SubagentRegistryDoc);
            delete reg.waiters[prevCheckpoint.waitKey];
          }, context);
        }
        const summaryLines = targets.map((id) => {
          const item = items[id];
          if (!item) return `- \`${id}\`: unknown subagent`;
          return `- \`${item.id}\` (${item.role}, \`${item.status}\`): ${item.handoff?.summary ?? 'running'}`;
        });
        const header = timedOut
          ? 'Timed out waiting for subagents:'
          : 'Subagent status:';
        return {
          output: [
            {
              type: 'text',
              text:
                summaryLines.length > 0
                  ? `${header}\n${summaryLines.join('\n')}`
                  : 'No subagents recorded.',
            },
          ],
          isError: timedOut,
          details: {
            timed_out: timedOut,
            subagents: targets
              .map((id) => items[id])
              .filter((item): item is SubagentRecord => item !== undefined),
          } as unknown as JsonValue,
        };
      }

      const attempt = (prevCheckpoint?.attempt ?? 0) + 1;
      const waitKey = `${api.callId}:${attempt}`;
      const until =
        prevCheckpoint?.until ??
        now + (args.timeout_seconds ?? DEFAULT_WAIT_TIMEOUT_S) * 1_000;
      await api.commit(async (tx) => {
        const reg = await tx.doc(SubagentRegistryDoc);
        if (prevCheckpoint?.waitKey) {
          delete reg.waiters[prevCheckpoint.waitKey];
        }
        reg.waiters[waitKey] = {
          taskId: api.taskId,
          key: waitKey,
          targetIds: [...targets],
          mode,
        };
      }, context);

      const nextCheckpoint: WaitCheckpoint = {
        attempt,
        waitKey,
        targetIds: [...targets],
        until,
      };
      return {
        kind: 'sleep',
        signals: [SubagentDoneSignal.key(waitKey)],
        until,
        checkpoint: nextCheckpoint,
      };
    },
    cancel: async (_args, api, context) => {
      const waitKey = (api.checkpoint as WaitCheckpoint | undefined)?.waitKey;
      if (!waitKey) return;
      await api.commit(async (tx) => {
        const reg = await tx.doc(SubagentRegistryDoc);
        delete reg.waiters[waitKey];
      }, context);
    },
  };

  const manageTool: ToolRegistration<typeof SUBAGENT_MANAGE_PARAMETERS> = {
    name: SUBAGENT_MANAGE_TOOL,
    description: 'List, inspect in detail, or stop subagents in this thread.',
    parameters: SUBAGENT_MANAGE_PARAMETERS,
    replay: 'safe',
    execute: async (args, api, context) => {
      const reg = await api.snapshot(SubagentRegistryDoc, context);
      const items = Object.values(reg?.items ?? {}).sort(
        (a, b) => a.createdAt - b.createdAt,
      );
      if (args.action === 'list') {
        if (items.length === 0) {
          return {
            output: [{ type: 'text', text: 'No subagents in this session.' }],
            details: { subagents: [] } as unknown as JsonValue,
          };
        }
        const lines = items.map(
          (item) =>
            `- \`${item.id}\` · ${item.role}${item.agent ? `/${item.agent}` : ''} · ${item.status} · ${item.isolation}${item.worktree ? ` (${item.worktree.branch})` : ''} · ${item.model} · turns=${item.turns} · ${usageLabel(item)}${item.handoff ? ` — ${item.handoff.summary}` : ''}`,
        );
        return {
          output: [{ type: 'text', text: lines.join('\n') }],
          details: { subagents: items } as unknown as JsonValue,
        };
      }

      if (!args.id) {
        return errorToolResult(`id is required for action=${args.action}`);
      }
      const record = reg?.items[args.id];
      if (!record) {
        return errorToolResult(`Unknown subagent ${args.id}`);
      }

      if (args.action === 'inspect') {
        const [meta, usage, entries] = await Promise.all([
          api.snapshot(SubagentMetaDoc, record.conversationId, context),
          api.snapshot(UsageDoc, record.conversationId, context),
          readChildEntries(api, record.conversationId, context),
        ]);
        const worktreeInspection =
          record.worktree && api.env
            ? await inspectWorktree(api.env, record.worktree, context).catch(
                () => null,
              )
            : null;
        return {
          output: [
            {
              type: 'text',
              text: formatHandoffForCoordinator(
                { ...record, ...subagentUsage(usage) },
                record.status,
                record.handoff ??
                  extractHandoffFromConversation({
                    meta,
                    entries,
                    settled: undefined,
                    worktree: worktreeInspection,
                  }),
                worktreeInspection,
              ),
            },
          ],
          details: {
            record,
            meta,
            usage,
            entriesCount: entries.length,
            ...(worktreeInspection ? { worktree: worktreeInspection } : {}),
          } as unknown as JsonValue,
        };
      }

      const child = await api.conversation(record.conversationId, context);
      await child?.abort(context);
      const taskSignals = [record.anchorTaskId, record.reporterTaskId].filter(
        (id): id is TaskId => id !== undefined,
      );
      for (const taskId of taskSignals) {
        await api
          .commit(
            (tx) =>
              tx.signal(taskId, StopAnchorSignal, STOP_KEY, {
                reason: 'stopped',
              }),
            context,
          )
          .catch(() => {});
      }
      let waiters: SubagentWaiter[] = [];
      const now = api.now();
      await api.commit(async (tx) => {
        const currentReg = await tx.doc(SubagentRegistryDoc);
        waiters = clonePlain(Object.values(currentReg.waiters));
        const item = currentReg.items[args.id!];
        if (item) {
          item.status = 'aborted';
          delete item.toolsHeld;
          item.currentTool = null;
          item.updatedAt = now;
          item.finishedAt = now;
          delete item.activeSubmissionId;
        }
      }, context);
      if (waiters.length > 0) {
        await deliverSignalsViaCommit(
          (fn, ctx) => api.commit(fn, ctx),
          waiters,
          args.id,
          'aborted',
          context,
        );
      }
      if (record.isolation === 'ephemeral-sandbox') {
        await deps.releaseEphemeral?.(record.id);
      }
      deps.onRegistryHint?.();
      return {
        output: [{ type: 'text', text: `Stopped subagent \`${args.id}\`.` }],
        details: { subagent_id: args.id, status: 'aborted' } as JsonValue,
      };
    },
  };

  const worktreeTool: ToolRegistration<typeof WORKTREE_PARAMETERS> = {
    name: WORKTREE_TOOL,
    description:
      'List, inspect, integrate (merge, squash, cherry-pick), or clean up managed git worktrees under .mate-worktrees/.',
    parameters: WORKTREE_PARAMETERS,
    replay: 'unsafe',
    execute: async (args, api, context) => {
      const env = api.env;
      if (!env) {
        return errorToolResult('worktree requires an execution environment');
      }
      const repoRoot = deps.workspaceRoot ?? WORKSPACE;
      const reg = await api.snapshot(SubagentRegistryDoc, context);
      const records = Object.values(reg?.items ?? {});

      if (args.action === 'list') {
        const listed = await listWorktrees(env, repoRoot, context);
        if (listed.length === 0) {
          return {
            output: [{ type: 'text', text: 'No managed worktrees exist.' }],
            details: { worktrees: [] } as unknown as JsonValue,
          };
        }
        const lines = listed.map((wt) => {
          const owner = records.find(
            (r) =>
              r.worktree?.path === wt.path || r.worktree?.branch === wt.branch,
          );
          return `- \`${wt.branch ?? 'detached'}\` at \`${wt.path}\` (${wt.headSha?.slice(0, 12) ?? 'unknown'})${owner ? ` · owner \`${owner.id}\` (${owner.status})` : ''}`;
        });
        return {
          output: [{ type: 'text', text: lines.join('\n') }],
          details: { worktrees: listed } as unknown as JsonValue,
        };
      }

      if (args.action === 'cleanup_all') {
        const listed = await listWorktrees(env, repoRoot, context);
        const removed: string[] = [];
        const skipped: string[] = [];
        for (const wt of listed) {
          const owner = records.find(
            (r) =>
              r.worktree?.path === wt.path || r.worktree?.branch === wt.branch,
          );
          if (owner?.status === 'running') {
            skipped.push(wt.branch ?? wt.path);
            continue;
          }
          await removeWorktree(
            env,
            {
              repoRoot,
              worktreePath: wt.path,
              ...(wt.branch ? { branch: wt.branch } : {}),
              deleteBranch: args.delete_branch ?? true,
            },
            context,
          );
          removed.push(wt.branch ?? wt.path);
        }
        return {
          output: [
            {
              type: 'text',
              text: `Removed ${removed.length} worktree(s)${skipped.length > 0 ? `; skipped ${skipped.length} active (${skipped.join(', ')})` : ''}.`,
            },
          ],
          details: { removed, skipped } as unknown as JsonValue,
        };
      }

      if (!args.id) {
        return errorToolResult(`id is required for action=${args.action}`);
      }
      const owner = records.find(
        (r) =>
          r.id === args.id ||
          r.worktree?.id === args.id ||
          r.worktree?.branch === args.id,
      );
      let target: Pick<WorktreeInfo, 'path' | 'branch' | 'baseSha'> | null =
        owner?.worktree ?? null;
      if (!target) {
        const listed = await listWorktrees(env, repoRoot, context);
        const matched = listed.find(
          (wt) =>
            wt.branch === args.id ||
            wt.branch === `mate/sub/${args.id}` ||
            posix.basename(wt.path) === args.id,
        );
        if (matched?.branch) {
          target = {
            path: matched.path,
            branch: matched.branch,
            baseSha: 'HEAD~1',
          };
        }
      }
      if (!target) {
        return errorToolResult(`No worktree found for ${args.id}`);
      }

      if (args.action === 'inspect') {
        const info = await inspectWorktree(env, target, context);
        return {
          output: [
            {
              type: 'text',
              text: [
                `Branch: \`${info.branch}\` (${info.headSha.slice(0, 12)}), ${info.commitsAhead} commit(s) ahead of ${info.baseSha.slice(0, 12)}`,
                info.dirtyFiles.length > 0
                  ? `Dirty files:\n${info.dirtyFiles.join('\n')}`
                  : 'Working tree clean.',
                info.diffStat ? `Diff stat:\n${info.diffStat}` : '',
                info.diffPreview
                  ? `Diff preview:\n\`\`\`diff\n${info.diffPreview}\n\`\`\``
                  : '',
              ]
                .filter(Boolean)
                .join('\n\n'),
            },
          ],
          details: info as unknown as JsonValue,
        };
      }

      if (owner?.status === 'running') {
        return errorToolResult(
          `Subagent \`${owner.id}\` is still running; stop or wait for it before ${args.action}`,
        );
      }

      if (args.action === 'integrate') {
        const strategy: WorktreeIntegrateStrategy = args.strategy ?? 'merge';
        const res = await integrateWorktree(
          env,
          { repoRoot, worktree: target, strategy },
          context,
        );
        return {
          output: [{ type: 'text', text: res.summary }],
          isError: !res.ok,
          details: res as unknown as JsonValue,
        };
      }

      await removeWorktree(
        env,
        {
          repoRoot,
          worktreePath: target.path,
          branch: target.branch,
          deleteBranch: args.delete_branch ?? true,
        },
        context,
      );
      return {
        output: [
          {
            type: 'text',
            text: `Removed worktree \`${target.path}\` (${target.branch}).`,
          },
        ],
        details: {
          removed: target.path,
          branch: target.branch,
        } as unknown as JsonValue,
      };
    },
  };

  const tools: ToolRegistration[] = [
    ...(roles.length ? [runTool, spawnTool] : []),
    messageTool,
    waitTool,
    manageTool,
  ];
  if (lists(parent, WORKTREE_TOOL)) {
    tools.push(worktreeTool);
  }
  return tools;
}

export function fallbackSpecForSubagent(model: BrainProfile['model']): string {
  return spec(model);
}
