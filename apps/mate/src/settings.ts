import { REALTIME_MODELS, type RealtimeModel } from '@repo/mate-voice-speech';
import type { SQL } from 'bun';
import { z } from 'zod';
import {
  type AgentDefinitions,
  AgentDefinitionsSchema,
  type AgentRoster,
  AgentRosterSchema,
  AgentRosterV2Schema,
  importAgentRoster,
  LegacyAgentRosterSchema,
  migrateAgentRoster,
  migrateAgentRosterV2,
} from './agents.ts';
import { type Clock, systemClock } from './clock.ts';
import type { PrincipalLimitOverride, ProfileLimitOverride } from './limits.ts';
import { type Log, plain } from './log.ts';
import {
  type McpConnections,
  McpConnectionsSchema,
} from './mcp-connections.ts';
import { RexHosts, type RexRows } from './rex-hosts.ts';
import { type SandboxShape, SandboxShapeSchema } from './sandbox-shape.ts';
import { VOICE_PROMPT_MAX } from './voice-lane.ts';

export interface CrewSettings {
  readonly mcpConnections: McpConnections;
  readonly rexHosts: RexRows | null;
  readonly agentDefinitions: AgentDefinitions;
  readonly agentRoster: AgentRoster | null;
  readonly agentGuardrails: string | null;
  readonly titleModel: string | null;
  readonly voiceAssistantModel: string | null;
  readonly realtimeVoiceModel: RealtimeModel | null;
  readonly retiredAgentIds: readonly string[];
  readonly voiceTranscripts: boolean;
  readonly voicePrompt: string;
  readonly spaces: string[];
  readonly dreamMemory: string;
  readonly chatgptPausedUntil: number | null;
  readonly maxTurnsPerThread: number | null;
  readonly maxTurnsPerDay: number | null;
  readonly principalLimits: Readonly<Record<string, PrincipalLimitOverride>>;
  readonly principalModels: Readonly<Record<string, string>>;
  readonly profileLimits: Readonly<Record<string, ProfileLimitOverride>>;
  readonly sandboxShape: SandboxShape;
  readonly sandboxPool: string | null;
  readonly turnCap: number | null;
  readonly sandboxCap: number | null;
}

type ReadSettingKey = Exclude<keyof CrewSettings, 'agentGuardrails'>;
export type SettingKey = Exclude<
  ReadSettingKey,
  'agentDefinitions' | 'retiredAgentIds'
>;

const DreamMemorySchema = z.string().trim().max(16_000);
const VoicePromptSchema = z.string().trim().max(VOICE_PROMPT_MAX);
const PositiveLimitSchema = z.number().int().min(1).max(100_000).nullable();
const DailyLimitSchema = z.number().int().min(0).max(100_000).nullable();
const PrincipalLimitOverrideSchema = z.strictObject({
  superAdmin: z.boolean().optional(),
  unlimited: z.boolean().optional(),
  dailyTurns: DailyLimitSchema.optional(),
  turnsPerThread: PositiveLimitSchema.optional(),
});
const ProfileLimitOverrideSchema = z.strictObject({
  turnsPerThread: PositiveLimitSchema.optional(),
  turnsPerDay: DailyLimitSchema.optional(),
});
const PrincipalLimitsMapSchema = z.record(
  z.string(),
  PrincipalLimitOverrideSchema,
);
const ProfileLimitsMapSchema = z.record(z.string(), ProfileLimitOverrideSchema);
const PrincipalModelsMapSchema = z.record(z.string(), z.string());

export const DEFAULT_LIMIT_SETTINGS = {
  maxTurnsPerThread: 30,
  maxTurnsPerDay: 120,
  principalLimits: {},
  profileLimits: {},
} as const satisfies Pick<
  CrewSettings,
  'maxTurnsPerThread' | 'maxTurnsPerDay' | 'principalLimits' | 'profileLimits'
>;
const CapSchema = z.number().int().min(1).max(1000).nullable();

const ModelOverrideSchema = z.string().min(1).max(200).nullable();
const RealtimeOverrideSchema = z.enum(REALTIME_MODELS).nullable();

export const DEFAULT_SPACES = ['ops', 'household'];
export const SpaceSchema = z
  .string()
  .regex(/^[a-z][a-z0-9-]{0,30}$/)
  .refine((id) => id !== 'private');
const SpacesSchema = z
  .array(SpaceSchema)
  .min(1)
  .max(32)
  .refine((ids) => new Set(ids).size === ids.length);

const GuardrailsText = z.string().trim().min(1).max(16_000);
const Revision = z.number().int().nonnegative();
export const GuardrailsChangeSchema = z.union([
  z.strictObject({
    expectedRevision: Revision,
    text: GuardrailsText.nullable(),
  }),
  z.strictObject({ expectedRevision: Revision, rollbackTo: Revision }),
]);
export type GuardrailsChange = z.infer<typeof GuardrailsChangeSchema>;
const AuditEntry = z.strictObject({
  revision: Revision.positive(),
  text: GuardrailsText.nullable(),
  at: z.number(),
  actor: z.string(),
  rollbackTo: Revision.optional(),
});
const GuardrailsStateSchema = z.strictObject({
  revision: Revision,
  text: GuardrailsText.nullable(),
  history: z.array(AuditEntry),
});
export type GuardrailsState = z.infer<typeof GuardrailsStateSchema>;
const GUARDRAILS_KEY = 'agentGuardrailsHistory';
const EMPTY_GUARDRAILS: GuardrailsState = {
  revision: 0,
  text: null,
  history: [],
};

const SCHEMAS: { [K in ReadSettingKey]: z.ZodType<CrewSettings[K]> } = {
  mcpConnections: McpConnectionsSchema,
  rexHosts: RexHosts.nullable(),
  agentDefinitions: AgentDefinitionsSchema,
  agentRoster: AgentRosterSchema.nullable(),
  titleModel: ModelOverrideSchema,
  voiceAssistantModel: ModelOverrideSchema,
  realtimeVoiceModel: RealtimeOverrideSchema,
  retiredAgentIds: z.array(z.string().regex(/^[a-z][a-z0-9-]{0,30}$/)),
  voiceTranscripts: z.boolean(),
  voicePrompt: VoicePromptSchema,
  spaces: SpacesSchema,
  dreamMemory: DreamMemorySchema,
  chatgptPausedUntil: z.number().int().positive().nullable(),
  maxTurnsPerThread: PositiveLimitSchema,
  maxTurnsPerDay: DailyLimitSchema,
  principalLimits: PrincipalLimitsMapSchema,
  principalModels: PrincipalModelsMapSchema,
  profileLimits: ProfileLimitsMapSchema,
  sandboxShape: SandboxShapeSchema,
  sandboxPool: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{0,62}$/)
    .nullable(),
  turnCap: CapSchema,
  sandboxCap: CapSchema,
};

export const EditableSettingsSchema = z.strictObject({
  titleModel: ModelOverrideSchema.optional(),
  voiceAssistantModel: ModelOverrideSchema.optional(),
  realtimeVoiceModel: RealtimeOverrideSchema.optional(),
  voiceTranscripts: z.boolean().optional(),
  voicePrompt: VoicePromptSchema.optional(),
  spaces: SpacesSchema.optional(),
  dreamMemory: DreamMemorySchema.optional(),
  maxTurnsPerThread: PositiveLimitSchema.optional(),
  maxTurnsPerDay: DailyLimitSchema.optional(),
  principalLimits: PrincipalLimitsMapSchema.optional(),
  profileLimits: ProfileLimitsMapSchema.optional(),
  sandboxShape: SandboxShapeSchema.optional(),
  sandboxPool: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{0,62}$/)
    .nullable()
    .optional(),
  turnCap: CapSchema.optional(),
  sandboxCap: CapSchema.optional(),
});

export type EditableSettings = z.infer<typeof EditableSettingsSchema>;

const ROSTER_KEY = 'agentRosterV3';
export interface SettingsStore {
  initializeAgentRoster(bootstrap: () => AgentRoster): Promise<AgentRoster>;
  readAll(): Promise<Partial<CrewSettings>>;
  readGuardrails(): Promise<GuardrailsState>;
  saveGuardrails(next: GuardrailsState): Promise<boolean>;
  write<K extends SettingKey>(key: K, value: CrewSettings[K]): Promise<void>;
}

function isSettingKey(key: string): key is ReadSettingKey {
  return Object.hasOwn(SCHEMAS, key);
}

function parseValue<K extends ReadSettingKey>(
  key: K,
  raw: string,
): { ok: true; value: CrewSettings[K] } | { ok: false } {
  let decoded: unknown;
  try {
    decoded = JSON.parse(raw);
  } catch {
    return { ok: false };
  }
  const parsed = SCHEMAS[key].safeParse(decoded);
  if (!parsed.success) return { ok: false };
  return { ok: true, value: parsed.data };
}

export class PostgresSettingsStore implements SettingsStore {
  constructor(
    private readonly sql: SQL,
    private readonly clock: Clock = systemClock,
  ) {}

  async readAll(): Promise<Partial<CrewSettings>> {
    const rows: { key: string; value: string }[] = await this
      .sql`SELECT key, value FROM mate_settings`;
    const result: Partial<Record<keyof CrewSettings, unknown>> = {};
    for (const row of rows) {
      if (row.key === 'agentRoster') continue;
      if (row.key === GUARDRAILS_KEY) {
        result.agentGuardrails = GuardrailsStateSchema.parse(
          JSON.parse(row.value),
        ).text;
        continue;
      }
      const key = row.key === ROSTER_KEY ? 'agentRoster' : row.key;
      if (!isSettingKey(key)) continue;
      const parsed = parseValue(key, row.value);
      if (key === 'mcpConnections' && !parsed.ok)
        throw new Error('Invalid saved MCP connections');
      if (key === 'agentRoster' && (!parsed.ok || parsed.value === null)) {
        throw new Error('the saved agent roster is invalid');
      }
      if (parsed.ok) result[key] = parsed.value;
      else if (key === 'rexHosts') result.rexHosts = [];
    }
    return result as Partial<CrewSettings>;
  }

  async readGuardrails(): Promise<GuardrailsState> {
    const [row] = await this
      .sql`SELECT value FROM mate_settings WHERE key = ${GUARDRAILS_KEY}`;
    return row
      ? GuardrailsStateSchema.parse(JSON.parse(row.value))
      : structuredClone(EMPTY_GUARDRAILS);
  }

  async saveGuardrails(next: GuardrailsState): Promise<boolean> {
    const value = JSON.stringify(next);
    const now = this.clock.now();
    // The audit record and effective text are committed together, under a revision CAS.
    const changed =
      next.revision === 1
        ? await this.sql`INSERT INTO mate_settings (key, value, updated_at)
          VALUES (${GUARDRAILS_KEY}, ${value}, ${now})
          ON CONFLICT (key) DO NOTHING RETURNING key`
        : await this
            .sql`UPDATE mate_settings SET value = ${value}, updated_at = ${now}
          WHERE key = ${GUARDRAILS_KEY}
            AND (value::jsonb->>'revision')::bigint = ${next.revision - 1}
          RETURNING key`;
    return changed.length > 0;
  }

  async initializeAgentRoster(
    bootstrap: () => AgentRoster,
  ): Promise<AgentRoster> {
    const [existing] = await this
      .sql`SELECT value FROM mate_settings WHERE key = ${ROSTER_KEY}`;
    if (existing) return AgentRosterSchema.parse(JSON.parse(existing.value));
    const [v2] = await this
      .sql`SELECT value FROM mate_settings WHERE key = 'agentRosterV2'`;
    const [legacy] = v2
      ? []
      : await this
          .sql`SELECT value FROM mate_settings WHERE key = 'agentRoster'`;
    const roster = v2
      ? migrateAgentRosterV2(AgentRosterV2Schema.parse(JSON.parse(v2.value)))
      : legacy
        ? migrateAgentRoster(
            LegacyAgentRosterSchema.parse(JSON.parse(legacy.value)),
          )
        : bootstrap();
    await this.sql`
      INSERT INTO mate_settings (key, value, updated_at)
      VALUES (${ROSTER_KEY}, ${JSON.stringify(roster)}, ${this.clock.now()})
      ON CONFLICT (key) DO NOTHING
    `;
    const [saved] = await this
      .sql`SELECT value FROM mate_settings WHERE key = ${ROSTER_KEY}`;
    return AgentRosterSchema.parse(JSON.parse(saved.value));
  }

  async write<K extends SettingKey>(
    key: K,
    value: CrewSettings[K],
  ): Promise<void> {
    await this.sql`
      INSERT INTO mate_settings (key, value, updated_at)
      VALUES (${key === 'agentRoster' ? ROSTER_KEY : key}, ${JSON.stringify(value)}, ${this.clock.now()})
      ON CONFLICT (key) DO UPDATE
        SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at
    `;
  }
}

export class MemorySettingsStore implements SettingsStore {
  private guardrails = structuredClone(EMPTY_GUARDRAILS);
  private readonly values = new Map<SettingKey, unknown>();

  async initializeAgentRoster(
    bootstrap: () => AgentRoster,
  ): Promise<AgentRoster> {
    if (!this.values.has('agentRoster'))
      this.values.set('agentRoster', bootstrap());
    return AgentRosterSchema.parse(this.values.get('agentRoster'));
  }

  async readAll(): Promise<Partial<CrewSettings>> {
    return {
      ...Object.fromEntries(this.values),
      agentGuardrails: this.guardrails.text,
    } as Partial<CrewSettings>;
  }

  async readGuardrails(): Promise<GuardrailsState> {
    return structuredClone(this.guardrails);
  }

  async saveGuardrails(next: GuardrailsState): Promise<boolean> {
    if (next.revision !== this.guardrails.revision + 1) return false;
    this.guardrails = structuredClone(next);
    return true;
  }

  async write<K extends SettingKey>(
    key: K,
    value: CrewSettings[K],
  ): Promise<void> {
    this.values.set(key, value);
  }
}

export class RuntimeSettings {
  private current: CrewSettings;
  private modelWrites = Promise.resolve();
  private readonly listeners = new Set<(settings: CrewSettings) => void>();

  constructor(
    private readonly store: SettingsStore,
    defaults: Omit<
      CrewSettings,
      | 'spaces'
      | 'sandboxPool'
      | 'agentDefinitions'
      | 'agentRoster'
      | 'agentGuardrails'
      | 'retiredAgentIds'
      | 'mcpConnections'
      | 'rexHosts'
      | 'titleModel'
      | 'voiceAssistantModel'
      | 'realtimeVoiceModel'
    >,
    private readonly log: Log,
  ) {
    this.current = {
      mcpConnections: { added: [], disabled: [] },
      rexHosts: null,
      agentDefinitions: {},
      agentRoster: null,
      agentGuardrails: null,
      spaces: [...DEFAULT_SPACES],
      sandboxPool: null,
      retiredAgentIds: [],
      titleModel: null,
      voiceAssistantModel: null,
      realtimeVoiceModel: null,
      ...defaults,
    };
  }

  get(): CrewSettings {
    return this.current;
  }

  onChange(listener: (settings: CrewSettings) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async load(
    importAgents = false,
    checkRoster?: (roster: AgentRoster, settings: CrewSettings) => void,
  ): Promise<CrewSettings> {
    try {
      const saved = await this.store.readAll();
      const loaded = { ...this.current, ...saved };
      if (importAgents && !loaded.agentRoster) {
        loaded.agentRoster = await this.store.initializeAgentRoster(() =>
          importAgentRoster(loaded.agentDefinitions, loaded.retiredAgentIds),
        );
      }
      if (loaded.agentRoster) checkRoster?.(loaded.agentRoster, loaded);
      this.current = loaded;
      this.emit();
    } catch (error) {
      this.log.warn('Crew settings could not be loaded', {
        error: plain(error),
      });
    }
    return this.current;
  }

  async set<K extends SettingKey>(
    key: K,
    value: CrewSettings[K],
  ): Promise<CrewSettings> {
    await this.store.write(key, value);
    this.current = { ...this.current, [key]: value };
    this.emit();
    return this.current;
  }

  readGuardrails(): Promise<GuardrailsState> {
    return this.store.readGuardrails();
  }

  async changeGuardrails(
    input: GuardrailsChange,
    actor: string,
    at: number,
  ): Promise<GuardrailsState | 'conflict' | 'missing'> {
    const change = GuardrailsChangeSchema.parse(input);
    const state = await this.store.readGuardrails();
    if (state.revision !== change.expectedRevision) return 'conflict';
    const rollback = 'rollbackTo' in change ? change.rollbackTo : undefined;
    const target = state.history.find(({ revision }) => revision === rollback);
    if (rollback !== undefined && rollback !== 0 && !target) return 'missing';
    const text = 'text' in change ? change.text : (target?.text ?? null);
    const revision = state.revision + 1;
    const next = {
      revision,
      text,
      history: [
        {
          revision,
          text,
          actor,
          at,
          ...(rollback === undefined ? {} : { rollbackTo: rollback }),
        },
        ...state.history,
      ],
    };
    if (!(await this.store.saveGuardrails(next))) return 'conflict';
    this.current = { ...this.current, agentGuardrails: text };
    this.emit();
    return next;
  }

  setDefaultModel(person: string, model: string | null): Promise<void> {
    const write = this.modelWrites.then(async () => {
      const next = { ...this.current.principalModels };
      if (model === null) delete next[person];
      else next[person] = model;
      await this.set('principalModels', next);
    });
    this.modelWrites = write.catch(() => {});
    return write;
  }

  async update(
    patch: Partial<Pick<CrewSettings, SettingKey>>,
  ): Promise<CrewSettings> {
    const entries = Object.entries(patch).filter(
      ([, value]) => value !== undefined,
    ) as [SettingKey, CrewSettings[SettingKey]][];
    for (const [key, value] of entries) {
      await this.store.write(key, value);
    }
    if (entries.length > 0) {
      this.current = {
        ...this.current,
        ...(Object.fromEntries(entries) as Partial<CrewSettings>),
      };
      this.emit();
    }
    return this.current;
  }

  private emit(): void {
    for (const listener of this.listeners) {
      try {
        listener(this.current);
      } catch (error) {
        this.log.warn('a settings listener threw', { error: plain(error) });
      }
    }
  }
}
