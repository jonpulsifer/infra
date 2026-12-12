import {
  Bot,
  Boxes,
  ChevronDown,
  ChevronUp,
  Code,
  Database,
  Hammer,
  LayoutDashboard,
  LogOut,
  type LucideIcon,
  MessageSquarePlus,
  Rocket,
  Search,
  Server,
  Settings,
  Terminal,
  WifiOff,
  Zap,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { useId, useMemo, useState, useSyncExternalStore } from 'react';
import type { Principal } from '../../commands/types.ts';
import { type AppListItem, isInFlight } from '../../commands/views.ts';
import { PRODUCT_NAME } from '../brand.ts';
import { isReconnecting, onConnectionChange } from '../connection-status.ts';
import { useRead } from '../poll.ts';
import { isAdminPrincipal } from '../role.ts';
import { Avatar, AvatarFallback } from '../ui/avatar.tsx';
import { Separator } from '../ui/separator.tsx';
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
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip.tsx';
import { cn } from '../ui/utils.ts';
import { isAutomationThread } from '../views/mate/lib/admin.ts';
import { useRailSessions } from '../views/mate/lib/sessions-store.ts';
import type { Thread } from '../views/mate/lib/types.ts';
import { Breadcrumbs } from './breadcrumbs.tsx';
import { CommandPalette, metaKeyGlyph } from './command-palette.tsx';
import { PullMark } from './pull-mark.tsx';
import { Roflcopter } from './roflcopter.tsx';
import {
  AppsSummaryDot,
  appsSummary,
  SessionDot,
  sessionStatusWord,
  UsageDot,
  type UsageLight,
} from './status.tsx';
import { Wordmark } from './wordmark.tsx';

interface RailDestination {
  readonly key: string;
  readonly label: string;
  readonly icon: LucideIcon;
  readonly path: string;
  readonly roots: readonly string[];
}

export const WORKSPACE: readonly RailDestination[] = [
  {
    key: 'overview',
    label: 'Overview',
    icon: LayoutDashboard,
    path: '/overview',
    roots: ['/', '/overview'],
  },
  {
    key: 'apps',
    label: 'Apps',
    icon: Boxes,
    path: '/apps',
    roots: ['/apps', '/sites'],
  },
  {
    key: 'deploys',
    label: 'Deploys',
    icon: Rocket,
    path: '/deploys',
    roots: ['/deploys'],
  },
  {
    key: 'supply-chain',
    label: 'Supply chain',
    icon: Hammer,
    path: '/builds',
    roots: ['/builds', '/sources', '/artifacts'],
  },
  {
    key: 'datastores',
    label: 'Datastores',
    icon: Database,
    path: '/datastores',
    roots: ['/datastores'],
  },
  {
    key: 'functions',
    label: 'Functions',
    icon: Zap,
    path: '/functions',
    roots: ['/functions'],
  },
  {
    key: 'targets',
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

const RAIL_SESSIONS_CAP = 8;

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
  onNavigate,
  onSignOut,
}: {
  readonly principal: Principal;
  readonly onNavigate: (path: string) => void;
  readonly onSignOut: () => void;
}) {
  const menuId = useId();
  const { state, inMobileSheet } = useSidebar();
  const collapsed = state === 'collapsed' && !inMobileSheet;
  return (
    <>
      <button
        type="button"
        popoverTarget={menuId}
        aria-label={`Account: ${principal.displayName}`}
        className="flex items-center gap-2 rounded-md p-1 text-body hover:bg-sidebar-accent"
      >
        <Avatar className="size-7 rounded-sm">
          <AvatarFallback className="rounded-sm font-mono text-caption font-bold">
            {initials(principal.displayName)}
          </AvatarFallback>
        </Avatar>
        <span className={cn('max-w-40 truncate', collapsed && 'hidden')}>
          {principal.displayName}
        </span>
      </button>
      <div
        id={menuId}
        popover="auto"
        className="fixed inset-auto left-3 bottom-16 m-0 w-56 rounded-lg border border-border bg-popover p-1.5 text-popover-foreground shadow-md"
      >
        <p className="truncate px-2 py-1.5 text-caption text-muted-foreground">
          Signed in as{' '}
          <span className="text-foreground">{principal.displayName}</span>
        </p>
        <Separator className="my-1" />
        <button
          type="button"
          popoverTarget={menuId}
          popoverTargetAction="hide"
          onClick={() => onNavigate('/settings/identity')}
          className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-body hover:bg-secondary"
        >
          <Settings aria-hidden="true" className="size-3.5" />
          Identity and passkeys
        </button>
        <button
          type="button"
          onClick={onSignOut}
          className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-body text-destructive hover:bg-secondary"
        >
          <LogOut aria-hidden="true" className="size-3.5" />
          Sign out
        </button>
      </div>
    </>
  );
}

function sessionPriority(thread: Thread): number {
  if (thread.state === 'running' || thread.state === 'queued') return 0;
  if ((thread.callPeers?.length ?? 0) > 0) return 1;
  return 2;
}

function sortSessions(threads: readonly Thread[]): readonly Thread[] {
  const visible = threads.filter(
    (thread) =>
      !isAutomationThread(thread) ||
      thread.state === 'running' ||
      thread.state === 'queued',
  );
  const pool = visible.length > 0 ? visible : threads;
  return [...pool].sort((left, right) => {
    const priority = sessionPriority(left) - sessionPriority(right);
    if (priority !== 0) return priority;
    return Date.parse(right.updatedAt) - Date.parse(left.updatedAt);
  });
}

function sessionDetail(thread: Thread): string {
  const parts = [sessionStatusWord(thread)];
  if (thread.profile) parts.push(thread.profile);
  return parts.join(' · ');
}

function sessionTrailing(thread: Thread): string | null {
  if (thread.spaceId) return `#${thread.spaceId}`;
  return null;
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
  usage,
  usageLabel,
  usageTitle,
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
  readonly usage: UsageLight | null;
  readonly usageLabel: string | null;
  readonly usageTitle: string;
  readonly themeControl: ReactNode;
  readonly onSignOut: () => void;
  readonly onSearch: () => void;
  readonly onNavigate: (path: string) => void;
}) {
  const { state, inMobileSheet, setOpenMobile } = useSidebar();
  const collapsed = state === 'collapsed' && !inMobileSheet;
  const [searchModifier] = useState(metaKeyGlyph);
  const [showAllSessions, setShowAllSessions] = useState(false);

  const navigateAndClose = (destination: string) => {
    setOpenMobile(false);
    onNavigate(destination);
  };

  const visibleSessions = showAllSessions
    ? allSessions
    : allSessions.slice(0, RAIL_SESSIONS_CAP);

  const sessionEntries = visibleSessions.map((session) => ({
    key: `mate:${session.id}`,
    roots: [`/mate/${encodeURIComponent(session.id)}`, `/mate/${session.id}`],
  }));
  const winner = activeKey(path, [
    { key: 'mate:new', roots: ['/mate'] },
    ...sessionEntries,
    ...WORKSPACE,
    ...DEVELOPER,
    FOOTER_SETTINGS,
  ]);
  const appsMeta = appsSummary(apps);

  return (
    <>
      <SidebarHeader>
        <button
          type="button"
          aria-label={`${PRODUCT_NAME} home`}
          onClick={() => navigateAndClose('/mate')}
          className={cn(
            'flex h-8 items-center rounded-md px-2 text-left transition-colors hover:bg-sidebar-accent/70',
            collapsed && 'justify-center px-0',
          )}
        >
          {collapsed ? (
            <span className="font-mono text-sm font-bold text-sidebar-foreground">
              k_
            </span>
          ) : (
            <Wordmark
              setting="rail"
              className="truncate text-sidebar-foreground"
            />
          )}
        </button>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton
              isActive={winner === 'mate:new'}
              tooltip="New chat"
              aria-label="New chat"
              onClick={() => navigateAndClose('/mate')}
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
          <SidebarMenuItem>
            <SidebarMenuButton
              tooltip="Search"
              aria-label="Search"
              aria-keyshortcuts="Meta+K Control+K"
              onClick={() => {
                setOpenMobile(false);
                onSearch();
              }}
              icon={<Search aria-hidden="true" className="size-4" />}
              badge={<span aria-hidden="true">{searchModifier} K</span>}
            >
              Search
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>

      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupLabel
            id="rail-group-sessions"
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
            Sessions
          </SidebarGroupLabel>
          <SidebarGroupContent aria-labelledby="rail-group-sessions">
            <SidebarMenu>
              {sessionsLoading ? (
                Array.from({ length: 4 }, (_, index) => (
                  <SidebarMenuItem key={index}>
                    <SidebarMenuSkeleton />
                  </SidebarMenuItem>
                ))
              ) : (
                <>
                  {visibleSessions.map((session) => {
                    const label = session.title || 'Untitled session';
                    const detail = sessionDetail(session);
                    const badge = sessionTrailing(session);
                    return (
                      <SidebarMenuItem key={session.id}>
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <SidebarMenuButton
                              isActive={winner === `mate:${session.id}`}
                              className="h-auto min-h-8 py-1 text-[11px]"
                              aria-label={`${label}, ${detail}${session.pullLinks?.length ? `, ${session.pullLinks.length} linked pull requests` : ''}`}
                              onClick={() =>
                                navigateAndClose(
                                  `/mate/${encodeURIComponent(session.id)}`,
                                )
                              }
                              icon={<SessionDot thread={session} />}
                              badge={
                                badge ? (
                                  <SidebarMenuBadge>{badge}</SidebarMenuBadge>
                                ) : null
                              }
                            >
                              <span className="block truncate">{label}</span>
                              {session.pullLinks?.length ? (
                                <span
                                  className="block text-[11px] text-muted-foreground"
                                  title="Linked pull requests"
                                >
                                  <PullMark
                                    state={
                                      session.pullStates?.[
                                        session.pullLinks[0]!
                                      ]
                                    }
                                  />{' '}
                                  #{session.pullLinks[0]?.split('/').pop()}{' '}
                                  {session.pullLinks.length > 1 &&
                                    `+${session.pullLinks.length - 1}`}
                                </span>
                              ) : null}
                            </SidebarMenuButton>
                          </TooltipTrigger>
                          <TooltipContent
                            side="right"
                            className="max-h-[70dvh] overflow-y-auto"
                          >
                            <strong>{label}</strong>
                            <div>{detail}</div>
                            {session.pullLinks?.map((url) => (
                              <div key={url}>
                                <PullMark state={session.pullStates?.[url]} />{' '}
                                {url.slice(19).replace('/pull/', ' #')}{' '}
                                {session.pullStates?.[url]}
                              </div>
                            ))}
                          </TooltipContent>
                        </Tooltip>
                      </SidebarMenuItem>
                    );
                  })}
                  {!collapsed && allSessions.length > RAIL_SESSIONS_CAP ? (
                    <SidebarMenuItem>
                      <SidebarMenuButton
                        onClick={() => setShowAllSessions((prev) => !prev)}
                        icon={
                          showAllSessions ? (
                            <ChevronUp
                              aria-hidden="true"
                              className="size-3.5"
                            />
                          ) : (
                            <ChevronDown
                              aria-hidden="true"
                              className="size-3.5"
                            />
                          )
                        }
                        className="h-8 text-xs text-muted-foreground"
                      >
                        {showAllSessions
                          ? 'Show fewer'
                          : `Show all (${allSessions.length})`}
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  ) : null}
                </>
              )}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>

        <SidebarSeparator />

        <SidebarGroup>
          <SidebarGroupLabel id="rail-group-workspace">
            Workspace
          </SidebarGroupLabel>
          <SidebarGroupContent aria-labelledby="rail-group-workspace">
            <SidebarMenu>
              {WORKSPACE.map(
                ({ key, label, icon: Icon, path: destination }) => {
                  const detail = key === 'apps' ? appsMeta.detail : undefined;
                  const fullName = detail ? `${label}, ${detail}` : label;
                  return (
                    <SidebarMenuItem key={key}>
                      <SidebarMenuButton
                        isActive={winner === key}
                        tooltip={fullName}
                        aria-label={fullName}
                        onClick={() => navigateAndClose(destination)}
                        icon={
                          key === 'apps' ? (
                            <AppsSummaryDot apps={apps} />
                          ) : (
                            <Icon aria-hidden="true" className="size-4" />
                          )
                        }
                        badge={
                          key === 'apps' && appsMeta.badge ? (
                            <SidebarMenuBadge>
                              {appsMeta.badge}
                            </SidebarMenuBadge>
                          ) : null
                        }
                      >
                        {label}
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  );
                },
              )}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>

        <SidebarSeparator />

        <SidebarGroup>
          <SidebarGroupLabel id="rail-group-developer">
            Developer
          </SidebarGroupLabel>
          <SidebarGroupContent aria-labelledby="rail-group-developer">
            <SidebarMenu>
              {DEVELOPER.map(
                ({ key, label, icon: Icon, path: destination }) => (
                  <SidebarMenuItem key={key}>
                    <SidebarMenuButton
                      isActive={winner === key}
                      tooltip={label}
                      aria-label={label}
                      onClick={() => navigateAndClose(destination)}
                      icon={<Icon aria-hidden="true" className="size-4" />}
                    >
                      {label}
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                ),
              )}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>

      <SidebarFooter>
        <div className={cn('flex items-center gap-2', collapsed && 'flex-col')}>
          <SidebarMenuButton
            isActive={winner === FOOTER_SETTINGS.key}
            tooltip={FOOTER_SETTINGS.label}
            aria-label={FOOTER_SETTINGS.label}
            onClick={() =>
              navigateAndClose(
                isAdminPrincipal(principal)
                  ? FOOTER_SETTINGS.path
                  : '/settings/mate',
              )
            }
            icon={<Settings aria-hidden="true" className="size-4" />}
            badge={usage?.fallback ? <UsageDot usage={usage} /> : null}
            className={collapsed ? undefined : 'flex-1'}
          >
            {FOOTER_SETTINGS.label}
          </SidebarMenuButton>
          {collapsed ? null : themeControl}
        </div>
        <AccountMenu
          principal={principal}
          onNavigate={navigateAndClose}
          onSignOut={onSignOut}
        />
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
    fetchedSessions.loading &&
    fetchedSessions.threads.length === 0;
  const usage: UsageLight | null =
    mateUsageProp !== undefined
      ? mateUsageProp
      : fetchedSessions.me
        ? {
            turnsToday: fetchedSessions.me.turnsToday,
            dailyTurns: fetchedSessions.me.dailyTurns,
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
    usage?.dailyTurns && usage.dailyTurns > 0
      ? `${usage.turnsToday ?? 0}/${usage.dailyTurns}`
      : activeSessionsCount > 0
        ? `${activeSessionsCount} live`
        : allSessions.length > 0
          ? `${allSessions.length}`
          : null;
  const usageTitle = [
    usage?.dailyTurns && usage.dailyTurns > 0
      ? `${usage.turnsToday ?? 0} of ${usage.dailyTurns} turns today`
      : null,
    activeSessionsCount > 0 ? `${activeSessionsCount} running` : null,
    usage?.fallback ? 'Fallback routing active' : null,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <SidebarProvider
      className={
        path === '/mate' || path.startsWith('/mate/')
          ? 'h-dvh overflow-hidden'
          : undefined
      }
    >
      <Sidebar>
        <AppSidebarContents
          path={path}
          principal={principal}
          apps={apps}
          allSessions={allSessions}
          sessionsLoading={sessionsLoading}
          usage={usage}
          usageLabel={usageLabel}
          usageTitle={usageTitle}
          onSignOut={onSignOut}
          onSearch={() => setPaletteOpen(true)}
          themeControl={themeControl}
          onNavigate={onNavigate}
        />
      </Sidebar>

      <SidebarInset
        className={
          path === '/mate' || path.startsWith('/mate/')
            ? 'min-h-0 overflow-hidden'
            : undefined
        }
      >
        <header className="sticky top-0 z-30 flex h-12 shrink-0 items-center gap-3 border-b border-border bg-background/95 px-3 backdrop-blur sm:px-5">
          <SidebarTrigger />
          <Separator orientation="vertical" className="h-4" />
          <Roflcopter flyover />
          <Breadcrumbs path={path} onNavigate={onNavigate} />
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
        <main className="flex min-h-0 min-w-0 flex-1 flex-col">{children}</main>
        {version && !path.startsWith('/mate/') ? (
          <footer className="px-4 pb-3 pt-2 text-[11px] text-muted-foreground sm:px-6">
            <span className="font-mono" title={`Running ${version}`}>
              {PRODUCT_NAME} {version}
            </span>
          </footer>
        ) : null}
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
