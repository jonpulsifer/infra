import {
  Boxes,
  Hammer,
  MessageSquare,
  Rocket,
  Search,
  Server,
  Settings,
} from 'lucide-react';
import { createContext, useEffect, useRef, useState } from 'react';
import type {
  AppRowView,
  BuildListItem,
  DeployLedgerItem,
  TargetListItem,
} from '../../commands/views.ts';
import { command } from '../client.ts';
import { visibleSettings } from '../settings-path.ts';

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '../ui/dialog.tsx';
import { Kbd } from '../ui/kbd.tsx';
import { cn } from '../ui/utils.ts';
import type { Thread } from '../views/mate/lib/types.ts';

export const OpenPalette = createContext<(() => void) | null>(null);

export interface PaletteItem {
  readonly id: string;
  readonly group: string;
  readonly label: string;
  readonly searchText?: string;
  readonly hint?: string;
  readonly path: string;
}

export interface PaletteCatalogue {
  readonly apps: readonly AppRowView[];
  readonly builds: readonly BuildListItem[];
  readonly deploys: readonly DeployLedgerItem[];
  readonly targets: readonly TargetListItem[];
  readonly buckets?: readonly string[];
  readonly registries?: readonly string[];
  readonly threads?: readonly Thread[];
}

const VERBS: readonly PaletteItem[] = [
  { id: 'go:/', group: 'Go to', label: 'Overview', path: '/overview' },
  {
    id: 'go:/mate',
    group: 'Go to',
    label: 'New chat',
    hint: 'Chat',
    path: '/mate',
  },
  { id: 'go:/agents', group: 'Go to', label: 'Agents', path: '/agents' },
  { id: 'go:/apps', group: 'Go to', label: 'Apps', path: '/apps' },
  {
    id: 'go:/apps/new',
    group: 'Go to',
    label: 'New App',
    hint: 'Create an App',
    path: '/apps/new',
  },
  { id: 'go:/builds', group: 'Go to', label: 'Builds', path: '/builds' },
  { id: 'go:/sources', group: 'Go to', label: 'Sources', path: '/sources' },
  {
    id: 'go:/artifacts',
    group: 'Go to',
    label: 'Artifacts',
    path: '/artifacts',
  },
  { id: 'go:/deploys', group: 'Go to', label: 'Deploys', path: '/deploys' },
  {
    id: 'go:/datastores',
    group: 'Go to',
    label: 'Datastores',
    path: '/datastores',
  },
  {
    id: 'go:/functions',
    group: 'Go to',
    label: 'Functions',
    path: '/functions',
  },
  {
    id: 'go:/cli',
    group: 'Go to',
    label: 'CLI',
    hint: 'Developer',
    path: '/developer/cli',
  },
  {
    id: 'go:/sdk',
    group: 'Go to',
    label: 'SDK',
    hint: 'Developer',
    path: '/developer/sdk',
  },
  {
    id: 'go:/mcp',
    group: 'Go to',
    label: 'MCP',
    hint: 'Developer',
    path: '/developer/mcp',
  },
];

export function paletteItems(
  catalogue: PaletteCatalogue | null,
  isAdmin = true,
  canManageAgents = isAdmin,
  settingsOwner = isAdmin,
  chatAdmin = settingsOwner,
  superAdmin = settingsOwner,
  crewOwner = settingsOwner,
): readonly PaletteItem[] {
  const verbs: PaletteItem[] = [
    ...VERBS.filter((item) => {
      if (item.path === '/agents') return canManageAgents;
      return isAdmin || item.path !== '/apps/new';
    }),
    ...visibleSettings(settingsOwner, chatAdmin, superAdmin, crewOwner).map(
      ({ id, label, keywords, group }) => ({
        id: `go:/settings/${id}`,
        group: 'Settings',
        label,
        searchText: `settings ${group} ${keywords}`,
        path: `/settings/${id}`,
      }),
    ),
  ];
  if (settingsOwner) {
    for (const [kind, label, names] of [
      ['buckets', 'Source buckets', catalogue?.buckets],
      ['registries', 'Artifact registries', catalogue?.registries],
      ['builders', 'Builders', []],
    ] as const) {
      const path = `/settings/build/${kind}`;
      verbs.push({
        id: `go:${path}`,
        group: 'Settings',
        label,
        path,
        hint: 'Build infrastructure',
        searchText: kind === 'registries' ? 'registry' : 'build',
      });
      for (const name of names ?? []) {
        const link = `${path}/${encodeURIComponent(name)}`;
        verbs.push({
          id: `go:${link}`,
          group: 'Settings',
          label: name,
          hint: label,
          path: link,
        });
      }
    }
  }
  if (catalogue === null) return verbs;
  return [
    ...verbs,
    ...catalogue.apps.map((row): PaletteItem => {
      if (row.kind === 'site') {
        return {
          id: row.key,
          group: 'Apps',
          label: row.site.name,
          hint: URL.parse(row.site.url)?.hostname ?? row.site.url,
          searchText: row.site.url,
          path: `/sites/${row.site.name}`,
        };
      }
      const { app } = row;
      return {
        id: `app:${app.id}`,
        group: 'Apps',
        label: app.name,
        hint: app.vessel ? `${app.vessel}/${app.target}` : app.target,
        path: `/apps/${app.id}`,
      };
    }),
    ...(catalogue.threads ?? []).map((thread) => ({
      id: `mate:${thread.id}`,
      group: 'Chat',
      label: thread.title || 'Untitled thread',
      hint: thread.profile,
      searchText: `${thread.summary ?? ''} ${thread.spaceId ?? ''}`,
      path: `/mate/${encodeURIComponent(thread.id)}`,
    })),
    ...catalogue.deploys.map((deploy) => ({
      id: `deploy:${deploy.id}`,
      group: 'Deploys',
      label: `#${deploy.id} ${deploy.app}`,
      hint: `${deploy.component} · ${deploy.commit}`,
      path: `/deploys/${deploy.id}`,
    })),
    ...catalogue.builds.map((build) => ({
      id: `build:${build.id}`,
      group: 'Builds',
      label: `#${build.id} ${build.app}`,
      hint: `${build.component} · ${build.commit}`,
      path: `/builds/${build.id}`,
    })),
    ...(settingsOwner ? catalogue.targets : []).map((target) => ({
      id: `target:${target.id}`,
      group: 'Targets',
      label: `${target.vessel}/${target.adapter}`,
      hint: 'Deployment targets',
      path: `/settings/targets/${encodeURIComponent(target.id)}`,
    })),
  ];
}

function rank(haystack: string, needle: string): number {
  const text = haystack.toLowerCase();
  const direct = text.indexOf(needle);
  if (direct !== -1) return direct;
  let at = 0;
  for (const character of needle) {
    const next = text.indexOf(character, at);
    if (next === -1) return -1;
    at = next + 1;
  }
  return 1_000 + at;
}

function settingsRank(text: string, needle: string) {
  const haystack = text.toLowerCase();
  const exact = haystack.indexOf(needle);
  if (exact !== -1) return exact;
  return needle.split(/\s+/).every((word) => haystack.includes(word))
    ? 500
    : -1;
}

const SHOWN = 12;

export function filterPalette(
  items: readonly PaletteItem[],
  query: string,
): readonly PaletteItem[] {
  const needle = query.trim().toLowerCase();
  if (needle === '') return items.slice(0, SHOWN);
  return items
    .map((item) => ({
      item,
      exactApp:
        item.group === 'Apps' &&
        (item.label.toLowerCase() === needle ||
          (item.id.startsWith('site:') &&
            (item.hint?.toLowerCase() === needle ||
              item.searchText?.toLowerCase() === needle))),
      score:
        item.group === 'Settings' && item.id.startsWith('go:/settings/')
          ? settingsRank(`${item.label} ${item.searchText ?? ''}`, needle)
          : rank(
              `${item.label} ${item.hint ?? ''} ${item.searchText ?? ''}`,
              needle,
            ),
    }))
    .filter(({ score }) => score !== -1)
    .sort(
      (left, right) =>
        Number(right.exactApp) - Number(left.exactApp) ||
        left.score - right.score,
    )
    .slice(0, SHOWN)
    .map(({ item }) => item);
}

const GROUP_ICON: Record<string, typeof Boxes> = {
  Chat: MessageSquare,
  Apps: Boxes,
  Builds: Hammer,
  Deploys: Rocket,
  Targets: Server,
  Settings,
};

export function metaKeyGlyph(): string {
  if (typeof navigator === 'undefined') return 'Ctrl';
  const platform = `${navigator.platform ?? ''} ${navigator.userAgent ?? ''}`;
  return /Mac|iPhone|iPad/.test(platform) ? '⌘' : 'Ctrl';
}

export function CommandPalette({
  isAdmin = true,
  canManageAgents = false,
  settingsOwner = isAdmin,
  chatAdmin = settingsOwner,
  superAdmin = settingsOwner,
  crewOwner = settingsOwner,
  settingsOnly = false,
  onNavigate,
  open,
  onOpenChange: setOpen,
  threads,
}: {
  readonly isAdmin?: boolean;
  readonly canManageAgents?: boolean;
  readonly settingsOwner?: boolean;
  readonly chatAdmin?: boolean;
  readonly superAdmin?: boolean;
  readonly crewOwner?: boolean;
  readonly settingsOnly?: boolean;
  readonly onNavigate: (path: string) => void;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly threads: readonly Thread[];
}) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [catalogue, setCatalogue] = useState<PaletteCatalogue | null>(null);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setActive(0);
  }, [open]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setOpen(!open);
      }
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [open, setOpen]);

  useEffect(() => {
    if (!open) {
      setCatalogue(null);
      return;
    }
    if (catalogue !== null) return;
    let live = true;
    void Promise.all([
      (async () => {
        if (settingsOnly) return [];
        const rows: AppRowView[] = [];
        let after: string | undefined;
        do {
          const page = await command('listAppRows', { after, limit: 200 });
          if (!page.ok) break;
          rows.push(...page.value.rows);
          after = page.value.next ?? undefined;
        } while (live && after !== undefined);
        return rows;
      })(),
      settingsOnly ? null : command('listBuilds', { limit: 25 }),
      settingsOnly ? null : command('listAllDeploys', { limit: 25 }),
      settingsOwner ? command('listTargets', {}) : null,
      settingsOwner ? command('listSourceBuckets', {}) : null,
      settingsOwner ? command('listArtifactRegistries', {}) : null,
    ])
      .then(([apps, builds, deploys, targets, buckets, registries]) => {
        if (!live) return;
        setCatalogue({
          apps,
          builds: builds?.ok ? builds.value.builds : [],
          deploys: deploys?.ok ? deploys.value.deploys : [],
          targets: targets?.ok ? targets.value.targets : [],
          buckets: buckets?.ok ? buckets.value.buckets : [],
          registries: registries?.ok
            ? registries.value.registries.map((row) => row.namespace)
            : [],
        });
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [open, catalogue, settingsOwner, settingsOnly]);

  const items = paletteItems(
    { apps: [], builds: [], deploys: [], targets: [], ...catalogue, threads },
    isAdmin,
    canManageAgents,
    settingsOwner,
    chatAdmin,
    superAdmin,
    crewOwner,
  );
  const shown = filterPalette(
    settingsOnly
      ? items.filter(
          (item) => item.group === 'Settings' || item.group === 'Targets',
        )
      : items,
    query,
  );
  const prompt = settingsOnly
    ? 'Search settings'
    : 'Search settings, sessions, apps, deploys and builds';
  const selected = shown[Math.min(active, shown.length - 1)];
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      queueMicrotask(() => inputRef.current?.focus());
    }
  }, [open]);

  const choose = (item: PaletteItem | undefined) => {
    if (item === undefined) return;
    setOpen(false);
    onNavigate(item.path);
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        showCloseButton={false}
        aria-label="Command palette"
        className="top-[12vh] translate-y-0 gap-0 overflow-hidden p-0 sm:max-w-xl"
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown') {
            event.preventDefault();
            setActive((index) => Math.min(index + 1, shown.length - 1));
          } else if (event.key === 'ArrowUp') {
            event.preventDefault();
            setActive((index) => Math.max(index - 1, 0));
          } else if (event.key === 'Enter') {
            event.preventDefault();
            choose(selected);
          }
        }}
      >
        <DialogTitle className="sr-only">Command palette</DialogTitle>
        <DialogDescription className="sr-only">{prompt}</DialogDescription>
        <div className="flex items-center gap-2 border-b border-border px-3.5 py-3">
          <Search
            aria-hidden="true"
            className="size-4 shrink-0 text-muted-foreground"
          />
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActive(0);
            }}
            aria-label={prompt}
            placeholder={`${prompt}…`}
            className="w-full bg-transparent text-sm outline-none placeholder:text-muted-foreground"
          />
          <Kbd>Esc</Kbd>
        </div>
        <ul className="max-h-[50vh] overflow-y-auto py-1">
          {shown.length === 0 ? (
            <li className="px-3.5 py-6 text-center text-sm text-muted-foreground">
              Nothing matches “{query}”.
            </li>
          ) : (
            shown.map((item, index) => {
              const Icon = GROUP_ICON[item.group];
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    aria-current={item === selected ? 'true' : undefined}
                    onMouseEnter={() => setActive(index)}
                    onClick={() => choose(item)}
                    className={cn(
                      'flex w-full items-center gap-2.5 px-3.5 py-2 text-left',
                      item === selected
                        ? 'bg-accent text-accent-foreground'
                        : 'text-muted-foreground',
                    )}
                  >
                    {Icon ? (
                      <Icon
                        aria-hidden="true"
                        className="size-3.5 shrink-0 text-muted-foreground"
                      />
                    ) : (
                      <span aria-hidden="true" className="size-3.5" />
                    )}
                    <span className="truncate text-sm font-medium">
                      {item.label}
                    </span>
                    {item.hint ? (
                      <span className="truncate font-mono text-xs text-muted-foreground">
                        {item.hint}
                      </span>
                    ) : null}
                    <span className="ml-auto shrink-0 text-xs text-muted-foreground">
                      {item.group}
                    </span>
                  </button>
                </li>
              );
            })
          )}
        </ul>
      </DialogContent>
    </Dialog>
  );
}
