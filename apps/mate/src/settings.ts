import { isDeepStrictEqual } from 'node:util';
import type { SpriteRecipe } from '@repo/agent-sprites/recipe';
import { REALTIME_MODELS, type RealtimeModel } from '@repo/mate-voice-speech';
import type { SQL } from 'bun';
import { z } from 'zod';
import {
  type AgentDefinition,
  AgentDefinitionSchema,
  type AgentRoster,
  AgentRosterSchema,
  initialRoster,
  SpriteRecipeSchema,
} from './agents.ts';
import { AperturePolicy } from './aperture-budget.ts';
import { type Clock, systemClock } from './clock.ts';
import type { PrincipalLimitOverride, ProfileLimitOverride } from './limits.ts';
import { type Log, plain } from './log.ts';
import {
  type AccessCommit,
  type AccessHistory,
  AccessHistorySchema,
  type AccessState,
  editAccess,
} from './people-access.ts';
import { PersonalGithub } from './personal-github.ts';
import { RexHosts, type RexRows } from './rex-hosts.ts';
import { type SandboxShape, SandboxShapeSchema } from './sandbox-shape.ts';
import { inheritedDefinition, storedModel } from './stored-model.ts';
import { VOICE_PROMPT_MAX } from './voice-lane.ts';
import {
  defaultVoiceTuning,
  type VoiceTuning,
  VoiceTuningSchema,
} from './voice-tuning.ts';

export const voiceDefaults = {
  voiceToolsDisabled: false,
  voiceSharedToolsDisabled: false,
  voiceMcpDisabled: false,
  voicePrivateLookupsDisabled: false,
  voiceDelegationDisabled: false,
  voiceConfirmTasks: false,
};
export type VoicePolicy = typeof voiceDefaults;

export interface CrewSettings extends VoicePolicy {
  readonly rexHosts: RexRows | null;

  readonly agentRoster: AgentRoster | null;
  readonly personalGithub: PersonalGithub | null;
  readonly agentPolicy?: import('./prompt-defaults.ts').Policy | null;
  readonly agentGuardrails: string | null;
  readonly titleModel: string | null;
  readonly fallbackModel: string | null;
  readonly voiceAssistantModel: string | null;
  readonly realtimeVoiceModel: RealtimeModel | null;

  readonly voiceTranscripts: boolean;
  readonly discordVoiceName: string;
  readonly voiceTuning: VoiceTuning;
  readonly voicePrompt: string;
  readonly spaces: string[];
  readonly dreamMemory: string;
  readonly apertureBudget?: z.infer<typeof AperturePolicy>;
  readonly chatgptPausedUntil: number | null;
  readonly maxTurnsPerThread: number | null;
  readonly maxTurnsPerDay: number | null;
  readonly principalLimits: Readonly<Record<string, PrincipalLimitOverride>>;
  readonly agentGrants: Record<string, string[]> | null;
  readonly accessHistory: AccessHistory;
  readonly personProfiles: Readonly<Record<string, string>>;
  readonly principalModels: Readonly<Record<string, string>>;
  readonly principalSprites: Readonly<Record<string, SpriteRecipe>>;
  readonly profileLimits: Readonly<Record<string, ProfileLimitOverride>>;
  readonly sandboxShape: SandboxShape;
  readonly sandboxPool: string | null;
  readonly turnCap: number | null;
  readonly sandboxCap: number | null;
}

type ReadSettingKey = Exclude<
  keyof CrewSettings,
  'agentGuardrails' | 'agentPolicy'
>;
export type SettingKey = Exclude<
  ReadSettingKey,
  'personalGithub' | 'accessHistory'
>;

const DreamMemorySchema = z.string().trim().max(16_000);
const DiscordVoiceName = z
  .string()
  .trim()
  .max(64)
  .regex(/^[^\r\n]*$/);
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
const AgentGrantsSchema = z.record(z.string(), z.array(z.string()));
const PrincipalLimitsMapSchema = z.record(
  z.string(),
  PrincipalLimitOverrideSchema,
);
const PersonProfilesMapSchema = z.record(
  z.string().regex(/^[a-z][a-z0-9-]{0,30}$/),
  z.string().regex(/^[a-z][a-z0-9-]{0,30}$/),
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
const PolicySchema = z
  .strictObject({
    core: GuardrailsText.nullable(),
    vault: GuardrailsText.nullable(),
  })
  .nullable()
  .optional();
const Revision = z.number().int().nonnegative();
export const GuardrailsChangeSchema = z.union([
  z.strictObject({
    expectedRevision: Revision,
    text: GuardrailsText.nullable(),
    policy: PolicySchema,
  }),
  z.strictObject({ expectedRevision: Revision, rollbackTo: Revision }),
]);
export type GuardrailsChange = z.infer<typeof GuardrailsChangeSchema>;
const AuditEntry = z.strictObject({
  revision: Revision.positive(),
  text: GuardrailsText.nullable(),
  policy: PolicySchema,
  at: z.number(),
  actor: z.string(),
  rollbackTo: Revision.optional(),
});
const GuardrailsStateSchema = z.strictObject({
  revision: Revision,
  text: GuardrailsText.nullable(),
  policy: PolicySchema,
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
  rexHosts: RexHosts.nullable(),

  agentRoster: AgentRosterSchema.nullable(),
  personalGithub: PersonalGithub,
  titleModel: ModelOverrideSchema,
  fallbackModel: ModelOverrideSchema,
  voiceAssistantModel: ModelOverrideSchema,
  realtimeVoiceModel: RealtimeOverrideSchema,

  voiceToolsDisabled: z.boolean(),
  voiceSharedToolsDisabled: z.boolean(),
  voiceMcpDisabled: z.boolean(),
  voicePrivateLookupsDisabled: z.boolean(),
  voiceDelegationDisabled: z.boolean(),
  voiceConfirmTasks: z.boolean(),
  voiceTranscripts: z.boolean(),
  discordVoiceName: DiscordVoiceName,
  voiceTuning: VoiceTuningSchema,
  voicePrompt: VoicePromptSchema,
  spaces: SpacesSchema,
  dreamMemory: DreamMemorySchema,
  apertureBudget: AperturePolicy,
  chatgptPausedUntil: z.number().int().positive().nullable(),
  maxTurnsPerThread: PositiveLimitSchema,
  maxTurnsPerDay: DailyLimitSchema,
  principalLimits: PrincipalLimitsMapSchema,
  agentGrants: AgentGrantsSchema.nullable(),
  accessHistory: AccessHistorySchema,
  personProfiles: PersonProfilesMapSchema,
  principalModels: PrincipalModelsMapSchema,
  principalSprites: z.record(z.string(), SpriteRecipeSchema),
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
  fallbackModel: ModelOverrideSchema.optional(),
  voiceAssistantModel: ModelOverrideSchema.optional(),
  realtimeVoiceModel: RealtimeOverrideSchema.optional(),
  voiceToolsDisabled: z.boolean().optional(),
  voiceSharedToolsDisabled: z.boolean().optional(),
  voiceMcpDisabled: z.boolean().optional(),
  voicePrivateLookupsDisabled: z.boolean().optional(),
  voiceDelegationDisabled: z.boolean().optional(),
  voiceConfirmTasks: z.boolean().optional(),
  voiceTranscripts: z.boolean().optional(),
  discordVoiceName: DiscordVoiceName.optional(),
  voiceTuning: VoiceTuningSchema.optional(),
  voicePrompt: VoicePromptSchema.optional(),
  spaces: SpacesSchema.optional(),
  dreamMemory: DreamMemorySchema.optional(),
  maxTurnsPerThread: PositiveLimitSchema.optional(),
  apertureBudget: AperturePolicy.optional(),
  maxTurnsPerDay: DailyLimitSchema.optional(),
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

const AGENT_VERSION_LIMIT = 20;
const AGENT_VERSIONS_PREFIX = 'agentVersions:';
const AgentVersionsSchema = z.strictObject({
  revision: Revision,
  history: z
    .array(
      z.strictObject({
        revision: Revision.positive(),
        kind: z.enum(['draft', 'published']),
        label: z.string(),
        actor: z.string(),
        at: z.number(),
        definition: AgentDefinitionSchema,
      }),
    )
    .max(AGENT_VERSION_LIMIT),
});
export type AgentVersions = z.infer<typeof AgentVersionsSchema>;

export async function publicationMarkers(sql: SQL, from: number, to: number) {
  const rows = await sql<
    { key: string; revision: number; at: string }[]
  >`SELECT DISTINCT ON (s.key) s.key, (item->>'revision')::bigint AS revision, (item->>'at')::bigint AS at
 FROM (SELECT key,value FROM mate_settings WHERE key LIKE ${`${AGENT_VERSIONS_PREFIX}%`} AND updated_at>=${from}) s
 CROSS JOIN LATERAL jsonb_array_elements(s.value::jsonb->'history') item
 WHERE item->>'kind'='published' AND (item->>'revision')::bigint>1
 AND (item->>'at')::bigint BETWEEN ${from} AND ${to}
 ORDER BY s.key,revision DESC`;
  return new Map(
    rows.map((row) => [
      row.key.slice(AGENT_VERSIONS_PREFIX.length),
      { revision: Number(row.revision), at: Number(row.at) },
    ]),
  );
}
type AgentVersionEntry = {
  actor: string;
  label: string;
  draft?: AgentDefinition;
};
type AgentVersionCommit = {
  id: string;
  roster: AgentRoster | null;
  expected: number | undefined;
  entry: AgentVersionEntry;
  next?: AgentRoster;
};

function emptyAgentVersions(): AgentVersions {
  return { revision: 0, history: [] };
}

function normalizeAgentRoster(roster: unknown) {
  return AgentRosterSchema.nullable().parse(JSON.parse(JSON.stringify(roster)));
}

function rosterDefinition(roster: AgentRoster | null, id: string) {
  return roster && Object.hasOwn(roster.entries, id)
    ? roster.entries[id]?.definition
    : undefined;
}

function appendAgentVersion(
  change: AgentVersionCommit,
  versions: AgentVersions,
  at: number,
): AgentVersions | null {
  const { id, roster, entry, next } = change;
  const definition = next ? rosterDefinition(next, id) : entry.draft;
  if (!definition) return null;
  const { actor, label } = entry;
  const baseline =
    versions.revision === 0 ? rosterDefinition(roster, id) : undefined;
  const revision = versions.revision + (baseline ? 2 : 1);
  const history = baseline
    ? [
        {
          revision: 1,
          kind: 'published',
          label: 'Baseline at first edit',
          actor: 'system',
          at,
          definition: baseline,
        },
      ]
    : versions.history.slice(0, AGENT_VERSION_LIMIT - 1);
  return AgentVersionsSchema.parse({
    revision,
    history: [
      {
        revision,
        kind: next ? 'published' : 'draft',
        label,
        actor,
        at,
        definition,
      },
      ...history,
    ],
  });
}

function matchesAgentVersion(
  change: AgentVersionCommit,
  versions: AgentVersions,
) {
  return change.expected === undefined || change.expected === versions.revision;
}

const ROSTER_KEY = 'agentRosterV4';
export interface SettingsStore {
  commitAccess(
    change: AccessCommit,
  ): Promise<{ saved: boolean; state: AccessState }>;
  initializeGrants?(
    grants: Record<string, string[]>,
  ): Promise<Record<string, string[]>>;
  initializeAgentRoster(bootstrap: () => AgentRoster): Promise<AgentRoster>;
  readAll(): Promise<Partial<CrewSettings>>;
  readGuardrails(): Promise<GuardrailsState>;
  saveGuardrails(next: GuardrailsState): Promise<boolean>;
  savePersonalGithub(next: PersonalGithub): Promise<boolean>;
  readAgentVersions?(id: string): Promise<AgentVersions>;
  commitAgentVersion?(change: AgentVersionCommit): Promise<boolean>;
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

function accessState(
  values: Pick<ReadonlyMap<keyof AccessState, unknown>, 'get' | 'has'>,
): AccessState {
  return {
    agentGrants: values.has('agentGrants')
      ? AgentGrantsSchema.parse(values.get('agentGrants'))
      : null,
    principalLimits: PrincipalLimitsMapSchema.default({}).parse(
      values.get('principalLimits'),
    ),
    accessHistory: AccessHistorySchema.default({}).parse(
      values.get('accessHistory'),
    ),
  };
}

export class PostgresSettingsStore implements SettingsStore {
  async commitAccess(change: AccessCommit) {
    return this.sql.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtext('mate:peopleAccess')::bigint)`;
      const rows = await tx<
        { key: keyof AccessState; value: string }[]
      >`SELECT key, value FROM mate_settings
        WHERE key IN ('principalLimits','agentGrants','accessHistory') FOR UPDATE`;
      const state = accessState(
        new Map(rows.map(({ key, value }) => [key, JSON.parse(value)])),
      );
      const now = this.clock.now();
      const next = editAccess(state, change, now);
      if (next && next !== state) {
        for (const [key, value] of Object.entries(next)) {
          await tx`INSERT INTO mate_settings (key, value, updated_at) VALUES (${key}, ${JSON.stringify(value)}, ${now})
            ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at`;
        }
      }
      return { saved: !!next, state: next ?? state };
    });
  }

  async initializeGrants(grants: Record<string, string[]>) {
    await this
      .sql`INSERT INTO mate_settings (key,value,updated_at) VALUES ('agentGrants',${JSON.stringify(grants)},${this.clock.now()}) ON CONFLICT (key) DO NOTHING`;
    const [row] = await this
      .sql`SELECT value FROM mate_settings WHERE key='agentGrants'`;
    return AgentGrantsSchema.parse(JSON.parse(row.value));
  }
  constructor(
    private readonly sql: SQL,
    private readonly clock: Clock = systemClock,
  ) {}

  async readAll(): Promise<Partial<CrewSettings>> {
    const rows: { key: string; value: string }[] = await this
      .sql`SELECT key, value FROM mate_settings WHERE key NOT LIKE 'aperture-spend:%' AND key NOT LIKE ${`${AGENT_VERSIONS_PREFIX}%`}`;
    const result: Partial<Record<keyof CrewSettings, unknown>> = {};
    for (const row of rows) {
      if (row.key === 'agentRoster') continue;
      if (row.key === GUARDRAILS_KEY) {
        const state = GuardrailsStateSchema.parse(JSON.parse(row.value));
        result.agentGuardrails = state.text;
        result.agentPolicy = state.policy ?? null;
        continue;
      }
      const key = row.key === ROSTER_KEY ? 'agentRoster' : row.key;
      if (!isSettingKey(key)) continue;
      const parsed = parseValue(key, row.value);
      if (key === 'agentRoster' && (!parsed.ok || parsed.value === null)) {
        throw new Error('the saved agent roster is invalid');
      }
      if (key === 'personalGithub' && !parsed.ok)
        throw new Error('Invalid saved Personal chat GitHub access');
      if (
        (key === 'agentGrants' && (!parsed.ok || parsed.value === null)) ||
        ((key === 'accessHistory' || key === 'principalLimits') && !parsed.ok)
      )
        throw new Error('Invalid saved agent access');
      if (parsed.ok) result[key] = parsed.value;
      else if (Object.hasOwn(voiceDefaults, key)) result[key] = true;
      else if (key === 'rexHosts') result.rexHosts = [];
    }
    return result as Partial<CrewSettings>;
  }

  async savePersonalGithub(next: PersonalGithub) {
    const value = JSON.stringify(next);
    const now = this.clock.now();
    const changed =
      next.revision === 1
        ? await this.sql`INSERT INTO mate_settings (key, value, updated_at)
          VALUES ('personalGithub', ${value}, ${now}) ON CONFLICT (key) DO NOTHING RETURNING key`
        : await this
            .sql`UPDATE mate_settings SET value = ${value}, updated_at = ${now}
          WHERE key = 'personalGithub' AND (value::jsonb->>'revision')::bigint = ${next.revision - 1}
          AND value::jsonb->>'owner' = ${next.owner} AND value::jsonb->>'agent' = ${next.agent}
          AND value::jsonb->>'checkout' = ${next.checkout} RETURNING key`;
    return changed.length > 0;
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

  async readAgentVersions(id: string): Promise<AgentVersions> {
    const [row] = await this
      .sql`SELECT value FROM mate_settings WHERE key = ${AGENT_VERSIONS_PREFIX + id}`;
    return row
      ? AgentVersionsSchema.parse(JSON.parse(row.value))
      : emptyAgentVersions();
  }

  async commitAgentVersion(change: AgentVersionCommit): Promise<boolean> {
    const key = AGENT_VERSIONS_PREFIX + change.id;
    return this.sql.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtext('mate:agentRosterV4')::bigint)`;
      const [saved] =
        await tx`SELECT value FROM mate_settings WHERE key = ${ROSTER_KEY} FOR UPDATE`;
      const roster = saved
        ? AgentRosterSchema.parse(JSON.parse(saved.value))
        : null;
      if (!isDeepStrictEqual(roster, change.roster)) return false;
      const [row] =
        await tx`SELECT value FROM mate_settings WHERE key = ${key}`;
      const versions = row
        ? AgentVersionsSchema.parse(JSON.parse(row.value))
        : emptyAgentVersions();
      if (!matchesAgentVersion(change, versions)) return false;
      const at = this.clock.now();
      const updated = appendAgentVersion(change, versions, at);
      if (change.next) {
        const value = JSON.stringify(change.next);
        if (saved) {
          await tx`UPDATE mate_settings SET value = ${value}, updated_at = ${at} WHERE key = ${ROSTER_KEY}`;
        } else {
          const inserted =
            await tx`INSERT INTO mate_settings (key, value, updated_at)
            VALUES (${ROSTER_KEY}, ${value}, ${at}) ON CONFLICT (key) DO NOTHING RETURNING key`;
          if (!inserted.length) return false;
        }
      }
      if (updated) {
        await tx`INSERT INTO mate_settings (key, value, updated_at)
          VALUES (${key}, ${JSON.stringify(updated)}, ${at}) ON CONFLICT (key) DO UPDATE
          SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at`;
      } else {
        await tx`DELETE FROM mate_settings WHERE key = ${key}`;
      }
      return true;
    });
  }

  async initializeAgentRoster(
    bootstrap: () => AgentRoster,
  ): Promise<AgentRoster> {
    const [existing] = await this
      .sql`SELECT value FROM mate_settings WHERE key = ${ROSTER_KEY}`;
    if (existing) return AgentRosterSchema.parse(JSON.parse(existing.value));
    const [stale] = await this
      .sql`SELECT key FROM mate_settings WHERE key IN ('agentRoster','agentRosterV1','agentRosterV2','agentRosterV3','agentDefinitions','retiredAgentIds') LIMIT 1`;
    if (stale)
      throw new Error(
        'A current agentRosterV4 is required; refusing to bootstrap over stale settings',
      );
    const roster = bootstrap();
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
  private readonly values = new Map<ReadSettingKey, unknown>();
  private readonly versions = new Map<string, AgentVersions>();

  constructor(private readonly clock: Clock = systemClock) {}

  async commitAccess(change: AccessCommit) {
    const state = accessState(this.values);
    const next = editAccess(state, change, this.clock.now());
    if (next && next !== state) {
      this.values.set('agentGrants', next.agentGrants);
      this.values.set('principalLimits', next.principalLimits);
      this.values.set('accessHistory', next.accessHistory);
    }
    return { saved: !!next, state: next ?? state };
  }

  async readAgentVersions(id: string): Promise<AgentVersions> {
    return structuredClone(this.versions.get(id) ?? emptyAgentVersions());
  }

  async commitAgentVersion(change: AgentVersionCommit): Promise<boolean> {
    const roster = normalizeAgentRoster(this.values.get('agentRoster') ?? null);
    if (!isDeepStrictEqual(roster, change.roster)) return false;
    const versions = this.versions.get(change.id) ?? emptyAgentVersions();
    if (!matchesAgentVersion(change, versions)) return false;
    const updated = appendAgentVersion(change, versions, this.clock.now());
    if (change.next)
      this.values.set('agentRoster', structuredClone(change.next));
    if (updated) this.versions.set(change.id, updated);
    else this.versions.delete(change.id);
    return true;
  }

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
      agentPolicy: this.guardrails.policy ?? null,
    } as Partial<CrewSettings>;
  }

  async savePersonalGithub(next: PersonalGithub) {
    const saved = this.values.get('personalGithub') as
      | PersonalGithub
      | undefined;
    if (
      (saved?.revision ?? 0) + 1 !== next.revision ||
      (saved &&
        (saved.owner !== next.owner ||
          saved.agent !== next.agent ||
          saved.checkout !== next.checkout))
    )
      return false;
    this.values.set('personalGithub', structuredClone(next));
    return true;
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
  private rawRoster: AgentRoster | null = null;
  private accessWrites = Promise.resolve();
  private modelWrites = Promise.resolve();
  private spriteWrites = Promise.resolve();
  private readonly listeners = new Set<(settings: CrewSettings) => void>();

  constructor(
    private readonly store: SettingsStore,
    defaults: Omit<
      CrewSettings,
      | keyof VoicePolicy
      | 'voiceTuning'
      | 'spaces'
      | 'sandboxPool'
      | 'agentRoster'
      | 'personalGithub'
      | 'agentGuardrails'
      | 'agentGrants'
      | 'accessHistory'
      | 'personProfiles'
      | 'principalSprites'
      | 'rexHosts'
      | 'titleModel'
      | 'fallbackModel'
      | 'voiceAssistantModel'
      | 'realtimeVoiceModel'
    >,
    private readonly log: Log,
    private readonly opencodeRetired = false,
  ) {
    this.current = {
      rexHosts: null,
      agentRoster: null,
      personalGithub: null,
      agentGuardrails: null,
      spaces: [...DEFAULT_SPACES],
      sandboxPool: null,
      agentGrants: null,
      accessHistory: {},
      personProfiles: {},
      principalSprites: {},
      titleModel: null,
      fallbackModel: null,
      voiceAssistantModel: null,
      realtimeVoiceModel: null,
      voiceTuning: defaultVoiceTuning,
      ...voiceDefaults,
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
    initializeRoster = false,
    checkRoster?: (roster: AgentRoster, settings: CrewSettings) => void,
  ): Promise<CrewSettings> {
    try {
      const saved = await this.store.readAll();
      const loaded = { ...this.current, ...saved };
      if (initializeRoster && !loaded.agentRoster) {
        loaded.agentRoster =
          await this.store.initializeAgentRoster(initialRoster);
      }
      const rawRoster = loaded.agentRoster;
      if (this.opencodeRetired) {
        for (const key of [
          'titleModel',
          'fallbackModel',
          'voiceAssistantModel',
        ] as const)
          loaded[key] = storedModel(loaded[key], true);
        if (rawRoster) {
          loaded.agentRoster = structuredClone(rawRoster);
          for (const entry of Object.values(loaded.agentRoster.entries)) {
            entry.definition = inheritedDefinition(entry.definition);
            if (
              entry.capabilities.model &&
              !storedModel(entry.capabilities.model.spec, true)
            )
              entry.capabilities.model = null;
          }
        }
      }
      if (loaded.agentRoster) checkRoster?.(loaded.agentRoster, loaded);
      this.rawRoster = rawRoster;
      this.current = loaded;
      this.emit();
    } catch (error) {
      if (initializeRoster)
        this.current = { ...this.current, voiceToolsDisabled: true };
      this.log.warn('Crew settings could not be loaded', {
        error: plain(error),
      });
    }
    return this.current;
  }

  async savePersonalGithub(next: PersonalGithub) {
    const saved = PersonalGithub.parse(next);
    if (!(await this.store.savePersonalGithub(saved))) {
      const current = (await this.store.readAll()).personalGithub;
      if (
        current &&
        current.revision > (this.current.personalGithub?.revision ?? 0)
      ) {
        this.current = { ...this.current, personalGithub: current };
        this.emit();
      }
      return false;
    }
    this.current = { ...this.current, personalGithub: saved };
    this.emit();
    return true;
  }

  commitAccess(input: Omit<AccessCommit, 'previous'>) {
    const previous = this.current;
    const write = this.accessWrites.then(async () => {
      const { saved, state } = await this.store.commitAccess({
        ...input,
        previous,
      });
      if (
        !isDeepStrictEqual(this.current.agentGrants, state.agentGrants) ||
        !isDeepStrictEqual(
          this.current.principalLimits,
          state.principalLimits,
        ) ||
        !isDeepStrictEqual(this.current.accessHistory, state.accessHistory)
      ) {
        this.current = { ...this.current, ...state };
        this.emit();
      }
      return saved;
    });
    this.accessWrites = write.then(
      () => {},
      () => {},
    );
    return write;
  }

  async initializeGrants(grants: Record<string, string[]>) {
    if (this.current.agentGrants !== null) return;
    if (!this.store.initializeGrants) {
      await this.set('agentGrants', grants);
      return;
    }
    const agentGrants = await this.store.initializeGrants(grants);
    this.current = { ...this.current, agentGrants };
    this.emit();
  }
  async set<K extends SettingKey>(
    key: K,
    value: CrewSettings[K],
  ): Promise<CrewSettings> {
    await this.store.write(key, value);
    if (this.opencodeRetired && key === 'agentRoster')
      this.rawRoster = normalizeAgentRoster(value);
    this.current = { ...this.current, [key]: value };
    this.emit();
    return this.current;
  }

  async readAgentVersions(id: string): Promise<AgentVersions> {
    const versions = await (this.store.readAgentVersions?.(id) ??
      Promise.resolve(emptyAgentVersions()));
    if (!this.opencodeRetired) return versions;
    return {
      ...versions,
      history: versions.history.map((item) => ({
        ...item,
        definition: inheritedDefinition(item.definition),
      })),
    };
  }

  async commitAgentVersion(
    id: string,
    expected: number | undefined,
    entry: AgentVersionEntry,
    next?: AgentRoster,
  ): Promise<boolean> {
    if ((entry.draft === undefined) === (next === undefined)) {
      throw new Error('Provide exactly one of a draft or a next agent roster');
    }
    if (!this.store.commitAgentVersion) {
      throw new Error(
        'The settings store does not support agent version writes',
      );
    }
    const roster = normalizeAgentRoster(
      this.opencodeRetired ? this.rawRoster : this.current.agentRoster,
    );
    const normalized = normalizeAgentRoster(next ?? null) ?? undefined;
    if (
      !(await this.store.commitAgentVersion({
        id,
        roster,
        expected,
        entry,
        next: normalized,
      }))
    )
      return false;
    if (normalized) {
      this.rawRoster = normalized;
      this.current = { ...this.current, agentRoster: normalized };
      this.emit();
    }
    return true;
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
    const policy =
      'text' in change
        ? change.policy === undefined
          ? state.policy
          : change.policy
        : target?.policy;
    const snapshot = { text, ...(policy ? { policy } : {}) };
    const revision = state.revision + 1;
    const next = {
      revision,
      ...snapshot,
      history: [
        {
          revision,
          ...snapshot,
          actor,
          at,
          ...(rollback === undefined ? {} : { rollbackTo: rollback }),
        },
        ...state.history,
      ],
    };
    if (!(await this.store.saveGuardrails(next))) return 'conflict';
    this.current = {
      ...this.current,
      agentGuardrails: text,
      agentPolicy: policy ?? null,
    };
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

  defaultSpriteFor(person: string): SpriteRecipe | undefined {
    const sprites = this.current.principalSprites;
    return Object.hasOwn(sprites, person) ? sprites[person] : undefined;
  }

  setDefaultSprite(person: string, sprite: SpriteRecipe | null): Promise<void> {
    const write = this.spriteWrites.then(async () => {
      const next = { ...this.current.principalSprites };
      if (sprite === null) delete next[person];
      else next[person] = sprite;
      await this.set('principalSprites', next);
    });
    this.spriteWrites = write.catch(() => {});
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
