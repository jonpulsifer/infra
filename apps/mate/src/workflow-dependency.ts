import { z } from 'zod';
import { inspectJanitor } from './janitor.ts';
import type { PostgresJanitorLedger } from './janitor-ledger.ts';
import {
  defineWorkflow,
  type WorkflowAdapter,
  type WorkflowAdapters,
  WorkflowContracts,
  type WorkflowExecutorNode,
  type WorkflowResult,
  workflowDigest,
} from './workflow.ts';

export const DEPENDENCY_QUARANTINE_MS = 72 * 60 * 60 * 1000;
const candidateRef = 'dep-shadow-candidate@1';
const stateRef = 'dep-shadow-state@1';
const humanRef = 'dep-shadow-ack@1';
const digestRef = 'dep-shadow-digest@1';
const label = z.string().min(1).max(512);
const hash = z.string().regex(/^[0-9a-f]{64}$/);
export const dependencyCandidate = z.strictObject({
  repository: label,
  package: label,
  from: label,
  to: label,
  hooks: z.enum(['unchanged', 'new-or-changed', 'unknown']),
  license: z.enum(['allowed', 'changed-or-denied', 'unknown']),
  registry: z.enum(['unchanged', 'changed', 'unknown']),
  sensitivity: z.enum(['ordinary', 'sensitive', 'unknown']),
  update: z.enum(['patch', 'minor', 'major', 'unknown']),
  advisory: z.enum(['none', 'present', 'unknown']),
  evidence: z.strictObject({
    sourceCommit: z
      .string()
      .regex(/^[0-9a-f]{40}$/)
      .optional(),
    manifest: hash.nullable(),
    lockfile: hash.nullable(),
    provenance: hash.nullable(),
    advisoryScan: hash.nullable(),
    necessity: hash.nullable(),
  }),
  review: z
    .strictObject({
      finding: z.enum(['cleared', 'escalate']),
      report: hash,
    })
    .nullable(),
  alternative: z.enum(['none', 'subtraction', 'stdlib', 'unknown']),
});
const state = z.strictObject({
  candidate: dependencyCandidate,
  disposition: z.enum(['pending', 'human-only', 'veto', 'would-propose']),
  reasons: z.array(label),
});
const summary = z.strictObject({
  mode: z.literal('shadow'),
  owner: label,
  repository: label,
  package: label,
  from: label,
  to: label,
  disposition: z.enum(['human-only', 'veto', 'would-propose']),
  reasons: z.array(label),
  inputDigest: hash,
  auditDigest: hash,
});

export function dependencyShadowContracts(contracts = new WorkflowContracts()) {
  return contracts
    .register(candidateRef, dependencyCandidate)
    .register(stateRef, state)
    .register(
      humanRef,
      z.strictObject({ acknowledgment: z.literal('recorded') }),
    )
    .register(digestRef, summary);
}

function task(
  id: string,
  input: string,
  output: string,
  routes: Record<string, string | null>,
): WorkflowExecutorNode {
  return {
    id,
    kind: 'task',
    input,
    output,
    handler: `dep-shadow-${id}@1`,
    attempts: 3,
    retryMs: 30_000,
    leaseMs: 30_000,
    edges: Object.entries(routes).map(([route, to]) => ({ route, to })),
  };
}

export const dependencyShadowWorkflow = defineWorkflow({
  format: 1,
  name: 'dependency-maintenance-shadow',
  version: 1,
  entry: 'triage',
  nodes: [
    task('triage', candidateRef, stateRef, {
      human: 'human',
      advisory: 'security-review',
      clear: 'quarantine',
    }),
    task('security-review', stateRef, stateRef, {
      human: 'human',
      clear: 'quarantine',
    }),
    {
      id: 'quarantine',
      kind: 'timer',
      input: stateRef,
      output: stateRef,
      delayMs: DEPENDENCY_QUARANTINE_MS,
      edges: [{ route: 'elapsed', to: 'necessity' }],
    },
    task('necessity', stateRef, stateRef, {
      finish: 'janitor',
      human: 'human',
    }),
    {
      id: 'human',
      kind: 'human',
      input: stateRef,
      output: stateRef,
      signal: humanRef,
      edges: [{ route: 'recorded', to: 'janitor' }],
    },
    task('janitor', stateRef, stateRef, { audited: 'audit-digest' }),
    task('audit-digest', stateRef, digestRef, { done: null }),
  ],
});

export const dependencyApprovalNode = 'security-approval';
export const dependencyApprovalWorkflow = defineWorkflow({
  ...dependencyShadowWorkflow,
  version: 2,
  nodes: [
    ...dependencyShadowWorkflow.nodes.map((node) => {
      if (node.id === 'triage')
        return {
          ...node,
          edges: node.edges.map((edge) =>
            edge.route === 'advisory'
              ? { ...edge, to: dependencyApprovalNode }
              : edge,
          ),
        };
      if (node.kind === 'task' && node.id === 'security-review')
        return { ...node, handler: 'dep-shadow-security-review@2' };
      return node;
    }),
    {
      id: dependencyApprovalNode,
      kind: 'human',
      input: stateRef,
      output: stateRef,
      signal: humanRef,
      edges: [{ route: 'recorded', to: 'security-review' }],
    },
  ],
});

export function dependencyShadowAdapters(
  options: {
    authorized?: (owner: string) => boolean;
    ledger?: Pick<PostgresJanitorLedger, 'observe' | 'decisions'>;
    reader?: {
      repository: string;
      withReader: NonNullable<Parameters<typeof inspectJanitor>[2]>;
    };
  } = {},
): WorkflowAdapters {
  const triage: WorkflowAdapter = ({ input }) => {
    const c = dependencyCandidate.parse(input);
    const reasons: string[] = [];
    if (c.hooks !== 'unchanged') reasons.push('install-hooks');
    if (c.license !== 'allowed') reasons.push('license');
    if (c.registry !== 'unchanged') reasons.push('registry');
    if (
      c.sensitivity === 'unknown' ||
      c.update === 'unknown' ||
      (c.sensitivity === 'sensitive' && c.update === 'major')
    )
      reasons.push('sensitive-or-unclassified-update');
    if (Object.values(c.evidence).includes(null) || c.advisory === 'unknown')
      reasons.push('missing-evidence');
    const route = reasons.length
      ? 'human'
      : c.advisory === 'present'
        ? 'advisory'
        : 'clear';
    return {
      route,
      output: {
        candidate: c,
        disposition: reasons.length ? 'human-only' : 'pending',
        reasons,
      },
      evidence: [
        {
          key: 'triage',
          data: { route, reasons, inputDigest: workflowDigest(c) },
        },
      ],
    };
  };
  const security: WorkflowAdapter = async ({
    input,
    owner,
    runId,
    handler,
  }) => {
    const s = state.parse(input);
    const decisions =
      handler === 'dep-shadow-security-review@2' &&
      (await options.ledger?.decisions(
        owner,
        runId,
        workflowDigest(s.candidate),
      ));
    const operator = decisions
      ? decisions.find(
          ({ decision, sourceSha }) =>
            decision.kind === 'SECURITY_REVIEW' &&
            sourceSha === s.candidate.evidence.sourceCommit,
        )
      : undefined;
    const review =
      handler === 'dep-shadow-security-review@1'
        ? s.candidate.review
        : operator?.decision.kind === 'SECURITY_REVIEW'
          ? operator.decision
          : null;
    const cleared = review?.finding === 'cleared';
    return {
      route: cleared ? 'clear' : 'human',
      output: cleared
        ? s
        : {
            ...s,
            disposition: 'human-only',
            reasons: [
              ...s.reasons,
              review ? 'advisory-escalated' : 'missing-security-review',
            ],
          },
      evidence: [
        {
          key: 'review',
          data: {
            mode: 'read-only',
            report: review?.report ?? null,
            finding: review?.finding ?? 'unavailable',
            ...(operator
              ? {
                  actor: operator.actor,
                  candidateDigest: operator.decision.candidateDigest,
                }
              : {}),
          },
        },
      ],
    };
  };
  const necessity: WorkflowAdapter = async ({ input, owner, runId }) => {
    const s = state.parse(input);
    const alternative = s.candidate.alternative;
    const outcome = {
      none: ['would-propose', 'no-alternative'],
      subtraction: ['veto', 'prefer-subtraction'],
      stdlib: ['veto', 'prefer-stdlib'],
      unknown: ['human-only', 'missing-necessity-evidence'],
    } as const;
    const [disposition, reason] = outcome[alternative];
    const decision =
      options.ledger &&
      (alternative === 'subtraction' || alternative === 'stdlib')
        ? await options.ledger.observe(
            {
              owner,
              repository: s.candidate.repository,
              package: s.candidate.package,
              alternative,
            },
            runId,
          )
        : null;
    const recordedReason =
      decision === 'KEEP_DEPENDENCY'
        ? 'keep-dependency'
        : decision === 'ALREADY_REPORTED'
          ? 'alternative-already-reported'
          : reason;
    return {
      route: alternative === 'unknown' ? 'human' : 'finish',
      output: { ...s, disposition, reasons: [...s.reasons, recordedReason] },
      evidence: [
        { key: 'necessity', data: { alternative, disposition, decision } },
      ],
    };
  };
  const janitor: WorkflowAdapter = async ({ input, owner, runId }) => {
    const { candidate: c } = state.parse(input);
    const reader =
      options.reader?.repository === c.repository ? options.reader : undefined;
    const binding =
      reader && options.ledger
        ? ((
            await options.ledger.decisions(owner, runId, workflowDigest(c))
          ).find(
            ({ decision, sourceSha }) =>
              decision.kind === 'TRUSTED_PR' &&
              sourceSha === c.evidence.sourceCommit,
          )?.binding ?? null)
        : null;
    if (options.authorized && !options.authorized(owner))
      throw new Error('Workflow access revoked');
    return {
      route: 'audited',
      output: input,
      evidence: [
        {
          key: 'janitor',
          data: await inspectJanitor(c.repository, binding, reader?.withReader),
        },
      ],
    };
  };
  const audit: WorkflowAdapter = ({ owner, input }): WorkflowResult => {
    const s = state.parse(input);
    if (s.disposition === 'pending')
      throw new Error('Cannot audit an undecided candidate');
    const { repository, package: pkg, from, to } = s.candidate;
    const body = {
      mode: 'shadow',
      owner,
      repository,
      package: pkg,
      from,
      to,
      disposition: s.disposition,
      reasons: s.reasons,
      inputDigest: workflowDigest(s.candidate),
    } as const;
    const output = { ...body, auditDigest: workflowDigest(body) };
    return {
      route: 'done',
      output,
      evidence: [{ key: 'digest', data: output }],
    };
  };
  return {
    tasks: new Map([
      ['dep-shadow-triage@1', triage],
      ['dep-shadow-security-review@1', security],
      ['dep-shadow-security-review@2', security],
      ['dep-shadow-necessity@1', necessity],
      ['dep-shadow-janitor@1', janitor],
      ['dep-shadow-audit-digest@1', audit],
    ]),
  };
}
