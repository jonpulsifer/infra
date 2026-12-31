import { readFileSync } from 'node:fs';
import { z } from 'zod';
import type { AccessTier, ChannelName, Person } from './channel.ts';
import { ConfigError } from './config.ts';
import {
  CHAT_ONLY,
  composePersonalChat,
  MEMBER_PROFILE,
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
  slackId: z
    .string()
    .regex(/^U[A-Z0-9]+$/)
    .optional(),
  discordId: z
    .string()
    .regex(/^\d{15,22}$/)
    .optional(),
  admin: z.boolean().optional(),
  superAdmin: z.boolean().optional(),
  dailyTurns: z.number().int().min(0).optional(),
});

const RegistrySchema = z.strictObject({
  people: z.array(PersonSchema),
});

export interface PersonEntry extends Person {
  readonly ownerLogin?: string;
  readonly logins: readonly string[];
  readonly voiceId: string | null;
  readonly discordId?: string;
  readonly superAdmin?: boolean;
}

export const DEFAULT_MEMBER_DOMAINS: readonly string[] = ['pulsifer.ca'];

export class People {
  private byId: ReadonlyMap<string, PersonEntry> = new Map();
  private byLogin: ReadonlyMap<string, PersonEntry> = new Map();
  private readonly dynamicMembers = new Map<string, PersonEntry>();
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

  constructor(
    private readonly base: readonly PersonEntry[],
    private readonly memberDomains: readonly string[] = DEFAULT_MEMBER_DOMAINS,
    private readonly defaultMemberProfile = 'member',
  ) {
    this.rebuild();
  }

  private tierOf(person: PersonEntry): AccessTier {
    if (person.ownerLogin || person.admin || person.superAdmin) return 'owner';
    if (person.tier) return person.tier;
    const isMemberDomain = person.logins.some((login) => {
      const domain = login.split('@')[1]?.toLowerCase();
      return Boolean(domain && this.memberDomains.includes(domain));
    });
    return isMemberDomain ? 'member' : 'guest';
  }

  private rebuild(): void {
    const entries = [...this.base, ...this.dynamicMembers.values()].map(
      (person) => {
        const profile = Object.hasOwn(this.overrides, person.id)
          ? this.overrides[person.id]
          : undefined;
        const prior = this.byId.get(person.id);
        const agentAccess = this.access.get(person.id);
        const tier = this.tierOf(person);
        const nextProfile = profile ?? person.profile;
        if (
          prior &&
          prior.profile === nextProfile &&
          prior.tier === tier &&
          JSON.stringify(prior.agentAccess) === JSON.stringify(agentAccess)
        )
          return prior;
        return {
          ...person,
          tier,
          profile: nextProfile,
          ...(agentAccess ? { agentAccess } : {}),
        };
      },
    );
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
    }
    return undefined;
  }

  signedIn(login: string): PersonEntry | undefined {
    const normalized = login.trim().toLowerCase();
    const known = this.byLogin.get(normalized);
    if (known) return known;
    const at = normalized.indexOf('@');
    if (at <= 0) return undefined;
    const local = normalized.slice(0, at);
    const domain = normalized.slice(at + 1);
    if (!this.memberDomains.includes(domain)) return undefined;
    const slug = local
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 30);
    if (!slug || slug === WEB_ME || !ID.test(slug)) return undefined;
    const id = this.byId.has(slug) ? `${slug.slice(0, 24)}-member` : slug;
    const name = local
      .split(/[._-]+/)
      .filter(Boolean)
      .map((part) => `${part[0]?.toUpperCase() ?? ''}${part.slice(1)}`)
      .join(' ');
    const member: PersonEntry = {
      id,
      name: name || slug,
      logins: [normalized],
      profile: this.defaultMemberProfile,
      voiceId: null,
      tier: 'member',
    };
    this.dynamicMembers.set(id, member);
    this.rebuild();
    return this.byId.get(id);
  }
}

export function parsePeople(
  raw: unknown,
  profiles?: ReadonlyMap<string, Profile>,
  ownerLogin?: string,
  memberDomains: readonly string[] = DEFAULT_MEMBER_DOMAINS,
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
  for (const person of parsed.data.people) {
    delete person.slackId;
    delete person.dailyTurns;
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
        ? { ...person, ownerLogin, tier: 'owner' as const }
        : person,
    ),
    memberDomains,
  );
}

export function readPeople(
  path: string,
  profiles?: ReadonlyMap<string, Profile>,
  ownerLogin?: string,
  memberDomains: readonly string[] = DEFAULT_MEMBER_DOMAINS,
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
  return parsePeople(raw, profiles, ownerLogin, memberDomains);
}

export function grantKey(profile: Profile): string {
  return profile.mode === 'interactive' && !profile.personalChat
    ? profile.id
    : `automation:${profile.id}`;
}

export function mayRun(
  person: Person,
  profile: Profile,
  legacy: Profile | undefined,
  automation = false,
): boolean {
  if (person.tier === 'owner' || person.admin) return true;
  if (profile.personalChat && !automation)
    return !!person.agentAccess || legacy?.mode === 'interactive';
  if (person.tier === 'member') {
    if (automation) {
      return (
        !profile.grants.kube &&
        !profile.grants.ssh &&
        !profile.grants.talos &&
        !profile.grants.github
      );
    }
    return legacy?.mode === 'interactive' && profileWithin(profile, legacy);
  }
  if (person.agentAccess) {
    if (automation && !person.agentAccess.all && !person.admin) return false;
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
function ceilingFor(
  person: Person | undefined,
  profiles: ReadonlyMap<string, Profile>,
): Profile | undefined {
  if (!person) return undefined;
  return (
    profiles.get(person.profile) ??
    (person.tier === 'member' ? MEMBER_PROFILE : undefined)
  );
}

export function profilesFor(
  person: Person,
  profiles: ReadonlyMap<string, Profile>,
): string[] {
  const ceiling = ceilingFor(person, profiles);
  if (
    person.tier !== 'owner' &&
    !person.agentAccess &&
    ceiling?.mode !== 'interactive'
  )
    return [];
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
    ceilingFor(person, profiles),
  );
}

export function personalChatForSlot(
  person: Person | undefined,
  slot: Profile | undefined,
  ceiling: Profile | undefined,
): Profile | undefined {
  if (!slot) return;
  if (person?.tier === 'owner') {
    return composePersonalChat(slot, ceiling ?? slot);
  }
  if (
    person?.agentAccess &&
    (ceiling?.mode !== 'interactive' || !person.agentAccess.all) &&
    person.tier !== 'member'
  )
    return composePersonalChat(slot, CHAT_ONLY);
  if (ceiling?.mode !== 'interactive') return;
  return composePersonalChat(slot, ceiling);
}

export function isAdmin(person: PersonEntry): boolean {
  return (
    !!person.ownerLogin ||
    person.tier === 'owner' ||
    person.admin === true ||
    (person.agentAccess?.all ?? person.superAdmin === true)
  );
}
