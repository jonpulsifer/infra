import type { ToolRegistration } from '@earendil-works/pi-durable';
import { ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable';
import type { SQL } from 'bun';
import type { TSchema } from 'typebox';
import { z } from 'zod';
import { AutomationInput, type Automations } from './automations.ts';
import {
  deliveryFollow,
  deliveryLookup,
  deliveryScope,
  deliveryUpdate,
} from './delivery.ts';
import type { DeliveryRecords } from './delivery-store.ts';
import { permissionsForEntry } from './github-policy.ts';
import { mayRun, type PersonEntry } from './people.ts';
import { contributes } from './personal-github.ts';
import type { Profile } from './profiles.ts';
import {
  type AdminControl,
  managesConnectors,
  ScopedAgentSettingsSchema,
} from './web-admin.ts';

export interface CrewAccess {
  profiles?: ReadonlyMap<string, Profile>;
  deliveries?: DeliveryRecords;
  thread?: string;
  turnKey?: AbortSignal;
  admin: AdminControl;
  person: PersonEntry;
  automations: Automations | null;
}
const agentId = z.string().regex(/^[a-z][a-z0-9-]{0,30}$/);
const schemas = {
  kthx_crewGetDelivery: deliveryLookup.describe(
    'Read one supervised delivery by source repository and issue. Newest events first; use before for older pages. Keep results private; do not publish or delegate.',
  ),
  kthx_crewRecordDelivery: deliveryUpdate.describe(
    'Append one observed fact in private Personal chat. Start with a revision at version 0 or use the current version. Reuse requestKey and inputs on retry. Use exact Actions workflow filenames, run ID, run number and attempt. Use short lowercase labels, not prose, secrets or logs. Verify in a separate private review thread after rollout. Records do not authorize or execute actions.',
  ),
  kthx_crewFollowDelivery: deliveryFollow.describe(
    'Only on explicit request, follow a recorded revision from its private planning thread or cancel an existing follow-up. First look up version and follow.control. Provide build for a post-merge push workflow. Read-only checkout checks and private reminders only; no authorization, verification or dispatch. Do not publish or delegate.',
  ),
  kthx_crewVerifyAgent: z
    .strictObject({ id: agentId })
    .describe(
      'Inspect scoped settings and unavailable tools without reading any files.',
    ),
  kthx_crewInspectGithub: z
    .strictObject({ id: agentId })
    .describe(
      'Inspect a runnable agent’s resolved GitHub profile permissions before turn restrictions or checkout exceptions. Does not verify token issuance.',
    ),
  kthx_crewList: z
    .strictObject({})
    .describe(
      'List Crew agents, editable scoped defaults and restricted schedule summaries.',
    ),
  kthx_crewListAutomations: z
    .strictObject({})
    .describe(
      'List all your scheduled automations, including disabled jobs, profiles and GitHub policy overrides (null means inherit).',
    ),
  kthx_crewSaveAgent: z
    .strictObject({
      id: agentId,
      settings: ScopedAgentSettingsSchema,
    })
    .describe(
      'Create or patch a restricted persistent Crew agent, including subagent defaults. Only exact available tools. Site Access grants file permissions to the agent identity. Omitted fields persist.',
    ),
  kthx_crewSaveAutomation: AutomationInput.omit({
    slug: true,
    githubPolicy: true,
    siteAccess: true,
    enginePolicy: true,
  })
    .extend({ id: z.uuid().optional() })
    .describe(
      'Schedule a scoped Crew agent. Supply id to replace your restricted schedule, including enabled state.',
    ),
};
export const crewToolNames = Object.keys(schemas);
type Name = keyof typeof schemas;
export async function command(
  access: CrewAccess | undefined,
  name: Name,
  args: unknown,
  refresh?: (tx?: SQL) => Promise<CrewAccess | undefined>,
) {
  if (
    !access?.admin.isAdmin(access.person) ||
    !managesConnectors(access.admin, access.person) ||
    access.person.profile !== access.admin.crewOperator?.()
  )
    throw Error(
      'Crew administrator with connector and default agent access required',
    );
  const { admin, person, automations, profiles } = access;
  if (
    name === 'kthx_crewGetDelivery' ||
    name === 'kthx_crewRecordDelivery' ||
    name === 'kthx_crewFollowDelivery'
  ) {
    const { deliveries, thread, turnKey } = access;
    if (!deliveries || !thread || !turnKey || !refresh)
      throw Error('Unavailable');
    const input = schemas[name].parse(args);
    const github = admin.personalGithub?.(person);
    const scope = deliveryScope(person.id, github, input);
    if (!github || !scope) throw Error('Repository unavailable');
    const current = async (tx?: SQL) => {
      const live = await refresh(tx);
      return (
        !!live &&
        live.turnKey === turnKey &&
        !turnKey.aborted &&
        live.thread === thread &&
        live.person.id === person.id &&
        managesConnectors(live.admin, live.person) &&
        live.person.profile === live.admin.crewOperator?.() &&
        live.admin.personalGithub?.(live.person)?.revision === github.revision
      );
    };
    const write = async (tx?: SQL) =>
      contributes(github.repos, scope.checkout) && current(tx);
    const record =
      'action' in input
        ? await deliveries.follows.set(
            scope,
            input,
            thread,
            person.profile,
            github.revision,
            write,
          )
        : 'event' in input
          ? await deliveries.record(scope, thread, input, write)
          : await deliveries.inspect(scope, input.before);
    if (!(await current())) throw Error('Access changed');
    return record;
  }
  if (name === 'kthx_crewInspectGithub' && profiles) {
    const { id } = schemas[name].parse(args);
    const profile = profiles.get(id);
    const ceiling = profiles.get(person.profile);
    if (
      !profile ||
      (!mayRun(person, profile, ceiling) &&
        !mayRun(person, profile, ceiling, true))
    )
      throw Error('Unavailable');
    const policy = profile.githubPolicy;
    return {
      id,
      githubGrant: profile.grants.github,
      mode: policy?.mode ?? null,
      repos:
        policy?.mode === 'selected'
          ? policy.repos.map((entry) => ({
              repo: entry.repo,
              preset: entry.preset,
              permissions: permissionsForEntry(entry),
            }))
          : [],
    };
  }
  if (
    name === 'kthx_crewVerifyAgent' &&
    admin.scopedSettings &&
    admin.scopedOptions
  ) {
    const { id } = schemas[name].parse(args);
    const settings = admin.scopedSettings(id);
    const available = admin.scopedOptions(person);
    return {
      id,
      settings,
      available,
      unavailableTools: settings.tools?.filter(
        (n) => !available.tools.includes(n),
      ),
    };
  }
  if (name === 'kthx_crewListAutomations' && automations) {
    schemas[name].parse(args);
    const jobs = await automations.list(person);
    return {
      automations: jobs.automations.map(
        ({ id, title, enabled, schedule, profile, model, githubPolicy }) => ({
          id,
          title,
          enabled,
          schedule,
          profile,
          model,
          githubPolicy: githubPolicy ?? null,
        }),
      ),
    };
  }
  if (name === 'kthx_crewList') {
    schemas[name].parse(args);
    const catalogue = admin.agents?.();
    return {
      available: admin.scopedOptions?.(person),
      models: catalogue?.models,
      readonlyRoles: catalogue?.subagentRoles
        .filter((role) => role.readOnly)
        .map((role) => role.id),
      agents: catalogue?.agents
        .filter((a) => admin.isScopedAgent?.(a.id))
        .map(({ id }) => ({ id, settings: admin.scopedSettings?.(id) })),
      automations: (await automations?.list(person))?.automations
        .filter(
          (a) =>
            a.slug?.match(/^scoped-[a-f0-9]{32}$/) &&
            admin.isScopedAgent?.(a.profile),
        )
        .map(({ id, title, enabled, schedule, profile, model }) => ({
          id,
          title,
          enabled,
          schedule,
          model,
          profile,
        })),
    };
  }
  if (name === 'kthx_crewSaveAgent' && admin.saveScopedAgent) {
    const { id, settings } = schemas[name].parse(args);
    await admin.saveScopedAgent(person, id, settings);
    return { id };
  }
  if (name === 'kthx_crewSaveAutomation' && automations) {
    const { id, ...input } = schemas[name].parse(args);
    const old = id
      ? (await automations.list(person)).automations.find((a) => a.id === id)
      : undefined;
    if (
      !admin.isScopedAgent?.(input.profile) ||
      (id &&
        (!old ||
          old.profile !== input.profile ||
          old.githubPolicy ||
          old.siteAccess ||
          old.enginePolicy ||
          !old.slug?.match(/^scoped-[a-f0-9]{32}$/)))
    )
      throw Error('Restricted schedules only');
    const slug =
      old?.slug ?? `scoped-${crypto.randomUUID().replaceAll('-', '')}`;
    const saved = await automations.save(
      person,
      { ...input, slug },
      id,
      old?.updatedAt,
    );
    return { id: saved.id };
  }
  throw Error('Unavailable');
}
export function crewTools(
  access: (
    name: Name,
    tx?: SQL,
  ) => CrewAccess | undefined | Promise<CrewAccess | undefined>,
): ToolRegistration[] {
  return (Object.keys(schemas) as Name[]).map((name) => {
    const schema = schemas[name];
    return {
      name,
      description: schema.description ?? name,
      parameters: z.toJSONSchema(schema, {
        target: 'draft-7',
        io: 'input',
      }) as unknown as TSchema,
      replay: 'unsafe',
      execute: async (args, api) => {
        if (api.conversationId !== ROOT_CONVERSATION_ID)
          throw Error('Root conversation required');
        try {
          const result = await command(
            await access(name),
            name,
            args,
            async (tx) => access(name, tx),
          );
          return { output: [{ type: 'text', text: JSON.stringify(result) }] };
        } catch {
          return {
            isError: true,
            output: [
              {
                type: 'text',
                text: 'Crew request denied, invalid or unavailable. Check current state before retrying.',
              },
            ],
          };
        }
      },
    };
  });
}
