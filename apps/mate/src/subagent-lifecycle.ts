import type { Context } from '@earendil-works/chord/context';
import type { ModelThinkingLevel as ThinkingLevel } from '@earendil-works/pi-ai';
import {
  ConversationBusy,
  type ConversationId,
  ConversationIdle,
  defineDoc,
  defineSignal,
  type Harness,
  InboxDoc,
  LiveDoc,
  type SignalResult,
  type SubmissionId,
  section,
  type TaskId,
  type ToolExecutionApi,
  type Tx,
} from '@earendil-works/pi-durable';
import { Type } from 'typebox';
import { WORKSPACE } from './lease.ts';
import type { Profile } from './profiles.ts';
import { redact } from './redact.ts';
import type { SubagentIsolation } from './subagent-roles.ts';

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
  detached?: boolean;
  notifyParentOnDone?: boolean;
  reporterRunSeq: number;
  maxTurns?: number;
  toolsHeld?: boolean;
  gateRevision?: number;
  waitingMessage?: boolean;
  messageRun?: number;
  activeSubmissionId?: SubmissionId;
  queuedSubmissions?: SubmissionId[];
  stopping?: boolean;
  coordinatorRetried?: boolean;
  pendingReview?: string[];
  lastIntervention?: string;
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
  messageRun?: number;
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
  handoffSubmission?: SubmissionId;
};

export function matchesWorker(item: SubagentRecord, meta: SubagentMetaState) {
  return (
    meta.subagentId === item.id &&
    meta.role === item.role &&
    meta.agent === item.agent &&
    (item.isolation === 'ephemeral-sandbox'
      ? meta.ephemeralProfileId === item.agent
      : meta.ephemeralProfileId === undefined ||
        meta.ephemeralProfileId === item.agent) &&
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
    summary: Type.Optional(Type.String()),
  }),
});

export const STOP_KEY = 'stop';

export function clonePlain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export async function deliverSignalsViaCommit(
  runSignal: (
    fn: (tx: Tx) => Promise<SignalResult>,
    context: Context,
  ) => Promise<unknown>,
  waiters: readonly SubagentWaiter[],
  subagentId: string,
  status: string,
  context: Context,
  summary?: string,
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
          ...(summary && waiter.messageRun !== undefined ? { summary } : {}),
        }),
      context,
    ).catch(() => {});
  }
}

type LifecycleHost = Pick<
  ToolExecutionApi,
  'commit' | 'conversation' | 'snapshot'
>;
type Caller = {
  actor: 'coordinator' | 'human';
  now: () => number;
  current?: () => boolean;
};

export function runNumber(item: SubagentRecord) {
  return item.mode === 'foreground'
    ? 1
    : (item.messageRun ?? item.reporterRunSeq);
}

function needsTurnLease(registry: Readonly<SubagentRegistryState>) {
  return Object.values(registry.items).some(
    (item) =>
      item.mode === 'background' &&
      item.status === 'running' &&
      !item.detached &&
      item.notifyParentOnDone !== false,
  );
}

export async function waitForTurnAssignments(
  host: Pick<Harness, 'watchDoc'>,
  context: Context,
) {
  const watch = await host.watchDoc(SubagentRegistryDoc, context);
  if (!watch) return;
  try {
    if (!needsTurnLease(watch.value)) return;
    const settled = Promise.withResolvers<void>();
    watch.start(async (change) => {
      if (change.kind === 'value' && !needsTurnLease(change.value))
        settled.resolve();
    });
    const end = await Promise.race([settled.promise, watch.closed]);
    if (end && 'error' in end) throw end.error;
  } finally {
    await watch.stop();
  }
}

export function retryableRun(item: SubagentRecord) {
  const run = runNumber(item);
  return item.status === 'failed' &&
    !item.stopping &&
    item.mode === 'background' &&
    item.reporterTaskId &&
    !item.activeSubmissionId &&
    Number.isSafeInteger(run) &&
    run > 0
    ? run
    : undefined;
}

export const interventionSection = section(
  'subagent_activity',
  async (input, context) => {
    const registry = await input.read.snapshot(SubagentRegistryDoc, context);
    const activity = Object.values(registry?.items ?? {})
      .filter(
        (item) =>
          item.parentConversationId === input.conversationId &&
          item.lastIntervention,
      )
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, 16)
      .map(
        (item) =>
          `${item.id}: ${item.lastIntervention} (${item.stopping ? 'stopping' : item.status})`,
      );
    return activity.length
      ? `Human interventions:\n${activity.join('\n')}`
      : undefined;
  },
);

async function recordAction(
  tx: Tx,
  item: SubagentRecord,
  action: string,
  run: number,
) {
  item.lastIntervention = `${action} · run ${run}`;
  await tx.appendEntry(item.parentConversationId, {
    kind: 'mate.subagent.intervention',
    data: { id: item.id, action, run, at: item.updatedAt },
  });
}

export type InitialPeer = {
  profile: Profile | null;
  fingerprint: string;
  currentPeer?: (meta: Readonly<SubagentMetaState>) => Profile | null;
  releaseEphemeral?: (id: string) => Promise<void>;
};

export function initialPeerAllowed(
  peer: InitialPeer,
  meta: Readonly<SubagentMetaState>,
) {
  try {
    return (
      (!peer.profile || meta.agent === peer.profile.id) &&
      meta.peerToolBoundaryFingerprint === peer.fingerprint &&
      peer.currentPeer?.(meta) === peer.profile
    );
  } catch {
    return false;
  }
}

export async function admitInitial(
  api: ToolExecutionApi,
  id: string,
  conversationId: ConversationId,
  content: string,
  notify: { taskId: TaskId; key: string },
  peer: InitialPeer | undefined,
  context: Context,
) {
  const unavailable = {
    ok: false,
    error: 'Child unavailable or stopped before admission',
  } as const;
  const child = await api.conversation(conversationId, context);
  if (!child) return unavailable;
  const result = await api.commit(async (tx) => {
    const item = (await tx.doc(SubagentRegistryDoc)).items[id];
    if (
      item?.status !== 'running' ||
      item.stopping ||
      item.activeSubmissionId ||
      item.conversationId !== conversationId
    )
      return null;
    if (peer) {
      const meta = await tx.doc(SubagentMetaDoc, conversationId);
      if (!matchesWorker(item, meta) || !initialPeerAllowed(peer, meta)) {
        await markStopping(tx, item, api.now());
        return { ok: false, stopping: clonePlain(item) } as const;
      }
    }
    item.activeSubmissionId = await child.admit(tx, {
      type: 'input',
      content,
      whenBusy: 'reject',
      notify,
    });
    item.updatedAt = api.now();
    return { ok: true } as const;
  }, context);
  if (!result) return unavailable;
  if (result.ok) return result;
  await confirmWhenIdle(
    api,
    result.stopping,
    { now: () => api.now(), release: peer?.releaseEphemeral },
    context,
  );
  return {
    ok: false,
    error: peer?.profile
      ? 'Named agent unavailable.'
      : 'Team role unavailable.',
  } as const;
}

const STEER_KIND = 'mate.subagent.steer';

async function detachQueue(tx: Tx, item: SubagentRecord, review: boolean) {
  const ids: SubmissionId[] = [];
  const { items } = await tx.doc(InboxDoc, item.conversationId);
  for (let index = 0; index < items.length; ) {
    const queued = items[index]!;
    if (queued.mode === 'write' && queued.entry.kind !== STEER_KIND) {
      index++;
      continue;
    }
    if (review) {
      const text = queued.mode === 'write' ? queued.entry.data : queued.content;
      if (typeof text === 'string') {
        item.pendingReview ??= [];
        item.pendingReview.push(redact(text));
      }
    }
    ids.push(queued.id);
    items.splice(index, 1);
  }
  delete item.queuedSubmissions;
  return ids;
}

function settleQueue(
  tx: Tx,
  ids: SubmissionId[],
  reason: 'aborted' | 'pending_review',
) {
  for (const id of ids)
    tx.settleSubmission(id, { status: 'unanswered', reason });
}

type Message = Caller & {
  id: string;
  text: string;
  steer?: boolean;
  retryRun?: number;
  retryCreatedAt?: string;
  steerRun?: number;
  steerCreatedAt?: string;
  parentId: string;
  currentPeer?: (meta: Readonly<SubagentMetaState>) => Profile | null;
  wait?: { taskId: TaskId; key: string };
};

export async function admitMessage(
  host: LifecycleHost,
  request: Message,
  context: Context,
) {
  const {
    id,
    text,
    steer,
    retryRun,
    retryCreatedAt,
    steerRun,
    steerCreatedAt,
    wait,
  } = request;
  const reject = (error: string) => ({ ok: false as const, error });
  const prior = (await host.snapshot(SubagentRegistryDoc, context))?.items[id];
  if (prior?.mode !== 'background' || !prior.reporterTaskId || !text.trim())
    return reject(`Unavailable background subagent ${id} or empty message`);
  const child = await host.conversation(prior.conversationId, context);
  if (!child) return reject(`Conversation missing for subagent ${id}`);
  return host
    .commit(async (tx) => {
      const reg = await tx.doc(SubagentRegistryDoc);
      const item = reg.items[id];
      if (
        !item?.reporterTaskId ||
        item.mode !== 'background' ||
        item.reporterTaskId !== prior.reporterTaskId ||
        item.conversationId !== prior.conversationId ||
        item.createdAt !== prior.createdAt ||
        request.current?.() === false
      )
        return reject('Assignment changed');
      if (item.stopping || item.status === 'aborted')
        return reject(
          `Subagent ${id} was stopped and cannot accept new messages`,
        );
      if (item.toolsHeld) return reject('Worker tools are on hold');
      const createdAt = new Date(item.createdAt).toISOString();
      const retry = retryRun !== undefined;
      if (
        retry !== (retryCreatedAt !== undefined) ||
        (retry && steer) ||
        (!steer && (steerRun !== undefined || steerCreatedAt !== undefined))
      )
        return reject('Invalid message target');
      if (retry) {
        if (retryRun !== retryableRun(item) || retryCreatedAt !== createdAt)
          return reject('Retry requires the exact failed run');
        if (request.actor === 'coordinator' && item.coordinatorRetried)
          return reject('Coordinator retry already used; a human must decide');
      } else if (item.status !== 'running' && item.status !== 'idle')
        return reject('Only an explicit retry can restart a failed assignment');
      const current = runNumber(item);
      const running = item.status === 'running';
      const reporter = await tx.task(item.reporterTaskId);
      if (
        !reporter ||
        reporter.abortRequested ||
        reporter.state.status === 'terminal'
      )
        return reject('Worker unavailable');
      const live = await tx.doc(LiveDoc, item.conversationId);
      if (
        running &&
        (!item.activeSubmissionId ||
          !live.run ||
          live.run.afterRun ||
          live.run.yield ||
          item.waitingMessage)
      )
        return reject('Run ended or not ready');
      if (
        steer &&
        (!running ||
          steerRun !== current ||
          steerCreatedAt !== createdAt ||
          !live.run?.inputs.includes(item.activeSubmissionId!))
      )
        return reject('Steer requires the exact active run');
      if (!running && live.run) return reject('Worker is busy');
      const meta = await tx.doc(SubagentMetaDoc, item.conversationId);
      const denied = `Child delegation unavailable for subagent ${id}`;
      if (!matchesWorker(item, meta)) return reject(denied);
      const peer = item.agent !== undefined && item.agent !== request.parentId;
      try {
        if (
          peer &&
          (!item.agent || request.currentPeer?.(meta)?.id !== item.agent)
        )
          return reject(denied);
        if (
          !peer &&
          (request.actor === 'human' || meta.peerToolBoundaryFingerprint)
        )
          request.currentPeer?.(meta);
      } catch {
        return reject(denied);
      }
      if (request.current?.() === false) return reject('Assignment changed');
      const now = request.now();
      const run = steer
        ? current
        : current + (item.queuedSubmissions?.length ?? 0) + 1;
      const seq = item.reporterRunSeq + 1;
      const legacyQueue = retry ? await detachQueue(tx, item, true) : [];
      const submissionId = await child.admit(
        tx,
        steer
          ? {
              type: 'write',
              entry: {
                kind: STEER_KIND,
                data: text,
                model: [{ role: 'user', content: text, timestamp: now }],
              },
            }
          : {
              type: 'input',
              content: text,
              whenBusy: running ? 'followUp' : 'reject',
              notify: { taskId: item.reporterTaskId, key: `run-${seq}` },
            },
      );
      settleQueue(tx, legacyQueue, 'pending_review');
      if (!steer) {
        if (retry && request.actor === 'coordinator')
          item.coordinatorRetried = true;
        item.reporterRunSeq = seq;
        if (running) {
          item.messageRun = current;
          item.queuedSubmissions ??= [];
          item.queuedSubmissions.push(submissionId);
        } else {
          item.activeSubmissionId = submissionId;
          item.messageRun = run;
          item.status = 'running';
          delete item.waitingMessage;
          delete item.error;
          delete item.finishedAt;
          delete item.handoff;
          delete meta.latestHandoff;
          delete meta.handoffSubmission;
        }
      }
      if (wait)
        reg.waiters[wait.key] = {
          ...wait,
          targetIds: [id],
          mode: 'all',
          messageRun: run,
        };
      item.updatedAt = now;
      if (request.actor === 'human')
        await recordAction(
          tx,
          item,
          retry ? 'Retry' : steer ? 'Steer' : 'Follow-up',
          run,
        );
      return { ok: true as const, record: clonePlain(item), submissionId, run };
    }, context)
    .catch((error: unknown) => {
      if (
        error instanceof ConversationBusy ||
        error instanceof ConversationIdle
      )
        return reject('Run changed');
      throw error;
    });
}

export async function settleBackground(
  tx: Tx,
  reg: SubagentRegistryState,
  item: SubagentRecord,
  result: Pick<
    SubagentRecord,
    'status' | 'handoff' | 'turns' | 'toolCount' | 'costUsd' | 'error'
  >,
  now: number,
) {
  const run = runNumber(item);
  const next =
    result.status === 'idle' ? item.queuedSubmissions?.shift() : undefined;
  const waiters = Object.values(reg.waiters).filter((waiter) =>
    waiter.messageRun === undefined
      ? !next
      : waiter.messageRun === run || result.status !== 'idle',
  );
  if (result.status === 'failed')
    settleQueue(tx, await detachQueue(tx, item, true), 'pending_review');
  else if (result.status === 'aborted')
    settleQueue(tx, await detachQueue(tx, item, false), 'aborted');
  item.updatedAt = now;
  item.currentTool = null;
  delete item.toolsHeld;
  delete item.waitingMessage;
  if (next !== undefined) {
    item.messageRun = run + 1;
    item.activeSubmissionId = next;
  } else {
    Object.assign(item, result);
    if (!result.error) delete item.error;
    item.finishedAt = now;
    delete item.activeSubmissionId;
    delete item.queuedSubmissions;
  }
  return clonePlain(waiters);
}

export async function markStopping(tx: Tx, item: SubagentRecord, now: number) {
  item.stopping = true;
  item.status = 'running';
  item.updatedAt = now;
  delete item.finishedAt;
  settleQueue(tx, await detachQueue(tx, item, false), 'aborted');
}

export function confirmStopped(item: SubagentRecord, now: number) {
  item.status = 'aborted';
  delete item.stopping;
  delete item.toolsHeld;
  delete item.activeSubmissionId;
  delete item.waitingMessage;
  item.currentTool = null;
  item.updatedAt = now;
  item.finishedAt = now;
}

export async function stopAssignment(
  host: LifecycleHost,
  id: string,
  caller: Caller & {
    release?: (id: string) => Promise<void>;
    expectedRun?: number;
  },
  context: Context,
) {
  const record = await host.commit(async (tx) => {
    const reg = await tx.doc(SubagentRegistryDoc);
    const item = reg.items[id];
    if (
      !item ||
      item.stopping ||
      caller.current?.() === false ||
      (item.status !== 'running' &&
        !(
          caller.actor === 'coordinator' &&
          item.mode === 'background' &&
          (item.status === 'idle' || item.status === 'failed')
        )) ||
      (caller.expectedRun !== undefined &&
        (item.status !== 'running' ||
          caller.expectedRun < runNumber(item) ||
          caller.expectedRun >
            runNumber(item) + (item.queuedSubmissions?.length ?? 0)))
    )
      return null;
    await markStopping(tx, item, caller.now());
    if (caller.actor === 'human')
      await recordAction(tx, item, 'Stop', runNumber(item));
    return clonePlain(item);
  }, context);
  if (!record) return null;
  try {
    const child = await host.conversation(record.conversationId, context);
    if (!child) return record;
    await child.abort(context);
  } catch {
    return record;
  }
  return confirmWhenIdle(host, record, caller, context);
}

export async function confirmWhenIdle(
  host: LifecycleHost,
  record: SubagentRecord,
  caller: { now: () => number; release?: (id: string) => Promise<void> },
  context: Context,
) {
  const id = record.id;
  try {
    const child = await host.conversation(record.conversationId, context);
    if (!child) return record;
    await child.waitForIdle(context);
  } catch {
    return record;
  }
  const stopped = await host.commit(async (tx) => {
    const reg = await tx.doc(SubagentRegistryDoc);
    const item = reg.items[id];
    if (item?.conversationId !== record.conversationId) return null;
    if (!item.stopping)
      return item.status === 'aborted' ? { record: clonePlain(item) } : null;
    confirmStopped(item, caller.now());
    return {
      record: clonePlain(item),
      waiters: clonePlain(Object.values(reg.waiters)),
    };
  }, context);
  if (!stopped?.waiters) return stopped?.record ?? null;
  for (const task of [record.anchorTaskId, record.reporterTaskId]) {
    if (task)
      await host
        .commit(
          (tx) =>
            tx.signal(task, StopAnchorSignal, STOP_KEY, { reason: 'stopped' }),
          context,
        )
        .catch(() => {});
  }
  await deliverSignalsViaCommit(
    (fn, ctx) => host.commit(fn, ctx),
    stopped.waiters,
    id,
    'aborted',
    context,
  );
  if (record.isolation === 'ephemeral-sandbox') await caller.release?.(id);
  return stopped.record;
}
