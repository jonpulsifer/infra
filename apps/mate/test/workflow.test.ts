import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import {
  defineWorkflow,
  exportWorkflowYaml,
  importWorkflowYaml,
  WorkflowContracts,
  workflowSnapshot,
} from '../src/workflow.ts';
import {
  dependencyShadowContracts,
  dependencyShadowWorkflow,
} from '../src/workflow-dependency.ts';

const contracts = dependencyShadowContracts();

describe('workflow declaration', () => {
  test('deterministic graph, YAML and version digest independent of node and edge order', () => {
    const shuffled = structuredClone(dependencyShadowWorkflow);
    shuffled.nodes.reverse();
    for (const node of shuffled.nodes) node.edges.reverse();
    const text = exportWorkflowYaml(shuffled);
    expect(text).toBe(exportWorkflowYaml(dependencyShadowWorkflow));
    expect(importWorkflowYaml(text)).toEqual(dependencyShadowWorkflow);
    expect(workflowSnapshot(shuffled, contracts)).toEqual(
      workflowSnapshot(dependencyShadowWorkflow, contracts),
    );
  });

  test('rejects unknown fields, incompatible edges, cycles and unreachable nodes', () => {
    const original = dependencyShadowWorkflow;
    expect(() => defineWorkflow({ ...original, latest: true })).toThrow();
    const raw = structuredClone(original);
    const triage = raw.nodes.find((n) => n.id === 'triage')!;
    triage.edges[0]!.to = 'triage';
    expect(() => defineWorkflow(raw)).toThrow('incompatible target');
    const another = structuredClone(original);
    another.nodes.find((n) => n.id === 'quarantine')!.edges[0]!.to =
      'quarantine';
    expect(() => defineWorkflow(another)).toThrow('Cycle');
    const last = structuredClone(original);
    last.nodes.push({ ...last.nodes[0]!, id: 'unreachable' });
    expect(() => defineWorkflow(last)).toThrow('unreachable');
  });

  test('publishes strict JSON Schema and rejects unknown keys and value-changing schemas', () => {
    const registry = new WorkflowContracts().register(
      'value@1',
      z.strictObject({ n: z.number() }),
    );
    expect(registry.schema('value@1')).toMatchObject({
      type: 'object',
      additionalProperties: false,
      required: ['n'],
    });
    expect(registry.parse('value@1', { n: 1 })).toEqual({ n: 1 });
    expect(() => registry.parse('value@1', { n: 1, extra: 2 })).toThrow();
    registry.register('strip@1', z.object({ n: z.number() }));
    expect(() => registry.parse('strip@1', { n: 1, extra: 2 })).toThrow(
      'preserve',
    );
    expect(() => registry.register('value@1', z.number())).toThrow(
      'already registered',
    );
    const snapshot = workflowSnapshot(dependencyShadowWorkflow, contracts);
    expect(snapshot.schemas['dep-shadow-ack@1']).toMatchObject({
      additionalProperties: false,
    });
  });
});
