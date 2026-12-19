import { z } from 'zod';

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
export const agentBlockSchema = z.discriminatedUnion('kind', [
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

export type AgentBlock = z.infer<typeof agentBlockSchema>;
export type AgentBlockKind = AgentBlock['kind'];

type BlockValues<K extends AgentBlockKind = AgentBlockKind> = Extract<
  AgentBlock,
  { kind: K }
>['values'];
type BlockFields = { [K in AgentBlockKind]: (keyof BlockValues<K>)[] };
export type AgentBlockField<K extends AgentBlockKind = AgentBlockKind> =
  BlockFields[K][number];

const fields = Object.fromEntries(
  agentBlockSchema.options.map(({ shape }) => [
    shape.kind.value,
    Object.keys(shape.values.shape),
  ]),
) as BlockFields;
export const agentBlockKinds = Object.freeze(
  Object.keys(fields) as AgentBlockKind[],
);

export function blockField(kind: AgentBlockKind, key: string) {
  return fields[kind].find((field) => field === key);
}

export function blockMask<K extends AgentBlockKind>(kind: K) {
  return Object.fromEntries(
    fields[kind].map((field) => [field, true]),
  ) as Record<AgentBlockField<K>, true>;
}

export function agentBlockValues<K extends AgentBlockKind>(
  kind: K,
  definition: BlockValues<K>,
): BlockValues<K> {
  const values: Partial<BlockValues<K>> = {};
  for (const field of fields[kind]) {
    if (definition[field] !== undefined) values[field] = definition[field];
  }
  return values as BlockValues<K>;
}

export function blockValue(values: BlockValues, field: AgentBlockField) {
  const source: Record<string, unknown> = values;
  return source[field];
}

export function agentBlockPatch<K extends AgentBlockKind>(
  block: { kind: K; values: BlockValues<K> },
  adopt?: readonly AgentBlockField<K>[],
): Partial<BlockValues<K>> {
  const patch: Partial<BlockValues<K>> = {};
  for (const field of fields[block.kind]) {
    if (!adopt || adopt.includes(field)) patch[field] = block.values[field];
  }
  return structuredClone(patch);
}

export function linkedBlockPatch<K extends AgentBlockKind>(
  draft: {
    links?: Partial<
      Record<AgentBlockKind, { source: string; base: BlockValues }>
    >;
  },
  kind: K,
  source: { id: string; definition: BlockValues<K> },
  adopt?: readonly AgentBlockField<K>[],
) {
  const base = structuredClone(agentBlockValues(kind, source.definition));
  return {
    ...agentBlockPatch({ kind, values: base }, adopt),
    links: { ...draft.links, [kind]: { source: source.id, base } },
  };
}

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

export function changedBlockFields(
  kind: AgentBlockKind,
  a: BlockValues,
  b: BlockValues,
): AgentBlockField[] {
  return fields[kind].filter(
    (field) => !equal(blockValue(a, field), blockValue(b, field)),
  );
}

export function matchesBlock(
  kind: AgentBlockKind,
  base: BlockValues,
  definition: BlockValues,
) {
  return equal(base, agentBlockValues(kind, definition));
}
