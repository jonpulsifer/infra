import type { ToolRegistration } from '@earendil-works/pi-durable';
import { ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable';
import type { TSchema } from 'typebox';
import { z } from 'zod';
import { AutomationInput, type Automations } from './automations.ts';
import type { PersonEntry } from './people.ts';
import { LEGACY_PRIVILEGED_AGENT_ID } from './profiles.ts';
import {
  type AdminControl,
  managesConnectors,
  ScopedAgentSettingsSchema,
} from './web-admin.ts';

export interface CrewAccess {
  admin: AdminControl;
  person: PersonEntry;
  automations: Automations | null;
}
const agentId = z.string().regex(/^[a-z][a-z0-9-]{0,30}$/);
const schemas = {
  kthx_crewVerifyAgent: z
    .strictObject({ id: agentId })
    .describe(
      'Inspect scoped settings, unavailable tools and source viewer grant without reading any files.',
    ),
  kthx_crewGrantViewer: z
    .strictObject({
      id: agentId,
      site: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
    })
    .describe(
      'Explicitly grant persistent viewer access on your own configured source to the scoped agent identity. Changing source does not revoke prior grants.',
    ),
  kthx_crewList: z
    .strictObject({})
    .describe(
      'List Crew agents, editable scoped defaults and your scheduled automation summaries.',
    ),
  kthx_crewSaveAgent: z
    .strictObject({
      id: agentId,
      settings: ScopedAgentSettingsSchema,
    })
    .describe(
      'Create or patch a restricted persistent Crew agent, including subagent defaults. Only exact available tools. Pair site_read_files with sourceSite. Omitted fields persist.',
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
) {
  if (
    !access?.admin.isAdmin(access.person) ||
    !managesConnectors(access.admin, access.person) ||
    access.person.profile !== LEGACY_PRIVILEGED_AGENT_ID
  )
    throw Error('Operator admin required');
  const { admin, person, automations } = access;
  if (name === 'kthx_crewGrantViewer' && admin.scopedViewer) {
    const { id, site } = schemas[name].parse(args);
    return { id, viewer: await admin.scopedViewer(person, id, site, true) };
  }
  if (
    name === 'kthx_crewVerifyAgent' &&
    admin.scopedSettings &&
    admin.scopedOptions
  ) {
    const { id } = schemas[name].parse(args);
    const settings = admin.scopedSettings(id);
    const { tools } = admin.scopedOptions(person);
    return {
      id,
      settings,
      unavailableTools: settings.tools?.filter((n) => !tools.includes(n)),
      viewer: settings.sourceSite
        ? await admin.scopedViewer?.(person, id, settings.sourceSite, false)
        : undefined,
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
          const result = await command(await access(name), name, args);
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
