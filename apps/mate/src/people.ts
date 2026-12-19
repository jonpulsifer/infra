import { readFileSync } from 'node:fs';
import { z } from 'zod';
import type { ChannelName, Person } from './channel.ts';
import { ConfigError } from './config.ts';
import {
  CHAT_ONLY,
  composePersonalChat,
  LEGACY_PRIVILEGED_AGENT_ID,
  type Profile,
  personalChatSlot,
  profileWithin,
} from './profiles.ts';

export const WEB_ME = 'mate';

const ID = /^[a-z][a-z0-9-]{0,30}$/;

const PersonSchema = z.strictObject({
  id: z.string().regex(ID, 'must be a lowercase label value'),
  name: z.string().trim().min(1).max(60),
  logins: z
    .array(
      z
        .string()
        .trim()
        .toLowerCase()
        .min(3)
        .max(320)
        .regex(/^[^\s@]+@[^\s@]+$/, 'must be a tailnet login'),
    )
    .min(1),
  profile: z.string(),
  voiceId: z.string().trim().min(1).nullable(),
  discordId: z
    .string()
    .regex(/^\d{15,22}$/)
    .optional(),
  slackId: z
    .string()
    .regex(/^U[A-Z0-9]+$/)
    .optional(),
  admin: z.boolean().optional(),
  superAdmin: z.boolean().optional(),
  dailyTurns: z.number().int().min(0),
});

const RegistrySchema = z.strictObject({
  people: z.array(PersonSchema),
});

export interface PersonEntry extends Person {
  readonly ownerLogin?: string;
  readonly logins: readonly string[];
  readonly voiceId: string | null;
  readonly discordId?: string;
  readonly slackId?: string;
  readonly superAdmin?: boolean;
}

export class People {
  private byId: ReadonlyMap<string, PersonEntry> = new Map();
  private byLogin: ReadonlyMap<string, PersonEntry> = new Map();
  private readonly signals = new Map<string, AbortController>();
  accessSignal(id: string): AbortSignal {
    let controller = this.signals.get(id);
    if (!controller) {
      controller = new AbortController();
      this.signals.set(id, controller);
    }
    return controller.signal;
  }
  private access = new Map<string, Person['agentAccess']>();
  applyAccess(access: Map<string, Person['agentAccess']>): void {
    this.access = access;
    this.rebuild();
  }
  private overrides: Readonly<Record<string, string>> = {};

  constructor(private readonly base: readonly PersonEntry[]) {
    this.rebuild();
  }

  private rebuild(): void {
    const entries = this.base.map((person) => {
      const profile = Object.hasOwn(this.overrides, person.id)
        ? this.overrides[person.id]
        : undefined;
      const prior = this.byId.get(person.id);
      const agentAccess = this.access.get(person.id);
      if (
        prior &&
        prior.profile === (profile ?? person.profile) &&
        JSON.stringify(prior.agentAccess) === JSON.stringify(agentAccess)
      )
        return prior;
      if (agentAccess)
        return { ...person, profile: profile ?? person.profile, agentAccess };

      return profile && profile !== person.profile
        ? { ...person, profile }
        : person;
    });
    const previous = this.byId;
    this.byId = new Map(entries.map((person) => [person.id, person]));
    this.byLogin = new Map(
      entries.flatMap((person) =>
        person.logins.map((login) => [login, person] as const),
      ),
    );
    for (const person of entries) {
      if (previous.get(person.id) === person) continue;
      const signal = this.signals.get(person.id);
      this.signals.delete(person.id);
      signal?.abort();
    }
  }

  applyProfileOverrides(overrides: Readonly<Record<string, string>>): void {
    this.overrides = { ...overrides };
    this.rebuild();
  }

  registryProfileOf(id: string): string | undefined {
    return this.base.find((person) => person.id === id)?.profile;
  }

  get ids(): ReadonlySet<string> {
    return new Set(this.byId.keys());
  }

  list(): readonly PersonEntry[] {
    return [...this.byId.values()];
  }

  get(id: string): PersonEntry | undefined {
    return this.byId.get(id);
  }

  onChannel(channel: ChannelName, author: string): PersonEntry | undefined {
    if (channel === 'web') return this.get(author);
    for (const person of this.byId.values()) {
      if (channel === 'discord' && person.discordId === author) return person;
      if (channel === 'slack' && person.slackId === author) return person;
    }
    return undefined;
  }

  signedIn(login: string): PersonEntry | undefined {
    return this.byLogin.get(login.trim().toLowerCase());
  }
}

export function parsePeople(
  raw: unknown,
  profiles?: ReadonlyMap<string, Profile>,
  ownerLogin?: string,
): People {
  const parsed = RegistrySchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue?.path.join('.') || 'the file';
    throw new ConfigError(
      `MATE_PEOPLE_FILE: ${where} ${issue?.message ?? 'is invalid'}`,
    );
  }
  const ids = new Set<string>();
  const logins = new Set<string>();
  const discordIds = new Set<string>();
  const slackIds = new Set<string>();
  for (const person of parsed.data.people) {
    const fail = (why: string): never => {
      throw new ConfigError(`MATE_PEOPLE_FILE: person ${person.id} ${why}`);
    };
    if (person.id === WEB_ME) fail(`may not take Crew's own id, ${WEB_ME}`);
    if (ids.has(person.id)) fail('appears twice');
    ids.add(person.id);
    if (person.discordId) {
      if (discordIds.has(person.discordId)) fail('shares a Discord id');
      discordIds.add(person.discordId);
    }
    if (person.slackId) {
      if (slackIds.has(person.slackId)) fail('shares a Slack id');
      slackIds.add(person.slackId);
    }
    for (const login of person.logins) {
      if (logins.has(login)) fail('shares a login with another person');
      logins.add(login);
    }
    if (!profiles) continue;
    const profile = profiles.get(person.profile);
    if (profile?.mode !== 'interactive') {
      const chat = [...profiles.values()]
        .filter((one) => one.mode === 'interactive')
        .map((one) => one.id)
        .join(', ');
      fail(`names profile ${person.profile}, which must be one of ${chat}`);
    }
  }
  if (ownerLogin && !logins.has(ownerLogin)) {
    throw new ConfigError('MATE_OWNER_LOGIN must identify a registered person');
  }
  return new People(
    parsed.data.people.map((person) =>
      ownerLogin && person.logins.includes(ownerLogin)
        ? { ...person, ownerLogin }
        : person,
    ),
  );
}

export function readPeople(
  path: string,
  profiles?: ReadonlyMap<string, Profile>,
  ownerLogin?: string,
): People {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    throw new ConfigError(
      `MATE_PEOPLE_FILE ${path} could not be read: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ConfigError(`MATE_PEOPLE_FILE ${path} is not JSON`);
  }
  return parsePeople(raw, profiles, ownerLogin);
}

export function grantKey(profile: Profile): string {
  if (profile.team) return `${profile.id}@${profile.team.coordinator}`;
  return profile.mode === 'interactive' && !profile.personalChat
    ? profile.id
    : `automation:${profile.id}`;
}

export function legacyGrants(
  people: People,
  profiles: ReadonlyMap<string, Profile>,
): Record<string, string[]> {
  return Object.fromEntries(
    people.list().map((person) => {
      const legacy = profiles.get(person.profile);
      const allowed =
        legacy?.mode === 'interactive'
          ? [...profiles.values()]
              .filter((p) => profileWithin(p, legacy))
              .map(grantKey)
          : [];
      return [person.id, allowed];
    }),
  );
}

export function mayRun(
  person: Person,
  profile: Profile,
  legacy: Profile | undefined,
  automation = false,
): boolean {
  if (profile.personalChat && !automation)
    return !!person.agentAccess || legacy?.mode === 'interactive';
  if (person.agentAccess) {
    if (
      automation &&
      ((!person.agentAccess.all && !person.admin) || profile.team)
    )
      return false;
    if (profile.mode !== 'interactive' || profile.personalChat)
      return (
        automation &&
        person.agentAccess.ids.includes(grantKey(profile)) &&
        legacy?.mode === 'interactive' &&
        profileWithin(profile, legacy)
      );
    return (
      person.agentAccess.all ||
      person.agentAccess.ids.includes(grantKey(profile))
    );
  }
  return legacy?.mode === 'interactive' && profileWithin(profile, legacy);
}
export function profilesFor(
  person: Person,
  profiles: ReadonlyMap<string, Profile>,
): string[] {
  const ceiling = profiles.get(person.profile);
  if (!person.agentAccess && ceiling?.mode !== 'interactive') return [];
  const personal = personalChatSlot(profiles);
  const ids = [...profiles.values()]
    .filter(
      (p) =>
        p.mode === 'interactive' &&
        !p.personalChat &&
        mayRun(person, p, ceiling),
    )
    .map((p) => p.id);
  if (personal) return [personal.id, ...ids];
  if (person.agentAccess) return ids;
  return [person.profile, ...ids.filter((id) => id !== person.profile)];
}

export function personalChatFor(
  person: Person | undefined,
  profiles: ReadonlyMap<string, Profile>,
): Profile | undefined {
  return personalChatForSlot(
    person,
    personalChatSlot(profiles),
    person && profiles.get(person.profile),
  );
}

export function personalChatForSlot(
  person: Person | undefined,
  slot: Profile | undefined,
  ceiling: Profile | undefined,
): Profile | undefined {
  if (
    slot &&
    person?.agentAccess &&
    (ceiling?.mode !== 'interactive' || !person.agentAccess.all)
  )
    return composePersonalChat(slot, CHAT_ONLY);
  return slot && ceiling?.mode === 'interactive'
    ? composePersonalChat(slot, ceiling)
    : undefined;
}

export interface AdminOwners {
  readonly discord?: ReadonlySet<string>;
  readonly slack?: ReadonlySet<string>;
}

function matchesOwner(person: PersonEntry, owners?: AdminOwners): boolean {
  if (!owners) return false;
  return Boolean(
    (person.discordId && owners.discord?.has(person.discordId)) ||
      (person.slackId && owners.slack?.has(person.slackId)),
  );
}

export function isAdmin(
  person: PersonEntry,
  people: People,
  owners?: AdminOwners,
): boolean {
  if (
    person.ownerLogin ||
    (person.agentAccess?.all ?? person.superAdmin === true)
  )
    return true;
  if (person.admin !== undefined) return person.admin;
  if (person.agentAccess) return false;
  const all = people.list();
  if (all.some((entry) => entry.ownerLogin || entry.admin === true))
    return false;
  if (person.profile !== LEGACY_PRIVILEGED_AGENT_ID) return false;
  if (all.some((entry) => matchesOwner(entry, owners))) {
    return matchesOwner(person, owners);
  }
  return true;
}
