import {
  agentBlockKinds,
  blockField,
  changedBlockFields,
  matchesBlock,
} from '@repo/agent-blocks';
import type { AgentCatalogue, AgentDefinition } from './types.ts';

export function linksForReview(agents: AgentCatalogue['agents']) {
  const definitions = new Map(
    agents.map((agent) => [agent.id, agent.definition]),
  );
  return new Set(
    agents
      .filter(({ definition }) =>
        agentBlockKinds.some((kind) => {
          const pin = definition.links?.[kind];
          if (!pin) return false;
          const source = definitions.get(pin.source);
          return !source || !matchesBlock(kind, pin.base, source);
        }),
      )
      .map((agent) => agent.id),
  );
}

export function linkedSetting(field: string, definition: AgentDefinition) {
  const key = field.split('.')[0] ?? field;
  for (const kind of agentBlockKinds) {
    const pin = definition.links?.[kind];
    if (!pin) continue;
    const setting = blockField(kind, key);
    if (setting)
      return {
        source: pin.source,
        overridden: changedBlockFields(kind, pin.base, definition).includes(
          setting,
        ),
      };
  }
  return undefined;
}
