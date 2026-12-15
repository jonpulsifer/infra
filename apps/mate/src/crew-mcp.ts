import type { ToolRegistration } from '@earendil-works/pi-durable';
import { ROOT_CONVERSATION_ID } from '@earendil-works/pi-durable';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { TSchema } from 'typebox';
import { z } from 'zod';
import { AutomationInput, type Automations } from './automations.ts';
import type { PersonEntry } from './people.ts';
import { type AdminControl, ScopedAgentSettingsSchema } from './web-admin.ts';

export interface CrewAccess {
  admin: AdminControl;
  person: PersonEntry;
  automations: Automations | null;
}
const schemas = {
  kthx_crewList: z
    .strictObject({})
    .describe(
      'List Crew agents, editable scoped defaults and your scheduled automation summaries.',
    ),
  kthx_crewSaveAgent: z
    .strictObject({
      id: z.string().regex(/^[a-z][a-z0-9-]{0,30}$/),
      settings: ScopedAgentSettingsSchema,
    })
    .describe(
      'Create or patch a restricted persistent Crew agent, including subagent defaults. No permissions or built-ins.',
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
    !access.admin.canManageAgents?.(access.person)
  )
    throw Error('Operator admin required');
  const { admin, person, automations } = access;
  if (name === 'kthx_crewList') {
    schemas[name].parse(args);
    return {
      agents: admin
        .agents?.()
        .agents.filter((a) => admin.isScopedAgent?.(a.id))
        .map(({ id, definition }) => ({
          id,
          ...(admin.isScopedAgent?.(id)
            ? {
                settings: ScopedAgentSettingsSchema.parse(
                  Object.fromEntries(
                    Object.entries(definition).filter(([k]) =>
                      Object.hasOwn(ScopedAgentSettingsSchema.shape, k),
                    ),
                  ),
                ),
              }
            : {}),
        })),
      automations: (await automations?.list(person))?.automations
        .filter(
          (a) =>
            a.slug?.match(/^scoped-[a-f0-9]{32}$/) &&
            admin.isScopedAgent?.(a.profile),
        )
        .map(({ id, title, enabled, schedule, profile }) => ({
          id,
          title,
          enabled,
          schedule,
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
  access: () => CrewAccess | undefined,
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
        const info = { name: 'crew', version: '1' };
        const server = new McpServer(info);
        const client = new Client(info);
        const [left, right] = InMemoryTransport.createLinkedPair();
        try {
          server.registerTool(
            name,
            { inputSchema: schema },
            async (input: unknown) => ({
              content: [
                {
                  type: 'text' as const,
                  text: JSON.stringify(await command(access(), name, input)),
                },
              ],
            }),
          );
          await server.connect(right);
          await client.connect(left);
          const result = await client.callTool({
            name,
            arguments: args as Record<string, unknown>,
          });
          if (result.isError) throw Error();
          return {
            output: [{ type: 'text', text: JSON.stringify(result.content) }],
          };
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
        } finally {
          await Promise.allSettled([client.close(), server.close()]);
        }
      },
    };
  });
}
