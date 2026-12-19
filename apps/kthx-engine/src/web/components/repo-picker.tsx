import { Check, GitBranch, Search } from 'lucide-react';
import { useState } from 'react';
import type {
  GrantedRepositoryView,
  RepositoryOptionView,
} from '../../commands/views.ts';
import { Badge } from '../ui/badge.tsx';
import { cn } from '../ui/utils.ts';

export type RepositoryChoiceState = 'deploys' | 'connected' | 'grant-only';

export interface RepositoryChoice {
  readonly fullName: string;
  readonly defaultBranch: string;
  readonly cloneUrl: string;
  readonly state: RepositoryChoiceState;
}

const STATE_BADGE = {
  deploys: { tone: 'success', label: 'already deploys' },
  connected: { tone: 'accent', label: 'connected' },
  'grant-only': { tone: 'idle', label: 'connects on Deploy' },
} as const satisfies Record<
  RepositoryChoiceState,
  { tone: 'success' | 'accent' | 'idle'; label: string }
>;

export function repositoryChoices(
  connections: readonly RepositoryOptionView[],
  grant: readonly GrantedRepositoryView[],
): readonly RepositoryChoice[] {
  const rows = new Map<string, RepositoryChoice>();
  for (const repo of connections) {
    rows.set(repo.fullName, {
      fullName: repo.fullName,
      defaultBranch: repo.defaultBranch,
      cloneUrl: repo.cloneUrl,
      state: repo.alreadyDeploys ? 'deploys' : 'connected',
    });
  }
  for (const repo of grant) {
    if (rows.has(repo.fullName)) continue;
    rows.set(repo.fullName, {
      fullName: repo.fullName,
      defaultBranch: repo.defaultBranch,
      cloneUrl: repo.cloneUrl,
      state: 'grant-only',
    });
  }
  return [...rows.values()].sort((left, right) =>
    left.fullName.localeCompare(right.fullName),
  );
}

export function RepoSearch({
  value,
  onChange,
  count,
}: {
  value: string;
  onChange: (value: string) => void;
  count: number;
}) {
  return (
    <div className="relative min-w-0">
      <Search
        aria-hidden="true"
        className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
      />
      <input
        type="search"
        aria-label="Filter repositories"
        placeholder="Find owner/repository…"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.preventDefault();
        }}
        className="w-full min-w-0 rounded-xl border bg-background py-2 pl-9 pr-14 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
      />
      <span
        aria-live="polite"
        className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 rounded-md bg-muted px-1.5 text-xs tabular-nums text-muted-foreground"
      >
        {count}
      </span>
    </div>
  );
}

export function RepoPicker({
  repos,
  selected,
  onSelect,
}: {
  repos: readonly RepositoryChoice[];
  selected: string | null;
  onSelect: (repo: RepositoryChoice) => void;
}) {
  const [filter, setFilter] = useState('');
  const normalised = filter.trim().toLowerCase();

  const filtered = normalised
    ? repos.filter((repo) => repo.fullName.toLowerCase().includes(normalised))
    : repos;

  return (
    <div className="flex flex-col gap-2">
      <RepoSearch value={filter} onChange={setFilter} count={filtered.length} />

      <div className="flex max-h-80 flex-col gap-1 overflow-y-auto rounded-xl border border-border bg-card p-1.5">
        {filtered.length === 0 ? (
          <p className="px-2 py-4 text-center text-sm text-muted-foreground">
            {filter
              ? 'No repositories match that filter.'
              : 'GitHub grants this installation no repositories. Authorize GitHub, or add repositories to the App installation, from Settings → Repositories.'}
          </p>
        ) : (
          filtered.map((repo) => {
            const isSelected = selected === repo.fullName;
            const badge = STATE_BADGE[repo.state];
            return (
              <button
                key={repo.fullName}
                type="button"
                aria-pressed={isSelected}
                onClick={() => onSelect(repo)}
                className={cn(
                  'flex items-center gap-2.5 rounded-lg px-3 py-2 text-left transition-colors',
                  isSelected
                    ? 'border border-brand/30 bg-brand/10'
                    : 'border border-transparent hover:bg-secondary',
                )}
              >
                {isSelected ? (
                  <Check
                    aria-hidden="true"
                    className="size-4 shrink-0 text-primary"
                  />
                ) : (
                  <GitBranch
                    aria-hidden="true"
                    className="size-4 shrink-0 text-muted-foreground"
                  />
                )}
                <span className="min-w-0 flex-1">
                  <span className="block break-all font-mono text-sm">
                    {repo.fullName}
                  </span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {repo.defaultBranch}
                  </span>
                </span>
                <Badge tone={badge.tone} className="shrink-0">
                  {badge.label}
                </Badge>
              </button>
            );
          })
        )}
      </div>

      <p className="text-xs text-muted-foreground">
        Selecting reads the repository and writes nothing. Nothing is connected
        until you press Deploy.
      </p>
    </div>
  );
}
