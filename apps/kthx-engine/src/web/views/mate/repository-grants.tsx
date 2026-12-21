import { FolderGit2, RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { RepoSearch } from '../../components/repo-picker.tsx';
import { Button } from '../../ui/button.tsx';
import { api } from './lib/api.ts';
import type {
  AgentDefinition,
  GithubPreset,
  GithubRepoPolicyEntry,
} from './lib/types.ts';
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
  limit,
  allowedPresets,
  fallback = [],
}: {
  value: GithubRepoPolicyEntry[];
  onChange(value: GithubRepoPolicyEntry[]): void;
  busy: boolean;
  limit?: number;
  allowedPresets?: readonly GithubPreset[];
  fallback?: readonly string[];
}) {
  const [query, setQuery] = useState('');
  const [owner, setOwner] = useState('');
  const [scope, setScope] = useState<'All' | 'Selected' | 'Not selected'>(
    'All',
  );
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
  const names = new Set(
    result ? available.keys() : fallback.map((name) => name.toLowerCase()),
  );
  const selected = new Map(
    value.map((entry) => [entry.repo.toLowerCase(), entry]),
  );
  const all = [...new Set([...names, ...selected.keys()])].sort();
  const owners = [...new Set(all.map((name) => name.split('/')[0]!))];
  const terms = query.toLowerCase().trim().split(/\s+/);
  const choices = all.filter(
    (name) =>
      (!owner || name.startsWith(`${owner}/`)) &&
      (scope === 'All' || selected.has(name) === (scope === 'Selected')) &&
      terms.every((term) => name.includes(term)),
  );
  function presets(assignable = true) {
    return githubPresets(assignable).map((option) =>
      allowedPresets && !allowedPresets.includes(option.value)
        ? { ...option, disabled: true }
        : option,
    );
  }
  function assign(name: string, preset: string) {
    const entry = selected.get(name);
    if (!preset) {
      onChange(value.filter((row) => row !== entry));
      return;
    }
    const choice = presets(names.has(name)).find(
      (p) => p.value === preset && !p.disabled,
    );
    if (!choice || entry?.preset === choice.value) return;
    const next = { repo: name, preset: choice.value };
    onChange(
      entry
        ? value.map((row) => (row === entry ? next : row))
        : [...value, next],
    );
  }
  return (
    <div
      role="group"
      aria-label="GitHub repository access"
      className="min-w-0 overflow-hidden rounded-xl border bg-card text-sm"
    >
      <div className="flex flex-wrap items-center gap-2 bg-linear-to-r from-brand/10 to-transparent px-3 py-2">
        <FolderGit2 aria-hidden="true" className="size-4 text-primary" />
        <strong className="font-medium">
          {value.length}
          {limit ? ` of ${limit}` : null} selected
        </strong>
        <span className="text-xs text-muted-foreground">
          {loading ? 'Checking GitHub…' : `${names.size} available`}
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
      <div className="space-y-2 p-2">
        <RepoSearch value={query} onChange={setQuery} count={choices.length} />
        <div className="flex flex-wrap items-center gap-1">
          {(['All', 'Selected', 'Not selected'] as const).map((item) => (
            <Button
              type="button"
              size="xs"
              key={item}
              variant={scope === item ? 'secondary' : 'ghost'}
              aria-pressed={scope === item}
              onClick={() => setScope(item)}
            >
              {item}
            </Button>
          ))}
          {(owners.length > 1 || owner) && (
            <select
              aria-label="Repository owner"
              className="ml-auto h-8 max-w-full rounded-lg border bg-background px-2 text-xs"
              value={owner}
              onChange={(e) => setOwner(e.target.value)}
            >
              <option value="">All owners</option>
              {owners.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>
      <ul className="max-h-80 divide-y overflow-y-auto border-t">
        {choices.map((name) => {
          const repo = available.get(name);
          const entry = selected.get(name);
          const assignable = names.has(name);
          const locked =
            busy ||
            loading ||
            (!entry &&
              (!assignable || (limit !== undefined && value.length >= limit)));
          return (
            <li
              key={name}
              className="flex flex-wrap items-center gap-2 px-3 py-2 has-checked:bg-brand/5 hover:bg-muted"
            >
              <label className="flex min-w-0 flex-1 basis-40 cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  className="accent-primary"
                  checked={!!entry}
                  disabled={locked}
                  onChange={(e) => assign(name, e.target.checked ? 'read' : '')}
                />
                <span className="min-w-0">
                  <span className="block break-all font-mono text-xs">
                    {name}
                  </span>
                  {repo && !result?.fallback && (
                    <span className="block break-all text-xs text-muted-foreground">
                      {repo.private ? 'Private' : 'Public'} ·{' '}
                      {repo.defaultBranch}
                    </span>
                  )}
                  {!assignable && !loading && (
                    <span className="text-xs text-destructive">
                      {error || result?.fallback
                        ? 'Not verified'
                        : 'Not in installation'}
                    </span>
                  )}
                </span>
              </label>
              <label className="ml-auto max-w-full">
                <span className="sr-only">GitHub access for {name}</span>
                <select
                  className="h-8 w-32 max-w-full rounded-lg border bg-background px-2 text-xs"
                  aria-label={`GitHub access for ${name}`}
                  value={entry?.preset ?? ''}
                  disabled={locked}
                  onChange={(e) => assign(name, e.target.value)}
                >
                  <option value="">No access</option>
                  {presets(assignable)
                    .filter((p) => !p.disabled || p.value === entry?.preset)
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
              </label>
            </li>
          );
        })}
        {!loading && !choices.length && (
          <li className="p-3 text-center text-xs text-muted-foreground">
            {result?.configured === false
              ? 'GitHub App is not connected.'
              : !all.length
                ? 'No repositories available. Check the GitHub App installation and refresh.'
                : scope === 'Selected' && !value.length
                  ? 'No repositories selected.'
                  : 'No repositories match these filters.'}
          </li>
        )}
      </ul>
      <details className="border-t px-3 py-2 text-xs text-muted-foreground">
        <summary className="cursor-pointer">Compare permissions</summary>
        {presets().map(
          (p) =>
            !p.disabled &&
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
