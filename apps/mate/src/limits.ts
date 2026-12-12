import type { PersonEntry } from './people.ts';
import type { Profile } from './profiles.ts';

export const DEFAULT_SUPER_ADMIN_LOGINS = ['jonathan@pulsifer.ca'] as const;

export interface PrincipalLimitOverride {
  readonly superAdmin?: boolean;
  readonly unlimited?: boolean;
  readonly dailyTurns?: number | null;
  readonly turnsPerThread?: number | null;
}

export interface ProfileLimitOverride {
  readonly turnsPerThread?: number | null;
  readonly turnsPerDay?: number | null;
}

export interface SessionLimitsSettings {
  readonly maxTurnsPerThread: number | null;
  readonly maxTurnsPerDay: number | null;
  readonly principalLimits: Readonly<Record<string, PrincipalLimitOverride>>;
  readonly profileLimits: Readonly<Record<string, ProfileLimitOverride>>;
}

export interface EffectivePrincipalLimits {
  readonly superAdmin: boolean;
  readonly defaultSuperAdmin: boolean;
  readonly unlimited: boolean;
  readonly dailyTurns: number | null;
  readonly turnsPerThread: number | null;
  readonly override: PrincipalLimitOverride | null;
}

function cleanEntry<T extends object>(entry: T | undefined): T | null {
  if (!entry) return null;
  const cleaned: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(entry)) {
    if (value !== undefined) cleaned[key] = value;
  }
  return Object.keys(cleaned).length > 0 ? (cleaned as T) : null;
}

export function cleanPrincipalOverrides(
  raw: Readonly<Record<string, PrincipalLimitOverride>>,
): Record<string, PrincipalLimitOverride> {
  const result: Record<string, PrincipalLimitOverride> = {};
  for (const [id, entry] of Object.entries(raw)) {
    const cleaned = cleanEntry(entry);
    if (cleaned) result[id] = cleaned;
  }
  return result;
}

export function cleanProfileOverrides(
  raw: Readonly<Record<string, ProfileLimitOverride>>,
): Record<string, ProfileLimitOverride> {
  const result: Record<string, ProfileLimitOverride> = {};
  for (const [id, entry] of Object.entries(raw)) {
    const cleaned = cleanEntry(entry);
    if (cleaned) result[id] = cleaned;
  }
  return result;
}

export function isDefaultSuperAdmin(person: PersonEntry): boolean {
  if (person.superAdmin === true) return true;
  return person.logins.some((login) =>
    (DEFAULT_SUPER_ADMIN_LOGINS as readonly string[]).includes(
      login.trim().toLowerCase(),
    ),
  );
}

export function resolvePrincipalLimits(
  person: PersonEntry,
  settings?: SessionLimitsSettings,
): EffectivePrincipalLimits {
  const rawOverride = settings?.principalLimits[person.id];
  const override = cleanEntry(rawOverride);
  const defaultSuperAdmin = isDefaultSuperAdmin(person);
  const superAdmin = override?.superAdmin ?? defaultSuperAdmin;
  const unlimited = superAdmin || override?.unlimited === true;
  const dailyTurns = unlimited
    ? null
    : override && override.dailyTurns !== undefined
      ? override.dailyTurns
      : person.dailyTurns;
  const turnsPerThread = unlimited
    ? null
    : override && override.turnsPerThread !== undefined
      ? override.turnsPerThread
      : (settings?.maxTurnsPerThread ?? null);
  return {
    superAdmin,
    defaultSuperAdmin,
    unlimited,
    dailyTurns,
    turnsPerThread,
    override,
  };
}

export function effectiveTurnsPerThread(
  profile: Profile,
  person: PersonEntry | undefined,
  settings: SessionLimitsSettings,
): number | null {
  if (person) {
    const effective = resolvePrincipalLimits(person, settings);
    if (effective.unlimited) return null;
    if (effective.override && effective.override.turnsPerThread !== undefined) {
      return effective.override.turnsPerThread;
    }
  }
  const profileOverride = settings.profileLimits[profile.id];
  if (profileOverride && profileOverride.turnsPerThread !== undefined) {
    return profileOverride.turnsPerThread;
  }
  return profile.budget.turnsPerThread ?? settings.maxTurnsPerThread;
}

export function effectiveProfileTurnsPerDay(
  profile: Profile,
  person: PersonEntry | undefined,
  settings: SessionLimitsSettings,
): number | null {
  if (person && resolvePrincipalLimits(person, settings).unlimited) {
    return null;
  }
  const profileOverride = settings.profileLimits[profile.id];
  if (profileOverride && profileOverride.turnsPerDay !== undefined) {
    return profileOverride.turnsPerDay;
  }
  return profile.budget.turnsPerDay;
}
