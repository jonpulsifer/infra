import { z } from 'zod';
import type { AgentDefinition } from './types.ts';

const shortText = z.string().max(4000);
const longText = z.string().max(16_000);
const modelName = z.string().min(1).max(200);
const roleSettings = z
  .strictObject({
    instructions: shortText.optional(),
    routing: z.enum(['parent', 'fast', 'cross-family']).optional(),
    model: modelName.optional(),
    thinking: z
      .enum(['off', 'minimal', 'low', 'medium', 'high', 'xhigh'])
      .optional(),
    maxTurns: z.number().int().min(1).max(80).optional(),
  })
  .refine(
    ({ model, routing }) => !(model && routing),
    'Choose a model or routing, not both',
  );
const communication = z.strictObject({
  verbosity: z.enum(['minimal', 'concise', 'detailed']).optional(),
  progress: z.enum(['none', 'milestones', 'frequent']).optional(),
  toolLabels: z.boolean().optional(),
  decisionMarker: z.boolean().optional(),
  completionSummary: z.boolean().optional(),
  instructions: shortText.optional(),
});
const header = {
  version: z.literal(1),
  name: z.string().trim().min(1).max(80),
};
const schema = z.discriminatedUnion('kind', [
  z.strictObject({
    ...header,
    kind: z.literal('instructions'),
    values: z.strictObject({ prompt: longText, persona: longText.optional() }),
  }),
  z.strictObject({
    ...header,
    kind: z.literal('model-delegation'),
    values: z.strictObject({
      defaultModel: modelName.nullable().optional(),
      delegationFlow: shortText.optional(),
      subagentDefaults: z
        .strictObject({
          researcher: roleSettings.optional(),
          planner: roleSettings.optional(),
          implementer: roleSettings.optional(),
          reviewer: roleSettings.optional(),
          verifier: roleSettings.optional(),
        })
        .optional(),
    }),
  }),
  z.strictObject({
    ...header,
    kind: z.literal('communication'),
    values: z.strictObject({
      communication: communication.optional(),
      webNarration: z.boolean().optional(),
    }),
  }),
]);

export type AgentBlock = z.infer<typeof schema>;
export type AgentBlockKind = AgentBlock['kind'];
const agentBlockJsonLimit = 512_000;

export function readAgentBlock(text: string): AgentBlock {
  if (text.length > agentBlockJsonLimit)
    throw new Error('Block JSON is too large.');
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error('Enter valid JSON.');
  }
  const result = schema.safeParse(value);
  if (!result.success)
    throw new Error(
      'Expected a version 1 block with a name, a supported kind, and only valid fields for that kind.',
    );
  return result.data;
}

export function agentBlockValues(
  kind: AgentBlockKind,
  definition: AgentDefinition,
): AgentBlock['values'] {
  switch (kind) {
    case 'instructions':
      return { prompt: definition.prompt, persona: definition.persona };
    case 'model-delegation':
      return {
        defaultModel: definition.defaultModel,
        delegationFlow: definition.delegationFlow,
        subagentDefaults: definition.subagentDefaults,
      };
    case 'communication':
      return {
        communication: definition.communication,
        webNarration: definition.webNarration,
      };
  }
}

export function makeAgentBlock(
  kind: AgentBlockKind,
  name: string,
  definition: AgentDefinition,
): AgentBlock {
  return readAgentBlock(
    JSON.stringify({
      version: 1,
      kind,
      name,
      values: agentBlockValues(kind, definition),
    }),
  );
}

export function agentBlockPatch(block: AgentBlock): Partial<AgentDefinition> {
  switch (block.kind) {
    case 'instructions':
      return { prompt: block.values.prompt, persona: block.values.persona };
    case 'model-delegation':
      return {
        defaultModel: block.values.defaultModel,
        delegationFlow: block.values.delegationFlow,
        subagentDefaults: block.values.subagentDefaults,
      };
    case 'communication':
      return {
        communication: block.values.communication,
        webNarration: block.values.webNarration,
      };
  }
}
