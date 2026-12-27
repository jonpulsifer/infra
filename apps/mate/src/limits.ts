import type { PersonEntry } from './people.ts';

export interface PrincipalLimitOverride {
  readonly superAdmin?: boolean;
  readonly unlimited?: boolean;
  readonly dailyTurns?: number | null;
  readonly turnsPerThread?: number | null;
}

export interface SessionLimitsSettings {
  readonly principalLimits: Readonly<Record<string, PrincipalLimitOverride>>;
}

export function isDefaultSuperAdmin(person: PersonEntry): boolean {
  return !!person.ownerLogin || person.superAdmin === true;
}

export function resolvePrincipalLimits(
  person: PersonEntry,
  settings?: SessionLimitsSettings,
) {
  const override = settings?.principalLimits[person.id];
  return {
    superAdmin:
      !!person.ownerLogin ||
      (override?.superAdmin ?? isDefaultSuperAdmin(person)),
  };
}
