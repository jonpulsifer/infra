import {
  Bot,
  ExternalLink,
  Globe,
  History,
  Lock,
  Monitor,
  NotebookTabs,
  PanelsTopLeft,
  Pin,
  PinOff,
  RefreshCw,
  Settings2,
  Smartphone,
  SquareTerminal,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { OptionSelector } from '../../ui/ai-elements/model-selector.tsx';
import { Terminal, TerminalContent } from '../../ui/ai-elements/terminal.tsx';
import { Badge } from '../../ui/badge.tsx';
import { Button } from '../../ui/button.tsx';
import { CopyButton } from '../../ui/copy.tsx';
import { TabsList, TabsRoot, TabsTrigger } from '../../ui/tabs.tsx';
import { cn } from '../../ui/utils.ts';
import {
  INSPECTOR_TABS,
  SiteInspectors,
  WorkbenchPanel,
} from '../sites/inspectors.tsx';
import { SitePreview } from '../sites/preview.tsx';
import { SiteGrants } from '../sites/site-grants.tsx';
import { api } from './lib/api.ts';
import {
  internalSiteUrl,
  openSiteWithHandoff,
  siteLink,
} from './lib/links-handoff.ts';
import type { Artifact, ArtifactVisibility, Me } from './lib/types.ts';
import { TeamBoard } from './team-board.tsx';

export {
  ARTIFACT_IFRAME_ALLOW,
  ARTIFACT_IFRAME_SANDBOX,
  directPreviewUrl,
  previewPathWithBust,
} from '../sites/preview.tsx';

const WORKBENCH_TABS = [
  { id: 'context', label: 'Context', icon: NotebookTabs },
  { id: 'timeline', label: 'Timeline', icon: History },
  { id: 'team', label: 'Team', icon: Users },
  { id: 'subagents', label: 'Inspector', icon: Bot },
  { id: 'preview', label: 'Preview', icon: PanelsTopLeft },
  { id: 'site', label: 'Site', icon: Settings2 },
  ...INSPECTOR_TABS,
  { id: 'console', label: 'Console', icon: SquareTerminal },
] as const;

export type WorkbenchTab = (typeof WORKBENCH_TABS)[number]['id'];
type ViewportMode = 'desktop' | 'mobile';

export type ConsoleErrorEntry = {
  readonly id: string;
  readonly site: string;
  readonly message: string;
  readonly detail: string;
  readonly timestamp: string;
};

const VISIBILITY_META: Record<
  ArtifactVisibility,
  {
    readonly label: string;
    readonly reachability: string;
    readonly tone: 'idle' | 'accent' | 'success';
  }
> = {
  private: {
    label: 'Private (owner and invited viewers)',
    reachability: 'Owner and platform admins',
    tone: 'idle',
  },
  household: {
    label: 'Internal',
    reachability: 'Internal · LAN or tailnet',
    tone: 'idle',
  },
  unlisted: {
    label: 'Public link (Unlisted)',
    reachability: 'Public link',
    tone: 'accent',
  },
  public: {
    label: 'Public (Listed on kthx.dev)',
    reachability: 'Public directory',
    tone: 'success',
  },
};

export function ArtifactWorkbench({
  artifacts,
  selectedSite,
  onSelectSite,
  tab,
  onSelectTab,
  context,
  timeline,
  subagentsNode,
  subagentCount = 0,
  runningSubagentCount = 0,
  threadId,
  me,
  onUpdateArtifact,
  onDeleteArtifact,
  onSendPrompt,
  onClose,
}: {
  readonly artifacts: readonly Artifact[];
  readonly selectedSite: string | null;
  readonly onSelectSite: (site: string) => void;
  readonly tab: WorkbenchTab;
  readonly onSelectTab: (tab: WorkbenchTab) => void;
  readonly context: ReactNode;
  readonly timeline: ReactNode;
  readonly subagentsNode?: ReactNode;
  readonly subagentCount?: number;
  readonly runningSubagentCount?: number;
  readonly threadId: string;
  readonly me: Me;
  readonly onUpdateArtifact: (artifact: Artifact) => void;
  readonly onDeleteArtifact: (site: string) => void;
  readonly onSendPrompt?: (text: string) => void;
  readonly onClose: () => void;
}) {
  const selected =
    artifacts.find((item) => item.site === selectedSite) ??
    artifacts[0] ??
    null;

  const active =
    selected?.visibility === 'household'
      ? { ...selected, url: internalSiteUrl(selected.site, selected.url) }
      : selected;
  const [viewport, setViewport] = useState<ViewportMode>('desktop');
  const [reloadNonce, setReloadNonce] = useState(0);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [pinLabel, setPinLabel] = useState('');
  const [statusError, setStatusError] = useState<string | null>(null);

  const [consoleErrors, setConsoleErrors] = useState<ConsoleErrorEntry[]>([]);
  useEffect(() => {
    setConfirmDelete(false);
    setPinLabel(active?.pinnedTitle ?? active?.title ?? active?.site ?? '');
    setStatusError(null);
  }, [active?.site, active?.pinnedTitle, active?.title]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const data = event.data as Record<string, unknown> | null;
      if (!active || event.origin !== new URL(active.url).origin) return;
      if (!data || typeof data !== 'object') return;
      if (data.type !== 'kthx:error') {
        return;
      }
      const message =
        typeof data.message === 'string' && data.message.trim()
          ? data.message.trim()
          : 'Uncaught error in previewed site';
      const site =
        typeof data.site === 'string' && data.site
          ? data.site
          : (active?.site ?? 'site');
      const stack = typeof data.stack === 'string' ? data.stack : '';
      const entry: ConsoleErrorEntry = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        site,
        message,
        detail: stack,
        timestamp: new Date().toLocaleTimeString(),
      };
      setConsoleErrors((prev) => [entry, ...prev].slice(0, 25));
    };
    addEventListener('message', onMessage);
    return () => removeEventListener('message', onMessage);
  }, [active?.site, active?.version, active?.url]);

  const meta = active && VISIBILITY_META[active.visibility];
  const patchSite = async (patch: {
    visibility?: ArtifactVisibility;
    pinnedToOps?: boolean;
    pinnedTitle?: string | null;
  }) => {
    if (!active) return;
    setSaving(true);
    setStatusError(null);
    try {
      const updated = await api.patchArtifact(threadId, active.site, patch);
      onUpdateArtifact(updated);
    } catch (error) {
      setStatusError(
        error instanceof Error ? error.message : 'Failed updating artifact.',
      );
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!active) return;
    setSaving(true);
    setStatusError(null);
    try {
      await api.deleteArtifact(threadId, active.site);
      onDeleteArtifact(active.site);
    } catch (error) {
      setStatusError(
        error instanceof Error ? error.message : 'Failed deleting artifact.',
      );
    } finally {
      setSaving(false);
      setConfirmDelete(false);
    }
  };

  return (
    <TabsRoot
      role="region"
      aria-label="Workbench"
      className="@container h-full min-h-0 gap-0 bg-card"
      value={tab}
      onValueChange={(value) => {
        const next = WORKBENCH_TABS.find(({ id }) => id === value);
        if (next) onSelectTab(next.id);
      }}
    >
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 border-b border-border px-2 py-1 max-md:relative max-md:pr-14 max-md:min-h-12 max-md:items-start">
        <TabsList
          aria-label="Workbench views"
          className="min-w-0 flex-wrap justify-start bg-transparent p-0 max-md:w-full max-md:flex-nowrap max-md:overflow-x-auto max-md:overscroll-x-contain"
        >
          {WORKBENCH_TABS.filter(({ id }) => {
            if (id === 'context' || id === 'timeline' || id === 'team')
              return true;
            if (id === 'subagents') return Boolean(subagentsNode);
            return Boolean(active);
          }).map(({ id, label, icon: Icon }) => (
            <TabsTrigger
              key={id}
              value={id}
              aria-label={label}
              title={label}
              className="h-8 px-2 text-xs max-md:h-11 max-md:min-w-11 max-md:shrink-0 max-md:gap-1 max-md:px-1 data-[state=active]:bg-primary/10 data-[state=active]:text-primary"
            >
              <Icon aria-hidden="true" className="size-4" />
              <span
                className={cn(
                  tab !== id && 'max-md:sr-only',
                  active && tab !== id && 'sr-only @3xl:not-sr-only',
                )}
              >
                {label}
              </span>
              {id === 'subagents' &&
                subagentCount > 0 &&
                ` (${runningSubagentCount > 0 ? `${runningSubagentCount} running` : subagentCount})`}
              {id === 'console' &&
                consoleErrors.length > 0 &&
                ` (${consoleErrors.length})`}
            </TabsTrigger>
          ))}
        </TabsList>
        <div className="ml-auto flex min-w-0 items-center gap-1 max-md:[&>button]:min-h-11 max-md:[&>button]:min-w-11">
          {active && artifacts.length > 1 && (
            <OptionSelector
              label="Artifact site"
              value={active.site}
              options={artifacts.map((item) => ({
                value: item.site,
                label: item.title ? `${item.title} (${item.site})` : item.site,
              }))}
              onValueChange={onSelectSite}
              className="h-7 min-w-0"
            />
          )}
          {active && tab === 'preview' && (
            <>
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                aria-label="Refresh preview"
                onClick={() => setReloadNonce((n) => n + 1)}
              >
                <RefreshCw aria-hidden="true" className="size-3.5" />
              </Button>
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                aria-label={
                  viewport === 'desktop'
                    ? 'Switch to mobile viewport'
                    : 'Switch to desktop viewport'
                }
                onClick={() =>
                  setViewport((v) => (v === 'desktop' ? 'mobile' : 'desktop'))
                }
              >
                {viewport === 'desktop' ? (
                  <Monitor aria-hidden="true" className="size-3.5" />
                ) : (
                  <Smartphone aria-hidden="true" className="size-3.5" />
                )}
              </Button>
              <Button asChild size="icon-sm" variant="ghost">
                <a
                  href={siteLink(active.site, active.visibility, active.url)}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label="Open preview in a new tab"
                  title="Open preview in a new tab"
                  onClick={(event) => {
                    if (me.person.id)
                      openSiteWithHandoff(event, active.site, active.url);
                  }}
                >
                  <ExternalLink aria-hidden="true" className="size-3.5" />
                </a>
              </Button>
            </>
          )}

          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label="Close workbench"
            className="max-md:absolute max-md:top-0.5 max-md:right-1 max-md:size-11"
            onClick={onClose}
          >
            <X aria-hidden="true" className="size-3.5" />
          </Button>
        </div>
      </div>

      {statusError && (
        <div
          role="alert"
          className="border-b border-destructive/40 bg-destructive/10 px-3 py-1.5 text-xs text-destructive"
        >
          {statusError}
        </div>
      )}

      {active && (
        <WorkbenchPanel
          tab={tab}
          value="preview"
          keepMounted
          className="flex min-h-0 justify-center overflow-hidden bg-background"
        >
          <SitePreview
            key={JSON.stringify([
              active.site,
              active.version,
              active.url,
              me.person.id,
              me.person.name,
              reloadNonce,
            ])}
            site={active.site}
            version={active.version}
            url={active.url}
            authenticated={
              active.visibility !== 'household' && Boolean(me.person.id)
            }
            mobile={viewport === 'mobile'}
            nonce={reloadNonce}
          />
        </WorkbenchPanel>
      )}

      <WorkbenchPanel
        tab={tab}
        value="context"
        className="min-h-0 overflow-y-auto overscroll-contain"
      >
        {context}
      </WorkbenchPanel>
      <WorkbenchPanel
        tab={tab}
        value="timeline"
        className="min-h-0 overflow-y-auto overscroll-contain"
      >
        {timeline}
      </WorkbenchPanel>
      <WorkbenchPanel
        tab={tab}
        value="team"
        className="min-h-0 overflow-y-auto overscroll-contain"
      >
        <TeamBoard me={me} />
      </WorkbenchPanel>
      {Boolean(subagentsNode) && (
        <WorkbenchPanel
          tab={tab}
          value="subagents"
          className="min-h-0 overflow-y-auto overscroll-contain"
        >
          {subagentsNode}
        </WorkbenchPanel>
      )}
      {active && meta && (
        <WorkbenchPanel
          tab={tab}
          value="site"
          className="min-h-0 overflow-y-auto overscroll-contain"
        >
          <div className="flex flex-wrap items-center gap-2 p-4">
            <h2 className="min-w-0 break-words text-sm font-semibold">
              {active.title || active.site}
            </h2>
            <Badge tone="idle">v{active.version}</Badge>
            <Badge tone={meta.tone}>
              {active.visibility === 'private' ||
              active.visibility === 'household' ? (
                <Lock aria-hidden="true" className="size-3" />
              ) : (
                <Globe aria-hidden="true" className="size-3" />
              )}
              {meta.reachability}
            </Badge>
          </div>
          <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 pb-4 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <OptionSelector
                label="Artifact visibility"
                disabled={saving}
                value={active.visibility}
                options={[
                  { value: 'private', label: VISIBILITY_META.private.label },
                  {
                    value: 'household',
                    label: VISIBILITY_META.household.label,
                  },
                  { value: 'unlisted', label: 'Public link (Unlisted)' },
                  { value: 'public', label: 'Public (Listed on kthx.dev)' },
                ]}
                onValueChange={(next) =>
                  void patchSite({
                    visibility: next as ArtifactVisibility,
                  })
                }
              />

              <Button
                type="button"
                size="sm"
                variant={active.pinnedToOps ? 'default' : 'outline'}
                disabled={saving}
                aria-pressed={active.pinnedToOps}
                onClick={() =>
                  void patchSite({
                    pinnedToOps: !active.pinnedToOps,
                    pinnedTitle: pinLabel.trim() || active.title || active.site,
                  })
                }
                className="h-7 px-2 text-xs"
              >
                {active.pinnedToOps ? (
                  <Pin aria-hidden="true" className="size-3 text-primary" />
                ) : (
                  <PinOff aria-hidden="true" className="size-3" />
                )}
                {active.pinnedToOps ? 'Pinned to Home Ops' : 'Pin to Home Ops'}
              </Button>

              {active.pinnedToOps && (
                <form
                  className="flex items-center gap-1"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void patchSite({
                      pinnedTitle: pinLabel.trim() || active.site,
                    });
                  }}
                >
                  <input
                    type="text"
                    aria-label="Ops widget title"
                    value={pinLabel}
                    onChange={(event) => setPinLabel(event.target.value)}
                    className="h-7 w-32 rounded-sm border border-input bg-background px-2 text-xs text-foreground"
                  />
                  <Button
                    type="submit"
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2"
                  >
                    Save
                  </Button>
                </form>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              <CopyButton
                value={siteLink(active.site, active.visibility, active.url)}
                label="site link"
              />

              {!confirmDelete ? (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={saving}
                  aria-label="Delete artifact"
                  onClick={() => setConfirmDelete(true)}
                  className="h-7 px-2 text-destructive hover:bg-destructive/10"
                >
                  <Trash2 aria-hidden="true" className="size-3.5" />
                </Button>
              ) : (
                <div className="flex items-center gap-1">
                  <Button
                    type="button"
                    size="sm"
                    variant="destructive"
                    disabled={saving}
                    onClick={() => void handleDelete()}
                    className="h-7 px-2 text-xs"
                  >
                    Confirm delete
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={saving}
                    onClick={() => setConfirmDelete(false)}
                    className="h-7 px-2 text-xs"
                  >
                    Cancel
                  </Button>
                </div>
              )}
            </div>
          </div>
          <div className="p-4">
            <SiteGrants
              key={active.site}
              siteName={active.site}
              isAdmin={Boolean(me.person.admin)}
            />
          </div>
        </WorkbenchPanel>
      )}

      {active && (
        <SiteInspectors
          tab={tab}
          key={active.site}
          site={active.site}
          version={active.version}
        />
      )}
      {active && (
        <WorkbenchPanel
          tab={tab}
          value="console"
          className="flex min-h-0 flex-1 flex-col overflow-hidden p-3"
        >
          <div className="mb-2 flex items-center justify-between">
            <span className="font-mono text-xs text-muted-foreground">
              Runtime errors captured from preview iframe
            </span>
            {consoleErrors.length > 0 && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => setConsoleErrors([])}
                className="h-7 text-xs"
              >
                Clear
              </Button>
            )}
          </div>
          <div className="min-h-0 flex-1 space-y-2 overflow-y-auto">
            {consoleErrors.length === 0 ? (
              <p className="rounded-sm border border-border p-3 text-xs text-muted-foreground">
                No runtime errors captured in this session.
              </p>
            ) : (
              consoleErrors.map((err) => (
                <div
                  key={err.id}
                  className="rounded-sm border border-destructive/40 bg-destructive/10 p-2.5 text-xs"
                >
                  <div className="flex items-start justify-between gap-2">
                    <p className="font-mono font-medium text-destructive">
                      {err.message}
                    </p>
                    <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
                      {err.timestamp}
                    </span>
                  </div>
                  {err.detail && (
                    <Terminal output={err.detail} className="mt-2">
                      <TerminalContent />
                    </Terminal>
                  )}
                  {onSendPrompt && (
                    <div className="mt-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() =>
                          onSendPrompt(
                            `Fix runtime error on ${err.site}:\n\`\`\`\n${err.message}${err.detail ? `\n${err.detail}` : ''}\n\`\`\``,
                          )
                        }
                        className="h-7 text-xs"
                      >
                        Send error to Crew
                      </Button>
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        </WorkbenchPanel>
      )}
    </TabsRoot>
  );
}
