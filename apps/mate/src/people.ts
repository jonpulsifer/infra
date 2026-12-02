/**
 * The people registry: who may use the web surface, the tailnet logins they
 * sign in with, and the profile that bounds their threads. Read once at boot
 * from MATE_PEOPLE_FILE; a change takes a restart. A login is matched here
 * and never leaves this module: logs, metrics and rows carry the id.
 */
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { ConfigError } from './config.ts';
import { PROFILES, type Profile, withinCeiling } from './profiles.ts';
import type { Person, SurfaceName } from './surface.ts';

/** mate's own author id on the web, so no person may take it. */
export const WEB_ME = 'mate';

// A label value, as a profile id is: it goes into metrics and rows.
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
  dailyTurns: z.number().int().min(0),
});

const RegistrySchema = z.strictObject({
  people: z.array(PersonSchema),
});

export interface PersonEntry extends Person {
  readonly logins: readonly string[];
  /** The ElevenLabs voice their calls speak in; null takes the default. */
  readonly voiceId: string | null;
  readonly discordId?: string;
  readonly slackId?: string;
}

export class People {
  private readonly byId: ReadonlyMap<string, PersonEntry>;
  private readonly byLogin: ReadonlyMap<string, PersonEntry>;

  constructor(entries: readonly PersonEntry[]) {
    this.byId = new Map(entries.map((person) => [person.id, person]));
    this.byLogin = new Map(
      entries.flatMap((person) =>
        person.logins.map((login) => [login, person] as const),
      ),
    );
  }

  get ids(): ReadonlySet<string> {
    return new Set(this.byId.keys());
  }

  get(id: string): PersonEntry | undefined {
    return this.byId.get(id);
  }

  onSurface(surface: SurfaceName, author: string): PersonEntry | undefined {
    if (surface === 'web') return this.get(author);
    for (const person of this.byId.values()) {
      if (surface === 'discord' && person.discordId === author) return person;
      if (surface === 'slack' && person.slackId === author) return person;
    }
    return undefined;
  }

  /** The person a login header names; trimmed and lowercased first. */
  signedIn(login: string): PersonEntry | undefined {
    return this.byLogin.get(login.trim().toLowerCase());
  }
}

/** Throws ConfigError naming what is wrong, never a login. */
export function parsePeople(
  raw: unknown,
  profiles: ReadonlyMap<string, Profile> = PROFILES,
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
    if (person.id === WEB_ME) fail(`may not take mate's own id, ${WEB_ME}`);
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
    const profile = profiles.get(person.profile);
    if (profile?.mode !== 'interactive') {
      const chat = [...profiles.values()]
        .filter((one) => one.mode === 'interactive')
        .map((one) => one.id)
        .join(', ');
      fail(`names profile ${person.profile}, which must be one of ${chat}`);
    }
  }
  return new People(parsed.data.people);
}

/** Reads and checks the registry at boot; ConfigError when it cannot be used. */
export function readPeople(
  path: string,
  profiles: ReadonlyMap<string, Profile> = PROFILES,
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
  return parsePeople(raw, profiles);
}

/** The interactive profile ids a person may open a thread as, theirs first. */
export function profilesFor(
  person: Person,
  profiles: ReadonlyMap<string, Profile> = PROFILES,
): string[] {
  const ceiling = profiles.get(person.profile);
  if (!ceiling) return [];
  const ids = withinCeiling(ceiling, profiles).map((profile) => profile.id);
  return [person.profile, ...ids.filter((id) => id !== person.profile)];
}
