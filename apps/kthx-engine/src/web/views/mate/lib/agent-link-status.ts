import { type AgentBlockKind, agentBlockValues } from './agent-blocks.ts';
import { changedBlockFields } from './agent-links.ts';
import type { AgentCatalogue, AgentDefinition } from './types.ts';

export function linksForReview(agents: AgentCatalogue['agents']) {
  const definitions = new Map(
    agents.map((agent) => [agent.id, agent.definition]),
  );
  return new Set(
    agents
      .filter((agent) =>
        Object.entries(agent.definition.links ?? {}).some(([kind, pin]) => {
          const source = definitions.get(pin.source);
          return (
            !source ||
            changedBlockFields(
              pin.base,
              agentBlockValues(kind as AgentBlockKind, source),
            ).length > 0
          );
        }),
      )
      .map((agent) => agent.id),
  );
}

export function linkedSetting(field: string, definition: AgentDefinition) {
  const key = field.split('.')[0] ?? field;
  for (const [kind, pin] of Object.entries(definition.links ?? {})) {
    const values = agentBlockValues(kind as AgentBlockKind, definition);
    if (Object.hasOwn(values, key))
      return {
        source: pin.source,
        overridden: changedBlockFields(pin.base, values).includes(key),
      };
  }
  return undefined;
}
