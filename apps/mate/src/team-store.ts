import { randomUUID } from 'node:crypto';
import type { SQL } from 'bun';

export type TeamTaskStatus =
  'open' | 'claimed' | 'blocked' | 'review' | 'done' | 'failed';

export interface TeamTask {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly status: TeamTaskStatus;
  readonly ownerAgentId: string | null;
  readonly createdBy: string;
  readonly threadKey: string | null;
  readonly sandboxName: string | null;
  readonly branch: string | null;
  readonly prUrl: string | null;
  readonly parentTaskId: string | null;
  readonly dedupeKey: string | null;
  readonly hopCount: number;
  readonly metadata: Record<string, unknown>;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface TeamMessage {
  readonly id: string;
  readonly taskId: string | null;
  readonly author: string;
  readonly mentions: readonly string[];
  readonly body: string;
  readonly artifacts: readonly string[];
  readonly createdAt: number;
}

export interface CreateTeamTaskInput {
  readonly title: string;
  readonly description?: string;
  readonly createdBy: string;
  readonly ownerAgentId?: string | null;
  readonly threadKey?: string | null;
  readonly parentTaskId?: string | null;
  readonly dedupeKey?: string | null;
  readonly metadata?: Record<string, unknown>;
}

export interface UpdateTeamTaskPatch {
  readonly title?: string;
  readonly description?: string;
  readonly status?: TeamTaskStatus;
  readonly ownerAgentId?: string | null;
  readonly threadKey?: string | null;
  readonly sandboxName?: string | null;
  readonly branch?: string | null;
  readonly prUrl?: string | null;
  readonly hopCount?: number;
  readonly metadata?: Record<string, unknown>;
}

export interface PostTeamMessageInput {
  readonly taskId?: string | null;
  readonly author: string;
  readonly mentions?: readonly string[];
  readonly body: string;
  readonly artifacts?: readonly string[];
}

export type TeamStoreEvent =
  | { readonly kind: 'task'; readonly task: TeamTask }
  | { readonly kind: 'message'; readonly message: TeamMessage };

export interface TeamStore {
  createTask(input: CreateTeamTaskInput): Promise<TeamTask>;
  getTask(id: string): Promise<TeamTask | null>;
  listTasks(filter?: {
    readonly status?: TeamTaskStatus;
    readonly ownerAgentId?: string;
    readonly limit?: number;
  }): Promise<TeamTask[]>;
  findOpenTaskByDedupeKey(dedupeKey: string): Promise<TeamTask | null>;
  claimTask(id: string, agentId: string): Promise<TeamTask | null>;
  updateTask(id: string, patch: UpdateTeamTaskPatch): Promise<TeamTask | null>;
  postMessage(input: PostTeamMessageInput): Promise<TeamMessage>;
  listMessages(opts?: {
    readonly taskId?: string | null;
    readonly limit?: number;
  }): Promise<TeamMessage[]>;
  onEvent(listener: (event: TeamStoreEvent) => void): () => void;
}

interface TaskRow {
  id: string;
  title: string;
  description: string;
  status: TeamTaskStatus;
  owner_agent_id: string | null;
  created_by: string;
  thread_key: string | null;
  sandbox_name: string | null;
  branch: string | null;
  pr_url: string | null;
  parent_task_id: string | null;
  dedupe_key: string | null;
  hop_count: number;
  metadata: Record<string, unknown> | string;
  created_at: string | number;
  updated_at: string | number;
}

interface MessageRow {
  id: string;
  task_id: string | null;
  author: string;
  mentions: string[];
  body: string;
  artifacts: string[] | string;
  created_at: string | number;
}

function parseJsonObject(
  value: Record<string, unknown> | string | null | undefined,
): Record<string, unknown> {
  if (!value) return {};
  if (typeof value === 'string') {
    try {
      return JSON.parse(value) as Record<string, unknown>;
    } catch {
      return {};
    }
  }
  return value;
}

function parseJsonArray(value: string[] | string | null | undefined): string[] {
  if (!value) return [];
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed.map(String) : [];
    } catch {
      return [];
    }
  }
  return value.map(String);
}

function toTask(row: TaskRow): TeamTask {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    status: row.status,
    ownerAgentId: row.owner_agent_id,
    createdBy: row.created_by,
    threadKey: row.thread_key,
    sandboxName: row.sandbox_name,
    branch: row.branch,
    prUrl: row.pr_url,
    parentTaskId: row.parent_task_id,
    dedupeKey: row.dedupe_key,
    hopCount: Number(row.hop_count),
    metadata: parseJsonObject(row.metadata),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

function toMessage(row: MessageRow): TeamMessage {
  return {
    id: row.id,
    taskId: row.task_id,
    author: row.author,
    mentions: Array.isArray(row.mentions) ? row.mentions.map(String) : [],
    body: row.body,
    artifacts: parseJsonArray(row.artifacts),
    createdAt: Number(row.created_at),
  };
}

export class PostgresTeamStore implements TeamStore {
  private readonly listeners = new Set<(event: TeamStoreEvent) => void>();

  constructor(private readonly sql: SQL) {}

  private emit(event: TeamStoreEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {}
    }
  }

  onEvent(listener: (event: TeamStoreEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async createTask(input: CreateTeamTaskInput): Promise<TeamTask> {
    const id = `task-${randomUUID().slice(0, 8)}`;
    const now = Date.now();
    const status: TeamTaskStatus = input.ownerAgentId ? 'claimed' : 'open';
    const [row] = (await this.sql`
      INSERT INTO crew_team_tasks (
        id, title, description, status, owner_agent_id, created_by,
        thread_key, parent_task_id, dedupe_key, metadata, created_at, updated_at
      ) VALUES (
        ${id}, ${input.title}, ${input.description ?? ''}, ${status},
        ${input.ownerAgentId ?? null}, ${input.createdBy},
        ${input.threadKey ?? null}, ${input.parentTaskId ?? null},
        ${input.dedupeKey ?? null},
        ${JSON.stringify(input.metadata ?? {})}::text::jsonb,
        ${now}, ${now}
      ) RETURNING *
    `) as TaskRow[];
    const task = toTask(row!);
    this.emit({ kind: 'task', task });
    return task;
  }

  async getTask(id: string): Promise<TeamTask | null> {
    const [row] = (await this.sql`
      SELECT * FROM crew_team_tasks WHERE id = ${id}
    `) as TaskRow[];
    return row ? toTask(row) : null;
  }

  async listTasks(
    filter: {
      readonly status?: TeamTaskStatus;
      readonly ownerAgentId?: string;
      readonly limit?: number;
    } = {},
  ): Promise<TeamTask[]> {
    const limit = Math.min(Math.max(filter.limit ?? 50, 1), 200);
    const rows =
      filter.status && filter.ownerAgentId
        ? ((await this.sql`
            SELECT * FROM crew_team_tasks
            WHERE status = ${filter.status} AND owner_agent_id = ${filter.ownerAgentId}
            ORDER BY updated_at DESC LIMIT ${limit}
          `) as TaskRow[])
        : filter.status
          ? ((await this.sql`
              SELECT * FROM crew_team_tasks
              WHERE status = ${filter.status}
              ORDER BY updated_at DESC LIMIT ${limit}
            `) as TaskRow[])
          : filter.ownerAgentId
            ? ((await this.sql`
                SELECT * FROM crew_team_tasks
                WHERE owner_agent_id = ${filter.ownerAgentId}
                ORDER BY updated_at DESC LIMIT ${limit}
              `) as TaskRow[])
            : ((await this.sql`
                SELECT * FROM crew_team_tasks
                ORDER BY updated_at DESC LIMIT ${limit}
              `) as TaskRow[]);
    return rows.map(toTask);
  }

  async findOpenTaskByDedupeKey(dedupeKey: string): Promise<TeamTask | null> {
    const [row] = (await this.sql`
      SELECT * FROM crew_team_tasks
      WHERE dedupe_key = ${dedupeKey}
        AND status IN ('open', 'claimed', 'blocked', 'review')
      ORDER BY updated_at DESC LIMIT 1
    `) as TaskRow[];
    return row ? toTask(row) : null;
  }

  async claimTask(id: string, agentId: string): Promise<TeamTask | null> {
    const now = Date.now();
    const [row] = (await this.sql`
      UPDATE crew_team_tasks
      SET status = 'claimed', owner_agent_id = ${agentId}, updated_at = ${now}
      WHERE id = ${id} AND status = 'open'
      RETURNING *
    `) as TaskRow[];
    if (!row) return null;
    const task = toTask(row);
    this.emit({ kind: 'task', task });
    return task;
  }

  async updateTask(
    id: string,
    patch: UpdateTeamTaskPatch,
  ): Promise<TeamTask | null> {
    const current = await this.getTask(id);
    if (!current) return null;
    const now = Date.now();
    const [row] = (await this.sql`
      UPDATE crew_team_tasks SET
        title = ${patch.title ?? current.title},
        description = ${patch.description ?? current.description},
        status = ${patch.status ?? current.status},
        owner_agent_id = ${patch.ownerAgentId === undefined ? current.ownerAgentId : patch.ownerAgentId},
        thread_key = ${patch.threadKey === undefined ? current.threadKey : patch.threadKey},
        sandbox_name = ${patch.sandboxName === undefined ? current.sandboxName : patch.sandboxName},
        branch = ${patch.branch === undefined ? current.branch : patch.branch},
        pr_url = ${patch.prUrl === undefined ? current.prUrl : patch.prUrl},
        hop_count = ${patch.hopCount ?? current.hopCount},
        metadata = ${JSON.stringify(patch.metadata ?? current.metadata)}::text::jsonb,
        updated_at = ${now}
      WHERE id = ${id}
      RETURNING *
    `) as TaskRow[];
    if (!row) return null;
    const task = toTask(row);
    this.emit({ kind: 'task', task });
    return task;
  }

  async postMessage(input: PostTeamMessageInput): Promise<TeamMessage> {
    const id = `msg-${randomUUID().slice(0, 8)}`;
    const now = Date.now();
    const mentions = [...new Set(input.mentions ?? [])];
    const [row] = (await this.sql`
      INSERT INTO crew_team_messages (
        id, task_id, author, mentions, body, artifacts, created_at
      ) VALUES (
        ${id}, ${input.taskId ?? null}, ${input.author}, ${mentions},
        ${input.body}, ${JSON.stringify(input.artifacts ?? [])}::text::jsonb, ${now}
      ) RETURNING *
    `) as MessageRow[];
    const message = toMessage(row!);
    this.emit({ kind: 'message', message });
    return message;
  }

  async listMessages(
    opts: { readonly taskId?: string | null; readonly limit?: number } = {},
  ): Promise<TeamMessage[]> {
    const limit = Math.min(Math.max(opts.limit ?? 100, 1), 500);
    const rows =
      opts.taskId !== undefined && opts.taskId !== null
        ? ((await this.sql`
            SELECT * FROM crew_team_messages
            WHERE task_id = ${opts.taskId}
            ORDER BY created_at ASC LIMIT ${limit}
          `) as MessageRow[])
        : ((await this.sql`
            SELECT * FROM crew_team_messages
            ORDER BY created_at DESC LIMIT ${limit}
          `) as MessageRow[]);
    return rows.map(toMessage);
  }
}

export class MemoryTeamStore implements TeamStore {
  private readonly tasks = new Map<string, TeamTask>();
  private readonly messages: TeamMessage[] = [];
  private readonly listeners = new Set<(event: TeamStoreEvent) => void>();

  private emit(event: TeamStoreEvent): void {
    for (const listener of this.listeners) listener(event);
  }

  onEvent(listener: (event: TeamStoreEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async createTask(input: CreateTeamTaskInput): Promise<TeamTask> {
    const now = Date.now();
    const task: TeamTask = {
      id: `task-${randomUUID().slice(0, 8)}`,
      title: input.title,
      description: input.description ?? '',
      status: input.ownerAgentId ? 'claimed' : 'open',
      ownerAgentId: input.ownerAgentId ?? null,
      createdBy: input.createdBy,
      threadKey: input.threadKey ?? null,
      sandboxName: null,
      branch: null,
      prUrl: null,
      parentTaskId: input.parentTaskId ?? null,
      dedupeKey: input.dedupeKey ?? null,
      hopCount: 0,
      metadata: { ...(input.metadata ?? {}) },
      createdAt: now,
      updatedAt: now,
    };
    this.tasks.set(task.id, task);
    this.emit({ kind: 'task', task });
    return task;
  }

  async getTask(id: string): Promise<TeamTask | null> {
    return this.tasks.get(id) ?? null;
  }

  async listTasks(
    filter: {
      readonly status?: TeamTaskStatus;
      readonly ownerAgentId?: string;
      readonly limit?: number;
    } = {},
  ): Promise<TeamTask[]> {
    const limit = Math.min(Math.max(filter.limit ?? 50, 1), 200);
    return [...this.tasks.values()]
      .filter((t) => !filter.status || t.status === filter.status)
      .filter(
        (t) => !filter.ownerAgentId || t.ownerAgentId === filter.ownerAgentId,
      )
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, limit);
  }

  async findOpenTaskByDedupeKey(dedupeKey: string): Promise<TeamTask | null> {
    const active = new Set<TeamTaskStatus>([
      'open',
      'claimed',
      'blocked',
      'review',
    ]);
    return (
      [...this.tasks.values()]
        .filter((t) => t.dedupeKey === dedupeKey && active.has(t.status))
        .sort((a, b) => b.updatedAt - a.updatedAt)[0] ?? null
    );
  }

  async claimTask(id: string, agentId: string): Promise<TeamTask | null> {
    const current = this.tasks.get(id);
    if (!current || current.status !== 'open') return null;
    const next: TeamTask = {
      ...current,
      status: 'claimed',
      ownerAgentId: agentId,
      updatedAt: Date.now(),
    };
    this.tasks.set(id, next);
    this.emit({ kind: 'task', task: next });
    return next;
  }

  async updateTask(
    id: string,
    patch: UpdateTeamTaskPatch,
  ): Promise<TeamTask | null> {
    const current = this.tasks.get(id);
    if (!current) return null;
    const next: TeamTask = {
      ...current,
      title: patch.title ?? current.title,
      description: patch.description ?? current.description,
      status: patch.status ?? current.status,
      ownerAgentId:
        patch.ownerAgentId === undefined
          ? current.ownerAgentId
          : patch.ownerAgentId,
      threadKey:
        patch.threadKey === undefined ? current.threadKey : patch.threadKey,
      sandboxName:
        patch.sandboxName === undefined
          ? current.sandboxName
          : patch.sandboxName,
      branch: patch.branch === undefined ? current.branch : patch.branch,
      prUrl: patch.prUrl === undefined ? current.prUrl : patch.prUrl,
      hopCount: patch.hopCount ?? current.hopCount,
      metadata: patch.metadata ?? current.metadata,
      updatedAt: Date.now(),
    };
    this.tasks.set(id, next);
    this.emit({ kind: 'task', task: next });
    return next;
  }

  async postMessage(input: PostTeamMessageInput): Promise<TeamMessage> {
    const message: TeamMessage = {
      id: `msg-${randomUUID().slice(0, 8)}`,
      taskId: input.taskId ?? null,
      author: input.author,
      mentions: [...new Set(input.mentions ?? [])],
      body: input.body,
      artifacts: [...(input.artifacts ?? [])],
      createdAt: Date.now(),
    };
    this.messages.push(message);
    this.emit({ kind: 'message', message });
    return message;
  }

  async listMessages(
    opts: { readonly taskId?: string | null; readonly limit?: number } = {},
  ): Promise<TeamMessage[]> {
    const limit = Math.min(Math.max(opts.limit ?? 100, 1), 500);
    if (opts.taskId !== undefined && opts.taskId !== null) {
      return this.messages
        .filter((m) => m.taskId === opts.taskId)
        .slice(-limit);
    }
    return this.messages.slice(-limit).reverse();
  }
}
