import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { CrewSettings } from './settings.ts';

const id = z.string().regex(/^[a-z][a-z0-9-]{0,30}$/);
const target = z
  .string()
  .regex(/^(?:team_[a-z][a-z0-9-]{0,30}@)?[a-z][a-z0-9-]{0,30}$/);
const revision = z.number().int().nonnegative();
const Snapshot = z.strictObject({
  superAdmin: z.boolean(),
  agentGrants: z
    .array(target)
    .refine(
      (keys) => new Set(keys).size === keys.length,
      'Choose each target only once.',
    ),
});
export const AccessChangeSchema = Snapshot.extend({
  expectedRevision: revision,
});
export type AccessChange = z.infer<typeof AccessChangeSchema>;
const HISTORY_SIZE = 20;
export const AccessHistorySchema = z.record(
  id,
  z
    .array(
      z.strictObject({
        revision: revision.positive(),
        at: z.number().int().nonnegative(),
        actor: id,
        before: Snapshot,
        after: Snapshot,
      }),
    )
    .max(HISTORY_SIZE),
);
export type AccessHistory = z.infer<typeof AccessHistorySchema>;
export type AccessState = Pick<
  CrewSettings,
  'principalLimits' | 'agentGrants' | 'accessHistory'
>;
export type AccessCommit = {
  actor: string;
  person: string;
  defaultSuperAdmin: boolean;
  targets: ReadonlySet<string>;
  change: AccessChange;
  previous: AccessState;
};

export function accessHistory(state: AccessState, person: string) {
  return Object.hasOwn(state.accessHistory, person)
    ? state.accessHistory[person]!
    : [];
}

export function chatGrants(
  state: AccessState,
  person: string,
  targets: ReadonlySet<string>,
) {
  const saved = state.agentGrants;
  const keys = saved && Object.hasOwn(saved, person) ? saved[person] : [];
  return [...targets].filter((key) => keys?.includes(key)).sort();
}

export function editAccess(
  state: AccessState,
  input: AccessCommit,
  at: number,
): AccessState | null {
  const { person, actor, defaultSuperAdmin, previous, targets, change } = input;
  const history = accessHistory(state, person);
  const override = state.principalLimits[person]?.superAdmin;
  if (
    (history[0]?.revision ?? 0) !== change.expectedRevision ||
    previous.principalLimits[person]?.superAdmin !== override ||
    !isDeepStrictEqual(
      previous.agentGrants?.[person],
      state.agentGrants?.[person],
    )
  )
    return null;
  const before = {
    superAdmin: override ?? defaultSuperAdmin,
    agentGrants: chatGrants(state, person, targets),
  };
  const after = {
    superAdmin: change.superAdmin,
    agentGrants: [...change.agentGrants].sort(),
  };
  if (isDeepStrictEqual(before, after)) return state;

  const principalLimits = { ...state.principalLimits };
  if (after.superAdmin !== before.superAdmin) {
    const { superAdmin: _, ...other } = principalLimits[person] ?? {};
    if (after.superAdmin !== defaultSuperAdmin)
      principalLimits[person] = { ...other, superAdmin: after.superAdmin };
    else if (Object.keys(other).length) principalLimits[person] = other;
    else delete principalLimits[person];
  }
  const agentGrants = { ...state.agentGrants };
  if (!isDeepStrictEqual(before.agentGrants, after.agentGrants)) {
    const jobs = Object.hasOwn(agentGrants, person)
      ? agentGrants[person]!.filter((key) => key.startsWith('automation:'))
      : [];
    agentGrants[person] = [...after.agentGrants, ...jobs];
  }
  const entry = {
    revision: change.expectedRevision + 1,
    actor,
    at,
    before,
    after,
  };
  const updated = AccessHistorySchema.parse({
    ...state.accessHistory,
    [person]: [entry, ...history.slice(0, HISTORY_SIZE - 1)],
  });
  return { principalLimits, agentGrants, accessHistory: updated };
}

export interface PeopleDirectory {
  canEdit: boolean;
  targets: { key: string; name: string; coordinator?: string }[];
  people: {
    id: string;
    name: string;
    logins: readonly string[];
    profile: string;
    owner: boolean;
    admin: boolean;
    registryAdmin: boolean;
    canManageAgents: boolean;
    registryAgentManager: boolean;
    superAdmin: boolean;
    superAdminSource: 'owner' | 'registry' | 'override' | 'default';
    agentGrants: string[];
    turnsToday: number | null;
    lastChatAt: string | null;
    revision: number;
    history: AccessHistory[string];
  }[];
}
