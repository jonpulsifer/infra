import {
  CodeXml,
  Database,
  Download,
  Files,
  FolderOpen,
  RefreshCw,
  Upload,
} from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { isCrewHost } from '../../crew.ts';
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockCopyButton,
  CodeBlockFilename,
  CodeBlockHeader,
  CodeBlockTitle,
} from '../../ui/ai-elements/code-block.tsx';
import { Button } from '../../ui/button.tsx';
import { TabsContent } from '../../ui/tabs.tsx';
import { cn } from '../../ui/utils.ts';
import { api } from '../mate/lib/api.ts';
import type { SiteFileItem } from '../mate/lib/types.ts';

export function WorkbenchPanel({
  value,
  tab,
  keepMounted = false,
  className,
  children,
}: {
  readonly value: string;
  readonly tab: string;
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

export const INSPECTOR_TABS = [
  { id: 'files', label: 'Code', icon: CodeXml },
  { id: 'db', label: 'Database', icon: Database },
  { id: 'uploads', label: 'Uploads', icon: Files },
] as const;

const UNITS = ['B', 'KiB', 'MiB', 'GiB', 'TiB'] as const;

export function formatBytes(count: number): string {
  let value = count;
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return unit === 0
    ? `${value} ${UNITS[unit]}`
    : `${value.toFixed(value < 10 ? 1 : 0)} ${UNITS[unit]}`;
}

function decodeBase64Bytes(raw: string): Uint8Array {
  const bin = atob(raw);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

async function encodeUpload(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += 8192) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + 8192)));
  }
  return btoa(chunks.join(''));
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

function useInspection<T>(load: () => Promise<T>, deps: readonly unknown[]) {
  const [value, setValue] = useState<T>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    void load()
      .then((data) => {
        if (!cancelled) setValue(data);
      })
      .catch((err) => {
        if (!cancelled) {
          setValue(undefined);
          setError(
            err instanceof Error ? err.message : 'Could not load site data.',
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [...deps, revision]);
  return { value, loading, error, refresh: () => setRevision((n) => n + 1) };
}

function Failure({ message, retry }: { message: string; retry: () => void }) {
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-2 p-3 text-sm text-destructive"
    >
      {message}
      <Button size="sm" variant="outline" onClick={retry}>
        Retry
      </Button>
    </div>
  );
}

type InspectorProps = {
  readonly site: string;
  readonly version: number | null;
};

function SiteFiles({
  site,
  version,
  selectedFile,
  setSelectedFile,
}: InspectorProps & {
  selectedFile: string | null;
  setSelectedFile: (path: string) => void;
}) {
  const {
    value,
    loading: filesLoading,
    error,
    refresh,
  } = useInspection(() => api.siteFiles(site), [site, version]);
  const picker = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState('');
  const files = value?.files ?? [];
  const currentFile =
    files.find((f) => f.path === selectedFile) ?? files[0] ?? null;

  async function upload(file: File) {
    setUploadError('');
    if (
      files.some(({ path }) => path === file.name) &&
      !window.confirm(`Replace ${file.name} on the live site?`)
    ) {
      return;
    }
    setUploading(true);
    try {
      await api.uploadSiteFile(site, {
        path: file.name,
        content: await encodeUpload(file),
        encoding: 'base64',
      });
      setSelectedFile(file.name);
      refresh();
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Upload failed.');
    } finally {
      setUploading(false);
    }
  }

  if (error) return <Failure message={error} retry={refresh} />;
  return (
    <>
      <div className="max-h-32 shrink-0 overflow-y-auto border-b @lg:max-h-none @lg:w-48 @lg:border-b-0 @lg:border-r border-border bg-secondary/20 p-2">
        <div className="mb-1.5 flex items-center justify-between px-1">
          <span className="font-mono text-[10px] uppercase text-muted-foreground">
            Deployed files
          </span>
          <button
            type="button"
            aria-label="Refresh files"
            onClick={refresh}
            disabled={filesLoading}
            className="p-1 text-muted-foreground hover:text-foreground"
          >
            <RefreshCw aria-hidden="true" className="size-3" />
          </button>
        </div>
        {value?.canWrite && (
          <div className="mb-2 px-1">
            <input
              type="file"
              hidden
              ref={picker}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = '';
                if (file) void upload(file);
              }}
            />
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={uploading || filesLoading}
              onClick={() => picker.current?.click()}
            >
              <Upload aria-hidden="true" />
              {uploading ? 'Uploading…' : 'Upload file'}
            </Button>
          </div>
        )}
        {uploadError && (
          <p role="alert" className="break-words px-1 text-xs text-destructive">
            {uploadError}
          </p>
        )}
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
                  aria-pressed={currentFile?.path === file.path}
                  onClick={() => setSelectedFile(file.path)}
                  className={cn(
                    'flex w-full items-center gap-1.5 rounded-sm px-2 py-1 text-left font-mono text-xs',
                    currentFile?.path === file.path
                      ? 'bg-primary/10 text-foreground'
                      : 'text-muted-foreground hover:bg-secondary/60 hover:text-foreground',
                  )}
                >
                  <FolderOpen aria-hidden="true" className="size-3 shrink-0" />
                  <span className="truncate">{file.path}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-auto bg-muted text-foreground">
        {currentFile ? (
          <CodeBlock
            filename={
              currentFile.encoding === 'base64' ? undefined : currentFile.path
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
                <CodeBlockFilename
                  className="truncate"
                  title={currentFile.path}
                >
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
    </>
  );
}

export function SiteDatabase(props: InspectorProps) {
  if (isCrewHost()) {
    return (
      <p className="text-sm text-muted-foreground">
        To browse collections, open Datastores in the kthx console on Tailscale
        and select {props.site}.
      </p>
    );
  }
  return <SiteCollections {...props} />;
}

function SiteCollections({ site, version }: InspectorProps) {
  const [choice, choose] = useState<string | null>(null);
  const list = useInspection(() => api.siteDbQuery(site, {}), [site, version]);
  const collections = collectionsFrom(list.value);
  const selectedCollection =
    choice && collections.includes(choice) ? choice : collections[0];
  const rows = useInspection(
    async () =>
      selectedCollection
        ? api.siteDbQuery(site, { collection: selectedCollection, limit: 50 })
        : null,
    [site, selectedCollection, list.value],
  );
  const dbLoading = list.loading || rows.loading;
  const dbResult = rows.value;
  if (list.error) return <Failure message={list.error} retry={list.refresh} />;
  return (
    <>
      <div className="mb-2 flex max-h-40 shrink-0 flex-wrap items-center justify-between gap-2 overflow-y-auto">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {collections.length === 0 ? (
            <span className="font-mono text-xs text-muted-foreground">
              {list.loading ? 'Loading collections…' : 'No collections yet'}
            </span>
          ) : (
            collections.map((col) => (
              <Button
                key={col}
                type="button"
                size="sm"
                variant={selectedCollection === col ? 'default' : 'outline'}
                onClick={() => choose(col)}
                aria-pressed={selectedCollection === col}
                className="h-7 max-w-full truncate font-mono text-xs"
              >
                <span className="truncate">{col}</span>
              </Button>
            ))
          )}
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={dbLoading}
          onClick={list.refresh}
          className="h-7 text-xs"
        >
          <RefreshCw aria-hidden="true" className="size-3" />
          Refresh
        </Button>
      </div>
      {rows.error ? (
        <Failure message={rows.error} retry={rows.refresh} />
      ) : (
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
      )}
    </>
  );
}

function SiteUploads({ site, version }: InspectorProps) {
  const {
    value,
    loading: uploadsLoading,
    error,
    refresh,
  } = useInspection(() => api.siteUploads(site), [site, version]);
  const uploads = value?.items ?? [];
  if (error) return <Failure message={error} retry={refresh} />;
  return (
    <>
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
          onClick={refresh}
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
                className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
              >
                <a
                  href={item.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="max-w-full truncate text-primary hover:underline"
                >
                  /files/{item.path}
                </a>
                <span className="break-all text-muted-foreground">
                  {item.type} · {formatBytes(item.size)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  );
}

export function SiteInspectors({
  tab,
  ...props
}: InspectorProps & { readonly tab: string }) {
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  return (
    <>
      <WorkbenchPanel
        tab={tab}
        value="files"
        className="flex min-h-0 flex-col overflow-hidden @lg:flex-row"
      >
        <SiteFiles
          {...props}
          selectedFile={selectedFile}
          setSelectedFile={setSelectedFile}
        />
      </WorkbenchPanel>
      <WorkbenchPanel
        tab={tab}
        value="db"
        className="flex min-h-0 flex-col overflow-hidden p-3"
      >
        <SiteDatabase {...props} />
      </WorkbenchPanel>
      <WorkbenchPanel
        tab={tab}
        value="uploads"
        className="flex min-h-0 flex-col overflow-hidden p-3"
      >
        <SiteUploads {...props} />
      </WorkbenchPanel>
    </>
  );
}
