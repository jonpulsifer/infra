import {
  type AgentBlock,
  type AgentBlockKind,
  agentBlockSchema,
  agentBlockValues,
} from '@repo/agent-blocks';
import type { AgentDefinition } from './types.ts';

export {
  type AgentBlock,
  type AgentBlockKind,
  agentBlockPatch,
  agentBlockValues,
} from '@repo/agent-blocks';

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
  const result = agentBlockSchema.safeParse(value);
  if (!result.success)
    throw new Error(
      'Expected a version 1 block with a name, a supported kind, and only valid fields for that kind.',
    );
  return result.data;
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
