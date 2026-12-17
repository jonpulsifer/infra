import { createHash } from 'node:crypto';
import { z } from 'zod';
import { githubSha } from './github-action-policy.ts';
import type { GithubRepositorySession } from './github-app.ts';

export class GithubBrokerDenied extends Error {
  override name = 'GithubBrokerDenied';
}

export function requireGithub(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new GithubBrokerDenied(reason);
}

export const gitRefPath = (branch: string) =>
  `/git/ref/heads/${branch.split('/').map(encodeURIComponent).join('/')}`;

export async function readGithubRef(
  api: GithubRepositorySession,
  branch: string,
) {
  const ref = z
    .object({
      ref: z.literal(`refs/heads/${branch}`),
      object: z.object({ type: z.literal('commit'), sha: githubSha }),
    })
    .parse(await api.request(gitRefPath(branch)));
  return ref.object.sha;
}

const MAX_BYTES = 128 * 1024;
const treeSchema = z.object({
  sha: githubSha,
  truncated: z.literal(false),
  tree: z.array(
    z.object({
      path: z.string(),
      type: z.string(),
      mode: z.string(),
      sha: githubSha,
      size: z.number().optional(),
    }),
  ),
});

/** Resolve paths through immutable Git objects; never follow symlinks, submodules or download URLs. */
export async function readPinnedGithubFile(
  api: GithubRepositorySession,
  pin: { base: string; revision: string; paths: readonly string[] },
  path: string,
) {
  requireGithub(
    pin.paths.includes(path) && /(^|\/)(AGENTS|SKILL)\.md$/.test(path),
    'file is not explicitly trusted',
  );
  const tip = await readGithubRef(api, pin.base);
  if (tip !== pin.revision) {
    const comparison = z
      .object({
        status: z.literal('ahead'),
        merge_base_commit: z.object({ sha: z.literal(pin.revision) }),
      })
      .safeParse(
        await api.request(`/compare/${pin.revision}...${tip}?per_page=1`),
      );
    requireGithub(
      comparison.success,
      'pinned revision is no longer on the trusted base',
    );
  }
  const commit = z
    .object({
      sha: z.literal(pin.revision),
      tree: z.object({ sha: githubSha }),
    })
    .parse(await api.request(`/git/commits/${pin.revision}`));
  let sha = commit.tree.sha;
  const parts = path.split('/');
  for (const [index, part] of parts.entries()) {
    const tree = treeSchema.parse(await api.request(`/git/trees/${sha}`));
    requireGithub(tree.sha === sha, 'unexpected tree');
    const entry = tree.tree.find((item) => item.path === part);
    requireGithub(entry, 'trusted path is absent');
    const last = index === parts.length - 1;
    requireGithub(
      last
        ? entry.type === 'blob' &&
            entry.mode === '100644' &&
            entry.size !== undefined &&
            entry.size <= MAX_BYTES
        : entry.type === 'tree' && entry.mode === '040000',
      'trusted path is not a regular document',
    );
    sha = entry.sha;
  }
  const blob = z
    .object({
      sha: z.literal(sha),
      size: z.number().int().min(0).max(MAX_BYTES),
      encoding: z.literal('base64'),
      content: z.string().max(MAX_BYTES * 2),
    })
    .parse(await api.request(`/git/blobs/${sha}`));
  const bytes = Buffer.from(blob.content, 'base64');
  const digest = createHash('sha1')
    .update(`blob ${bytes.length}\0`)
    .update(bytes)
    .digest('hex');
  requireGithub(
    bytes.length === blob.size && digest === sha && !bytes.includes(0),
    'invalid trusted blob',
  );
  return {
    kind: 'trusted-file' as const,
    path,
    base: pin.base,
    revision: pin.revision,
    blobSha: sha,
    content: new TextDecoder('utf-8', { fatal: true }).decode(bytes),
  };
}
