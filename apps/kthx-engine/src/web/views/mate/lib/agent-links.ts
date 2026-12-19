import {
  type AgentBlockKind,
  agentBlockKinds,
  changedBlockFields,
} from '@repo/agent-blocks';
import type { AgentCatalogue, AgentDefinition } from './types.ts';

export { linkedBlockPatch } from '@repo/agent-blocks';

export const blockLabels = {
  instructions: 'Instructions',
  'model-delegation': 'Model and delegation',
  communication: 'Communication',
} satisfies Record<AgentBlockKind, string>;

export function unlinkBlock(
  draft: AgentDefinition,
  kind: AgentBlockKind,
): Partial<AgentDefinition> {
  const links = { ...draft.links };
  delete links[kind];
  return { links };
}

export function blockImpacts(
  agentId: string,
  draft: AgentDefinition,
  agents: AgentCatalogue['agents'],
): Array<{ id: string; kind: AgentBlockKind; fields: string[] }> {
  const live = agents.find(({ id }) => id === agentId)?.definition;
  if (!live) return [];
  const impacts: Array<{ id: string; kind: AgentBlockKind; fields: string[] }> =
    [];
  for (const kind of agentBlockKinds) {
    const fields = changedBlockFields(kind, live, draft);
    if (!fields.length) continue;
    for (const { id, definition } of agents) {
      if (id !== agentId && definition.links?.[kind]?.source === agentId) {
        impacts.push({ id, kind, fields });
      }
    }
  }
  return impacts;
}
