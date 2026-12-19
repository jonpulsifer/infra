import {
  type AgentDefinition,
  type AgentRoster,
  agentEntry,
  initialRoster,
} from '../src/agents.ts';
export function fixtureRoster(
  definitions: Record<string, AgentDefinition>,
  retired: string[],
): AgentRoster {
  const base = initialRoster().entries.primary!;
  const entries: AgentRoster['entries'] = {
    operator: {
      ...base,
      definition: {
        ...base.definition,
        ...definitions.operator,
        displayName: 'Default',
      },
    },
  };
  for (const [id, d] of Object.entries(definitions))
    if (id !== 'operator' && !retired.includes(id)) entries[id] = agentEntry(d);
  return {
    entries,
    defaultAgent: 'operator',
    retired: [
      ...new Set([
        ...retired,
        'builder',
        'default',
        'investigator',
        'responder',
        'dreamer',
      ]),
    ],
  };
}
