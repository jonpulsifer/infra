import {
  Bot,
  Boxes,
  Code,
  Database,
  Hammer,
  LayoutDashboard,
  LogOut,
  type LucideIcon,
  MessageSquare,
  MessageSquarePlus,
  PanelLeftClose,
  PanelLeftOpen,
  Rocket,
  Search,
  Server,
  Settings,
  Terminal,
  WifiOff,
  Zap,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { useState, useSyncExternalStore } from 'react';
import type { Principal } from '../../commands/types.ts';
import { type AppListItem, isInFlight } from '../../commands/views.ts';
import { PRODUCT_NAME } from '../brand.ts';
import { isReconnecting, onConnectionChange } from '../connection-status.ts';
import { useRead } from '../poll.ts';
import { isAdminPrincipal } from '../role.ts';
import { Avatar, AvatarFallback } from '../ui/avatar.tsx';
import { Button } from '../ui/button.tsx';
import { Kbd } from '../ui/kbd.tsx';
import { Separator } from '../ui/separator.tsx';
import { Skeleton } from '../ui/skeleton.tsx';
import { ToastHost } from '../ui/toast.tsx';
import { TooltipProvider } from '../ui/tooltip.tsx';
import { cn } from '../ui/utils.ts';
import { isAutomationThread } from '../views/mate/lib/admin.ts';
import {
  setSessionsDrawerOpen,
  useRailSessions,
} from '../views/mate/lib/sessions-store.ts';
import type { Thread } from '../views/mate/lib/types.ts';
import { Breadcrumbs } from './breadcrumbs.tsx';
import { CommandPalette, metaKeyGlyph } from './command-palette.tsx';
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

export const PHONE_NAV: readonly RailDestination[] = [
  {
    key: 'mate',
    label: 'Chat',
    icon: MessageSquare,
    path: '/mate',
    roots: ['/mate'],
  },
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
    key: 'settings',
    label: 'Settings',
    icon: Settings,
    path: '/settings/connections',
    roots: ['/settings', '/targets', '/repos', '/storage'],
  },
];

const RAIL_SESSIONS_CAP = 8;

const RAIL_KEY = 'kthx-engine.rail';
const OLD_RAIL_KEY = 'spindrift.rail';

function railCollapsed(): boolean {
  if (typeof localStorage === 'undefined') return false;
  try {
    let stored = localStorage.getItem(RAIL_KEY);
    if (stored === null) {
      stored = localStorage.getItem(OLD_RAIL_KEY);
      if (stored !== null) {
        localStorage.setItem(RAIL_KEY, stored);
        localStorage.removeItem(OLD_RAIL_KEY);
      }
    }
    return stored === 'collapsed';
  } catch {
    return false;
  }
}

function rememberRail(collapsed: boolean): void {
  try {
    localStorage.setItem(RAIL_KEY, collapsed ? 'collapsed' : 'expanded');
    localStorage.removeItem(OLD_RAIL_KEY);
  } catch {}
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
  onNavigate,
  onSignOut,
}: {
  readonly principal: Principal;
  readonly onNavigate: (path: string) => void;
  readonly onSignOut: () => void;
}) {
  return (
    <>
      <button
        type="button"
        popoverTarget="account-menu"
        aria-label={`Account: ${principal.displayName}`}
        className="flex items-center gap-2 rounded-md border border-border bg-card py-1 pl-1 pr-2.5 text-body shadow-xs transition-colors hover:bg-secondary"
      >
        <Avatar className="size-7 rounded-sm">
          <AvatarFallback className="rounded-sm font-mono text-caption font-bold">
            {initials(principal.displayName)}
          </AvatarFallback>
        </Avatar>
        <span className="hidden max-w-40 truncate lg:inline">
          {principal.displayName}
        </span>
      </button>
      <div
        id="account-menu"
        popover="auto"
        className="fixed inset-auto right-4 top-[44px] m-0 w-56 rounded-lg border border-border bg-popover p-1.5 text-popover-foreground shadow-md"
      >
        <p className="truncate px-2 py-1.5 text-caption text-muted-foreground">
          Signed in as{' '}
          <span className="text-foreground">{principal.displayName}</span>
        </p>
        <Separator className="my-1" />
        <button
          type="button"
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

function RailToggle({
  collapsed,
  onToggle,
  className,
}: {
  readonly collapsed: boolean;
  readonly onToggle: () => void;
  readonly className?: string;
}) {
  return (
    <button
      type="button"
      aria-pressed={collapsed}
      aria-label={collapsed ? 'Expand the rail' : 'Collapse the rail'}
      title={collapsed ? 'Expand the rail' : 'Collapse the rail'}
      onClick={onToggle}
      className={cn(
        'flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground',
        className,
      )}
    >
      {collapsed ? (
        <PanelLeftOpen aria-hidden="true" className="size-[18px]" />
      ) : (
        <PanelLeftClose aria-hidden="true" className="size-[18px]" />
      )}
    </button>
  );
}

function RailRow({
  active = false,
  collapsed,
  label,
  detail,
  onClick,
  leading,
  trailing,
  labelClassName,
  className,
}: {
  readonly active?: boolean;
  readonly collapsed: boolean;
  readonly label: string;
  readonly detail?: string;
  readonly onClick: () => void;
  readonly leading: ReactNode;
  readonly trailing?: ReactNode;
  readonly labelClassName?: string;
  readonly className?: string;
}) {
  const name = detail ? `${label}, ${detail}` : label;
  return (
    <button
      type="button"
      title={name}
      aria-label={name}
      aria-current={active ? 'page' : undefined}
      onClick={onClick}
      className={cn(
        'group relative flex h-8 items-center gap-2.5 rounded-md px-2.5 text-left text-body transition-colors',
        collapsed && 'justify-center px-0',
        active
          ? 'bg-sidebar-accent font-medium text-sidebar-accent-foreground'
          : 'text-muted-foreground hover:bg-sidebar-accent/70 hover:text-sidebar-accent-foreground',
        className,
      )}
    >
      <span className="flex size-4 shrink-0 items-center justify-center">
        {leading}
      </span>
      {collapsed ? null : (
        <>
          <span className={cn('min-w-0 flex-1 truncate', labelClassName)}>
            {label}
          </span>
          {trailing}
        </>
      )}
    </button>
  );
}

function RailGroup({
  id,
  label,
  collapsed,
  trailing,
  children,
}: {
  readonly id: string;
  readonly label: string;
  readonly collapsed: boolean;
  readonly trailing?: ReactNode;
  readonly children: ReactNode;
}) {
  const headingId = `rail-group-${id}`;
  return (
    <div>
      <div
        className={cn(
          'flex items-center justify-between gap-2 px-2.5 pb-1 pt-3',
          collapsed && 'sr-only',
        )}
      >
        <h2
          id={headingId}
          className="text-xs font-medium text-muted-foreground"
        >
          {label}
        </h2>
        {trailing}
      </div>
      <div
        role="group"
        aria-labelledby={headingId}
        className="flex flex-col gap-0.5"
      >
        {children}
      </div>
    </div>
  );
}

function NewChatRow({
  active = false,
  collapsed,
  onClick,
}: {
  readonly active?: boolean;
  readonly collapsed: boolean;
  readonly onClick: () => void;
}) {
  return (
    <button
      type="button"
      title="New chat"
      aria-label="New chat"
      aria-current={active ? 'page' : undefined}
      onClick={onClick}
      className={cn(
        'flex h-8 items-center gap-2.5 rounded-md border px-2.5 text-left text-body transition-colors',
        active
          ? 'border-border bg-sidebar-accent font-medium text-sidebar-accent-foreground'
          : 'border-dashed border-sidebar-border text-muted-foreground hover:border-solid hover:border-border hover:bg-sidebar-accent/60 hover:text-sidebar-accent-foreground',
        collapsed && 'justify-center px-0',
      )}
    >
      <MessageSquarePlus aria-hidden="true" className="size-4 shrink-0" />
      {collapsed ? null : <span className="truncate">New chat</span>}
    </button>
  );
}

function RailSessionSkeleton() {
  return (
    <div aria-hidden="true" className="flex h-8 items-center gap-2.5 px-2.5">
      <Skeleton className="size-[7px] shrink-0 rounded-full bg-sidebar-accent" />
      <Skeleton className="h-3 w-24 bg-sidebar-accent" />
    </div>
  );
}

function sessionPriority(thread: Thread): number {
  if (thread.state === 'running' || thread.state === 'queued') return 0;
  if ((thread.callPeers?.length ?? 0) > 0) return 1;
  return 2;
}

function railSessionsOf(threads: readonly Thread[]): readonly Thread[] {
  const visible = threads.filter(
    (thread) =>
      !isAutomationThread(thread) ||
      thread.state === 'running' ||
      thread.state === 'queued',
  );
  const pool = visible.length > 0 ? visible : threads;
  return [...pool]
    .sort((left, right) => {
      const priority = sessionPriority(left) - sessionPriority(right);
      if (priority !== 0) return priority;
      return Date.parse(right.updatedAt) - Date.parse(left.updatedAt);
    })
    .slice(0, RAIL_SESSIONS_CAP);
}

function sessionDetail(thread: Thread): string {
  const parts = [sessionStatusWord(thread)];
  if (thread.profile) parts.push(thread.profile);
  if (thread.turns && thread.turns > 0) parts.push(`${thread.turns}t`);
  return parts.join(' · ');
}

function sessionTrailing(thread: Thread): string | null {
  if (thread.turns && thread.turns > 0) return `${thread.turns}t`;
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
  const [collapsed, setCollapsed] = useState(railCollapsed);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const fetchedApps = useRailApps();
  const apps = appsProp ?? fetchedApps.apps;
  const fetchedSessions = useRailSessions(sessionsProp === undefined);
  const sessions = railSessionsOf(sessionsProp ?? fetchedSessions.threads);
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

  const toggleCollapsed = () => {
    setCollapsed((current) => {
      rememberRail(!current);
      return !current;
    });
  };

  const sessionEntries = sessions.map((session) => ({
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
  const phoneWinner = activeKey(path, PHONE_NAV);
  const appsMeta = appsSummary(apps);
  const activeSessionsCount = sessions.filter(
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
        : sessions.length > 0
          ? `${sessions.length}`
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
    <TooltipProvider>
      <div
        className={cn(
          'min-h-dvh bg-background md:grid',
          collapsed
            ? 'md:grid-cols-[56px_minmax(0,1fr)]'
            : 'md:grid-cols-[240px_minmax(0,1fr)]',
        )}
      >
        <aside className="sticky top-0 hidden h-dvh flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground md:flex">
          <div className="flex h-12 shrink-0 items-center border-b border-sidebar-border px-2">
            {collapsed ? null : (
              <button
                type="button"
                aria-label={`${PRODUCT_NAME} home`}
                onClick={() => onNavigate('/mate')}
                className="group flex min-w-0 flex-1 items-center rounded-md px-1.5 py-1 hover:bg-sidebar-accent/70"
              >
                <Wordmark
                  setting="rail"
                  className="truncate text-sidebar-foreground"
                />
              </button>
            )}
            <RailToggle
              collapsed={collapsed}
              onToggle={toggleCollapsed}
              className={collapsed ? 'mx-auto' : undefined}
            />
          </div>

          <nav
            aria-label="Primary navigation"
            className="flex flex-1 flex-col gap-1 overflow-y-auto p-2"
          >
            <NewChatRow
              collapsed={collapsed}
              active={winner === 'mate:new'}
              onClick={() => {
                setSessionsDrawerOpen(false);
                onNavigate('/mate');
              }}
            />
            <RailRow
              collapsed={collapsed}
              label="Search"
              onClick={() => setPaletteOpen(true)}
              leading={<Search aria-hidden="true" className="size-4" />}
              trailing={
                <span className="ml-auto flex shrink-0 items-center gap-0.5">
                  <Kbd>{metaKeyGlyph()}</Kbd>
                  <Kbd>K</Kbd>
                </span>
              }
            />

            <RailGroup
              id="sessions"
              label="Sessions"
              collapsed={collapsed}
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
              {sessionsLoading
                ? Array.from({ length: 4 }, (_, index) => (
                    <RailSessionSkeleton key={index} />
                  ))
                : sessions.map((session) => {
                    const badge = sessionTrailing(session);
                    return (
                      <RailRow
                        key={session.id}
                        collapsed={collapsed}
                        active={winner === `mate:${session.id}`}
                        label={session.title || 'Untitled session'}
                        detail={sessionDetail(session)}
                        onClick={() => {
                          setSessionsDrawerOpen(false);
                          onNavigate(`/mate/${encodeURIComponent(session.id)}`);
                        }}
                        leading={<SessionDot thread={session} />}
                        trailing={
                          badge ? (
                            <span className="ml-auto shrink-0 font-mono text-[10.5px] tabular-nums text-muted-foreground">
                              {badge}
                            </span>
                          ) : null
                        }
                      />
                    );
                  })}
              <RailRow
                collapsed={collapsed}
                label="All sessions"
                onClick={() => {
                  setSessionsDrawerOpen(true);
                  if (!under(path, '/mate')) onNavigate('/mate');
                }}
                leading={
                  <MessageSquare aria-hidden="true" className="size-4" />
                }
                labelClassName="text-caption"
              />
            </RailGroup>

            <Separator className="my-1 bg-sidebar-border" />

            <RailGroup id="workspace" label="Workspace" collapsed={collapsed}>
              {WORKSPACE.map(
                ({ key, label, icon: Icon, path: destination }) => (
                  <RailRow
                    key={key}
                    collapsed={collapsed}
                    active={winner === key}
                    label={label}
                    detail={key === 'apps' ? appsMeta.detail : undefined}
                    onClick={() => onNavigate(destination)}
                    leading={
                      key === 'apps' ? (
                        <AppsSummaryDot apps={apps} />
                      ) : (
                        <Icon aria-hidden="true" className="size-4" />
                      )
                    }
                    trailing={
                      key === 'apps' && appsMeta.badge ? (
                        <span className="ml-auto shrink-0 font-mono text-[10.5px] tabular-nums text-muted-foreground">
                          {appsMeta.badge}
                        </span>
                      ) : null
                    }
                  />
                ),
              )}
            </RailGroup>

            <Separator className="my-1 bg-sidebar-border" />

            <RailGroup id="developer" label="Developer" collapsed={collapsed}>
              {DEVELOPER.map(
                ({ key, label, icon: Icon, path: destination }) => (
                  <RailRow
                    key={key}
                    collapsed={collapsed}
                    active={winner === key}
                    label={label}
                    onClick={() => onNavigate(destination)}
                    leading={<Icon aria-hidden="true" className="size-4" />}
                  />
                ),
              )}
            </RailGroup>
          </nav>

          <div className="shrink-0 border-t border-sidebar-border p-2">
            <div
              className={cn('flex items-center gap-1', collapsed && 'flex-col')}
            >
              <RailRow
                collapsed={collapsed}
                active={winner === FOOTER_SETTINGS.key}
                label={FOOTER_SETTINGS.label}
                onClick={() =>
                  onNavigate(
                    isAdminPrincipal(principal)
                      ? FOOTER_SETTINGS.path
                      : '/settings/mate',
                  )
                }
                leading={<Settings aria-hidden="true" className="size-4" />}
                trailing={
                  usage?.fallback ? (
                    <UsageDot usage={usage} className="ml-auto" />
                  ) : null
                }
                className={collapsed ? undefined : 'flex-1'}
              />
              <div className={cn(collapsed && 'hidden')}>{themeControl}</div>
            </div>
          </div>
        </aside>

        <div className="relative flex min-h-dvh min-w-0 flex-col">
          <header className="sticky top-0 z-30 flex h-12 shrink-0 items-center gap-4 border-b border-border bg-background/95 px-4 backdrop-blur sm:px-6">
            <Roflcopter flyover />
            <Breadcrumbs path={path} onNavigate={onNavigate} />
            <div className="ml-auto flex items-center gap-2">
              <CommandPalette
                isAdmin={isAdminPrincipal(principal)}
                onNavigate={onNavigate}
                open={paletteOpen}
                onOpenChange={setPaletteOpen}
                triggerClassName="md:hidden"
              />
              <div className={collapsed ? undefined : 'md:hidden'}>
                {themeControl}
              </div>
              <AccountMenu
                principal={principal}
                onNavigate={onNavigate}
                onSignOut={onSignOut}
              />
              <Button
                size="icon"
                variant="ghost"
                title="Sign out"
                aria-label="Sign out"
                className="md:hidden"
                onClick={onSignOut}
              >
                <LogOut aria-hidden="true" />
              </Button>
            </div>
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
          <main className="flex min-h-0 min-w-0 flex-1 flex-col pb-20 md:pb-0">
            {children}
          </main>
          {version ? (
            <footer className="px-4 pb-24 pt-2 text-[11px] text-muted-foreground sm:px-6 md:pb-3">
              <span className="font-mono" title={`Running ${version}`}>
                {PRODUCT_NAME} {version}
              </span>
            </footer>
          ) : null}
        </div>

        <nav
          aria-label="Primary navigation (compact)"
          className="fixed inset-x-0 bottom-0 z-40 grid grid-cols-8 border-t border-sidebar-border bg-sidebar/95 p-1.5 backdrop-blur md:hidden"
        >
          {PHONE_NAV.map(({ key, label, icon: Icon, path: destination }) => {
            const current = key === phoneWinner;
            return (
              <button
                key={key}
                type="button"
                title={label}
                aria-label={label}
                aria-current={current ? 'page' : undefined}
                onClick={() => onNavigate(destination)}
                className={cn(
                  'group flex min-w-0 flex-col items-center justify-center gap-1 rounded-md px-1 py-2 text-micro font-medium transition-colors',
                  current
                    ? 'bg-sidebar-accent text-sidebar-accent-foreground'
                    : 'text-muted-foreground hover:bg-sidebar-accent/70 hover:text-sidebar-accent-foreground',
                )}
              >
                <Icon aria-hidden="true" className="size-[18px] shrink-0" />
                <span className="truncate">{label}</span>
              </button>
            );
          })}
        </nav>

        <ToastHost />
      </div>
    </TooltipProvider>
  );
}
