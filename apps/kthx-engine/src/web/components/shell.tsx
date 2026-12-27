import {
  Bot,
  Boxes,
  ChartNoAxesCombined,
  ChevronRight,
  Code,
  Database,
  Hammer,
  Layers,
  LayoutDashboard,
  ListFilter,
  LogOut,
  MessageSquarePlus,
  Rocket,
  Search,
  Settings,
  Sparkles,
  Star,
  Terminal,
  WifiOff,
  X,
  Zap,
} from 'lucide-react';
import type { ComponentType, ReactNode } from 'react';
import {
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { Principal } from '../../commands/types.ts';
import { type AppListItem, isInFlight } from '../../commands/views.ts';
import { PRODUCT_NAME } from '../brand.ts';
import { isReconnecting, onConnectionChange } from '../connection-status.ts';
import { memberView } from '../impersonation.ts';
import { useRead } from '../poll.ts';
import { isAdminPrincipal, isSettingsOwner } from '../role.ts';
import { canSeeChatAdministration } from '../settings-path.ts';
import { Avatar, AvatarFallback } from '../ui/avatar.tsx';
import { Button } from '../ui/button.tsx';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '../ui/collapsible.tsx';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu.tsx';
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSkeleton,
  SidebarProvider,
  SidebarSeparator,
  SidebarTrigger,
  useSidebar,
} from '../ui/sidebar.tsx';
import { Timestamp } from '../ui/timestamp.tsx';
import { ToastHost } from '../ui/toast.tsx';
import { cn } from '../ui/utils.ts';
import { MemberBanner } from '../views/auth/impersonation.tsx';
import { DefaultAgent } from '../views/mate/default-agent.tsx';
import { isAutomationThread } from '../views/mate/lib/admin.ts';
import { useRailSessions } from '../views/mate/lib/sessions-store.ts';
import { defaultSpaces } from '../views/mate/lib/spaces.ts';
import type { Thread } from '../views/mate/lib/types.ts';
import { SessionMenu } from '../views/mate/session-menu.tsx';
import { Breadcrumbs } from './breadcrumbs.tsx';
import {
  CommandPalette,
  metaKeyGlyph,
  OpenPalette,
} from './command-palette.tsx';
import { RexMark } from './identity.tsx';
import { PullMark } from './pull-mark.tsx';
import { Roflcopter } from './roflcopter.tsx';
import {
  AppsSummaryBadge,
  appsSummary,
  SessionIcon,
  sessionStatusWord,
  UsageDot,
  type UsageLight,
} from './status.tsx';

interface RailDestination {
  readonly key: string;
  readonly label: string;
  readonly icon: ComponentType<{ className?: string }>;
  readonly path: string;
  readonly roots: readonly string[];
}

export const WORKSPACE: readonly (RailDestination & {
  readonly platform?: boolean;
})[] = [
  {
    key: 'overview',
    label: 'Overview',
    icon: LayoutDashboard,
    path: '/overview',
    roots: ['/', '/overview'],
  },
  {
    key: 'apps',
    platform: true,
    label: 'Apps',
    icon: Boxes,
    path: '/apps',
    roots: ['/apps', '/sites'],
  },
  {
    key: 'agents',
    label: 'Agents',
    icon: Bot,
    path: '/agents',
    roots: ['/agents', '/mate/automations'],
  },
  {
    key: 'analytics',
    label: 'Analytics',
    icon: ChartNoAxesCombined,
    path: '/mate/analytics',
    roots: ['/mate/analytics'],
  },
  {
    key: 'terminal',
    label: 'Terminal',
    icon: RexMark,
    path: '/terminal',
    roots: ['/terminal'],
  },
  {
    key: 'deploys',
    platform: true,
    label: 'Deploys',
    icon: Rocket,
    path: '/deploys',
    roots: ['/deploys'],
  },
  {
    key: 'supply-chain',
    platform: true,
    label: 'Supply chain',
    icon: Hammer,
    path: '/builds',
    roots: ['/builds', '/sources', '/artifacts'],
  },
  {
    key: 'datastores',
    platform: true,
    label: 'Datastores',
    icon: Database,
    path: '/datastores',
    roots: ['/datastores'],
  },
  {
    key: 'functions',
    platform: true,
    label: 'Functions',
    icon: Zap,
    path: '/functions',
    roots: ['/functions'],
  },
];

export const DEVELOPER: readonly RailDestination[] = [
  {
    key: 'cli',
    label: 'CLI',
    icon: Terminal,
    path: '/developer/cli',
    roots: ['/developer/cli'],
  },
  {
    key: 'sdk',
    label: 'SDK',
    icon: Code,
    path: '/developer/sdk',
    roots: ['/developer/sdk'],
  },
  {
    key: 'mcp',
    label: 'MCP',
    icon: Bot,
    path: '/developer/mcp',
    roots: ['/developer/mcp'],
  },
];

export const FOOTER_SETTINGS: RailDestination = {
  key: 'settings',
  label: 'Settings',
  icon: Settings,
  path: '/settings/account',
  roots: ['/settings', '/targets', '/repos', '/storage'],
};

function followLink(navigate: (path: string) => void) {
  return (event: React.MouseEvent<HTMLElement>) => {
    const href = event.currentTarget.getAttribute('href');
    if (!href) return;
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    event.preventDefault();
    navigate(href);
  };
}

function under(path: string, root: string): boolean {
  if (root === '/') return path === '/';
  return path === root || path.startsWith(`${root}/`);
}

function specificity(path: string, roots: readonly string[]): number {
  let best = -1;
  for (const root of roots) {
    if (under(path, root)) best = Math.max(best, root.length);
  }
  return best;
}

export function activeKey(
  path: string,
  candidates: readonly {
    readonly key: string;
    readonly roots: readonly string[];
  }[],
): string | undefined {
  let winner: string | undefined;
  let best = -1;
  for (const candidate of candidates) {
    const score = specificity(path, candidate.roots);
    if (score > best) {
      best = score;
      winner = candidate.key;
    }
  }
  return winner;
}

function initials(displayName: string): string {
  const parts = displayName.trim().split(/\s+/).filter(Boolean);
  return (
    parts.length > 1
      ? `${parts[0]![0]}${parts.at(-1)![0]}`
      : (parts[0]?.slice(0, 2) ?? 'OP')
  ).toUpperCase();
}

function AccountMenu({
  principal,
  version,
  themeControl,
  onNavigate,
  onSignOut,
}: {
  readonly principal: Principal;
  readonly version: string | null;
  readonly themeControl: ReactNode;
  readonly onNavigate: (path: string) => void;
  readonly onSignOut: () => void;
}) {
  const { state, inMobileSheet } = useSidebar();
  const collapsed = state === 'collapsed' && !inMobileSheet;
  const [open, setOpen] = useState(false);
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`Account: ${principal.displayName}`}
          className={cn(
            'flex min-w-0 flex-1 items-center gap-3 rounded-lg p-1.5 text-left text-sm font-medium transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground data-[state=open]:bg-sidebar-accent',
            collapsed && 'justify-center',
          )}
        >
          <span className="relative shrink-0">
            <Avatar className="rounded-lg ring-1 ring-brand/25">
              <AvatarFallback className="rounded-lg bg-brand/15 font-mono text-xs font-semibold text-brand">
                {initials(principal.displayName)}
              </AvatarFallback>
            </Avatar>
          </span>
          <span
            className={cn('min-w-0 flex-1 truncate', collapsed && 'hidden')}
          >
            {principal.displayName}
          </span>
        </button>
      </DropdownMenuTrigger>
      {open ? (
        <DropdownMenuContent side="top" align="start" className="w-56">
          <DropdownMenuLabel className="truncate font-normal">
            Signed in as{' '}
            <span className="font-medium text-foreground">
              {principal.displayName}
            </span>
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          {themeControl}
          {version && (
            <DropdownMenuLabel className="font-normal text-muted-foreground">
              Version
              <span
                className="block break-all font-mono text-xs"
                title={`${PRODUCT_NAME} ${version}`}
              >
                {version}
              </span>
            </DropdownMenuLabel>
          )}
          {(themeControl || version) && <DropdownMenuSeparator />}
          {(
            [
              ['Account', '/settings/account'],
              ['My assistant', '/settings/mate'],
              ...(isSettingsOwner(principal)
                ? [['Agent tokens', '/settings/identity'] as const]
                : []),
            ] as const
          ).map(([label, path]) => (
            <DropdownMenuItem key={path} asChild>
              <a
                href={path}
                onClick={followLink((next) => {
                  setOpen(false);
                  onNavigate(next);
                })}
              >
                {label}
              </a>
            </DropdownMenuItem>
          ))}
          <DropdownMenuItem variant="destructive" onSelect={onSignOut}>
            <LogOut aria-hidden="true" />
            {memberView ? 'Stop impersonating' : 'Sign out'}
          </DropdownMenuItem>
        </DropdownMenuContent>
      ) : null}
    </DropdownMenu>
  );
}

const SESSION_FILTERS = [
  {
    label: 'Quick filters',
    options: [
      { key: 'favourite', label: 'Favourites only' },
      { key: 'live', label: 'Live only' },
    ],
  },
  {
    label: 'Include',
    options: [
      { key: 'active', label: 'Unarchived' },
      { key: 'archived', label: 'Archived' },
      { key: 'conversation', label: 'Conversations' },
      { key: 'external', label: 'Discord' },
      { key: 'automation', label: 'Automations' },
    ],
  },
] as const;
const DEFAULT_FILTERS = {
  active: true,
  archived: false,
  conversation: true,
  external: false,
  automation: false,
  favourite: false,
  live: false,
  grouped: false,
  space: '',
  query: '',
};

function sessionSpace(thread: Thread) {
  if (thread.spaceId) return `#${thread.spaceId}`;
  if (thread.source) return thread.source === 'discord' ? 'Discord' : 'Slack';
  if (thread.visibility === 'household') return 'Household';
  if (
    thread.visibility === 'space' ||
    thread.memberCount ||
    thread.role === 'viewer' ||
    thread.role === 'editor'
  )
    return 'Shared';
  return 'Private';
}

function filterSessions(
  threads: readonly Thread[],
  spaces: readonly string[],
  filters: typeof DEFAULT_FILTERS,
) {
  const query = filters.query.trim().toLowerCase();
  const groups = new Map<string, Thread[]>();
  for (const name of ['Private', ...spaces.map((id) => `#${id}`)])
    groups.set(name, []);
  const matches: Thread[] = [];
  for (const thread of threads) {
    if (thread.source && !filters.external) continue;
    const name = sessionSpace(thread);
    if (!groups.has(name)) groups.set(name, []);
    if (
      !filters[thread.archived ? 'archived' : 'active'] ||
      !filters[isAutomationThread(thread) ? 'automation' : 'conversation'] ||
      (filters.favourite && !thread.favourite) ||
      (filters.live && sessionPriority(thread) === 2)
    )
      continue;
    if (
      query &&
      ![
        thread.title,
        thread.summary,
        thread.profile,
        name,
        ...(thread.pullLinks ?? []).map((url) => `#${url.split('/').pop()}`),
        ...(thread.pullLinks ?? []),
      ].some((value) => value?.toLowerCase().includes(query))
    )
      continue;
    groups.get(name)!.push(thread);
    matches.push(thread);
  }
  const sessions = filters.space
    ? (groups.get(filters.space) ?? [])
    : filters.grouped
      ? [...groups.values()].flat()
      : matches;
  return { groups, sessions };
}

const SESSION_BATCH = 24;

function sessionPriority(thread: Thread): number {
  if (thread.state === 'running' || thread.state === 'queued') return 0;
  if ((thread.callPeers?.length ?? 0) > 0) return 1;
  return 2;
}

function sortSessions(threads: readonly Thread[]): readonly Thread[] {
  return [...threads].sort((left, right) => {
    return (
      Number(Boolean(right.favourite)) - Number(Boolean(left.favourite)) ||
      sessionPriority(left) - sessionPriority(right) ||
      Date.parse(right.updatedAt) - Date.parse(left.updatedAt)
    );
  });
}

function sessionDetail(thread: Thread): string {
  const parts = [sessionStatusWord(thread)];
  if (thread.profile) parts.push(thread.profile);
  return parts.join(' · ');
}

function useRailApps(): {
  readonly apps: readonly AppListItem[] | undefined;
  readonly loading: boolean;
} {
  const read = useRead([['listApps', {}]], (listed) =>
    listed?.[0].apps.some((app) => isInFlight(app.phase)) ? 3_000 : 20_000,
  );
  return {
    apps: read.type === 'success' ? read.value[0].apps : undefined,
    loading: read.type === 'loading',
  };
}

function AppSidebarContents({
  path,
  principal,
  apps,
  allSessions,
  spaces,
  sessionsLoading,
  crewAdmin,
  canUseTerminal,
  canManageAgents,
  usage,
  usageLabel,
  usageTitle,
  version,
  themeControl,
  onSignOut,
  onNavigate,
  onSearch,
}: {
  readonly path: string;
  readonly principal: Principal;
  readonly apps: readonly AppListItem[] | undefined;
  readonly spaces: readonly string[];
  readonly allSessions: readonly Thread[];
  readonly sessionsLoading: boolean;
  readonly crewAdmin: boolean;
  readonly canUseTerminal: boolean;
  readonly canManageAgents: boolean;
  readonly usage: UsageLight | null;
  readonly usageLabel: string | null;
  readonly usageTitle: string;
  readonly version: string | null;
  readonly themeControl: ReactNode;
  readonly onSignOut: () => void;
  readonly onSearch: () => void;
  readonly onNavigate: (path: string) => void;
}) {
  const { state, inMobileSheet, setOpen, setOpenMobile } = useSidebar();
  const collapsed = state === 'collapsed' && !inMobileSheet;
  const [searchModifier] = useState(metaKeyGlyph);

  const [sessionFilters, setSessionFilters] = useState(DEFAULT_FILTERS);
  const [searchOpen, setSearchOpen] = useState(false);
  const searchInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (searchOpen) searchInput.current?.focus();
  }, [searchOpen]);
  const [filterMenuOpen, setFilterMenuOpen] = useState(false);
  const [sessionLimit, setSessionLimit] = useState(SESSION_BATCH);
  const sessionScroll = useRef<HTMLUListElement>(null);
  const sessionEnd = useRef<HTMLLIElement>(null);
  const [platformOpen, setPlatformOpen] = useState(false);
  const navigateAndClose = (destination: string) => {
    setOpenMobile(false);
    onNavigate(destination);
  };

  const { groups, sessions: matchingSessions } = useMemo(
    () => filterSessions(allSessions, spaces, sessionFilters),
    [allSessions, spaces, sessionFilters],
  );
  const filtered = Object.entries(DEFAULT_FILTERS).some(
    ([key, value]) =>
      sessionFilters[key as keyof typeof DEFAULT_FILTERS] !== value,
  );
  const grouped = sessionFilters.grouped && !sessionFilters.space && !collapsed;
  function changeFilters(patch: Partial<typeof DEFAULT_FILTERS>) {
    setSessionFilters((current) => ({ ...current, ...patch }));
    setSessionLimit(SESSION_BATCH);
    if (sessionScroll.current) sessionScroll.current.scrollTop = 0;
  }
  const visibleSessions = matchingSessions.slice(0, sessionLimit);
  const hasMoreSessions =
    !sessionsLoading && matchingSessions.length > sessionLimit;
  useEffect(() => {
    const root = sessionScroll.current;
    if (!root || collapsed || sessionsLoading) return;

    const children = Array.from(root.children);
    const rows = children.filter((child) =>
      child.hasAttribute('data-session-row'),
    );
    let frame: number | undefined;
    let faded: Element[] = [];
    const scheduleFade = () => {
      if (frame !== undefined) return;
      frame = requestAnimationFrame(() => {
        frame = undefined;
        const next: Element[] = [];
        if (
          root.clientHeight &&
          root.scrollHeight - root.clientHeight - root.scrollTop > 1
        ) {
          const top = root.getBoundingClientRect().top + root.clientTop;
          const bottom = top + root.clientHeight;
          let firstBelow = 0;
          let end = rows.length;
          while (firstBelow < end) {
            const mid = (firstBelow + end) >>> 1;
            if (rows[mid]!.getBoundingClientRect().top < bottom)
              firstBelow = mid + 1;
            else end = mid;
          }
          for (let i = firstBelow - 1; i >= 0 && next.length < 2; i--) {
            const row = rows[i]!;
            if (row.getBoundingClientRect().bottom <= top) break;
            next.push(row);
          }
        }
        if (
          faded.length === next.length &&
          faded.every((row, i) => row === next[i])
        )
          return;
        for (const row of faded) row.removeAttribute('data-session-fade');
        next[0]?.setAttribute('data-session-fade', 'last');
        next[1]?.setAttribute('data-session-fade', 'previous');
        faded = next;
      });
    };
    root.addEventListener('scroll', scheduleFade, { passive: true });
    const resize = new ResizeObserver(scheduleFade);
    resize.observe(root);
    for (const child of children) resize.observe(child);
    scheduleFade();
    return () => {
      root.removeEventListener('scroll', scheduleFade);
      resize.disconnect();
      if (frame !== undefined) cancelAnimationFrame(frame);
      for (const row of faded) row.removeAttribute('data-session-fade');
    };
  }, [collapsed, grouped, matchingSessions, sessionLimit, sessionsLoading]);

  useEffect(() => {
    const root = sessionScroll.current;
    const end = sessionEnd.current;
    if (!hasMoreSessions || !root || !end) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) {
          observer.disconnect();
          setSessionLimit(sessionLimit + SESSION_BATCH);
        }
      },
      { root, rootMargin: '0px 0px 112px' },
    );
    observer.observe(end);
    return () => observer.disconnect();
  }, [hasMoreSessions, sessionLimit, sessionFilters]);

  const sessionEntries = visibleSessions.map((session) => ({
    key: `mate:${session.id}`,
    roots: [`/mate/${encodeURIComponent(session.id)}`, `/mate/${session.id}`],
  }));
  const winner = activeKey(path, [
    { key: 'mate:new', roots: ['/mate'] },
    { key: 'mate:sessions', roots: ['/mate/sessions'] },
    ...sessionEntries,
    ...WORKSPACE,
    ...DEVELOPER,
    FOOTER_SETTINGS,
  ]);
  const appsMeta = appsSummary(apps);
  const platform = WORKSPACE.filter((item) => item.platform);
  const platformActive = [...platform, ...DEVELOPER].some(
    (item) => item.key === winner,
  );
  const expanded = platformOpen && !collapsed;
  const platformTrigger = (
    <SidebarMenuButton
      aria-label="Platform"
      title={`Apps: ${appsMeta.detail}`}
      aria-description={`Apps: ${appsMeta.detail}`}
      isActive={platformActive && !expanded}
      className="group gap-1.5"
      icon={<Layers className="size-4" />}
      badge={
        <>
          <AppsSummaryBadge summary={appsMeta} />
          <ChevronRight className="size-3.5 shrink-0 motion-safe:transition-transform motion-safe:duration-200 group-data-[state=open]:rotate-90" />
        </>
      }
    >
      Platform
    </SidebarMenuButton>
  );
  function platformLink({
    key,
    label,
    icon: Icon,
    path: destination,
  }: RailDestination) {
    return (
      <SidebarMenuItem key={key}>
        <a
          href={destination}
          onClick={followLink(navigateAndClose)}
          aria-current={winner === key ? 'page' : undefined}
          className="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus:bg-sidebar-accent focus:text-sidebar-accent-foreground aria-[current=page]:bg-sidebar-accent aria-[current=page]:font-semibold aria-[current=page]:text-sidebar-accent-foreground"
        >
          <Icon className="size-4" />
          {label}
        </a>
      </SidebarMenuItem>
    );
  }

  return (
    <>
      <SidebarHeader>
        <div
          className={cn(
            'flex items-center gap-2',
            collapsed && 'flex-col gap-1.5',
            inMobileSheet && 'pr-10',
          )}
        >
          <div className="flex min-w-0 flex-1">
            <DefaultAgent header />
            {!collapsed && (
              <span className="ml-2 self-center font-mono text-lg font-bold tracking-tight">
                CREW<span className="text-brand">_</span>
              </span>
            )}
          </div>
          <Button
            variant="ghost"
            size="icon"
            title={`Search (${searchModifier} K)`}
            aria-label="Search"
            aria-keyshortcuts="Meta+K Control+K"
            onClick={() => {
              setOpenMobile(false);
              onSearch();
            }}
          >
            <Search className="size-4" />
          </Button>
          {!inMobileSheet && <SidebarTrigger />}
        </div>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton
              isActive={winner === 'mate:new'}
              tooltip="New chat"
              aria-label="New chat"
              href="/mate"
              onClick={followLink(navigateAndClose)}
              icon={<MessageSquarePlus aria-hidden="true" className="size-4" />}
              className={cn(
                'border',
                winner === 'mate:new'
                  ? 'border-border bg-sidebar-accent text-sidebar-accent-foreground'
                  : 'border-dashed border-sidebar-border hover:border-solid hover:border-border',
              )}
            >
              New chat
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>

      <SidebarContent className="[scrollbar-width:none]">
        <SidebarGroup className="shrink-0">
          <SidebarGroupLabel
            id="rail-group-crew"
            trailing={
              usage || usageLabel ? (
                <span
                  title={usageTitle || 'Session usage'}
                  className="inline-flex items-center gap-1.5 font-mono text-[10.5px] tabular-nums text-muted-foreground"
                >
                  {usage ? <UsageDot usage={usage} /> : null}
                  {usageLabel ? <span>{usageLabel}</span> : null}
                </span>
              ) : null
            }
          >
            Crew
          </SidebarGroupLabel>
          <SidebarGroupContent aria-labelledby="rail-group-crew">
            <SidebarMenu>
              {WORKSPACE.filter(
                (item) =>
                  !item.platform &&
                  (item.key !== 'agents' ||
                    canManageAgents ||
                    (isAdminPrincipal(principal) && crewAdmin)) &&
                  (item.key !== 'analytics' ||
                    (isAdminPrincipal(principal) && crewAdmin)) &&
                  (item.key !== 'terminal' || canUseTerminal),
              ).map(({ key, label, path: destination, icon: Icon }) => (
                <SidebarMenuItem key={key}>
                  <SidebarMenuButton
                    isActive={winner === key}
                    tooltip={label}
                    aria-label={label}
                    href={
                      key === 'agents' && !canManageAgents
                        ? '/mate/automations'
                        : destination
                    }
                    onClick={followLink(navigateAndClose)}
                    icon={<Icon className="size-4" />}
                  >
                    {label}
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))}
              <SidebarMenuItem>
                <Collapsible
                  open={expanded}
                  onOpenChange={(open) => {
                    if (open && collapsed) setOpen(true);
                    setPlatformOpen(open);
                  }}
                >
                  <CollapsibleTrigger asChild>
                    {platformTrigger}
                  </CollapsibleTrigger>
                  <CollapsibleContent className="overflow-hidden duration-200 [--radix-accordion-content-height:var(--radix-collapsible-content-height)] motion-safe:data-open:animate-accordion-down motion-safe:data-closed:animate-accordion-up">
                    <SidebarMenu className="ml-4 w-auto border-l border-brand/25 pl-2">
                      {platform.map(platformLink)}
                      {DEVELOPER.map(platformLink)}
                    </SidebarMenu>
                  </CollapsibleContent>
                </Collapsible>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
        <SidebarSeparator />
        <SidebarGroup className="min-h-fit flex-1">
          <SidebarGroupLabel
            id="rail-group-sessions"
            trailing={
              !collapsed && (
                <div className="flex items-center gap-1">
                  {filtered && (
                    <button
                      type="button"
                      className="rounded px-1 text-xs font-medium text-primary hover:bg-sidebar-accent"
                      aria-label="Reset session filters"
                      title="Reset session filters"
                      onClick={() => changeFilters(DEFAULT_FILTERS)}
                    >
                      {matchingSessions.length} ×
                    </button>
                  )}
                  <button
                    type="button"
                    aria-label="Find in sessions"
                    aria-expanded={searchOpen}
                    className="rounded p-1 hover:bg-sidebar-accent max-md:grid max-md:size-11 max-md:place-items-center"
                    onClick={() => {
                      if (searchOpen) changeFilters({ query: '' });
                      setSearchOpen(!searchOpen);
                    }}
                  >
                    <Search className="size-4" />
                  </button>
                  <DropdownMenu
                    modal={false}
                    open={filterMenuOpen}
                    onOpenChange={setFilterMenuOpen}
                  >
                    <DropdownMenuTrigger asChild>
                      <button
                        type="button"
                        aria-label="Filter sessions"
                        className={cn(
                          'rounded p-1 hover:bg-sidebar-accent max-md:grid max-md:size-11 max-md:place-items-center',
                          filtered && 'bg-sidebar-accent text-primary',
                        )}
                      >
                        <ListFilter className="size-4" />
                      </button>
                    </DropdownMenuTrigger>
                    {filterMenuOpen && (
                      <DropdownMenuContent
                        side={inMobileSheet ? 'bottom' : 'right'}
                        align={inMobileSheet ? 'end' : 'start'}
                        className="w-56 max-h-[var(--radix-dropdown-menu-content-available-height)] overflow-y-auto"
                      >
                        {SESSION_FILTERS.map((section) => (
                          <Fragment key={section.label}>
                            <DropdownMenuLabel>
                              {section.label}
                            </DropdownMenuLabel>
                            {section.options.map(({ key, label }) => (
                              <DropdownMenuCheckboxItem
                                key={key}
                                checked={sessionFilters[key]}
                                onCheckedChange={(checked) =>
                                  changeFilters({ [key]: checked })
                                }
                                onSelect={(e) => e.preventDefault()}
                              >
                                {label}
                              </DropdownMenuCheckboxItem>
                            ))}
                            <DropdownMenuSeparator />
                          </Fragment>
                        ))}
                        <DropdownMenuCheckboxItem
                          checked={grouped}
                          onCheckedChange={(grouped) =>
                            changeFilters({ grouped, space: '' })
                          }
                          onSelect={(e) => e.preventDefault()}
                        >
                          Group by space
                        </DropdownMenuCheckboxItem>
                        <DropdownMenuLabel>Space</DropdownMenuLabel>
                        <DropdownMenuCheckboxItem
                          checked={!sessionFilters.space}
                          onCheckedChange={() => changeFilters({ space: '' })}
                        >
                          All spaces
                        </DropdownMenuCheckboxItem>
                        {[...groups].map(([name, items]) => (
                          <DropdownMenuCheckboxItem
                            key={name}
                            checked={sessionFilters.space === name}
                            onCheckedChange={(checked) =>
                              changeFilters({ space: checked ? name : '' })
                            }
                          >
                            <span className="truncate">{name}</span>
                            <span className="ml-auto text-xs tabular-nums text-muted-foreground">
                              {items.length}
                            </span>
                          </DropdownMenuCheckboxItem>
                        ))}
                      </DropdownMenuContent>
                    )}
                  </DropdownMenu>
                </div>
              )
            }
          >
            <a
              href="/mate/sessions"
              onClick={followLink(navigateAndClose)}
              aria-label="All sessions"
              aria-current={winner === 'mate:sessions' ? 'page' : undefined}
              className="hover:underline aria-[current=page]:text-foreground"
            >
              All sessions
            </a>
          </SidebarGroupLabel>
          <SidebarGroupContent
            className="flex-1"
            aria-labelledby="rail-group-sessions"
          >
            {!collapsed && searchOpen && (
              <input
                ref={searchInput}
                type="search"
                className="mx-1 mb-1 min-w-0 rounded-md border border-border bg-background px-2 py-1 text-xs"
                placeholder="Title, summary, agent, PR…"
                aria-label="Search sessions"
                value={sessionFilters.query}
                onChange={(e) => changeFilters({ query: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    changeFilters({ query: '' });
                    setSearchOpen(false);
                  }
                }}
              />
            )}
            {!collapsed && sessionFilters.space && (
              <button
                type="button"
                aria-label={`Clear ${sessionFilters.space} filter`}
                className="mx-1 mb-1 flex items-center justify-between gap-1 rounded-md bg-sidebar-accent px-2 py-1 text-xs text-primary"
                onClick={() => changeFilters({ space: '' })}
              >
                <span className="truncate">{sessionFilters.space}</span>
                <X className="size-3" />
              </button>
            )}
            <div className="relative min-h-16 flex-1">
              <SidebarMenu
                ref={sessionScroll}
                className={cn(
                  'absolute inset-0 overflow-y-auto [scrollbar-width:none]',
                  !collapsed && 'rail-session-list',
                )}
              >
                {!sessionsLoading && !visibleSessions.length && (
                  <SidebarMenuItem className="p-2 text-xs text-muted-foreground">
                    No sessions match these filters
                  </SidebarMenuItem>
                )}
                {sessionsLoading ? (
                  Array.from({ length: 3 }, (_, index) => (
                    <SidebarMenuItem key={index}>
                      <SidebarMenuSkeleton className="h-7" />
                    </SidebarMenuItem>
                  ))
                ) : (
                  <>
                    {visibleSessions.map((session, index) => {
                      const name = sessionSpace(session);
                      const heading =
                        grouped &&
                        (index === 0 ||
                          sessionSpace(visibleSessions[index - 1]!) !== name);
                      const label = session.title || 'Untitled session';
                      const detail = sessionDetail(session);
                      const pull = session.pullLinks?.[0];
                      const pullCount = session.pullLinks?.length ?? 0;
                      const age = !collapsed && (
                        <Timestamp
                          compact
                          at={session.updatedAt}
                          className="ml-auto shrink-0 text-[10px] font-normal tabular-nums text-muted-foreground"
                        />
                      );
                      return (
                        <Fragment key={session.id}>
                          {heading && (
                            <li>
                              <button
                                type="button"
                                className="flex w-full items-center justify-between gap-2 rounded px-2 py-1 text-xs font-medium text-muted-foreground hover:bg-sidebar-accent hover:text-foreground"
                                aria-label={`Show only ${name}`}
                                onClick={() => changeFilters({ space: name })}
                              >
                                <span className="truncate">{name}</span>
                                <span className="tabular-nums">
                                  {groups.get(name)?.length}
                                </span>
                              </button>
                            </li>
                          )}
                          <SidebarMenuItem data-session-row={session.id}>
                            <SidebarMenuButton
                              isActive={winner === `mate:${session.id}`}
                              tooltip={label}
                              className={cn(
                                'h-7 text-xs max-md:min-h-11',
                                !collapsed && 'pr-8 max-md:pr-11',
                                pull && !collapsed && 'h-auto min-h-7 py-1',
                              )}
                              aria-label={`${label}, ${detail}${session.favourite ? ', favourite' : ''}${session.spaceId ? `, #${session.spaceId}` : ''}${pullCount ? `, ${pullCount} linked pull requests` : ''}`}
                              href={`/mate/${encodeURIComponent(session.id)}`}
                              onClick={followLink(navigateAndClose)}
                              icon={<SessionIcon thread={session} />}
                              badge={
                                !grouped &&
                                !sessionFilters.space &&
                                !pull &&
                                session.spaceId ? (
                                  <SidebarMenuBadge className="max-w-16 truncate text-sidebar-foreground/80">
                                    #{session.spaceId}
                                  </SidebarMenuBadge>
                                ) : null
                              }
                            >
                              <span className="flex items-center gap-1">
                                {session.favourite && (
                                  <Star
                                    aria-hidden="true"
                                    className="size-3 shrink-0 fill-current"
                                  />
                                )}
                                <span className="truncate">{label}</span>
                                {!pull && age}
                              </span>
                              {pull && (
                                <span
                                  aria-hidden="true"
                                  className="flex items-center gap-1 truncate font-mono text-[10px] font-normal text-sidebar-foreground/80 [&>span]:opacity-60"
                                >
                                  <PullMark
                                    state={session.pullStates?.[pull]}
                                  />
                                  #{pull.split('/').pop()}
                                  {pullCount > 1 && ` +${pullCount - 1}`}
                                  {age}
                                </span>
                              )}
                            </SidebarMenuButton>
                            {!collapsed && (
                              <SessionMenu
                                thread={session}
                                onNavigate={navigateAndClose}
                              />
                            )}
                          </SidebarMenuItem>
                        </Fragment>
                      );
                    })}
                  </>
                )}
                {hasMoreSessions && (
                  <li
                    ref={sessionEnd}
                    aria-hidden="true"
                    className="h-px shrink-0"
                  />
                )}
              </SidebarMenu>
            </div>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>
      <SidebarFooter
        className={cn('items-center bg-brand/5', !collapsed && 'flex-row')}
      >
        <AccountMenu
          principal={principal}
          version={version}
          themeControl={themeControl}
          onNavigate={navigateAndClose}
          onSignOut={onSignOut}
        />
        <a
          aria-current={winner === FOOTER_SETTINGS.key ? 'page' : undefined}
          title={FOOTER_SETTINGS.label}
          aria-label={FOOTER_SETTINGS.label}
          href={FOOTER_SETTINGS.path}
          onClick={followLink(navigateAndClose)}
          className="relative grid size-8 max-md:size-11 shrink-0 place-items-center rounded-lg text-brand transition-colors hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring aria-[current=page]:bg-sidebar-accent"
        >
          <Settings aria-hidden="true" className="size-[18px]" />
          {usage?.fallback && (
            <UsageDot usage={usage} className="absolute top-0 right-0" />
          )}
        </a>
      </SidebarFooter>
    </>
  );
}

export function AppShell({
  path,
  principal,
  version = null,
  apps: appsProp,
  sessions: sessionsProp,
  mateUsage: mateUsageProp,
  onNavigate,
  onSignOut,
  themeControl,
  children,
}: {
  readonly path: string;
  readonly principal: Principal;
  readonly version?: string | null;
  readonly apps?: readonly AppListItem[];
  readonly sessions?: readonly Thread[];
  readonly mateUsage?: UsageLight | null;
  readonly onNavigate: (path: string) => void;
  readonly onSignOut: () => void;
  readonly themeControl: ReactNode;
  readonly children: ReactNode;
}) {
  const reconnecting = useSyncExternalStore(
    onConnectionChange,
    isReconnecting,
    isReconnecting,
  );
  const [palette, setPalette] = useState<'all' | 'settings' | null>(null);
  const fetchedApps = useRailApps();
  const apps = appsProp ?? fetchedApps.apps;
  const fetchedSessions = useRailSessions(sessionsProp === undefined);
  const allSessions = useMemo(
    () => sortSessions(sessionsProp ?? fetchedSessions.threads),
    [sessionsProp, fetchedSessions.threads],
  );
  const sessionsLoading =
    sessionsProp === undefined &&
    fetchedSessions.web === 'loading' &&
    fetchedSessions.threads.length === 0;
  const usage: UsageLight | null =
    mateUsageProp !== undefined
      ? mateUsageProp
      : fetchedSessions.me
        ? {
            turnsToday: fetchedSessions.me.turnsToday,
            fallback: fetchedSessions.me.fallback,
          }
        : null;

  const activeSessionsCount = allSessions.filter(
    (s) =>
      s.state === 'running' ||
      s.state === 'queued' ||
      (s.callPeers?.length ?? 0) > 0,
  ).length;
  const usageLabel =
    activeSessionsCount > 0
      ? `${activeSessionsCount} live`
      : usage?.turnsToday !== undefined
        ? `${usage.turnsToday} today`
        : allSessions.length > 0
          ? `${allSessions.length}`
          : null;
  const usageTitle = [
    usage?.turnsToday !== undefined ? `${usage.turnsToday} turns today` : null,
    activeSessionsCount > 0 ? `${activeSessionsCount} running` : null,
    usage?.fallback ? 'Fallback routing active' : null,
  ]
    .filter(Boolean)
    .join(' · ');

  const isChat =
    (path === '/mate' || path.startsWith('/mate/')) &&
    path !== '/mate/sessions' &&
    path !== '/mate/analytics' &&
    path !== '/mate/workflows' &&
    !under(path, '/mate/automations');
  const chatAdmin = canSeeChatAdministration(
    fetchedSessions,
    isSettingsOwner(principal),
  );
  const isTerminal = path === '/terminal';
  const fixedViewport = isChat || isTerminal;
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!isChat || !viewport) return;
    const style = document.documentElement.style;
    function reset() {
      style.removeProperty('--chat-height');
      style.removeProperty('--chat-top');
    }
    const sync = () => {
      if (viewport.scale !== 1) {
        reset();
        return;
      }
      style.setProperty('--chat-height', `${viewport.height}px`);
      style.setProperty('--chat-top', `${viewport.offsetTop}px`);
    };
    sync();
    viewport.addEventListener('resize', sync);
    viewport.addEventListener('scroll', sync);
    return () => {
      viewport.removeEventListener('resize', sync);
      viewport.removeEventListener('scroll', sync);
      reset();
    };
  }, [isChat]);

  return (
    <SidebarProvider
      className={cn(
        fixedViewport && 'h-dvh overflow-hidden',
        isChat &&
          'max-md:fixed max-md:inset-x-0 max-md:top-[var(--chat-top,0px)] max-md:h-[var(--chat-height,100dvh)] max-md:min-h-0',
      )}
    >
      <Sidebar>
        <AppSidebarContents
          path={path}
          principal={principal}
          apps={apps}
          allSessions={allSessions}
          spaces={fetchedSessions.me?.spaces ?? defaultSpaces}
          sessionsLoading={sessionsLoading}
          canManageAgents={fetchedSessions.me?.canManageAgents === true}
          crewAdmin={fetchedSessions.me?.person.admin === true}
          canUseTerminal={
            !!fetchedSessions.me?.rexHost &&
            isAdminPrincipal(principal) &&
            fetchedSessions.me?.canManageAgents === true &&
            fetchedSessions.me?.person.superAdmin === true
          }
          usage={usage}
          usageLabel={usageLabel}
          usageTitle={usageTitle}
          version={version}
          onSignOut={onSignOut}
          onSearch={() => setPalette('all')}
          themeControl={themeControl}
          onNavigate={onNavigate}
        />
      </Sidebar>

      <SidebarInset
        className={fixedViewport ? 'min-h-0 overflow-hidden' : undefined}
      >
        <MemberBanner name={principal.displayName} />
        <header
          className={cn(
            isChat && 'md:hidden [&:has(~main_[data-chat-header])]:hidden',
            !memberView && 'sticky top-0',
            'z-30 flex h-14 shrink-0 items-center gap-3 border-b border-border bg-background/95 px-3 backdrop-blur sm:px-6',
          )}
        >
          <SidebarTrigger className="size-11 md:hidden" />
          <Roflcopter flyover />
          <Breadcrumbs
            path={path}
            onNavigate={onNavigate}
            settingsOwner={isSettingsOwner(principal)}
            chatAdmin={chatAdmin}
            superAdmin={
              fetchedSessions.me
                ? !!fetchedSessions.me.person.superAdmin
                : isSettingsOwner(principal)
            }
            crewOwner={
              fetchedSessions.me
                ? !!fetchedSessions.me.person.owner
                : isSettingsOwner(principal)
            }
          />
          {WORKSPACE.some(
            (item) =>
              item.path === path &&
              item.key !== 'datastores' &&
              item.key !== 'overview',
          ) && (
            <Button
              size="sm"
              variant="outline"
              className="ml-auto border-brand/30 bg-brand/10 text-brand"
              onClick={() => onNavigate('/mate')}
            >
              <Sparkles aria-hidden="true" />
              Ask Crew
            </Button>
          )}
        </header>
        {reconnecting ? (
          <div
            role="status"
            className="flex items-center gap-2 border-b border-border bg-muted/60 px-4 py-1.5 text-xs text-muted-foreground sm:px-6"
          >
            <WifiOff aria-hidden="true" className="size-3.5 shrink-0" />
            <span>Disconnected, retrying…</span>
          </div>
        ) : null}
        <main
          className={cn(
            'flex min-h-0 min-w-0 flex-1 flex-col',
            isTerminal && 'overflow-y-auto',
          )}
        >
          <OpenPalette.Provider value={() => setPalette('settings')}>
            {children}
          </OpenPalette.Provider>
        </main>
      </SidebarInset>

      <CommandPalette
        settingsOwner={isSettingsOwner(principal)}
        chatAdmin={chatAdmin}
        superAdmin={
          fetchedSessions.me
            ? !!fetchedSessions.me.person.superAdmin
            : isSettingsOwner(principal)
        }
        crewOwner={
          fetchedSessions.me
            ? !!fetchedSessions.me.person.owner
            : isSettingsOwner(principal)
        }
        canManageAgents={fetchedSessions.me?.canManageAgents === true}
        isAdmin={isAdminPrincipal(principal)}
        onNavigate={onNavigate}
        open={palette !== null}
        settingsOnly={palette === 'settings'}
        onOpenChange={(open) => setPalette(open ? 'all' : null)}
        threads={allSessions}
      />
      <ToastHost />
    </SidebarProvider>
  );
}
