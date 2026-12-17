import { z } from 'zod';
import type { GithubApp } from './github-app.ts';
import { readPinnedGithubFile } from './github-repository-trust.ts';
import { type RepoSourceReader, sourcePaths } from './repo-source.ts';

const identity = z.object({
  id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  full_name: z.string(),
});

/** Server-side only: fixed read permissions and no token crosses this adapter. */
export function githubRepoSourceReader(app: GithubApp): RepoSourceReader {
  return {
    inspect: (pin, expectedId) =>
      app.withRepositorySession(pin.repo, { contents: 'read' }, async (api) => {
        const repo = identity.parse(await api.request(''));
        if (
          repo.full_name.toLowerCase() !== pin.repo ||
          (expectedId !== undefined && expectedId !== repo.id)
        )
          throw new Error('Repository identity changed');
        const paths = sourcePaths(pin);
        const files = new Map<string, string>();
        for (const path of paths) {
          const document = await readPinnedGithubFile(
            api,
            { ...pin, paths },
            path,
          );
          files.set(path, document.content);
        }
        return { repositoryId: repo.id, files };
      }),
  };
}
