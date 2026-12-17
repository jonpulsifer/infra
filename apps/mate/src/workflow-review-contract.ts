import { z } from 'zod';
import { githubId, githubSha } from './github-action-policy.ts';

const rationale = z.string().trim().min(1).max(2000);
export const evidenceDigest = z.string().regex(/^[0-9a-f]{64}$/);
const common = { reason: rationale, candidateDigest: evidenceDigest };
export const dependencyDecision = z.discriminatedUnion('kind', [
  z.strictObject({ ...common, kind: z.literal('KEEP_DEPENDENCY') }),
  z.strictObject({
    ...common,
    kind: z.literal('SECURITY_REVIEW'),
    finding: z.enum(['cleared', 'escalate']),
    report: evidenceDigest,
  }),
  z.strictObject({
    ...common,
    kind: z.literal('TRUSTED_PR'),
    number: githubId,
    headSha: githubSha,
    checks: z
      .array(
        z.strictObject({
          name: z.string().trim().min(1).max(200),
          appId: githubId,
        }),
      )
      .min(1)
      .max(100),
    attested: z.literal(true),
  }),
]);
export type DependencyDecision = z.infer<typeof dependencyDecision>;
