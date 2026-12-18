import { createHash } from 'node:crypto';
import type { Usage } from '@earendil-works/pi-ai';
import { z } from 'zod';

export type WorkflowJson = z.infer<ReturnType<typeof z.json>>;
const json = z.json();
export function workflowCanonical(value: WorkflowJson): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value))
    return `[${value.map(workflowCanonical).join(',')}]`;
  return `{${Object.keys(value)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${workflowCanonical(value[k]!)}`)
    .join(',')}}`;
}
export function workflowDigest(value: WorkflowJson): string {
  return createHash('sha256').update(workflowCanonical(value)).digest('hex');
}

const id = z.string().regex(/^[a-z][a-z0-9_-]{0,79}$/);
const version = z.number().int().positive().max(2147483647);
const contractRef = z.string().regex(/^[a-z][a-z0-9_-]{0,79}@[1-9][0-9]{0,8}$/);
const duration = z.number().int().min(1).max(31_536_000_000);
const edge = z.strictObject({ route: id, to: id.nullable() });
const fields = {
  id,
  input: contractRef,
  output: contractRef,
  edges: z.array(edge).min(1).max(64),
};
const executorFields = {
  ...fields,
  handler: contractRef,
  attempts: z.number().int().min(1).max(20),
  retryMs: duration,
  leaseMs: duration.max(900_000),
};
const definitionSchema = z.strictObject({
  format: z.literal(1),
  name: id,
  version,
  entry: id,
  nodes: z
    .array(
      z.discriminatedUnion('kind', [
        z.strictObject({ ...executorFields, kind: z.literal('task') }),
        z.strictObject({ ...executorFields, kind: z.literal('agent') }),
        z.strictObject({
          ...fields,
          kind: z.literal('timer'),
          delayMs: duration,
        }),
        z.strictObject({
          ...fields,
          kind: z.literal('human'),
          signal: contractRef.optional(),
        }),
      ]),
    )
    .min(1)
    .max(256),
});
export type WorkflowDefinition = z.infer<typeof definitionSchema>;
export type WorkflowNode = WorkflowDefinition['nodes'][number];
export type WorkflowExecutorNode = Extract<
  WorkflowNode,
  { kind: 'task' | 'agent' }
>;

export class WorkflowContracts {
  readonly #contracts = new Map<
    string,
    { schema: z.ZodType; published: WorkflowJson }
  >();

  register(ref: string, schema: z.ZodType): this {
    contractRef.parse(ref);
    if (this.#contracts.has(ref))
      throw new Error(`Contract already registered: ${ref}`);
    const published = json.parse(
      z.toJSONSchema(schema, { target: 'draft-2020-12' }),
    );
    this.#contracts.set(ref, { schema, published });
    return this;
  }

  schema(ref: string): WorkflowJson {
    const found = this.#contracts.get(ref);
    if (!found) throw new Error(`Unknown contract: ${ref}`);
    return structuredClone(found.published);
  }

  parse(ref: string, value: unknown): WorkflowJson {
    const found = this.#contracts.get(ref);
    if (!found) throw new Error(`Unknown contract: ${ref}`);
    const original = json.parse(value);
    const parsed = json.parse(found.schema.parse(original));
    if (workflowCanonical(original) !== workflowCanonical(parsed)) {
      throw new Error(`Contract must preserve the JSON value: ${ref}`);
    }
    return parsed;
  }
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
export function defineWorkflow(raw: unknown): WorkflowDefinition {
  const def = definitionSchema.parse(raw);
  const nodes = new Map(def.nodes.map((node) => [node.id, node]));
  if (nodes.size !== def.nodes.length || !nodes.has(def.entry))
    throw new Error('Invalid node ids or entry');
  for (const node of nodes.values()) {
    if (node.kind === 'human' && node.signal === undefined) delete node.signal;
    if (
      new Set(node.edges.map(({ route }) => route)).size !== node.edges.length
    )
      throw new Error(`Duplicate route: ${node.id}`);
    if (
      (node.kind === 'timer' || node.kind === 'human') &&
      node.edges.length !== 1
    )
      throw new Error(`Wait requires exactly one route: ${node.id}`);
    if (node.kind === 'human' && node.signal && node.input !== node.output)
      throw new Error(
        `Human acknowledgment must preserve its handoff: ${node.id}`,
      );
    if (node.kind === 'timer' && node.input !== node.output)
      throw new Error(`Timer must preserve its handoff: ${node.id}`);
    for (const { to } of node.edges) {
      if (to !== null && nodes.get(to)?.input !== node.output)
        throw new Error(`Missing or incompatible target: ${node.id} -> ${to}`);
    }
    node.edges.sort((a, b) => compare(a.route, b.route));
  }
  const visited = new Set<string>();
  const visiting = new Set<string>();
  function visit(key: string) {
    if (visited.has(key)) return;
    if (visiting.has(key)) throw new Error(`Cycle at ${key}`);
    visiting.add(key);
    for (const { to } of nodes.get(key)!.edges) if (to !== null) visit(to);
    visiting.delete(key);
    visited.add(key);
  }
  visit(def.entry);
  if (visited.size !== nodes.size)
    throw new Error('Workflow contains unreachable nodes');
  def.nodes.sort((a, b) => compare(a.id, b.id));
  return def;
}

export function importWorkflowYaml(text: string): WorkflowDefinition {
  if (Buffer.byteLength(text) > 256 * 1024)
    throw new Error('Workflow YAML too large');
  return defineWorkflow(Bun.YAML.parse(text));
}

export function exportWorkflowYaml(def: WorkflowDefinition): string {
  return `${Bun.YAML.stringify(defineWorkflow(def)).trimEnd()}\n`;
}

export function workflowSnapshot(raw: unknown, contracts: WorkflowContracts) {
  const definition = defineWorkflow(raw);
  const schemas = Object.fromEntries(
    [
      ...new Set(
        definition.nodes.flatMap((n) => [
          n.input,
          n.output,
          ...(n.kind === 'human' && n.signal ? [n.signal] : []),
        ]),
      ),
    ]
      .sort()
      .map((ref) => [ref, contracts.schema(ref)]),
  );
  const digest = workflowDigest({ definition, schemas });
  return { definition, schemas, digest };
}

const evidence = z.strictObject({ key: id, data: json });
export const workflowResultSchema = z.strictObject({
  route: id,
  output: json,
  evidence: z.array(evidence).max(64).optional(),
});
export type WorkflowResult = z.infer<typeof workflowResultSchema>;
export interface WorkflowInvocation {
  owner: string;
  runId: string;
  node: string;
  handler: string;
  attempt: number;
  idempotencyKey: string;
  input: WorkflowJson;
  inputSchema: WorkflowJson;
  outputSchema: WorkflowJson;
  routes: readonly string[];
  signal: AbortSignal;
  recordUsage?: (usage: Usage, model?: string) => void;
}
export type WorkflowAdapter = (
  invocation: WorkflowInvocation,
) => Promise<WorkflowResult> | WorkflowResult;
export interface WorkflowAdapters {
  tasks: ReadonlyMap<string, WorkflowAdapter>;
  agent?: WorkflowAdapter;
}
