import {
  type AgentBlock,
  type AgentBlockKind,
  agentBlockValues,
} from './agent-blocks.ts';
import type { AgentCatalogue, AgentDefinition } from './types.ts';

export const blockKinds = {
  instructions: 'Instructions',
  'model-delegation': 'Model and delegation',
  communication: 'Communication',
} satisfies Record<AgentBlockKind, string>;

type BlockValues = AgentBlock['values'];

function entries(value: object): [string, unknown][] {
  return Object.entries(value).filter(([, item]) => item !== undefined);
}

function equal(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, index) => equal(item, b[index]))
    );
  }
  const values = entries(a);
  const other = new Map(entries(b));
  return (
    values.length === other.size &&
    values.every(
      ([key, value]) => other.has(key) && equal(value, other.get(key)),
    )
  );
}

export function changedBlockFields(a: BlockValues, b: BlockValues): string[] {
  const before = new Map(entries(a));
  const after = new Map(entries(b));
  return [...new Set([...before.keys(), ...after.keys()])].filter(
    (field) => !equal(before.get(field), after.get(field)),
  );
}

export function linkedBlockPatch(
  draft: AgentDefinition,
  kind: AgentBlockKind,
  source: AgentCatalogue['agents'][number],
  adopt?: readonly string[],
): Partial<AgentDefinition> {
  const base = agentBlockValues(kind, source.definition);
  const values = Object.fromEntries(
    Object.entries(base).filter(([field]) => !adopt || adopt.includes(field)),
  );
  return {
    ...values,
    links: { ...draft.links, [kind]: { source: source.id, base } },
  };
}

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
  for (const kind of Object.keys(blockKinds) as AgentBlockKind[]) {
    const fields = changedBlockFields(
      agentBlockValues(kind, live),
      agentBlockValues(kind, draft),
    );
    if (!fields.length) continue;
    for (const { id, definition } of agents) {
      if (id !== agentId && definition.links?.[kind]?.source === agentId) {
        impacts.push({ id, kind, fields });
      }
    }
  }
  return impacts;
}
