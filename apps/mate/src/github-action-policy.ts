import { z } from 'zod';

export const githubSha = z.string().regex(/^[0-9a-f]{40}$/);
export const githubId = z
  .number()
  .int()
  .positive()
  .max(Number.MAX_SAFE_INTEGER);
export const githubRepo = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]*\/[a-z0-9_.-]+$/)
  .refine((v) => !['.', '..'].includes(v.split('/')[1] ?? ''));
export const githubRef = z
  .string()
  .max(240)
  .regex(/^[A-Za-z0-9_][A-Za-z0-9_./-]*$/)
  .refine(
    (v) =>
      !v.includes('..') &&
      v
        .split('/')
        .every(
          (s) =>
            s && !s.startsWith('.') && !s.endsWith('.') && !s.endsWith('.lock'),
        ),
  );
const pathPart = /^[A-Za-z0-9_@.-]+$/;
export function safeGithubPath(path: string): boolean {
  return (
    path.length <= 512 &&
    path
      .split('/')
      .every(
        (part) =>
          pathPart.test(part) &&
          !['.', '..', '.git'].includes(part.toLowerCase()),
      )
  );
}
export const githubPath = z.string().refine(safeGithubPath);
const bot = z.object({ authorId: githubId, branchPrefix: githubPath });
const paths = z.array(githubPath).min(1);
const text = z.string().min(1).max(100);
const guard = z.object({ base: githubRef, bot, allowedPaths: paths });

export const GithubBrokerPolicySchema = z
  .array(
    z.object({
      repo: githubRepo,
      repositoryId: githubId,
      read: z.literal(true).optional(),
      label: z
        .object({ base: githubRef, labels: z.array(text).min(1) })
        .optional(),
      rerun: guard
        .extend({
          workflows: z
            .array(z.object({ id: githubId, path: githubPath }))
            .min(1),
        })
        .optional(),
      rebase: guard.optional(),
      merge: guard
        .extend({
          // The rules endpoint does not attest who may bypass these rules.
          appCannotBypassRules: z.literal(true),
          reviewerIds: z.array(githubId).min(1),
          minimumApprovals: githubId,
          checks: z.array(z.object({ name: text, appId: githubId })).min(1),
        })
        .optional(),
      draft: guard.optional(),
      trust: z
        .object({ base: githubRef, revision: githubSha, paths })
        .optional(),
    }),
  )
  .refine(
    (rows) => new Set(rows.map((row) => row.repo)).size === rows.length,
    'Duplicate repository policy',
  );
export type GithubBrokerPolicy = z.input<typeof GithubBrokerPolicySchema>;

const target = { repo: githubRepo };
const pull = { ...target, number: githubId };
const snapshot = { ...pull, headSha: githubSha, baseSha: githubSha };
export const GithubActionSchema = z.discriminatedUnion('action', [
  z.strictObject({ ...pull, action: z.literal('read-pull') }),
  z.strictObject({ ...snapshot, action: z.literal('add-label'), label: text }),
  z.strictObject({
    ...snapshot,
    action: z.literal('rerun-failed'),
    runId: githubId,
    attempt: githubId,
  }),
  z.strictObject({ ...snapshot, action: z.literal('rebase-bot') }),
  z.strictObject({ ...snapshot, action: z.literal('merge') }),
  z.strictObject({
    ...target,
    action: z.literal('create-draft'),
    head: githubRef,
    headSha: githubSha,
    baseSha: githubSha,
    title: z.string().min(1).max(256),
    body: z.string().max(32_000).optional(),
  }),
  z.strictObject({
    ...target,
    action: z.literal('read-trusted-file'),
    path: githubPath,
  }),
]);
export type GithubAction = z.infer<typeof GithubActionSchema>;

/** Only the server may attest these identities. Never derive them from worker claims or PR text. */
export interface GithubProvenanceSubject {
  readonly action: 'rerun-failed' | 'rebase-bot' | 'merge' | 'create-draft';
  readonly repo: string;
  readonly repositoryId: number;
  readonly pullNumber: number | null;
  readonly botUserId: number;
  readonly head: string;
  readonly headSha: string;
  readonly base: string;
  readonly baseSha: string;
  readonly runId?: number;
  readonly attempt?: number;
}

export function githubPathsAllowed(
  paths: readonly string[],
  allowed: readonly string[],
): boolean {
  return (
    paths.length > 0 &&
    paths.every(
      (path) =>
        safeGithubPath(path) &&
        !/^(\.github|\.agents|\.claude)(\/|$)/i.test(path) &&
        !/(^|\/)(AGENTS\.md|SKILL\.md|\.gitmodules|\.gitattributes)$/i.test(
          path,
        ) &&
        allowed.some(
          (prefix) => path === prefix || path.startsWith(`${prefix}/`),
        ),
    )
  );
}
