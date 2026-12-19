import type { SQL } from 'bun';
import { z } from 'zod';
import type { Clock, Handle } from './clock.ts';
import {
  type EngineAccessPolicy,
  EngineAccessPolicySchema,
  type GithubPolicy,
  GithubPolicySchema,
  isGithubPolicyWithin,
  narrowGithubPolicy,
  type SiteAccessPolicy,
  SiteAccessPolicySchema,
} from './github-policy.ts';
import {
  automationEmail,
  automationSlug,
  DEFAULT_IDENTITY_DOMAIN,
} from './identity.ts';
import type { Log } from './log.ts';
import type { PersonEntry } from './people.ts';
import { mayRun } from './people.ts';
import { type Profile, profileIdentities } from './profiles.ts';
import { storedModel } from './stored-model.ts';
import type { Threads } from './threads.ts';
import { webRef } from './web.ts';
import { AdminError } from './web-admin.ts';

const TICK_MS = 60_000;
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function formatter(timeZone: string) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
}

const Timezone = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .refine((zone) => {
    if (!/^[A-Za-z]/.test(zone)) return false;
    try {
      formatter(zone);
      return true;
    } catch {
      return false;
    }
  }, 'Use an IANA time zone, such as America/Halifax or UTC.');

export const AutomationInput = z.strictObject({
  title: z.string().trim().min(1).max(60),
  slug: z
    .string()
    .trim()
    .regex(/^[a-z][a-z0-9-]{0,47}$/)
    .optional(),
  prompt: z.string().trim().min(1).max(32_000),
  profile: z.string().min(1).max(31),
  model: z.string().min(1).max(200).nullable().optional(),
  enabled: z.boolean(),
  schedule: z.strictObject({
    time: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
    timezone: Timezone,
    weekday: z.number().int().min(0).max(6).nullable(),
  }),
  githubPolicy: GithubPolicySchema.optional(),
  siteAccess: SiteAccessPolicySchema.optional(),
  enginePolicy: EngineAccessPolicySchema.optional(),
});

export type AutomationInput = z.infer<typeof AutomationInput>;
export type Automation = AutomationInput & {
  readonly id: string;
  readonly slug?: string;
  readonly identityEmail?: string;
  readonly owner: string;
  readonly updatedAt: number;
};

export function dueAutomationDay(
  automation: Automation,
  now: number,
): string | null {
  if (!automation.enabled || now <= automation.updatedAt) return null;
  const { time, timezone, weekday } = automation.schedule;
  const zone = formatter(timezone);
  const parts = (at: number) =>
    Object.fromEntries(
      zone.formatToParts(at).map(({ type, value }) => [type, value]),
    );
  const today = parts(now);
  if (weekday !== null && today.weekday !== DAYS[weekday]) return null;
  if (`${today.hour}:${today.minute}` < time) return null;
  const changed = parts(automation.updatedAt);
  const day = (at: Record<string, string>) =>
    `${at.year}-${at.month}-${at.day}`;
  if (
    day(changed) === day(today) &&
    `${changed.hour}:${changed.minute}` >= time
  )
    return null;
  return day(today);
}

interface Row {
  id: string;
  owner: string;
  definition: AutomationInput;
  slug?: string | null;
  github_policy?: GithubPolicy | null;
  site_access?: SiteAccessPolicy | null;
  engine_policy?: EngineAccessPolicy | null;
  updated_at: number | string;
}

function view(row: Row, identityDomain = DEFAULT_IDENTITY_DOMAIN): Automation {
  const slug = automationSlug({
    slug: row.slug ?? row.definition.slug,
    name: row.definition.title,
    id: row.id,
  });
  const githubPolicy = row.github_policy ?? row.definition.githubPolicy;
  const siteAccess = row.site_access ?? row.definition.siteAccess;
  const enginePolicy = row.engine_policy ?? row.definition.enginePolicy;
  return {
    ...row.definition,
    ...(githubPolicy ? { githubPolicy } : {}),
    ...(siteAccess ? { siteAccess } : {}),
    ...(enginePolicy ? { enginePolicy } : {}),
    id: row.id,
    slug,
    identityEmail: automationEmail(slug, identityDomain),
    owner: row.owner,
    updatedAt: Number(row.updated_at),
  };
}

export interface AutomationStore {
  list(owner?: string): Promise<Automation[]>;
  save(
    owner: string,
    input: AutomationInput,
    updatedAt: number,
    id?: string,
    expectedUpdate?: number,
  ): Promise<Automation | null>;
  claim(automation: Automation, day: string): Promise<string | null>;
  dispatched(id: string, day: string): Promise<void>;
}

export class PostgresAutomationStore implements AutomationStore {
  constructor(
    private readonly sql: SQL,
    private readonly identityDomain: string = DEFAULT_IDENTITY_DOMAIN,
  ) {}

  async list(owner?: string): Promise<Automation[]> {
    const rows: Row[] =
      owner === undefined
        ? await this
            .sql`SELECT * FROM mate_automations WHERE definition->>'enabled' = 'true' ORDER BY id`
        : await this
            .sql`SELECT * FROM mate_automations WHERE owner = ${owner} ORDER BY updated_at DESC, id`;
    return rows.map((row) => view(row, this.identityDomain));
  }

  async referencesAgent(agent: string): Promise<boolean> {
    const rows = await this
      .sql`SELECT 1 FROM mate_automations WHERE definition->>'profile' = ${agent} LIMIT 1`;
    return rows.length > 0;
  }

  async save(
    owner: string,
    input: AutomationInput,
    updatedAt: number,
    id?: string,
    expectedUpdate?: number,
  ): Promise<Automation | null> {
    const rowId = id ?? crypto.randomUUID();
    const resolvedSlug = automationSlug({
      slug: input.slug,
      name: input.title,
      id: rowId,
    });
    const definition = JSON.stringify({ ...input, slug: resolvedSlug });
    const githubJson = input.githubPolicy
      ? JSON.stringify(input.githubPolicy)
      : null;
    const siteJson = input.siteAccess ? JSON.stringify(input.siteAccess) : null;
    const engineJson = input.enginePolicy
      ? JSON.stringify(input.enginePolicy)
      : null;
    const [row]: Row[] =
      id === undefined
        ? await this
            .sql`INSERT INTO mate_automations (id, owner, definition, slug, github_policy, site_access, engine_policy, updated_at)
        VALUES (${rowId}, ${owner}, ${definition}::text::jsonb, ${resolvedSlug}, ${githubJson}::text::jsonb, ${siteJson}::text::jsonb, ${engineJson}::text::jsonb, ${updatedAt}) RETURNING *`
        : await this.sql`UPDATE mate_automations
        SET definition = ${definition}::text::jsonb,
            slug = ${resolvedSlug},
            github_policy = ${githubJson}::text::jsonb,
            site_access = ${siteJson}::text::jsonb,
            engine_policy = ${engineJson}::text::jsonb,
            updated_at = GREATEST(${updatedAt}::bigint, updated_at + 1)
        WHERE id = ${id} AND owner = ${owner} AND (${expectedUpdate ?? null}::bigint IS NULL OR updated_at = ${expectedUpdate ?? null}) RETURNING *`;
    return row ? view(row, this.identityDomain) : null;
  }

  async claim(automation: Automation, day: string): Promise<string | null> {
    const [row]: { thread_id: string }[] = await this.sql`
      INSERT INTO mate_automation_slots AS slot (automation, day, thread_id)
      SELECT id, ${day}, ${crypto.randomUUID()} FROM mate_automations
      WHERE id = ${automation.id} AND updated_at = ${automation.updatedAt}
        AND definition->>'enabled' = 'true'
      ON CONFLICT (automation, day) DO UPDATE SET thread_id = slot.thread_id
      WHERE NOT slot.dispatched RETURNING thread_id`;
    return row?.thread_id ?? null;
  }

  async dispatched(id: string, day: string): Promise<void> {
    await this
      .sql`UPDATE mate_automation_slots SET dispatched = TRUE WHERE automation = ${id} AND day = ${day}`;
  }
}

export interface AutomationDeps {
  readonly opencodeRetired?: boolean;
  readonly store: AutomationStore;
  readonly profiles?: ReadonlyMap<string, Profile>;
  readonly models?: readonly string[];
  readonly identityDomain?: string;
  readonly threads: Pick<Threads, 'start'>;
  readonly isScopedAgent?: (id: string) => boolean;
  readonly admin: (id: string) => PersonEntry | undefined;
  readonly clock: Clock;
  readonly log: Log;
}

export class Automations {
  private timer: Handle | null = null;
  private stopped = false;

  constructor(private readonly deps: AutomationDeps) {}

  profiles(person: PersonEntry, legacyId?: string): string[] {
    const profiles = this.deps.profiles ?? new Map<string, Profile>();
    const ceiling = profiles.get(person.profile);
    return person.agentAccess || ceiling?.mode === 'interactive'
      ? [...profiles.values()]
          .filter(
            (profile) =>
              (!profile.personalChat || profile.id === legacyId) &&
              mayRun(person, profile, ceiling, true),
          )
          .map((profile) => profile.id)
      : [];
  }

  async list(person: PersonEntry) {
    const automations = await this.deps.store.list(person.id);
    const profiles = this.profiles(person);
    return {
      automations: automations.map((job) =>
        job.model && !storedModel(job.model, this.deps.opencodeRetired)
          ? { ...job, model: null }
          : job,
      ),
      profiles,
      ...profileIdentities(profiles, this.deps.profiles),
      models: this.deps.models ?? [],
    };
  }

  async save(
    person: PersonEntry,
    input: AutomationInput,
    id?: string,
    expectedUpdate?: number,
  ): Promise<Automation> {
    const old = id
      ? (await this.deps.store.list(person.id)).find((item) => item.id === id)
      : undefined;
    if (!this.profiles(person, old?.profile).includes(input.profile)) {
      throw new AdminError(403, 'You do not have access to this agent.');
    }
    if (input.model && !this.deps.models?.includes(input.model)) {
      throw new AdminError(400, 'This model is not available.');
    }
    const profiles = this.deps.profiles ?? new Map<string, Profile>();
    const selectedProfile = profiles.get(input.profile);
    if (
      input.githubPolicy &&
      selectedProfile?.githubPolicy &&
      !isGithubPolicyWithin(input.githubPolicy, selectedProfile.githubPolicy)
    ) {
      throw new AdminError(
        400,
        'Automation GitHub permissions cannot exceed the selected agent.',
      );
    }
    const saved = await this.deps.store.save(
      person.id,
      input,
      this.deps.clock.now(),
      id,
      expectedUpdate,
    );
    if (!saved) throw new AdminError(404, 'No such automation.');
    return saved;
  }

  async run(person: PersonEntry, id: string) {
    const automation = (await this.deps.store.list(person.id)).find(
      (item) => item.id === id,
    );
    if (!automation) throw new AdminError(404, 'No such automation.');
    if (
      !this.profiles(person, automation.profile).includes(automation.profile)
    ) {
      throw new AdminError(403, 'You do not have access to this agent.');
    }
    return this.dispatch(automation, crypto.randomUUID());
  }

  start(): void {
    void this.tick();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) this.deps.clock.cancel(this.timer);
    this.timer = null;
  }

  async runDue(): Promise<void> {
    const { clock, store } = this.deps;
    const now = clock.now();
    for (const automation of await store.list()) {
      if (this.stopped) return;
      const owner = this.deps.admin(automation.owner);
      if (
        !owner ||
        !this.profiles(owner, automation.profile).includes(automation.profile)
      )
        continue;
      const day = dueAutomationDay(automation, now);
      if (!day) continue;
      try {
        const threadId = await store.claim(automation, day);
        if (!threadId || this.stopped) continue;
        await this.dispatch(automation, threadId);
        await store.dispatched(automation.id, day);
      } catch {
        this.deps.log.warn('an automation did not dispatch; retrying', {
          automation: automation.id,
        });
      }
    }
  }

  private async tick(): Promise<void> {
    if (this.stopped) return;
    try {
      await this.runDue();
    } catch {
      this.deps.log.warn('scheduled automations could not be read; retrying');
    } finally {
      if (!this.stopped)
        this.timer = this.deps.clock.after(TICK_MS, () => void this.tick());
    }
  }

  private async dispatch(automation: Automation, threadId: string) {
    const requested = storedModel(
      automation.model ?? null,
      this.deps.opencodeRetired,
    );
    if (
      automation.slug?.match(/^scoped-[a-f0-9]{32}$/) &&
      (!this.deps.isScopedAgent?.(automation.profile) ||
        automation.githubPolicy ||
        automation.siteAccess ||
        automation.enginePolicy ||
        (requested && !this.deps.models?.includes(requested)))
    )
      throw new AdminError(403, 'Restricted automation is no longer eligible.');
    const model = this.deps.models?.find((model) => model === requested);
    if (automation.model && !model) {
      this.deps.log.warn(
        'automation model unavailable; using profile default',
        {
          automation: automation.id,
          model: automation.model,
        },
      );
    }
    const profiles = this.deps.profiles ?? new Map<string, Profile>();
    const baseProfile = profiles.get(automation.profile);
    const githubPolicy = baseProfile?.githubPolicy
      ? narrowGithubPolicy(baseProfile.githubPolicy, automation.githubPolicy)
      : automation.githubPolicy;
    const started = await this.deps.threads.start({
      ref: webRef(threadId),
      automation: {
        id: automation.id,
        slug: automation.slug,
        title: automation.title,
        ...(model ? { model } : {}),
        ...(githubPolicy ? { githubPolicy } : {}),
        ...(automation.siteAccess ? { siteAccess: automation.siteAccess } : {}),
        ...(automation.enginePolicy
          ? { enginePolicy: automation.enginePolicy }
          : {}),
      },
      profile: automation.profile,
      asker: automation.owner,
      text: automation.prompt,
    });
    return { started, threadId };
  }
}
