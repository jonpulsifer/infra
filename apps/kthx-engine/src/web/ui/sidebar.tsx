import { PanelLeft } from 'lucide-react';
import {
  type ComponentProps,
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { Button } from './button.tsx';
import { Separator } from './separator.tsx';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from './sheet.tsx';
import { Skeleton } from './skeleton.tsx';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from './tooltip.tsx';
import { cn } from './utils.ts';

export interface SidebarContextValue {
  readonly state: 'expanded' | 'collapsed';
  readonly open: boolean;
  readonly setOpen: (open: boolean) => void;
  readonly openMobile: boolean;
  readonly setOpenMobile: (open: boolean) => void;
  readonly inMobileSheet: boolean;
  readonly isMobileViewport: () => boolean;
  readonly toggleSidebar: () => void;
}

const SidebarContext = createContext<SidebarContextValue | null>(null);
const MobileSheetContext = createContext(false);

export function useSidebar(): SidebarContextValue {
  const ctx = useContext(SidebarContext);
  const inMobileSheet = useContext(MobileSheetContext);
  if (!ctx) {
    throw new Error('useSidebar must be used within a SidebarProvider.');
  }
  return useMemo(() => ({ ...ctx, inMobileSheet }), [ctx, inMobileSheet]);
}

function readStoredOpen(
  storageKey: string,
  legacyStorageKey: string | undefined,
  fallback: boolean,
): boolean {
  if (typeof localStorage === 'undefined') return fallback;
  try {
    let stored = localStorage.getItem(storageKey);
    if (stored === null && legacyStorageKey) {
      stored = localStorage.getItem(legacyStorageKey);
      if (stored !== null) {
        localStorage.setItem(storageKey, stored);
        localStorage.removeItem(legacyStorageKey);
      }
    }
    if (stored === 'collapsed') return false;
    if (stored === 'expanded') return true;
  } catch {}
  return fallback;
}

function writeStoredOpen(
  storageKey: string,
  legacyStorageKey: string | undefined,
  open: boolean,
): void {
  try {
    localStorage.setItem(storageKey, open ? 'expanded' : 'collapsed');
    if (legacyStorageKey) localStorage.removeItem(legacyStorageKey);
  } catch {}
}

export function isMobileViewport(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(max-width: 767px)').matches
  );
}

export function SidebarProvider({
  defaultOpen = true,
  storageKey = 'kthx-engine.rail',
  legacyStorageKey = 'spindrift.rail',
  className,
  children,
}: {
  readonly defaultOpen?: boolean;
  readonly storageKey?: string;
  readonly legacyStorageKey?: string;
  readonly className?: string;
  readonly children: ReactNode;
}) {
  const [open, setOpenState] = useState(() =>
    readStoredOpen(storageKey, legacyStorageKey, defaultOpen),
  );
  const [openMobile, setOpenMobile] = useState(false);

  const setOpen = useCallback(
    (next: boolean) => {
      setOpenState(next);
      writeStoredOpen(storageKey, legacyStorageKey, next);
    },
    [storageKey, legacyStorageKey],
  );

  const toggleSidebar = useCallback(() => {
    if (isMobileViewport()) {
      setOpenMobile((prev) => !prev);
      return;
    }
    setOpenState((prev) => {
      const next = !prev;
      writeStoredOpen(storageKey, legacyStorageKey, next);
      return next;
    });
  }, [storageKey, legacyStorageKey]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'b') {
        const target = event.target;
        if (
          target instanceof HTMLElement &&
          (target.isContentEditable ||
            target.tagName === 'INPUT' ||
            target.tagName === 'TEXTAREA' ||
            target.tagName === 'SELECT')
        ) {
          return;
        }
        event.preventDefault();
        toggleSidebar();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [toggleSidebar]);

  const value = useMemo<SidebarContextValue>(
    () => ({
      state: open ? 'expanded' : 'collapsed',
      open,
      setOpen,
      openMobile,
      setOpenMobile,
      inMobileSheet: false,
      isMobileViewport,
      toggleSidebar,
    }),
    [open, setOpen, openMobile, toggleSidebar],
  );

  return (
    <SidebarContext.Provider value={value}>
      <TooltipProvider>
        <div
          data-slot="sidebar-wrapper"
          className={cn('flex min-h-dvh w-full bg-background', className)}
        >
          {children}
        </div>
      </TooltipProvider>
    </SidebarContext.Provider>
  );
}

export function Sidebar({
  className,
  children,
}: {
  readonly className?: string;
  readonly children: ReactNode;
}) {
  const { state, openMobile, setOpenMobile } = useSidebar();

  return (
    <>
      <aside
        data-slot="sidebar"
        data-state={state}
        data-collapsible={state === 'collapsed' ? 'icon' : ''}
        className={cn(
          'sticky top-0 hidden h-dvh shrink-0 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground transition-[width] duration-200 ease-linear md:flex',
          state === 'collapsed' ? 'w-14' : 'w-56',
          className,
        )}
      >
        {children}
      </aside>
      <Sheet open={openMobile} onOpenChange={setOpenMobile}>
        {openMobile ? (
          <SheetContent
            side="left"
            className="w-[22rem] max-w-[90vw] gap-0 border-sidebar-border bg-sidebar p-0 text-sidebar-foreground md:hidden [&>button]:top-1.5 [&>button]:right-1.5 [&>button]:size-11"
          >
            <SheetHeader className="sr-only">
              <SheetTitle>Navigation</SheetTitle>
              <SheetDescription>Primary navigation</SheetDescription>
            </SheetHeader>
            <MobileSheetContext.Provider value={true}>
              <div
                data-slot="sidebar-mobile"
                className="flex h-full min-h-0 flex-col pb-[env(safe-area-inset-bottom)]"
              >
                {children}
              </div>
            </MobileSheetContext.Provider>
          </SheetContent>
        ) : null}
      </Sheet>
    </>
  );
}

export function SidebarInset({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      data-slot="sidebar-inset"
      className={cn(
        'relative flex min-h-dvh min-w-0 flex-1 flex-col bg-background',
        className,
      )}
      {...props}
    />
  );
}

export function SidebarTrigger({
  className,
  ...props
}: ComponentProps<typeof Button>) {
  const { toggleSidebar } = useSidebar();
  return (
    <Button
      data-slot="sidebar-trigger"
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label="Toggle Sidebar"
      title="Toggle Sidebar"
      onClick={toggleSidebar}
      className={cn(
        'size-8 shrink-0 text-muted-foreground hover:text-foreground',
        className,
      )}
      {...props}
    >
      <PanelLeft aria-hidden="true" className="size-4" />
    </Button>
  );
}

export function SidebarHeader({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      data-slot="sidebar-header"
      className={cn(
        'flex shrink-0 flex-col gap-2 border-b border-sidebar-border p-3',
        className,
      )}
      {...props}
    />
  );
}

export function SidebarFooter({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      data-slot="sidebar-footer"
      className={cn(
        'mt-auto flex shrink-0 flex-col gap-1 border-t border-sidebar-border p-3',
        className,
      )}
      {...props}
    />
  );
}

export function SidebarContent({ className, ...props }: ComponentProps<'nav'>) {
  return (
    <nav
      data-slot="sidebar-content"
      aria-label="Primary navigation"
      className={cn(
        'flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-3 py-2',
        className,
      )}
      {...props}
    />
  );
}

export function SidebarSeparator({
  className,
  ...props
}: ComponentProps<typeof Separator>) {
  return (
    <Separator
      data-slot="sidebar-separator"
      className={cn('bg-sidebar-border', className)}
      {...props}
    />
  );
}

export function SidebarGroup({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      data-slot="sidebar-group"
      className={cn('flex flex-col gap-1', className)}
      {...props}
    />
  );
}

export function SidebarGroupLabel({
  id,
  trailing,
  className,
  children,
}: {
  readonly id?: string;
  readonly trailing?: ReactNode;
  readonly className?: string;
  readonly children: ReactNode;
}) {
  const { state, inMobileSheet } = useSidebar();
  const collapsed = state === 'collapsed' && !inMobileSheet;

  return (
    <div
      data-slot="sidebar-group-label"
      className={cn(
        'flex items-center justify-between gap-2 px-2 py-1',
        collapsed && 'sr-only',
        className,
      )}
    >
      <h2
        id={id}
        className="text-[10.5px] font-semibold uppercase tracking-wider text-muted-foreground"
      >
        {children}
      </h2>
      {trailing}
    </div>
  );
}

export function SidebarGroupContent({
  className,
  ...props
}: ComponentProps<'div'>) {
  return (
    <div
      data-slot="sidebar-group-content"
      role="group"
      className={cn('flex flex-col gap-0.5', className)}
      {...props}
    />
  );
}

export function SidebarMenu({ className, ...props }: ComponentProps<'ul'>) {
  return (
    <ul
      data-slot="sidebar-menu"
      className={cn('flex w-full min-w-0 flex-col gap-0.5', className)}
      {...props}
    />
  );
}

export function SidebarMenuItem({ className, ...props }: ComponentProps<'li'>) {
  return (
    <li
      data-slot="sidebar-menu-item"
      className={cn('group/menu-item relative', className)}
      {...props}
    />
  );
}

export function SidebarMenuButton({
  isActive = false,
  tooltip,
  icon,
  badge,
  className,
  children,
  ...props
}: React.HTMLAttributes<HTMLElement> & {
  readonly href?: string;
  readonly isActive?: boolean;
  readonly tooltip?: string;
  readonly icon?: ReactNode;
  readonly badge?: ReactNode;
  readonly children: ReactNode;
}) {
  const { state, inMobileSheet } = useSidebar();
  const collapsed = state === 'collapsed' && !inMobileSheet;

  const Tag = props.href ? 'a' : 'button';
  const button = (
    <Tag
      data-slot="sidebar-menu-button"
      data-active={isActive}
      type={props.href ? undefined : 'button'}
      aria-current={isActive ? 'page' : undefined}
      className={cn(
        'flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-[13.5px] transition-colors',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring',
        collapsed && 'justify-center px-0',
        isActive
          ? 'bg-sidebar-accent font-semibold text-sidebar-accent-foreground'
          : 'text-sidebar-foreground/80 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground',
        className,
      )}
      {...props}
    >
      {icon ? (
        <span className="flex size-4 shrink-0 items-center justify-center">
          {icon}
        </span>
      ) : null}
      {collapsed ? null : (
        <>
          <span className="min-w-0 flex-1 truncate">{children}</span>
          {badge}
        </>
      )}
    </Tag>
  );

  if (!collapsed || !tooltip) return button;

  return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent side="right">{tooltip}</TooltipContent>
    </Tooltip>
  );
}

export function SidebarMenuBadge({
  className,
  ...props
}: ComponentProps<'span'>) {
  return (
    <span
      data-slot="sidebar-menu-badge"
      className={cn(
        'ml-auto shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground',
        className,
      )}
      {...props}
    />
  );
}

export function SidebarMenuSkeleton({
  className,
}: {
  readonly className?: string;
}) {
  return (
    <div
      aria-hidden="true"
      data-slot="sidebar-menu-skeleton"
      className={cn('flex h-9 items-center gap-2.5 px-2.5', className)}
    >
      <Skeleton className="size-2 shrink-0 rounded-full bg-sidebar-accent" />
      <Skeleton className="h-3.5 w-28 bg-sidebar-accent" />
    </div>
  );
}

export function SidebarInput({ className, ...props }: ComponentProps<'input'>) {
  return (
    <input
      data-slot="sidebar-input"
      className={cn(
        'h-8 w-full rounded-md border border-sidebar-border bg-background px-2.5 text-xs text-foreground',
        'placeholder:text-muted-foreground focus-visible:border-ring focus-visible:outline-none',
        className,
      )}
      {...props}
    />
  );
}
