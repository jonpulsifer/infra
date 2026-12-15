import {
  Bot,
  Boxes,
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
  Server,
  Settings,
  Sparkles,
  Star,
  Terminal,
  WifiOff,
  Zap,
} from 'lucide-react';
import type { ComponentType, ReactNode } from 'react';
import {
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
import { useRead } from '../poll.ts';
import { isAdminPrincipal } from '../role.ts';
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
import { ToastHost } from '../ui/toast.tsx';
import { cn } from '../ui/utils.ts';
import { isAutomationThread } from '../views/mate/lib/admin.ts';
import { useRailSessions } from '../views/mate/lib/sessions-store.ts';
import type { Thread } from '../views/mate/lib/types.ts';
import { Breadcrumbs } from './breadcrumbs.tsx';
import { CommandPalette, metaKeyGlyph } from './command-palette.tsx';
import { Octopus, RexMark } from './identity.tsx';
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
import { Wordmark } from './wordmark.tsx';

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
    path: '/settings/mate/agents',
    roots: ['/settings/mate/agents', '/mate/automations'],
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
  {
    key: 'targets',
    platform: true,
    label: 'Targets',
    icon: Server,
    path: '/targets',
    roots: ['/targets', '/repos', '/storage'],
  },
];

export const DEVELOPER: readonly RailDestination[] = [
  { key: 'cli', label: 'CLI', icon: Terminal, path: '/cli', roots: ['/cli'] },
  { key: 'sdk', label: 'SDK', icon: Code, path: '/sdk', roots: ['/sdk'] },
  { key: 'mcp', label: 'MCP', icon: Bot, path: '/mcp', roots: ['/mcp'] },
];

export const FOOTER_SETTINGS: RailDestination = {
  key: 'settings',
  label: 'Settings',
  icon: Settings,
  path: '/settings/connections',
  roots: ['/settings'],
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
            <Octopus className="absolute -right-1 -bottom-1 size-4 rounded bg-sidebar p-0.5" />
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
          {isAdminPrincipal(principal) && (
            <DropdownMenuItem asChild>
              <a
                href="/settings/identity"
                onClick={followLink((path) => {
                  setOpen(false);
                  onNavigate(path);
                })}
              >
                <Settings aria-hidden="true" />
                Agent tokens
              </a>
            </DropdownMenuItem>
          )}
          <DropdownMenuItem variant="destructive" onSelect={onSignOut}>
            <LogOut aria-hidden="true" />
            Sign out
          </DropdownMenuItem>
        </DropdownMenuContent>
      ) : null}
    </DropdownMenu>
  );
}

const SESSION_FILTERS = [
  { key: 'active', label: 'Unarchived' },
  { key: 'archived', label: 'Archived' },
  { key: 'conversation', label: 'Conversations' },
  { key: 'automation', label: 'Automations' },
] as const;
type SessionFilter = (typeof SESSION_FILTERS)[number]['key'];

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

  const [sessionFilters, setSessionFilters] = useState({
    active: true,
    archived: false,
    conversation: true,
    automation: false,
  });
  const [filterMenuOpen, setFilterMenuOpen] = useState(false);
  const [sessionLimit, setSessionLimit] = useState(SESSION_BATCH);
  const sessionScroll = useRef<HTMLUListElement>(null);
  const sessionEnd = useRef<HTMLLIElement>(null);
  const [platformOpen, setPlatformOpen] = useState(false);
  const navigateAndClose = (destination: string) => {
    setOpenMobile(false);
    onNavigate(destination);
  };

  const matchingSessions = useMemo(
    () =>
      allSessions.filter(
        (thread) =>
          sessionFilters[thread.archived ? 'archived' : 'active'] &&
          sessionFilters[
            isAutomationThread(thread) ? 'automation' : 'conversation'
          ],
      ),
    [allSessions, sessionFilters],
  );
  const changeSessionFilter = (key: SessionFilter, checked: boolean) => {
    setSessionFilters((filters) => ({ ...filters, [key]: checked }));
    setSessionLimit(SESSION_BATCH);
    if (sessionScroll.current) sessionScroll.current.scrollTop = 0;
  };
  const visibleSessions = matchingSessions.slice(0, sessionLimit);
  const hasMoreSessions =
    !sessionsLoading && matchingSessions.length > sessionLimit;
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
          )}
        >
          <a
            aria-label={`${PRODUCT_NAME} home`}
            href="/mate"
            onClick={followLink(navigateAndClose)}
            className={cn(
              'flex h-8 items-center rounded-md px-2 text-left transition-colors hover:bg-sidebar-accent/70',
              collapsed ? 'justify-center px-0' : 'min-w-0 flex-1',
            )}
          >
            <Octopus />
            {!collapsed && (
              <Wordmark
                setting="rail"
                className="ml-2 truncate font-display text-xl font-bold text-sidebar-foreground"
              />
            )}
          </a>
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

      <SidebarContent className="relative isolate [scrollbar-width:none]">
        {!collapsed && (
          <div
            aria-hidden="true"
            className="rail-reef pointer-events-none absolute inset-x-0 bottom-0 -z-10 h-[min(30dvh,16rem)]"
          />
        )}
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
                <DropdownMenu
                  modal={false}
                  open={filterMenuOpen}
                  onOpenChange={setFilterMenuOpen}
                >
                  <DropdownMenuTrigger asChild>
                    <button
                      type="button"
                      aria-label="Filter sessions"
                      className="rounded p-1 hover:bg-sidebar-accent"
                    >
                      <ListFilter className="size-4" />
                    </button>
                  </DropdownMenuTrigger>
                  {filterMenuOpen && (
                    <DropdownMenuContent
                      side={inMobileSheet ? 'bottom' : 'right'}
                      align={inMobileSheet ? 'end' : 'start'}
                    >
                      {SESSION_FILTERS.map(({ key, label }) => (
                        <DropdownMenuCheckboxItem
                          key={key}
                          checked={sessionFilters[key]}
                          onCheckedChange={(checked) =>
                            changeSessionFilter(key, checked)
                          }
                          onSelect={(event) => event.preventDefault()}
                        >
                          {label}
                        </DropdownMenuCheckboxItem>
                      ))}
                    </DropdownMenuContent>
                  )}
                </DropdownMenu>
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
              Sessions
            </a>
          </SidebarGroupLabel>
          <SidebarGroupContent
            className="flex-1"
            aria-labelledby="rail-group-sessions"
          >
            <div className="relative min-h-16 flex-1">
              <SidebarMenu
                ref={sessionScroll}
                className={cn(
                  'absolute inset-0 overflow-y-auto [scrollbar-width:none]',
                  !collapsed && 'rail-session-fade',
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
                    {visibleSessions.map((session) => {
                      const label = session.title || 'Untitled session';
                      const detail = sessionDetail(session);
                      const pull = session.pullLinks?.[0];
                      const pullCount = session.pullLinks?.length ?? 0;
                      return (
                        <SidebarMenuItem key={session.id}>
                          <SidebarMenuButton
                            isActive={winner === `mate:${session.id}`}
                            tooltip={label}
                            className={cn(
                              'h-7 text-xs',
                              pull && !collapsed && 'h-auto min-h-7 py-1',
                            )}
                            aria-label={`${label}, ${detail}${session.favourite ? ', favourite' : ''}${session.spaceId ? `, #${session.spaceId}` : ''}${pullCount ? `, ${pullCount} linked pull requests` : ''}`}
                            href={`/mate/${encodeURIComponent(session.id)}`}
                            onClick={followLink(navigateAndClose)}
                            icon={<SessionIcon thread={session} />}
                            badge={
                              !pull && session.spaceId ? (
                                <SidebarMenuBadge className="max-w-16 truncate">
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
                            </span>
                            {pull && (
                              <span
                                aria-hidden="true"
                                className="flex items-center gap-1 truncate font-mono text-[10px] font-normal text-muted-foreground/80 [&>span]:opacity-60"
                              >
                                <PullMark state={session.pullStates?.[pull]} />#
                                {pull.split('/').pop()}
                                {pullCount > 1 && ` +${pullCount - 1}`}
                              </span>
                            )}
                          </SidebarMenuButton>
                        </SidebarMenuItem>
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
          href={
            isAdminPrincipal(principal)
              ? FOOTER_SETTINGS.path
              : '/settings/mate'
          }
          onClick={followLink(navigateAndClose)}
          className="relative grid size-8 shrink-0 place-items-center rounded-lg text-brand transition-colors hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring aria-[current=page]:bg-sidebar-accent"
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
  const [paletteOpen, setPaletteOpen] = useState(false);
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
            dailyTurns: fetchedSessions.me.dailyTurns,
            unlimited: fetchedSessions.me.unlimited,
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
    !usage?.unlimited &&
    typeof usage?.dailyTurns === 'number' &&
    usage.dailyTurns > 0
      ? `${usage.turnsToday ?? 0}/${usage.dailyTurns}`
      : activeSessionsCount > 0
        ? `${activeSessionsCount} live`
        : allSessions.length > 0
          ? `${allSessions.length}`
          : null;
  const usageTitle = [
    usage?.unlimited
      ? `${usage.turnsToday ?? 0} turns today (unlimited)`
      : typeof usage?.dailyTurns === 'number' && usage.dailyTurns > 0
        ? `${usage.turnsToday ?? 0} of ${usage.dailyTurns} turns today`
        : null,
    activeSessionsCount > 0 ? `${activeSessionsCount} running` : null,
    usage?.fallback ? 'Fallback routing active' : null,
  ]
    .filter(Boolean)
    .join(' · ');

  const isChat =
    (path === '/mate' || path.startsWith('/mate/')) &&
    path !== '/mate/sessions' &&
    !under(path, '/mate/automations');
  const isTerminal = path === '/terminal';
  const fixedViewport = isChat || isTerminal;

  return (
    <SidebarProvider
      className={fixedViewport ? 'h-dvh overflow-hidden' : undefined}
    >
      <Sidebar>
        <AppSidebarContents
          path={path}
          principal={principal}
          apps={apps}
          allSessions={allSessions}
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
          onSearch={() => setPaletteOpen(true)}
          themeControl={themeControl}
          onNavigate={onNavigate}
        />
      </Sidebar>

      <SidebarInset
        className={fixedViewport ? 'min-h-0 overflow-hidden' : undefined}
      >
        <header
          className={cn(
            isChat && 'md:hidden [&:has(~main_[data-chat-header])]:hidden',
            'sticky top-0 z-30 flex h-14 shrink-0 items-center gap-3 border-b border-border bg-background/95 px-3 backdrop-blur sm:px-6',
          )}
        >
          <SidebarTrigger className="md:hidden" />
          <Roflcopter flyover />
          <Breadcrumbs path={path} onNavigate={onNavigate} />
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
          {children}
        </main>
      </SidebarInset>

      <CommandPalette
        isAdmin={isAdminPrincipal(principal)}
        onNavigate={onNavigate}
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        threads={allSessions}
      />
      <ToastHost />
    </SidebarProvider>
  );
}
