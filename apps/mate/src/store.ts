import { migrate } from '@repo/pi-store-postgres';
import { SQL } from 'bun';
import {
  type ChannelName,
  type Outcome,
  type ThreadRef,
  type ToolCall,
  threadKey,
} from './channel.ts';
import { type Clock, systemClock } from './clock.ts';
import type { BrainConfig } from './config.ts';
import type { SandboxGoneReason, SandboxState } from './lease.ts';
import { type Log, plain } from './log.ts';
import type { Instruments } from './metrics.ts';

import type {
  AutomationOrigin,
  MemberStore,
  SpaceId,
  ThreadListFilter,
  ThreadMember,
  ThreadMemberRole,
  ThreadRow,
  ThreadRowPatch,
  ThreadStore,
  ThreadVisibility,
  TurnMark,
  TurnTrace,
  TurnTraceStore,
} from './thread-store.ts';
import type { ThreadTopic } from './thread-topic.ts';

export const DB_POOL_MAX = 8;
export const MIGRATE_RETRY_MS = 30_000;
export const CLOSE_TIMEOUT_S = 5;
export const SESSION_TIMEOUTS = {
  idle_in_transaction_session_timeout: '20s',
  lock_timeout: '30s',
  statement_timeout: '60s',
} as const;

export const POOL_OPTIONS = {
  max: DB_POOL_MAX,
  idleTimeout: 30,
  maxLifetime: 1_800,
  connectionTimeout: 10,
  connection: SESSION_TIMEOUTS,
};

export interface Database {
  readonly sql: SQL | null;
  up(): boolean;
  readonly ready: Promise<void>;
  close(): Promise<void>;
}

export function composeUrl(url: string): string {
  const parsed = new URL(url);
  parsed.searchParams.set('sslmode', 'verify-full');
  return parsed.toString();
}

export interface OpenDatabaseOptions {
  clock?: Clock;
  metrics?: Pick<Instruments, 'storeFailed'>;
  retryMs?: number;
  closeTimeoutS?: number;
}

export async function openDatabase(
  config: Pick<BrainConfig, 'databaseUrl' | 'databaseCaFile'>,
  log: Log,
  options: OpenDatabaseOptions = {},
): Promise<Database> {
  const clock = options.clock ?? systemClock;
  let ready = () => {};
  const readyPromise = new Promise<void>((resolve) => {
    ready = resolve;
  });
  if (!config.databaseUrl) {
    log.error('no DATABASE_URL; every thread is refused until one is set');
    return down(readyPromise);
  }
  let ca: string;
  try {
    ca = await Bun.file(config.databaseCaFile).text();
  } catch (error) {
    log.error('the database CA could not be read; the store stays down', {
      caFile: config.databaseCaFile,
      error: plain(error),
    });
    return down(readyPromise);
  }
  const sql = new SQL(composeUrl(config.databaseUrl), {
    ...POOL_OPTIONS,
    tls: { ca },
  });
  let up = false;
  let closed = false;
  const attempt = async (): Promise<void> => {
    if (closed) return;
    try {
      await migrate(sql);
      await migrateThreads(sql);
      up = true;
      log.info('the store is up');
      ready();
    } catch (error) {
      options.metrics?.storeFailed('migrate');
      log.error('the store could not be migrated; retrying', {
        error: storeError(error),
      });
      clock.after(options.retryMs ?? MIGRATE_RETRY_MS, () => void attempt());
    }
  };
  void attempt();
  return {
    sql,
    up: () => up,
    ready: readyPromise,
    close: async () => {
      closed = true;
      await sql.close({ timeout: options.closeTimeoutS ?? CLOSE_TIMEOUT_S });
    },
  };
}

export function storeError(error: unknown): string {
  const text = plain(error);
  if (text) return text;
  const code = field(error, 'code');
  return `the connection failed with no message${code ? ` (${code})` : ''}: TLS verification or a closed connection; check that the server certificate (Secret mate-db-server) names the DATABASE_URL host`;
}

function down(ready: Promise<void>): Database {
  return { sql: null, up: () => false, ready, close: async () => {} };
}

export const MIGRATIONS: readonly (readonly [number, string])[] = [
  [
    1,
    `CREATE TABLE mate_threads (
      key TEXT COLLATE "C" PRIMARY KEY,
      surface TEXT NOT NULL,
      channel_id TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      state TEXT NOT NULL,
      session_id TEXT COLLATE "C" NOT NULL,
      quarantined TEXT NOT NULL DEFAULT '[]',
      sandbox TEXT NULL,
      workspace_reset TEXT NULL,
      turns INTEGER NOT NULL DEFAULT 0,
      turn_asker TEXT NULL,
      turn_channel TEXT NULL,
      turn_message TEXT NULL,
      turn_started_at BIGINT NULL,
      turn_resumes INTEGER NULL,
      created_at BIGINT NOT NULL,
      updated_at BIGINT NOT NULL
    );
    CREATE INDEX mate_threads_state ON mate_threads (state, updated_at)`,
  ],
  [
    2,
    `CREATE TABLE mate_credentials (
      provider TEXT COLLATE "C" PRIMARY KEY,
      credential TEXT NOT NULL,
      updated_at BIGINT NOT NULL
    )`,
  ],
  [
    3,
    `CREATE TABLE mate_custodian_runs (
      day TEXT COLLATE "C" PRIMARY KEY,
      thread_ts TEXT NULL,
      created_at BIGINT NOT NULL
    )`,
  ],
  [
    4,
    `ALTER TABLE mate_threads ADD COLUMN profile TEXT COLLATE "C" NULL;
    CREATE TABLE mate_profile_turns (
      profile TEXT COLLATE "C" NOT NULL,
      day TEXT COLLATE "C" NOT NULL,
      turns INTEGER NOT NULL,
      PRIMARY KEY (profile, day)
    )`,
  ],
  [
    5,
    `CREATE TABLE mate_slack_events (
      event_id TEXT COLLATE "C" PRIMARY KEY,
      event_time BIGINT NOT NULL,
      claimed_at BIGINT NOT NULL
    );
    CREATE INDEX mate_slack_events_claimed ON mate_slack_events (claimed_at)`,
  ],
  [
    6,
    `CREATE TABLE mate_wakes (
      key TEXT COLLATE "C" PRIMARY KEY,
      surface TEXT NOT NULL,
      channel_id TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      asker TEXT NOT NULL,
      note TEXT NOT NULL,
      due_at BIGINT NOT NULL,
      pr INTEGER NULL,
      created_at BIGINT NOT NULL
    )`,
  ],
  [
    7,
    `CREATE TABLE mate_gateway_session (
      shard_id INTEGER PRIMARY KEY,
      info JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL
    )`,
  ],
  [
    8,
    `CREATE TABLE mate_alert_groups (
      group_key TEXT COLLATE "C" PRIMARY KEY,
      channel TEXT NOT NULL,
      thread_ts TEXT NULL,
      fingerprints TEXT NOT NULL DEFAULT '[]',
      opened_at BIGINT NOT NULL,
      resolved_at BIGINT NULL
    )`,
  ],
  [
    9,
    `CREATE TABLE mate_dreams (
      day TEXT COLLATE "C" PRIMARY KEY,
      thread_ts TEXT NULL,
      since BIGINT NOT NULL,
      until BIGINT NOT NULL,
      created_at BIGINT NOT NULL
    )`,
  ],
  [10, 'ALTER TABLE mate_gateway_session ADD COLUMN intents INTEGER'],
  [
    11,
    `ALTER TABLE mate_threads ADD COLUMN person TEXT COLLATE "C" NULL;
    CREATE INDEX mate_threads_person ON mate_threads (person, updated_at)
      WHERE person IS NOT NULL;
    CREATE TABLE mate_person_turns (
      person TEXT COLLATE "C" NOT NULL,
      day TEXT COLLATE "C" NOT NULL,
      turns INTEGER NOT NULL,
      PRIMARY KEY (person, day)
    )`,
  ],
  [
    12,
    `CREATE TABLE mate_web_messages (
      id BIGSERIAL PRIMARY KEY,
      thread TEXT COLLATE "C" NOT NULL
        REFERENCES mate_threads (key) ON DELETE CASCADE,
      role TEXT NOT NULL,
      author TEXT NOT NULL,
      text TEXT NOT NULL,
      tools TEXT NOT NULL DEFAULT '[]',
      steps TEXT NOT NULL DEFAULT '[]',
      outcome TEXT NULL,
      created_at BIGINT NOT NULL
    );
    CREATE INDEX mate_web_messages_thread ON mate_web_messages (thread, id)`,
  ],
  [13, 'ALTER TABLE mate_threads ADD COLUMN model TEXT COLLATE "C" NULL'],
  [
    14,
    'CREATE TABLE mate_instructions (person TEXT PRIMARY KEY, text TEXT NOT NULL)',
  ],
  [
    15,
    `CREATE TABLE mate_settings (
      key TEXT COLLATE "C" PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at BIGINT NOT NULL
    )`,
  ],
  [16, 'ALTER TABLE mate_threads ADD COLUMN topic JSONB'],
  [17, 'ALTER TABLE mate_web_messages ADD COLUMN image JSONB'],
  [
    18,
    `UPDATE mate_threads SET topic = (topic #>> '{}')::jsonb
      WHERE jsonb_typeof(topic) = 'string'`,
  ],
  [
    19,
    `CREATE TABLE mate_thread_artifacts (
      thread_key TEXT COLLATE "C" NOT NULL
        REFERENCES mate_threads(key) ON DELETE CASCADE,
      site_name TEXT COLLATE "C" NOT NULL,
      title TEXT NULL,
      visibility TEXT NOT NULL DEFAULT 'unlisted',
      version INTEGER NOT NULL DEFAULT 1,
      created_by TEXT NULL,
      pinned_to_ops BOOLEAN NOT NULL DEFAULT FALSE,
      pinned_title TEXT NULL,
      created_at BIGINT NOT NULL,
      updated_at BIGINT NOT NULL,
      PRIMARY KEY (thread_key, site_name)
    );
    CREATE INDEX mate_thread_artifacts_pinned ON mate_thread_artifacts (pinned_to_ops, updated_at)
      WHERE pinned_to_ops = TRUE`,
  ],
  [
    20,
    `ALTER TABLE mate_threads ADD COLUMN visibility TEXT NOT NULL DEFAULT 'private';
    ALTER TABLE mate_threads ADD COLUMN space_id TEXT NULL;
    CREATE TABLE mate_thread_members (
      thread_key TEXT COLLATE "C" NOT NULL
        REFERENCES mate_threads(key) ON DELETE CASCADE,
      person_id TEXT NOT NULL,
      role TEXT NOT NULL,
      added_by TEXT NOT NULL,
      created_at BIGINT NOT NULL,
      PRIMARY KEY (thread_key, person_id)
    );
    CREATE INDEX mate_thread_members_person ON mate_thread_members (person_id, thread_key);
    ALTER TABLE mate_web_messages ADD COLUMN author_id TEXT NULL;
    ALTER TABLE mate_web_messages ADD COLUMN author_name TEXT NULL;
    ALTER TABLE mate_web_messages ADD COLUMN kind TEXT NULL`,
  ],
  [21, 'ALTER TABLE mate_threads ADD COLUMN effort TEXT'],
  [
    22,
    `CREATE TABLE mate_thread_pulls (
    thread TEXT COLLATE "C" NOT NULL REFERENCES mate_threads(key) ON DELETE CASCADE,
    url TEXT NOT NULL, PRIMARY KEY(thread, url)
  );
  CREATE FUNCTION mate_pull_urls(body TEXT) RETURNS SETOF TEXT LANGUAGE SQL IMMUTABLE AS $func$
    SELECT hit[1] FROM regexp_matches(body, 'https://github[.]com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+/pull/[1-9][0-9]*', 'g') AS hit
  $func$;
  INSERT INTO mate_thread_pulls SELECT DISTINCT thread, mate_pull_urls(text) FROM mate_web_messages WHERE text LIKE '%/pull/%' ON CONFLICT DO NOTHING;
  CREATE FUNCTION mate_record_pulls() RETURNS trigger LANGUAGE plpgsql AS $func$
    BEGIN
      INSERT INTO mate_thread_pulls SELECT NEW.thread, mate_pull_urls(NEW.text) ON CONFLICT DO NOTHING;
      RETURN NEW;
    END; $func$;
  CREATE TRIGGER mate_web_message_pulls AFTER INSERT ON mate_web_messages FOR EACH ROW WHEN (NEW.text LIKE '%/pull/%') EXECUTE FUNCTION mate_record_pulls()`,
  ],
  [
    23,
    `CREATE TABLE mate_turn_traces (
      thread TEXT COLLATE "C" NOT NULL
        REFERENCES mate_threads (key) ON DELETE CASCADE,
      message_id TEXT COLLATE "C" NOT NULL,
      tools TEXT NOT NULL DEFAULT '[]',
      steps TEXT NOT NULL DEFAULT '[]',
      outcome TEXT NULL,
      sandbox TEXT NULL,
      created_at BIGINT NOT NULL,
      PRIMARY KEY (thread, message_id)
    )`,
  ],
  [
    24,
    `CREATE TABLE mate_turn_meters (
      id BIGSERIAL PRIMARY KEY,
      thread TEXT COLLATE "C" NOT NULL,
      profile TEXT NOT NULL,
      model TEXT NULL,
      stop_reason TEXT NOT NULL,
      started_at BIGINT NOT NULL,
      duration_ms BIGINT NOT NULL,
      first_token_ms BIGINT NULL,
      sandbox TEXT NULL,
      source TEXT NULL,
      meter JSONB NULL,
      tokens JSONB NOT NULL,
      cost_usd DOUBLE PRECISION NOT NULL,
      tools INTEGER NOT NULL
    );
    CREATE INDEX mate_turn_meters_started ON mate_turn_meters (started_at)`,
  ],
  [
    25,
    `UPDATE mate_threads
        SET sandbox = NULL, workspace_reset = COALESCE(workspace_reset, 'lost')
      WHERE sandbox LIKE 'mate-%'`,
  ],
  [
    26,
    `ALTER TABLE mate_threads ADD COLUMN automation_id TEXT;
    CREATE TABLE mate_automations (
      id TEXT COLLATE "C" PRIMARY KEY,
      owner TEXT NOT NULL,
      definition JSONB NOT NULL,
      updated_at BIGINT NOT NULL
    );
    CREATE INDEX mate_automations_owner ON mate_automations (owner);
    CREATE TABLE mate_automation_slots (
      automation TEXT COLLATE "C" NOT NULL REFERENCES mate_automations (id) ON DELETE CASCADE,
      day TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      dispatched BOOLEAN NOT NULL DEFAULT FALSE,
      PRIMARY KEY (automation, day)
    )`,
  ],
  [
    27,
    'ALTER TABLE mate_threads ADD COLUMN archived BOOLEAN NOT NULL DEFAULT FALSE',
  ],
  [
    28,
    `ALTER TABLE mate_threads ADD COLUMN IF NOT EXISTS automation_slug TEXT,
      ADD COLUMN IF NOT EXISTS automation_origin JSONB;
    ALTER TABLE mate_automations
      ADD COLUMN IF NOT EXISTS slug TEXT,
      ADD COLUMN IF NOT EXISTS github_policy JSONB,
      ADD COLUMN IF NOT EXISTS site_access JSONB,
      ADD COLUMN IF NOT EXISTS engine_policy JSONB`,
  ],
  [
    29,
    `ALTER TABLE mate_threads
      ADD COLUMN IF NOT EXISTS sandbox_state TEXT NOT NULL DEFAULT 'none',
      ADD COLUMN IF NOT EXISTS active_snapshot_id TEXT NULL;
    UPDATE mate_threads
      SET sandbox_state = 'active'
      WHERE sandbox IS NOT NULL AND sandbox_state = 'none';
    CREATE TABLE IF NOT EXISTS mate_snapshots (
      id TEXT PRIMARY KEY,
      thread_key TEXT NOT NULL REFERENCES mate_threads(key) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      trigger TEXT NOT NULL,
      label TEXT NULL,
      sandbox_name TEXT NULL,
      s3_key TEXT NOT NULL,
      size_bytes BIGINT NOT NULL,
      sha256 TEXT NOT NULL,
      codec TEXT NOT NULL,
      git_branch TEXT NULL,
      git_sha TEXT NULL,
      git_dirty BOOLEAN NULL,
      shape_key TEXT NULL,
      created_at BIGINT NOT NULL,
      expires_at BIGINT NULL
    );
    CREATE INDEX IF NOT EXISTS mate_snapshots_thread_created
      ON mate_snapshots (thread_key, created_at DESC);
    CREATE INDEX IF NOT EXISTS mate_snapshots_expires
      ON mate_snapshots (expires_at) WHERE expires_at IS NOT NULL`,
  ],
  [
    30,
    `CREATE TABLE mate_thread_favourites (
      person_id TEXT NOT NULL,
      thread_key TEXT NOT NULL REFERENCES mate_threads(key) ON DELETE CASCADE,
      PRIMARY KEY (person_id, thread_key)
    );
    CREATE INDEX mate_thread_favourites_thread ON mate_thread_favourites (thread_key)`,
  ],
  [
    31,
    'CREATE TABLE mate_mcp_grants (server TEXT PRIMARY KEY, credential TEXT NOT NULL)',
  ],
  [
    32,
    `ALTER TABLE mate_threads ADD COLUMN chat_at BIGINT;
  UPDATE mate_threads SET chat_at = updated_at WHERE surface = 'web'`,
  ],
  [
    33,
    `ALTER TABLE mate_turn_meters ADD COLUMN activity JSONB;
    CREATE TABLE mate_child_meters (
      session_id TEXT NOT NULL,
      conversation_id TEXT NOT NULL,
      created_at BIGINT NOT NULL,
      updated_at BIGINT NOT NULL,
      usage JSONB NOT NULL,
      PRIMARY KEY (session_id, conversation_id)
    );
    CREATE INDEX mate_child_meters_created ON mate_child_meters (created_at)`,
  ],
  [34, "DELETE FROM mate_web_messages WHERE kind = 'note'"],
  [
    35,
    `CREATE TABLE mate_crew_bindings (
      issuer TEXT NOT NULL,
      subject TEXT NOT NULL,
      person_id TEXT NOT NULL,
      PRIMARY KEY (issuer, subject),
      UNIQUE (issuer, person_id)
    );
    CREATE TABLE mate_crew_sessions (
      digest TEXT PRIMARY KEY,
      host TEXT NOT NULL,
      client TEXT NOT NULL,
      login TEXT NOT NULL,
      issuer TEXT NOT NULL,
      subject TEXT NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      FOREIGN KEY (issuer, subject) REFERENCES mate_crew_bindings ON DELETE CASCADE
    );
    CREATE INDEX mate_crew_sessions_expiry ON mate_crew_sessions (expires_at)`,
  ],
  [
    36,
    `CREATE TABLE mate_chat_identities (
    owner_key TEXT PRIMARY KEY, name TEXT NOT NULL, soul TEXT NOT NULL
  )`,
  ],
  [
    37,
    `ALTER TABLE mate_threads
      ADD COLUMN turn_coordinator_id TEXT,
      ADD COLUMN turn_coordinator_name TEXT,
      ADD COLUMN turn_permission_fingerprint TEXT`,
  ],
  [38, 'ALTER TABLE mate_snapshots ADD COLUMN team_binding TEXT'],
  [39, 'ALTER TABLE mate_threads ADD COLUMN queued_prompts TEXT'],
  [
    40,
    `CREATE TABLE mate_radio (
    revision BIGSERIAL PRIMARY KEY,
    manifest TEXT NOT NULL
  );
  CREATE TABLE mate_radio_audio (
    revision BIGINT NOT NULL REFERENCES mate_radio ON DELETE CASCADE ON UPDATE CASCADE,
    digest TEXT NOT NULL,
    audio BYTEA NOT NULL,
    PRIMARY KEY (revision, digest)
  )`,
  ],
  [
    41,
    `CREATE TABLE mate_delivery_events (
      owner TEXT NOT NULL,
      checkout TEXT NOT NULL,
      repository TEXT NOT NULL,
      issue BIGINT NOT NULL,
      version INTEGER NOT NULL,
      request_key UUID NOT NULL,
      writer TEXT NOT NULL,
      observed TEXT NOT NULL,
      recorded_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
      revision TEXT NOT NULL,
      event JSONB NOT NULL,
      workflow JSONB,
      successor BOOLEAN,
      PRIMARY KEY (owner, checkout, repository, issue, version),
      UNIQUE (owner, checkout, repository, issue, request_key)
    )`,
  ],
  [
    42,
    `CREATE TABLE mate_delivery_follows (
      id BIGSERIAL PRIMARY KEY,
      owner TEXT NOT NULL,
      checkout TEXT NOT NULL,
      repository TEXT NOT NULL,
      issue BIGINT NOT NULL,
      UNIQUE (owner, checkout, repository, issue),
      thread TEXT COLLATE "C" NOT NULL REFERENCES mate_threads(key) ON DELETE CASCADE,
      profile TEXT NOT NULL,
      grant_revision BIGINT NOT NULL,
      control UUID NOT NULL,
      version INTEGER NOT NULL,
      step TEXT NOT NULL,
      responsible TEXT NOT NULL,
      build TEXT,
      due_at BIGINT,
      lease UUID,
      attempts INTEGER NOT NULL DEFAULT 0,
      failures INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX mate_delivery_due ON mate_delivery_follows(due_at) WHERE due_at IS NOT NULL;
    CREATE INDEX mate_delivery_owner ON mate_delivery_follows(owner, checkout, id)`,
  ],
  [
    43,
    `CREATE TABLE mate_audio_takes (
      id UUID PRIMARY KEY,
      owner TEXT NOT NULL,
      thread TEXT COLLATE "C" NOT NULL REFERENCES mate_threads(key) ON DELETE CASCADE,
      name TEXT NOT NULL,
      saved BOOLEAN NOT NULL DEFAULT FALSE,
      audio BYTEA NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
    );
    CREATE INDEX mate_audio_takes_owner ON mate_audio_takes(owner, created_at DESC);
    CREATE TABLE mate_radio_proposals (
      thread TEXT COLLATE "C" PRIMARY KEY REFERENCES mate_threads(key) ON DELETE CASCADE,
      owner TEXT NOT NULL,
      session TEXT NOT NULL,
      id UUID NOT NULL,
      request TEXT NOT NULL,
      program JSONB NOT NULL,
      expires TIMESTAMPTZ NOT NULL
    )`,
  ],
  [
    44,
    'ALTER TABLE mate_audio_takes ADD COLUMN agent BOOLEAN NOT NULL DEFAULT FALSE',
  ],
  [
    45,
    `ALTER TABLE mate_threads ADD COLUMN IF NOT EXISTS mcp_tools TEXT;
    DROP TABLE IF EXISTS
      mate_workflow_runs,
      mate_workflow_steps,
      mate_workflow_definitions,
      mate_workflow_events,
      mate_workflow_schedules,
      mate_workflow_trials,
      mate_deliveries,
      mate_delivery_events,
      mate_delivery_follows,
      mate_janitor_runs,
      mate_janitor_ledger,
      mate_teams,
      mate_team_memory,
      mate_radio_proposals CASCADE;
    DELETE FROM mate_settings WHERE key IN (
      'personalGithub',
      'accessHistory',
      'rexHosts',
      'githubRepositorySourcesV1',
      'agentRoster',
      'agentRosterV1',
      'agentRosterV2',
      'agentRosterV3',
      'agentDefinitions',
      'retiredAgentIds'
    )`,
  ],
  [
    46,
    `CREATE TABLE IF NOT EXISTS crew_team_tasks (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'open',
      owner_agent_id TEXT,
      created_by TEXT NOT NULL,
      thread_key TEXT,
      sandbox_name TEXT,
      branch TEXT,
      pr_url TEXT,
      parent_task_id TEXT,
      dedupe_key TEXT,
      hop_count INTEGER NOT NULL DEFAULT 0,
      metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at BIGINT NOT NULL,
      updated_at BIGINT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS crew_team_tasks_status_idx ON crew_team_tasks(status, updated_at DESC);
    CREATE INDEX IF NOT EXISTS crew_team_tasks_owner_idx ON crew_team_tasks(owner_agent_id);
    CREATE INDEX IF NOT EXISTS crew_team_tasks_dedupe_idx ON crew_team_tasks(dedupe_key) WHERE dedupe_key IS NOT NULL;
    CREATE TABLE IF NOT EXISTS crew_team_messages (
      id TEXT PRIMARY KEY,
      task_id TEXT REFERENCES crew_team_tasks(id) ON DELETE CASCADE,
      author TEXT NOT NULL,
      mentions TEXT[] NOT NULL DEFAULT '{}'::text[],
      body TEXT NOT NULL,
      artifacts JSONB NOT NULL DEFAULT '[]'::jsonb,
      created_at BIGINT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS crew_team_messages_task_idx ON crew_team_messages(task_id, created_at ASC);
    CREATE INDEX IF NOT EXISTS crew_team_messages_created_idx ON crew_team_messages(created_at DESC)`,
  ],
];

export async function migrateThreads(sql: SQL): Promise<void> {
  await sql.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtext('mate_migrations'))`;
    await tx`CREATE TABLE IF NOT EXISTS mate_migrations (
      version INTEGER PRIMARY KEY,
      applied_at BIGINT NOT NULL
    )`;
    const done = new Set(
      (await tx`SELECT version FROM mate_migrations`).map(
        (row: { version: number }) => row.version,
      ),
    );
    for (const [version, statements] of MIGRATIONS) {
      if (done.has(version)) continue;
      await tx.unsafe(statements);
      await tx`INSERT INTO mate_migrations (version, applied_at)
        VALUES (${version}, ${Date.now()})`;
    }
    if (
      (await tx`SELECT 1 FROM pg_roles WHERE rolname = 'mate_sessions'`).length
    ) {
      await tx`GRANT SELECT, INSERT ON public.mate_crew_bindings TO mate_sessions`;
      await tx`GRANT SELECT, INSERT, DELETE ON public.mate_crew_sessions TO mate_sessions`;
    }
  });
}

interface Row {
  key: string;
  surface: string;
  channel_id: string;
  thread_id: string;
  state: string;
  session_id: string;
  quarantined: string;
  sandbox: string | null;
  sandbox_state?: string | null;
  active_snapshot_id?: string | null;
  workspace_reset: string | null;
  archived: boolean;
  turns: number;
  queued_prompts: string | null;
  turn_asker: string | null;
  turn_channel: string | null;
  turn_message: string | null;
  turn_started_at: string | number | null;
  turn_resumes: number | null;
  turn_coordinator_id: string | null;
  turn_coordinator_name: string | null;
  turn_permission_fingerprint: string | null;
  profile: string | null;
  model: string | null;
  effort: ThreadRow['effort'] | null;
  mcp_tools?: string | null;
  topic: ThreadTopic | null;
  automation_id: string | null;
  automation_slug?: string | null;
  automation_origin?: AutomationOrigin | null;
  person: string | null;
  visibility?: string | null;
  space_id?: string | null;
  created_at: string | number;
  chat_at: string | number | null;
  updated_at: string | number;
}

function int(value: string | number, column: string): number {
  const number = Number(value);
  if (!Number.isSafeInteger(number)) {
    throw new Error(`mate_threads.${column} is not a safe integer: ${value}`);
  }
  return number;
}

function asSandboxState(
  raw: string | null | undefined,
  sandbox: string | null,
): SandboxState {
  if (
    raw === 'active' ||
    raw === 'suspended' ||
    raw === 'snapshotted' ||
    raw === 'none'
  ) {
    return raw;
  }
  return sandbox ? 'active' : 'none';
}

function asVisibility(
  raw: string | null | undefined,
): ThreadVisibility | undefined {
  if (raw === 'private' || raw === 'household' || raw === 'space') return raw;
}

function toRow(row: Row): ThreadRow {
  const team =
    row.turn_coordinator_id &&
    row.turn_coordinator_name &&
    row.turn_permission_fingerprint
      ? {
          coordinator: {
            authorId: row.turn_coordinator_id,
            authorName: row.turn_coordinator_name,
          },
          permissionFingerprint: row.turn_permission_fingerprint,
        }
      : undefined;
  const turn: TurnMark | null =
    row.turn_asker !== null &&
    row.turn_channel !== null &&
    row.turn_message !== null &&
    row.turn_started_at !== null
      ? {
          asker: row.turn_asker,
          message: { chat: row.turn_channel, id: row.turn_message },
          startedAt: int(row.turn_started_at, 'turn_started_at'),
          resumes: row.turn_resumes ?? 0,
          ...(team ? { team } : {}),
        }
      : null;
  return {
    key: row.key,
    ref: {
      channel: row.surface as ChannelName,
      chat: row.channel_id,
      thread: row.thread_id,
    },
    state: row.state === 'closed' ? 'closed' : 'open',
    sessionId: row.session_id,
    quarantined: JSON.parse(row.quarantined) as string[],
    sandbox: row.sandbox,
    sandboxState: asSandboxState(row.sandbox_state, row.sandbox),
    activeSnapshotId: row.active_snapshot_id ?? null,
    archived: row.archived,
    workspaceReset: row.workspace_reset as SandboxGoneReason | null,
    turns: row.turns,
    ...(row.queued_prompts ? { queued: JSON.parse(row.queued_prompts) } : {}),
    turn,
    profile: row.profile ?? '',
    model: row.model,
    ...(row.effort ? { effort: row.effort } : {}),
    ...(row.mcp_tools
      ? { mcpTools: JSON.parse(row.mcp_tools) as string[] }
      : {}),
    ...(row.topic ? { topic: row.topic } : {}),
    ...(row.automation_id ? { automationId: row.automation_id } : {}),
    ...(row.automation_origin
      ? { automationOrigin: row.automation_origin }
      : {}),
    ...(row.automation_slug ? { automationSlug: row.automation_slug } : {}),
    person: row.person,
    visibility: asVisibility(row.visibility),
    spaceId: row.space_id ?? null,
    createdAt: int(row.created_at, 'created_at'),
    ...(row.chat_at == null ? {} : { chatAt: int(row.chat_at, 'chat_at') }),
    updatedAt: int(row.updated_at, 'updated_at'),
  };
}

function columns(patch: ThreadRowPatch): Record<string, unknown> {
  const set: Record<string, unknown> = {};
  if (patch.queued !== undefined)
    set.queued_prompts = patch.queued.length
      ? JSON.stringify(patch.queued)
      : null;
  if (patch.state !== undefined) set.state = patch.state;
  if (patch.sessionId !== undefined) set.session_id = patch.sessionId;
  if (patch.quarantined !== undefined) {
    set.quarantined = JSON.stringify(patch.quarantined);
  }
  if (patch.sandbox !== undefined) set.sandbox = patch.sandbox;
  if (patch.sandboxState !== undefined) set.sandbox_state = patch.sandboxState;
  if (patch.activeSnapshotId !== undefined) {
    set.active_snapshot_id = patch.activeSnapshotId;
  }
  if (patch.workspaceReset !== undefined) {
    set.workspace_reset = patch.workspaceReset;
  }
  if (patch.turns !== undefined) set.turns = patch.turns;
  if (patch.archived !== undefined) set.archived = patch.archived;
  if (patch.visibility !== undefined) set.visibility = patch.visibility;
  if (patch.spaceId !== undefined) set.space_id = patch.spaceId;
  if (patch.mcpTools !== undefined) {
    set.mcp_tools = patch.mcpTools.length
      ? JSON.stringify(patch.mcpTools)
      : null;
  }
  if (patch.turn !== undefined) {
    const turn = patch.turn;
    set.turn_asker = turn?.asker ?? null;
    set.turn_channel = turn?.message.chat ?? null;
    set.turn_message = turn?.message.id ?? null;
    set.turn_started_at = turn?.startedAt ?? null;
    set.turn_resumes = turn?.resumes ?? null;
    set.turn_coordinator_id = turn?.team?.coordinator.authorId ?? null;
    set.turn_coordinator_name = turn?.team?.coordinator.authorName ?? null;
    set.turn_permission_fingerprint = turn?.team?.permissionFingerprint ?? null;
  }
  return set;
}

export class PostgresThreadStore implements ThreadStore {
  constructor(
    private readonly sql: SQL,
    private readonly clock: Clock = systemClock,
  ) {}

  async latestWebChatStatus(person: string) {
    const [row] = await this.sql`
      SELECT COALESCE(chat_at, created_at) AS activity, state, turns, archived
      FROM mate_threads
      WHERE person = ${person} AND surface = 'web' AND automation_id IS NULL
      ORDER BY COALESCE(chat_at, created_at) DESC, created_at DESC, key DESC
      LIMIT 1
    `;
    return row
      ? {
          at: new Date(int(row.activity, 'chat_at')).toISOString(),
          state: row.state,
          turns: row.turns,
          archived: row.archived,
        }
      : null;
  }

  async get(key: string): Promise<ThreadRow | undefined> {
    const [row]: Row[] = await this
      .sql`SELECT * FROM mate_threads WHERE key = ${key}`;
    return row ? toRow(row) : undefined;
  }

  async open(
    ref: ThreadRef,
    profile: string,
    person: string | null = null,
    automation?: AutomationOrigin,
  ): Promise<ThreadRow> {
    const key = threadKey(ref);
    const now = this.clock.now();
    const topic = automation
      ? JSON.stringify({ title: automation.title, summary: '' })
      : null;
    const [row]: Row[] = await this.sql`
      INSERT INTO mate_threads (key, surface, channel_id, thread_id, state,
        session_id, profile, person, automation_id, automation_slug, automation_origin, topic, model, created_at, updated_at)
      VALUES (${key}, ${ref.channel}, ${ref.chat}, ${ref.thread}, 'open',
        ${key}, ${profile}, ${person}, ${automation?.id ?? null}, ${automation?.slug ?? null}, ${automation ? JSON.stringify(automation) : null}::text::jsonb, ${topic}::text::jsonb, ${automation?.model ?? null}, ${now}, ${now})
      ON CONFLICT (key) DO UPDATE SET state = 'open', updated_at = ${now}
      RETURNING *
    `;
    if (!row) throw new Error(`mate_threads refused ${key}`);
    return toRow(row);
  }

  async create(
    ref: ThreadRef,
    profile: string,
    person: string,
    model: string | null = null,
    opts?: {
      readonly effort?: ThreadRow['effort'];
      readonly visibility?: ThreadVisibility;
      readonly spaceId?: SpaceId | null;
      readonly mcpTools?: readonly string[];
    },
  ): Promise<boolean> {
    const key = threadKey(ref);
    const now = this.clock.now();
    const visibility = opts?.visibility ?? 'private';
    const spaceId = opts?.spaceId ?? null;
    const mcpTools = opts?.mcpTools?.length
      ? JSON.stringify(opts.mcpTools)
      : null;
    const rows = await this.sql`
      INSERT INTO mate_threads (key, surface, channel_id, thread_id, state,
        session_id, profile, person, model, effort, mcp_tools, visibility, space_id, created_at, updated_at)
      VALUES (${key}, ${ref.channel}, ${ref.chat}, ${ref.thread}, 'closed',
        ${key}, ${profile}, ${person}, ${model}, ${opts?.effort ?? null}, ${mcpTools}, ${visibility}, ${spaceId}, ${now}, ${now})
      ON CONFLICT (key) DO NOTHING
      RETURNING key
    `;
    return rows.length > 0;
  }

  async rename(key: string, title: string): Promise<void> {
    await this.sql`UPDATE mate_threads SET topic = jsonb_set(
      COALESCE(topic, '{"summary":""}'::jsonb), '{title}', to_jsonb(${title}::text)
    ) WHERE key = ${key}`;
  }

  async setTopic(key: string, topic: ThreadTopic): Promise<void> {
    await this
      .sql`UPDATE mate_threads SET topic = ${JSON.stringify(topic)}::text::jsonb WHERE key = ${key} AND topic IS NULL`;
  }

  async patch(key: string, patch: ThreadRowPatch): Promise<void> {
    const now = this.clock.now();
    const set = {
      ...columns(patch),
      updated_at: now,
      ...(patch.turn !== undefined || patch.archived === false
        ? { chat_at: now }
        : {}),
    };
    const rows = await this
      .sql`UPDATE mate_threads SET ${this.sql(set)} WHERE key = ${key} RETURNING key`;
    if (patch.queued && !rows.length)
      throw new Error('Thread no longer exists');
  }

  async touchChat(key: string): Promise<boolean> {
    const now = this.clock.now();
    const rows = await this
      .sql`UPDATE mate_threads SET chat_at = ${now}, updated_at = ${now} WHERE key = ${key} AND NOT archived RETURNING key`;
    return rows.length > 0;
  }

  async archiveIdleWeb(before: number, onlyKey?: string): Promise<void> {
    await this.sql`UPDATE mate_threads t SET archived = TRUE
      WHERE (${onlyKey ?? null}::text IS NULL OR t.key = ${onlyKey ?? null})
      AND surface = 'web' AND NOT archived AND automation_id IS NULL
      AND state = 'closed' AND turn_started_at IS NULL
      AND COALESCE(chat_at, created_at) <= ${before}
      AND NOT EXISTS (SELECT 1 FROM mate_wakes w WHERE w.key = t.key)`;
  }

  async list(filter: ThreadListFilter): Promise<ThreadRow[]> {
    const rows: Row[] = await this.sql`
      SELECT * FROM mate_threads
      WHERE (${filter.state ?? null}::text IS NULL OR state = ${filter.state ?? null})
        AND (${filter.channel ?? null}::text IS NULL OR surface = ${filter.channel ?? null})
        AND (${filter.person ?? null}::text IS NULL OR person = ${filter.person ?? null})
      ORDER BY created_at, key
    `;
    return rows.map(toRow);
  }

  async recordPersonTurn(person: string, day: string): Promise<void> {
    await this.sql`
      INSERT INTO mate_person_turns (person, day, turns)
      VALUES (${person}, ${day}, 1)
      ON CONFLICT (person, day) DO UPDATE
        SET turns = mate_person_turns.turns + 1
    `;
  }

  async personTurns(person: string, day: string): Promise<number> {
    const [row]: { turns: number }[] = await this.sql`
      SELECT turns FROM mate_person_turns
      WHERE person = ${person} AND day = ${day}
    `;
    return row?.turns ?? 0;
  }

  async closedBefore(
    before: number,
    limit: number,
    profiles: readonly string[],
  ): Promise<ThreadRow[]> {
    if (profiles.length === 0) return [];
    const rows: Row[] = await this.sql`
      SELECT * FROM mate_threads
      WHERE state = 'closed' AND updated_at < ${before}
        AND profile IN ${this.sql(profiles)}
      ORDER BY updated_at, key
      LIMIT ${limit}
    `;
    return rows.map(toRow);
  }

  async deleteClosed(
    key: string,
    before: number,
  ): Promise<ThreadRow | undefined> {
    const [row]: Row[] = await this.sql`
      DELETE FROM mate_threads
      WHERE key = ${key} AND state = 'closed' AND updated_at < ${before}
      RETURNING *
    `;
    return row ? toRow(row) : undefined;
  }

  async delete(key: string): Promise<void> {
    await this.sql`DELETE FROM mate_threads WHERE key = ${key}`;
  }
}

export class MemoryThreadStore implements ThreadStore {
  private readonly rows = new Map<string, ThreadRow>();
  private readonly dailyCounts = new Map<string, number>();

  constructor(private readonly clock: Clock = systemClock) {}

  async get(key: string): Promise<ThreadRow | undefined> {
    return this.rows.get(key);
  }

  async open(
    ref: ThreadRef,
    profile: string,
    person: string | null = null,
    automation?: AutomationOrigin,
  ): Promise<ThreadRow> {
    const key = threadKey(ref);
    const now = this.clock.now();
    const known = this.rows.get(key);
    const row: ThreadRow = known
      ? { ...known, state: 'open', updatedAt: now }
      : {
          key,
          ref,
          state: 'open',
          sessionId: key,
          quarantined: [],
          sandbox: null,
          sandboxState: 'none',
          activeSnapshotId: null,
          workspaceReset: null,
          turns: 0,
          turn: null,
          profile,
          ...(automation
            ? {
                automationId: automation.id,
                automationOrigin: automation,
                ...(automation.slug ? { automationSlug: automation.slug } : {}),
                topic: { title: automation.title, summary: '' },
              }
            : {}),
          model: automation?.model ?? null,
          person,
          createdAt: now,
          updatedAt: now,
        };
    this.rows.set(key, row);
    return row;
  }

  async create(
    ref: ThreadRef,
    profile: string,
    person: string,
    model: string | null = null,
    opts?: {
      readonly effort?: ThreadRow['effort'];
      readonly visibility?: ThreadVisibility;
      readonly spaceId?: SpaceId | null;
      readonly mcpTools?: readonly string[];
    },
  ): Promise<boolean> {
    const key = threadKey(ref);
    if (this.rows.has(key)) return false;
    const now = this.clock.now();
    this.rows.set(key, {
      key,
      ref,
      state: 'closed',
      sessionId: key,
      quarantined: [],
      sandbox: null,
      sandboxState: 'none',
      activeSnapshotId: null,
      workspaceReset: null,
      turns: 0,
      turn: null,
      profile,
      model,
      ...(opts?.effort ? { effort: opts.effort } : {}),
      ...(opts?.mcpTools?.length ? { mcpTools: [...opts.mcpTools] } : {}),
      person,
      visibility: opts?.visibility ?? 'private',
      spaceId: opts?.spaceId ?? null,
      createdAt: now,
      updatedAt: now,
    });
    return true;
  }

  async rename(key: string, title: string): Promise<void> {
    const row = this.rows.get(key);
    if (row)
      this.rows.set(key, {
        ...row,
        topic: { title, summary: row.topic?.summary ?? '' },
      });
  }

  async setTopic(key: string, topic: ThreadTopic): Promise<void> {
    const row = this.rows.get(key);
    if (row && !row.topic) this.rows.set(key, { ...row, topic });
  }

  async patch(key: string, patch: ThreadRowPatch): Promise<void> {
    const row = this.rows.get(key);
    if (!row) return;
    const defined = Object.fromEntries(
      Object.entries(patch).filter(([, value]) => value !== undefined),
    );
    const now = this.clock.now();
    this.rows.set(key, {
      ...row,
      ...defined,
      updatedAt: now,
      ...(patch.turn !== undefined || patch.archived === false
        ? { chatAt: now }
        : {}),
    });
  }

  async touchChat(key: string): Promise<boolean> {
    const row = this.rows.get(key);
    if (!row || row.archived) return false;
    const now = this.clock.now();
    this.rows.set(key, { ...row, chatAt: now, updatedAt: now });
    return true;
  }

  async archiveIdleWeb(before: number, onlyKey?: string): Promise<void> {
    for (const [key, row] of this.rows) {
      if (
        (onlyKey === undefined || key === onlyKey) &&
        row.ref.channel === 'web' &&
        !row.archived &&
        !row.automationId &&
        row.state === 'closed' &&
        !row.turn &&
        (row.chatAt ?? row.createdAt) <= before
      )
        this.rows.set(key, { ...row, archived: true });
    }
  }

  async list(filter: ThreadListFilter): Promise<ThreadRow[]> {
    return [...this.rows.values()].filter(
      (row) =>
        (!filter.state || row.state === filter.state) &&
        (!filter.channel || row.ref.channel === filter.channel) &&
        (!filter.person || row.person === filter.person),
    );
  }

  async recordPersonTurn(person: string, day: string): Promise<void> {
    const key = `${person}\n${day}`;
    this.dailyCounts.set(key, (this.dailyCounts.get(key) ?? 0) + 1);
  }

  async personTurns(person: string, day: string): Promise<number> {
    return this.dailyCounts.get(`${person}\n${day}`) ?? 0;
  }

  async closedBefore(
    before: number,
    limit: number,
    profiles: readonly string[],
  ): Promise<ThreadRow[]> {
    return [...this.rows.values()]
      .filter(
        (row) =>
          row.state === 'closed' &&
          row.updatedAt < before &&
          profiles.includes(row.profile),
      )
      .sort((a, b) => a.updatedAt - b.updatedAt)
      .slice(0, limit);
  }

  async deleteClosed(
    key: string,
    before: number,
  ): Promise<ThreadRow | undefined> {
    const row = this.rows.get(key);
    if (row?.state !== 'closed' || row.updatedAt >= before) return;
    this.rows.delete(key);
    return row;
  }

  async delete(key: string): Promise<void> {
    this.rows.delete(key);
  }
}

const UNAVAILABLE_SQLSTATE = /^(08|57P0[123]$|53300$)/;
const CONNECTION_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'EPIPE',
  'ENOTFOUND',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ERR_POSTGRES_CONNECTION_CLOSED',
  'ERR_POSTGRES_CONNECTION_FAILED',
  'ERR_POSTGRES_CONNECTION_REFUSED',
  'ERR_POSTGRES_CONNECTION_TIMEOUT',
  'ERR_POSTGRES_IDLE_TIMEOUT',
  'ERR_POSTGRES_LIFETIME_TIMEOUT',
  'ERR_POSTGRES_TLS_NOT_AVAILABLE',
  'ERR_POSTGRES_TLS_UPGRADE_FAILED',
]);

function field(error: unknown, key: string): string | null {
  if (typeof error !== 'object' || error === null) return null;
  const value = (error as Record<string, unknown>)[key];
  return typeof value === 'string' ? value : null;
}

export function isStoreUnavailable(error: unknown): boolean {
  const inner =
    typeof error === 'object' && error !== null && 'cause' in error
      ? ((error as { cause: unknown }).cause ?? error)
      : error;
  for (const candidate of new Set([inner, error])) {
    const sqlState = field(candidate, 'errno');
    if (sqlState && UNAVAILABLE_SQLSTATE.test(sqlState)) return true;
    const code = field(candidate, 'code');
    if (code && CONNECTION_CODES.has(code)) return true;
  }
  return false;
}

interface MemberRow {
  thread_key: string;
  person_id: string;
  role: string;
  added_by: string;
  created_at: string | number;
}

function asMemberRole(raw: string): ThreadMemberRole {
  if (raw === 'owner' || raw === 'editor') return raw;
  return 'viewer';
}

function toMember(row: MemberRow): ThreadMember {
  return {
    threadKey: row.thread_key,
    personId: row.person_id,
    role: asMemberRole(row.role),
    addedBy: row.added_by,
    createdAt: Number(row.created_at),
  };
}

export class PostgresMemberStore implements MemberStore {
  constructor(
    private readonly sql: SQL,
    private readonly clock: Clock = systemClock,
  ) {}

  async favouritesForPerson(personId: string): Promise<Set<string>> {
    const rows = (await this.sql`
      SELECT thread_key FROM mate_thread_favourites WHERE person_id = ${personId}
    `) as { thread_key: string }[];
    return new Set(rows.map((row) => row.thread_key));
  }

  async setFavourite(
    threadKey: string,
    personId: string,
    favourite: boolean,
  ): Promise<void> {
    if (favourite) {
      await this.sql`
        INSERT INTO mate_thread_favourites (person_id, thread_key)
        VALUES (${personId}, ${threadKey}) ON CONFLICT DO NOTHING
      `;
    } else {
      await this.sql`
        DELETE FROM mate_thread_favourites
        WHERE person_id = ${personId} AND thread_key = ${threadKey}
      `;
    }
  }

  async listForThread(threadKey: string): Promise<ThreadMember[]> {
    const rows = (await this.sql`
      SELECT * FROM mate_thread_members
      WHERE thread_key = ${threadKey}
      ORDER BY created_at, person_id
    `) as MemberRow[];
    return rows.map(toMember);
  }

  async get(
    threadKey: string,
    personId: string,
  ): Promise<ThreadMember | undefined> {
    const [row] = (await this.sql`
      SELECT * FROM mate_thread_members
      WHERE thread_key = ${threadKey} AND person_id = ${personId}
    `) as MemberRow[];
    return row ? toMember(row) : undefined;
  }

  async listThreadsForPerson(personId: string): Promise<ThreadMember[]> {
    const rows = (await this.sql`
      SELECT * FROM mate_thread_members
      WHERE person_id = ${personId}
    `) as MemberRow[];
    return rows.map(toMember);
  }

  async upsert(input: {
    threadKey: string;
    personId: string;
    role: ThreadMemberRole;
    addedBy: string;
  }): Promise<ThreadMember> {
    const now = this.clock.now();
    const [row] = (await this.sql`
      INSERT INTO mate_thread_members (thread_key, person_id, role, added_by, created_at)
      VALUES (${input.threadKey}, ${input.personId}, ${input.role}, ${input.addedBy}, ${now})
      ON CONFLICT (thread_key, person_id) DO UPDATE SET
        role = ${input.role},
        added_by = ${input.addedBy}
      RETURNING *
    `) as MemberRow[];
    return toMember(row!);
  }

  async remove(threadKey: string, personId: string): Promise<boolean> {
    const rows = await this.sql`
      DELETE FROM mate_thread_members
      WHERE thread_key = ${threadKey} AND person_id = ${personId}
      RETURNING person_id
    `;
    return rows.length > 0;
  }

  async countByThreads(
    threadKeys: readonly string[],
  ): Promise<Map<string, number>> {
    if (threadKeys.length === 0) return new Map();
    const rows = (await this.sql`
      SELECT thread_key, COUNT(*)::int AS count
      FROM mate_thread_members
      WHERE thread_key IN ${this.sql([...threadKeys])}
      GROUP BY thread_key
    `) as { thread_key: string; count: number }[];
    return new Map(rows.map((r) => [r.thread_key, Number(r.count)]));
  }
}

export class MemoryMemberStore implements MemberStore {
  private readonly rows = new Map<string, ThreadMember>();
  private readonly favourites = new Map<string, Set<string>>();

  async favouritesForPerson(personId: string): Promise<Set<string>> {
    return new Set(this.favourites.get(personId));
  }

  async setFavourite(
    threadKey: string,
    personId: string,
    favourite: boolean,
  ): Promise<void> {
    const keys = this.favourites.get(personId) ?? new Set<string>();
    if (favourite) keys.add(threadKey);
    else keys.delete(threadKey);
    if (keys.size) this.favourites.set(personId, keys);
    else this.favourites.delete(personId);
  }

  constructor(private readonly clock: Clock = systemClock) {}

  private key(threadKey: string, personId: string): string {
    return `${threadKey}\0${personId}`;
  }

  async listForThread(threadKey: string): Promise<ThreadMember[]> {
    return [...this.rows.values()]
      .filter((row) => row.threadKey === threadKey)
      .sort((a, b) => a.createdAt - b.createdAt);
  }

  async get(
    threadKey: string,
    personId: string,
  ): Promise<ThreadMember | undefined> {
    return this.rows.get(this.key(threadKey, personId));
  }

  async listThreadsForPerson(personId: string): Promise<ThreadMember[]> {
    return [...this.rows.values()].filter((row) => row.personId === personId);
  }

  async upsert(input: {
    threadKey: string;
    personId: string;
    role: ThreadMemberRole;
    addedBy: string;
  }): Promise<ThreadMember> {
    const k = this.key(input.threadKey, input.personId);
    const existing = this.rows.get(k);
    const next: ThreadMember = {
      threadKey: input.threadKey,
      personId: input.personId,
      role: input.role,
      addedBy: input.addedBy,
      createdAt: existing?.createdAt ?? this.clock.now(),
    };
    this.rows.set(k, next);
    return next;
  }

  async remove(threadKey: string, personId: string): Promise<boolean> {
    return this.rows.delete(this.key(threadKey, personId));
  }

  async countByThreads(
    threadKeys: readonly string[],
  ): Promise<Map<string, number>> {
    const wanted = new Set(threadKeys);
    const counts = new Map<string, number>();
    for (const row of this.rows.values()) {
      if (wanted.has(row.threadKey)) {
        counts.set(row.threadKey, (counts.get(row.threadKey) ?? 0) + 1);
      }
    }
    return counts;
  }
}

interface TraceRow {
  thread: string;
  message_id: string;
  tools: string;
  steps: string;
  outcome: string | null;
  sandbox: string | null;
  created_at: string | number;
}

function toTrace(row: TraceRow): TurnTrace {
  const data: string[] | Pick<TurnTrace, 'steps' | 'author'> = JSON.parse(
    row.steps,
  );
  return {
    thread: row.thread,
    messageId: row.message_id,
    tools: JSON.parse(row.tools) as ToolCall[],
    ...(Array.isArray(data) ? { steps: data } : data),
    outcome: (row.outcome as Outcome | null) ?? null,
    sandbox: row.sandbox,
    createdAt: Number(row.created_at),
  };
}

export class PostgresTurnTraceStore implements TurnTraceStore {
  constructor(
    private readonly sql: SQL,
    private readonly clock: Clock = systemClock,
  ) {}

  async save(trace: Omit<TurnTrace, 'createdAt'>): Promise<void> {
    const now = this.clock.now();
    const data = trace.author
      ? { steps: trace.steps, author: trace.author }
      : trace.steps;
    await this.sql`
      INSERT INTO mate_turn_traces (thread, message_id, tools, steps, outcome, sandbox, created_at)
      VALUES (${trace.thread}, ${trace.messageId}, ${JSON.stringify(trace.tools)},
        ${JSON.stringify(data)}, ${trace.outcome ?? null}, ${trace.sandbox ?? null}, ${now})
      ON CONFLICT (thread, message_id) DO UPDATE SET
        tools = EXCLUDED.tools,
        steps = EXCLUDED.steps,
        outcome = EXCLUDED.outcome,
        sandbox = EXCLUDED.sandbox,
        created_at = EXCLUDED.created_at
    `;
  }

  async forMessages(
    thread: string,
    messageIds: readonly string[],
  ): Promise<Map<string, TurnTrace>> {
    if (messageIds.length === 0) return new Map();
    const rows = (await this.sql`
      SELECT thread, message_id, tools, steps, outcome, sandbox, created_at
      FROM mate_turn_traces
      WHERE thread = ${thread} AND message_id IN ${this.sql([...messageIds])}
    `) as TraceRow[];
    return new Map(rows.map((row) => [row.message_id, toTrace(row)]));
  }
}

export class MemoryTurnTraceStore implements TurnTraceStore {
  private readonly rows = new Map<string, TurnTrace>();

  constructor(private readonly clock: Clock = systemClock) {}

  private key(thread: string, messageId: string): string {
    return `${thread}\0${messageId}`;
  }

  async save(trace: Omit<TurnTrace, 'createdAt'>): Promise<void> {
    const next: TurnTrace = {
      ...trace,
      tools: [...trace.tools],
      steps: [...trace.steps],
      createdAt: this.clock.now(),
    };
    this.rows.set(this.key(trace.thread, trace.messageId), next);
  }

  async forMessages(
    thread: string,
    messageIds: readonly string[],
  ): Promise<Map<string, TurnTrace>> {
    const out = new Map<string, TurnTrace>();
    for (const id of messageIds) {
      const found = this.rows.get(this.key(thread, id));
      if (found) out.set(id, found);
    }
    return out;
  }
}
