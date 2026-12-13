import {
  CodeXml,
  Database,
  Download,
  ExternalLink,
  Files,
  FolderOpen,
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
  X,
} from 'lucide-react';
import {
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockCopyButton,
  CodeBlockFilename,
  CodeBlockHeader,
  CodeBlockTitle,
} from '../../ui/ai-elements/code-block.tsx';
import { OptionSelector } from '../../ui/ai-elements/model-selector.tsx';
import { languageForPath } from '../../ui/ai-elements/syntax.tsx';
import { Terminal, TerminalContent } from '../../ui/ai-elements/terminal.tsx';
import { Badge } from '../../ui/badge.tsx';
import { Button } from '../../ui/button.tsx';
import { CopyButton } from '../../ui/copy.tsx';
import {
  TabsContent,
  TabsList,
  TabsRoot,
  TabsTrigger,
} from '../../ui/tabs.tsx';
import { cn } from '../../ui/utils.ts';
import { SiteGrants } from '../sites/site-grants.tsx';
import { api } from './lib/api.ts';
import { openSiteWithHandoff } from './lib/links-handoff.ts';
import type {
  Artifact,
  ArtifactVisibility,
  Me,
  SiteFileItem,
  SiteUploadItem,
} from './lib/types.ts';

export const ARTIFACT_IFRAME_SANDBOX =
  'allow-scripts allow-same-origin allow-forms allow-popups allow-downloads';
export const ARTIFACT_IFRAME_ALLOW = 'clipboard-write';

const WORKBENCH_TABS = [
  { id: 'context', label: 'Context', icon: NotebookTabs },
  { id: 'timeline', label: 'Timeline', icon: History },
  { id: 'preview', label: 'Preview', icon: PanelsTopLeft },
  { id: 'site', label: 'Site', icon: Settings2 },
  { id: 'files', label: 'Code', icon: CodeXml },
  { id: 'db', label: 'Database', icon: Database },
  { id: 'uploads', label: 'Uploads', icon: Files },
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
    label: 'Private (ACL only)',
    reachability: 'Private (ACL)',
    tone: 'idle',
  },
  household: {
    label: 'Household',
    reachability: 'Household only',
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

export function previewPathWithBust(version: number, nonce: number): string {
  return nonce > 0
    ? `/?_preview=${version}&_r=${nonce}`
    : `/?_preview=${version}`;
}

export function directPreviewUrl(
  url: string,
  version: number,
  nonce: number,
): string {
  const clean = url.replace(/\/+$/, '');
  return `${clean}${previewPathWithBust(version, nonce)}`;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

function decodeBase64Bytes(raw: string): Uint8Array {
  const bin = atob(raw);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function downloadFile(file: SiteFileItem): void {
  const payload =
    file.encoding === 'base64'
      ? decodeBase64Bytes(file.content).slice().buffer
      : file.content;
  const blob = new Blob([payload], {
    type: file.contentType || 'application/octet-stream',
  });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = file.path.split('/').pop() || 'file';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

function collectionsFrom(raw: unknown): string[] {
  if (typeof raw !== 'object' || raw === null) return [];
  const obj = raw as Record<string, unknown>;
  const list = Array.isArray(obj.collections)
    ? obj.collections
    : Array.isArray(obj.items)
      ? obj.items
      : [];
  return list
    .map((entry) => {
      if (typeof entry === 'string') return entry;
      if (typeof entry === 'object' && entry !== null && 'name' in entry) {
        return String((entry as { name: unknown }).name);
      }
      return '';
    })
    .filter(Boolean);
}

function WorkbenchPanel({
  value,
  tab,
  keepMounted = false,
  className,
  children,
}: {
  readonly value: WorkbenchTab;
  readonly tab: WorkbenchTab;
  readonly keepMounted?: boolean;
  readonly className?: string;
  readonly children: ReactNode;
}) {
  const selected = tab === value;
  return (
    <TabsContent
      value={value}
      forceMount
      hidden={!selected}
      className={className}
    >
      {(selected || keepMounted) && children}
    </TabsContent>
  );
}

export function ArtifactWorkbench({
  artifacts,
  selectedSite,
  onSelectSite,
  tab,
  onSelectTab,
  context,
  timeline,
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
  readonly threadId: string;
  readonly me: Me;
  readonly onUpdateArtifact: (artifact: Artifact) => void;
  readonly onDeleteArtifact: (site: string) => void;
  readonly onSendPrompt: (text: string) => void;
  readonly onClose: () => void;
}) {
  const active =
    artifacts.find((item) => item.site === selectedSite) ??
    artifacts[0] ??
    null;

  const [viewport, setViewport] = useState<ViewportMode>('desktop');
  const [reloadNonce, setReloadNonce] = useState(0);
  const [previewSrc, setPreviewSrc] = useState('');
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [pinLabel, setPinLabel] = useState('');
  const [statusError, setStatusError] = useState<string | null>(null);

  const [files, setFiles] = useState<SiteFileItem[]>([]);
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [filesLoading, setFilesLoading] = useState(false);

  const [collections, setCollections] = useState<string[]>([]);
  const [selectedCollection, setSelectedCollection] = useState<string | null>(
    null,
  );
  const [dbResult, setDbResult] = useState<unknown>(null);
  const [dbLoading, setDbLoading] = useState(false);

  const [uploads, setUploads] = useState<SiteUploadItem[]>([]);
  const [uploadsLoading, setUploadsLoading] = useState(false);

  const [consoleErrors, setConsoleErrors] = useState<ConsoleErrorEntry[]>([]);
  const authRetryRef = useRef<{ key: string; count: number }>({
    key: '',
    count: 0,
  });

  useEffect(() => {
    setConfirmDelete(false);
    setPinLabel(active?.pinnedTitle ?? active?.title ?? active?.site ?? '');
    setStatusError(null);
  }, [active?.site, active?.pinnedTitle, active?.title]);

  useEffect(() => {
    if (!active) {
      setPreviewSrc('');
      return;
    }
    const next = previewPathWithBust(active.version, reloadNonce);
    const fallback = directPreviewUrl(active.url, active.version, reloadNonce);
    let cancelled = false;
    setPreviewSrc(me.person.id ? '' : fallback);
    if (me.person.id) {
      void api
        .siteHandoff(active.site, { next })
        .then((res) => {
          if (!cancelled) setPreviewSrc(res.url || fallback);
        })
        .catch(() => {
          if (!cancelled) setPreviewSrc(fallback);
        });
    }
    return () => {
      cancelled = true;
    };
  }, [
    active?.site,
    active?.url,
    active?.version,
    reloadNonce,
    me.person.id,
    me.person.name,
  ]);

  const loadFiles = useCallback(async (site: string) => {
    setFilesLoading(true);
    setStatusError(null);
    try {
      const res = await api.siteFiles(site);
      setFiles(res.files);
      setSelectedFile((current) =>
        current && res.files.some((f) => f.path === current)
          ? current
          : (res.files[0]?.path ?? null),
      );
    } catch (error) {
      setStatusError(
        error instanceof Error ? error.message : 'Failed loading site files.',
      );
    } finally {
      setFilesLoading(false);
    }
  }, []);

  const loadDb = useCallback(async (site: string, collection?: string) => {
    setDbLoading(true);
    setStatusError(null);
    try {
      if (!collection) {
        const raw = await api.siteDbQuery(site, {});
        const cols = collectionsFrom(raw);
        setCollections(cols);
        const nextCol = cols[0] ?? null;
        setSelectedCollection(nextCol);
        if (nextCol) {
          const rows = await api.siteDbQuery(site, {
            collection: nextCol,
            limit: 50,
          });
          setDbResult(rows);
        } else {
          setDbResult(raw);
        }
      } else {
        setSelectedCollection(collection);
        const rows = await api.siteDbQuery(site, {
          collection,
          limit: 50,
        });
        setDbResult(rows);
      }
    } catch (error) {
      setStatusError(
        error instanceof Error ? error.message : 'Failed querying database.',
      );
    } finally {
      setDbLoading(false);
    }
  }, []);

  const loadUploads = useCallback(async (site: string) => {
    setUploadsLoading(true);
    setStatusError(null);
    try {
      const res = await api.siteUploads(site);
      setUploads(res.items ?? []);
    } catch (error) {
      setStatusError(
        error instanceof Error
          ? error.message
          : 'Failed loading uploaded files.',
      );
    } finally {
      setUploadsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!active) return;
    if (tab === 'files') void loadFiles(active.site);
    if (tab === 'db') void loadDb(active.site);
    if (tab === 'uploads') void loadUploads(active.site);
  }, [
    active,
    active?.site,
    active?.version,
    tab,
    loadFiles,
    loadDb,
    loadUploads,
  ]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const data = event.data as Record<string, unknown> | null;
      if (!active || event.origin !== new URL(active.url).origin) return;
      if (!data || typeof data !== 'object') return;
      if (data.type === 'kthx:auth-expired') {
        if (
          typeof data.site === 'string' &&
          data.site &&
          data.site !== active.site
        ) {
          return;
        }
        const key = `${active.site}:${active.version}`;
        if (authRetryRef.current.key !== key) {
          authRetryRef.current = { key, count: 0 };
        }
        if (authRetryRef.current.count < 2) {
          authRetryRef.current.count += 1;
          setReloadNonce((n) => n + 1);
        }
        return;
      }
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
  }, [active?.site, active?.version]);

  const meta = active && VISIBILITY_META[active.visibility];
  const currentFile =
    files.find((f) => f.path === selectedFile) ?? files[0] ?? null;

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
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 border-b border-border px-2 py-1">
        <TabsList
          aria-label="Workbench views"
          className="min-w-0 flex-wrap justify-start bg-transparent p-0"
        >
          {WORKBENCH_TABS.filter(
            ({ id }) => active || id === 'context' || id === 'timeline',
          ).map(({ id, label, icon: Icon }) => (
            <TabsTrigger
              key={id}
              value={id}
              title={label}
              className="h-8 px-2 text-xs data-[state=active]:bg-primary/10 data-[state=active]:text-primary"
            >
              <Icon aria-hidden="true" className="size-4" />
              <span
                className={cn(
                  active && tab !== id && 'sr-only @3xl:not-sr-only',
                )}
              >
                {label}
              </span>
              {id === 'console' &&
                consoleErrors.length > 0 &&
                ` (${consoleErrors.length})`}
            </TabsTrigger>
          ))}
        </TabsList>
        <div className="ml-auto flex min-w-0 items-center gap-1">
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
                  href={active.url}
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
          <iframe
            key={`${active.site}:${active.version}:${reloadNonce}`}
            title={`${active.site} preview`}
            src={previewSrc || undefined}
            sandbox={ARTIFACT_IFRAME_SANDBOX}
            allow={ARTIFACT_IFRAME_ALLOW}
            className={cn(
              'block min-h-0 border-0 bg-white',
              viewport === 'mobile' ? 'w-[390px] max-w-full' : 'w-full',
            )}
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
                  { value: 'private', label: 'Private (ACL only)' },
                  { value: 'household', label: 'Household' },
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
              <CopyButton value={active.url} label="site link" />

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
        <WorkbenchPanel
          tab={tab}
          value="files"
          className="flex min-h-0 flex-1 overflow-hidden"
        >
          <div className="w-48 shrink-0 overflow-y-auto border-r border-border bg-secondary/20 p-2">
            <div className="mb-1.5 flex items-center justify-between px-1">
              <span className="font-mono text-[10px] uppercase text-muted-foreground">
                Deployed files
              </span>
              <button
                type="button"
                aria-label="Refresh files"
                onClick={() => void loadFiles(active.site)}
                className="text-muted-foreground hover:text-foreground"
              >
                <RefreshCw aria-hidden="true" className="size-3" />
              </button>
            </div>
            {filesLoading && files.length === 0 ? (
              <p className="px-1 text-xs text-muted-foreground">Loading…</p>
            ) : files.length === 0 ? (
              <p className="px-1 text-xs text-muted-foreground">No files.</p>
            ) : (
              <ul className="space-y-0.5">
                {files.map((file) => (
                  <li key={file.path}>
                    <button
                      type="button"
                      onClick={() => setSelectedFile(file.path)}
                      className={cn(
                        'flex w-full items-center gap-1.5 rounded-sm px-2 py-1 text-left font-mono text-xs',
                        currentFile?.path === file.path
                          ? 'bg-accent-soft text-foreground'
                          : 'text-muted-foreground hover:bg-secondary/60 hover:text-foreground',
                      )}
                    >
                      <FolderOpen
                        aria-hidden="true"
                        className="size-3 shrink-0"
                      />
                      <span className="truncate">{file.path}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="flex min-w-0 flex-1 flex-col overflow-auto bg-muted text-foreground">
            {currentFile ? (
              <CodeBlock
                language={
                  currentFile.encoding === 'base64'
                    ? undefined
                    : languageForPath(currentFile.path)
                }
                code={
                  currentFile.encoding === 'base64'
                    ? `[binary base64 asset, ${formatBytes(currentFile.size)}]`
                    : currentFile.content
                }
                className="flex min-h-full min-w-0 flex-1 flex-col rounded-none border-0 shadow-none"
              >
                <CodeBlockHeader>
                  <CodeBlockTitle className="min-w-0">
                    <CodeBlockFilename className="truncate">
                      {currentFile.path} · {formatBytes(currentFile.size)}
                    </CodeBlockFilename>
                  </CodeBlockTitle>
                  <CodeBlockActions>
                    <CodeBlockCopyButton />
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => downloadFile(currentFile)}
                      className="h-6 px-2 text-xs text-foreground"
                    >
                      <Download aria-hidden="true" className="size-3" />
                      Download
                    </Button>
                  </CodeBlockActions>
                </CodeBlockHeader>
              </CodeBlock>
            ) : (
              <div className="flex flex-1 items-center justify-center text-xs text-muted-foreground">
                Select a file to inspect
              </div>
            )}
          </div>
        </WorkbenchPanel>
      )}

      {active && (
        <WorkbenchPanel
          tab={tab}
          value="db"
          className="flex min-h-0 flex-1 flex-col overflow-hidden p-3"
        >
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {collections.length === 0 ? (
                <span className="font-mono text-xs text-muted-foreground">
                  No collections yet
                </span>
              ) : (
                collections.map((col) => (
                  <Button
                    key={col}
                    type="button"
                    size="sm"
                    variant={selectedCollection === col ? 'default' : 'outline'}
                    onClick={() => void loadDb(active.site, col)}
                    className="h-7 font-mono text-xs"
                  >
                    {col}
                  </Button>
                ))
              )}
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={dbLoading}
              onClick={() =>
                void loadDb(active.site, selectedCollection ?? undefined)
              }
              className="h-7 text-xs"
            >
              <RefreshCw aria-hidden="true" className="size-3" />
              Refresh
            </Button>
          </div>
          <CodeBlock
            code={
              dbLoading
                ? 'Querying database…'
                : JSON.stringify(dbResult ?? {}, null, 2)
            }
            language="json"
            className="min-h-0 flex-1 overflow-auto"
          >
            <CodeBlockHeader>
              <CodeBlockTitle>json</CodeBlockTitle>
              <CodeBlockActions>
                <CodeBlockCopyButton />
              </CodeBlockActions>
            </CodeBlockHeader>
          </CodeBlock>
        </WorkbenchPanel>
      )}

      {active && (
        <WorkbenchPanel
          tab={tab}
          value="uploads"
          className="flex min-h-0 flex-1 flex-col overflow-hidden p-3"
        >
          <div className="mb-2 flex items-center justify-between">
            <span className="font-mono text-xs text-muted-foreground">
              {uploads.length} uploaded file
              {uploads.length === 1 ? '' : 's'}
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={uploadsLoading}
              onClick={() => void loadUploads(active.site)}
              className="h-7 text-xs"
            >
              <RefreshCw aria-hidden="true" className="size-3" />
              Refresh
            </Button>
          </div>
          <div className="min-h-0 flex-1 overflow-auto rounded-sm border border-border">
            {uploadsLoading && uploads.length === 0 ? (
              <p className="p-3 text-xs text-muted-foreground">Loading…</p>
            ) : uploads.length === 0 ? (
              <p className="p-3 text-xs text-muted-foreground">
                No visitor uploads under /files/*.
              </p>
            ) : (
              <ul className="divide-y divide-border font-mono text-xs">
                {uploads.map((item) => (
                  <li
                    key={item.path}
                    className="flex items-center justify-between gap-2 px-3 py-2"
                  >
                    <a
                      href={item.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="truncate text-primary hover:underline"
                    >
                      /files/{item.path}
                    </a>
                    <span className="shrink-0 text-muted-foreground">
                      {item.type} · {formatBytes(item.size)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </WorkbenchPanel>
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
                </div>
              ))
            )}
          </div>
        </WorkbenchPanel>
      )}
    </TabsRoot>
  );
}
