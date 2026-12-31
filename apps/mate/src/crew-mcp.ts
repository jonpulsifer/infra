import type { ToolRegistration } from '@earendil-works/pi-durable';
import { ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable';
import type { SQL } from 'bun';
import type { TSchema } from 'typebox';
import { z } from 'zod';
import { AutomationInput, type Automations } from './automations.ts';
import type { PersonEntry } from './people.ts';
import type { Profile } from './profiles.ts';
import {
  type AdminControl,
  managesConnectors,
  ScopedAgentSettingsSchema,
} from './web-admin.ts';

export interface CrewAccess {
  profiles?: ReadonlyMap<string, Profile>;
  thread?: string;
  turnKey?: AbortSignal;
  admin: AdminControl;
  person: PersonEntry;
  automations: Automations | null;
}
const agentId = z.string().regex(/^[a-z][a-z0-9-]{0,30}$/);
const schemas = {
  kthx_crewList: z
    .strictObject({})
    .describe('List Crew agents, available tools, and scheduled automations.'),
  kthx_crewListAutomations: z
    .strictObject({})
    .describe('List your scheduled automations.'),
  kthx_crewSaveAgent: z
    .strictObject({
      id: agentId,
      settings: ScopedAgentSettingsSchema,
    })
    .describe('Create or update a persistent Crew agent.'),
  kthx_crewSaveAutomation: AutomationInput.omit({
    slug: true,
    githubPolicy: true,
    siteAccess: true,
    enginePolicy: true,
  })
    .extend({ id: z.uuid().optional() })
    .describe('Create or update a scheduled automation.'),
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
    !managesConnectors(access.admin, access.person)
  )
    throw Error('Crew administrator access required');
  const { admin, person, automations } = access;
  if (name === 'kthx_crewListAutomations' && automations) {
    schemas[name].parse(args);
    const jobs = await automations.list(person);
    return {
      automations: jobs.automations.map(
        ({ id, title, enabled, schedule, profile, model }) => ({
          id,
          title,
          enabled,
          schedule,
          profile,
          model,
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
      agents: catalogue?.agents.map(({ id, definition }) => ({
        id,
        displayName: definition.displayName ?? id,
        description: definition.description ?? null,
      })),
      automations: (await automations?.list(person))?.automations.map(
        ({ id, title, enabled, schedule, profile, model }) => ({
          id,
          title,
          enabled,
          schedule,
          model,
          profile,
        }),
      ),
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
    const saved = await automations.save(
      person,
      { ...input, ...(old?.slug ? { slug: old.slug } : {}) },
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
          const result = await command(await access(name), name, args);
          return { output: [{ type: 'text', text: JSON.stringify(result) }] };
        } catch (error) {
          return {
            isError: true,
            output: [
              {
                type: 'text',
                text:
                  error instanceof Error
                    ? error.message
                    : 'Crew request failed.',
              },
            ],
          };
        }
      },
    };
  });
}
