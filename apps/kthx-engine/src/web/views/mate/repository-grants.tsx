import { FolderGit2, Plus, RefreshCw, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { RepoSearch } from '../../components/repo-picker.tsx';
import { Button } from '../../ui/button.tsx';
import { api } from './lib/api.ts';
import type { AgentDefinition, GithubRepoPolicyEntry } from './lib/types.ts';
import { githubPresets } from './permission-options.tsx';

export function workspaceGrants(
  draft: AgentDefinition,
): GithubRepoPolicyEntry[] {
  if (draft.githubPolicy) return draft.githubPolicy.repos;
  return draft.repositories.map(({ name, access }) => ({
    repo: name,
    preset: access === 'read' ? 'read' : 'contribute',
  }));
}

export function workspacePatch(
  draft: AgentDefinition,
  repos: GithubRepoPolicyEntry[],
): Partial<AgentDefinition> {
  const previous = workspaceGrants(draft);
  return {
    githubPolicy: { mode: repos.length ? 'selected' : 'none', repos },
    repositories: repos.map(({ repo, preset }) => {
      const prior = draft.repositories.find((r) => r.name === repo);
      if (prior && previous.some((r) => r.repo === repo && r.preset === preset))
        return prior;
      return {
        name: repo,
        access:
          preset === 'read' || preset === 'custom' ? 'read' : 'read-write',
      };
    }),
  };
}

export function RepositoryGrants({
  value,
  onChange,
  busy,
  fallback = [],
}: {
  value: GithubRepoPolicyEntry[];
  onChange(value: GithubRepoPolicyEntry[]): void;
  busy: boolean;
  fallback?: readonly string[];
}) {
  const [query, setQuery] = useState('');
  const [revision, refresh] = useState(0);
  const [result, setResult] =
    useState<Awaited<ReturnType<typeof api.githubRepositories>>>();
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let active = true;
    setLoading(true);
    void api
      .githubRepositories(revision > 0)
      .then(
        (data) => {
          if (!active) return;
          setResult(data);
          setError(false);
        },
        () => {
          if (active) setError(true);
        },
      )
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [revision]);
  const available = new Map(
    result?.repositories.map((r) => [r.fullName.toLowerCase(), r]),
  );
  const names = [...new Set(result ? available.keys() : fallback)].sort();
  const selected = new Set(value.map((r) => r.repo.toLowerCase()));
  const choices = names.filter(
    (name) =>
      !selected.has(name.toLowerCase()) &&
      name.toLowerCase().includes(query.trim().toLowerCase()),
  );
  return (
    <div
      role="group"
      aria-label="GitHub repository access"
      className="min-w-0 overflow-hidden rounded-xl border bg-card text-sm"
    >
      <div className="flex items-center gap-2 bg-linear-to-r from-brand/10 to-transparent px-3 py-2">
        <FolderGit2 aria-hidden="true" className="size-4 text-primary" />
        <strong className="font-medium">{value.length} selected</strong>
        <span className="text-xs text-muted-foreground">
          {loading ? 'Checking GitHub…' : `${names.length} available`}
        </span>
        <Button
          type="button"
          className="ml-auto"
          variant="ghost"
          size="icon-sm"
          aria-label="Refresh repositories"
          disabled={busy || loading}
          onClick={() => refresh((n) => n + 1)}
        >
          <RefreshCw className={loading ? 'motion-safe:animate-spin' : ''} />
        </Button>
      </div>
      {error && (
        <p role="alert" className="px-3 py-2 text-xs text-destructive">
          GitHub discovery failed. Showing known repositories.
        </p>
      )}
      {result?.fallback && (
        <p role="status" className="px-3 py-2 text-xs text-muted-foreground">
          Discovery unavailable. Showing configured repositories only.
        </p>
      )}
      {value.length > 0 && (
        <ul className="max-h-64 divide-y overflow-y-auto border-b">
          {value.map((entry) => {
            const assignable = names.includes(entry.repo.toLowerCase());
            return (
              <li
                key={entry.repo}
                className="flex flex-wrap items-center gap-2 px-3 py-2"
              >
                <div className="min-w-0 flex-1 basis-36">
                  <span className="block break-all font-mono text-xs">
                    {entry.repo}
                  </span>
                  {!assignable && !loading && (
                    <span className="text-xs text-destructive">
                      Not in installation
                    </span>
                  )}
                </div>
                <select
                  className="h-8 max-w-full rounded-lg border bg-background px-2 text-xs"
                  aria-label={`GitHub access for ${entry.repo}`}
                  value={entry.preset}
                  disabled={busy || !assignable}
                  onChange={(event) => {
                    const choice = githubPresets().find(
                      (p) => p.value === event.target.value && !p.disabled,
                    );
                    if (choice)
                      onChange(
                        value.map((r) =>
                          r === entry
                            ? { repo: r.repo, preset: choice.value }
                            : r,
                        ),
                      );
                  }}
                >
                  {githubPresets()
                    .filter((p) => !p.disabled || p.value === entry.preset)
                    .map((p) => (
                      <option
                        key={p.value}
                        disabled={p.disabled}
                        value={p.value}
                        title={'note' in p ? p.note : undefined}
                      >
                        {p.title}
                      </option>
                    ))}
                </select>
                <Button
                  variant="ghost"
                  type="button"
                  size="icon-sm"
                  aria-label={`Remove ${entry.repo}`}
                  disabled={busy}
                  onClick={() => onChange(value.filter((r) => r !== entry))}
                >
                  <X />
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      <div className="m-2">
        <RepoSearch value={query} onChange={setQuery} count={choices.length} />
      </div>
      <ul className="max-h-56 overflow-y-auto px-1 pb-1">
        {choices.map((name) => {
          const repo = available.get(name);
          return (
            <li key={name}>
              <button
                type="button"
                disabled={busy || loading}
                aria-label={`Add ${name} with read access`}
                className="group flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left hover:bg-muted focus-visible:bg-muted disabled:opacity-60"
                onClick={() =>
                  onChange([...value, { repo: name, preset: 'read' }])
                }
              >
                <span className="sr-only">
                  GitHub access for {name}: No access
                </span>
                <span className="min-w-0 flex-1 break-all font-mono text-xs">
                  {name}
                </span>
                {repo && (
                  <span className="text-xs text-muted-foreground">
                    {repo.private ? 'Private' : 'Public'}
                  </span>
                )}
                <span className="flex items-center gap-1 text-xs font-medium text-primary">
                  <Plus className="size-3" />
                  Read
                </span>
              </button>
            </li>
          );
        })}
        {!loading && !choices.length && (
          <li className="p-3 text-center text-xs text-muted-foreground">
            {query
              ? 'No matching repositories.'
              : names.length
                ? 'All repositories selected.'
                : 'No repositories available.'}
          </li>
        )}
      </ul>
      <details className="border-t px-3 py-2 text-xs text-muted-foreground">
        <summary className="cursor-pointer">Compare permissions</summary>
        {githubPresets().map(
          (p) =>
            'note' in p && (
              <p key={p.value} className="mt-1">
                <b>{p.title}</b> · {p.note}
              </p>
            ),
        )}
      </details>
    </div>
  );
}
