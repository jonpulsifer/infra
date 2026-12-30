import type {
  ToolExecutionResult,
  ToolRegistration,
} from '@earendil-works/pi-durable';
import type { SQL } from 'bun';
import { Type } from 'typebox';
import { type Clock, systemClock } from './clock.ts';

export type ArtifactVisibility =
  'private' | 'household' | 'unlisted' | 'public';

export const SITE_TOOLS = [
  'site_create',
  'site_write_files',
  'site_read_files',
  'site_list',
  'site_set_visibility',
  'site_set_owner',
  'site_delete',
  'site_db_query',
  'site_db_write',
] as const;

export const SITE_TOOL_SET: ReadonlySet<string> = new Set(SITE_TOOLS);

export interface ThreadArtifact {
  readonly threadKey: string;
  readonly siteName: string;
  readonly title: string | null;
  readonly visibility: ArtifactVisibility;
  readonly version: number;
  readonly createdBy: string | null;
  readonly pinnedToOps: boolean;
  readonly pinnedTitle: string | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface ArtifactEventPayload {
  readonly site: string;
  readonly url: string;
  readonly title: string | null;
  readonly visibility: ArtifactVisibility;
  readonly version: number;
  readonly pinnedToOps: boolean;
  readonly pinnedTitle?: string | null;
  readonly filesChanged?: readonly string[];
  readonly deleted?: boolean;
}

export interface ArtifactStore {
  listForThread(threadKey: string): Promise<ThreadArtifact[]>;
  get(threadKey: string, siteName: string): Promise<ThreadArtifact | undefined>;
  listPinned(): Promise<ThreadArtifact[]>;
  upsertOnWrite(input: {
    threadKey: string;
    siteName: string;
    title?: string | null;
    visibility?: ArtifactVisibility;
    createdBy?: string | null;
  }): Promise<ThreadArtifact>;
  patch(
    threadKey: string,
    siteName: string,
    patch: {
      title?: string | null;
      visibility?: ArtifactVisibility;
      pinnedToOps?: boolean;
      pinnedTitle?: string | null;
    },
  ): Promise<ThreadArtifact | undefined>;
  delete(threadKey: string, siteName: string): Promise<boolean>;
}

interface ArtifactRow {
  thread_key: string;
  site_name: string;
  title: string | null;
  visibility: string;
  version: number;
  created_by: string | null;
  pinned_to_ops: boolean;
  pinned_title: string | null;
  created_at: string | number;
  updated_at: string | number;
}

function asVisibility(raw: string | null | undefined): ArtifactVisibility {
  if (raw === 'private' || raw === 'household' || raw === 'public') return raw;
  return 'unlisted';
}

function toArtifact(row: ArtifactRow): ThreadArtifact {
  return {
    threadKey: row.thread_key,
    siteName: row.site_name,
    title: row.title,
    visibility: asVisibility(row.visibility),
    version: Number(row.version),
    createdBy: row.created_by,
    pinnedToOps: Boolean(row.pinned_to_ops),
    pinnedTitle: row.pinned_title,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

export class PostgresArtifactStore implements ArtifactStore {
  constructor(
    private readonly sql: SQL,
    private readonly clock: Clock = systemClock,
  ) {}

  async listForThread(threadKey: string): Promise<ThreadArtifact[]> {
    const rows = (await this.sql`
      SELECT * FROM mate_thread_artifacts
      WHERE thread_key = ${threadKey}
      ORDER BY updated_at DESC
    `) as ArtifactRow[];
    return rows.map(toArtifact);
  }

  async get(
    threadKey: string,
    siteName: string,
  ): Promise<ThreadArtifact | undefined> {
    const [row] = (await this.sql`
      SELECT * FROM mate_thread_artifacts
      WHERE thread_key = ${threadKey} AND site_name = ${siteName}
    `) as ArtifactRow[];
    return row ? toArtifact(row) : undefined;
  }

  async listPinned(): Promise<ThreadArtifact[]> {
    const rows = (await this.sql`
      SELECT * FROM mate_thread_artifacts
      WHERE pinned_to_ops = TRUE
      ORDER BY updated_at DESC
    `) as ArtifactRow[];
    return rows.map(toArtifact);
  }

  async upsertOnWrite(input: {
    threadKey: string;
    siteName: string;
    title?: string | null;
    visibility?: ArtifactVisibility;
    createdBy?: string | null;
  }): Promise<ThreadArtifact> {
    const now = this.clock.now();
    const visibility = input.visibility ?? 'unlisted';
    const [row] = (await this.sql`
      INSERT INTO mate_thread_artifacts (
        thread_key, site_name, title, visibility, version,
        created_by, pinned_to_ops, pinned_title, created_at, updated_at
      )
      VALUES (
        ${input.threadKey},
        ${input.siteName},
        ${input.title ?? null},
        ${visibility},
        1,
        ${input.createdBy ?? null},
        FALSE,
        NULL,
        ${now},
        ${now}
      )
      ON CONFLICT (thread_key, site_name) DO UPDATE SET
        title = COALESCE(${input.title ?? null}, mate_thread_artifacts.title),
        visibility = COALESCE(${input.visibility ?? null}, mate_thread_artifacts.visibility),
        version = mate_thread_artifacts.version + 1,
        updated_at = ${now}
      RETURNING *
    `) as ArtifactRow[];
    return toArtifact(row!);
  }

  async patch(
    threadKey: string,
    siteName: string,
    patch: {
      title?: string | null;
      visibility?: ArtifactVisibility;
      pinnedToOps?: boolean;
      pinnedTitle?: string | null;
    },
  ): Promise<ThreadArtifact | undefined> {
    const current = await this.get(threadKey, siteName);
    if (!current) return undefined;
    const now = this.clock.now();
    const nextTitle = patch.title !== undefined ? patch.title : current.title;
    const nextVis =
      patch.visibility !== undefined ? patch.visibility : current.visibility;
    const nextPinned =
      patch.pinnedToOps !== undefined ? patch.pinnedToOps : current.pinnedToOps;
    const nextPinnedTitle =
      patch.pinnedTitle !== undefined ? patch.pinnedTitle : current.pinnedTitle;
    const [row] = (await this.sql`
      UPDATE mate_thread_artifacts
      SET title = ${nextTitle},
          visibility = ${nextVis},
          pinned_to_ops = ${nextPinned},
          pinned_title = ${nextPinnedTitle},
          updated_at = ${now}
      WHERE thread_key = ${threadKey} AND site_name = ${siteName}
      RETURNING *
    `) as ArtifactRow[];
    return row ? toArtifact(row) : undefined;
  }

  async delete(threadKey: string, siteName: string): Promise<boolean> {
    const rows = await this.sql`
      DELETE FROM mate_thread_artifacts
      WHERE thread_key = ${threadKey} AND site_name = ${siteName}
      RETURNING site_name
    `;
    return rows.length > 0;
  }
}

export class MemoryArtifactStore implements ArtifactStore {
  private readonly rows = new Map<string, ThreadArtifact>();

  constructor(private readonly clock: Clock = systemClock) {}

  private key(threadKey: string, siteName: string): string {
    return `${threadKey}\0${siteName}`;
  }

  async listForThread(threadKey: string): Promise<ThreadArtifact[]> {
    return [...this.rows.values()]
      .filter((row) => row.threadKey === threadKey)
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async get(
    threadKey: string,
    siteName: string,
  ): Promise<ThreadArtifact | undefined> {
    return this.rows.get(this.key(threadKey, siteName));
  }

  async listPinned(): Promise<ThreadArtifact[]> {
    return [...this.rows.values()]
      .filter((row) => row.pinnedToOps)
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async upsertOnWrite(input: {
    threadKey: string;
    siteName: string;
    title?: string | null;
    visibility?: ArtifactVisibility;
    createdBy?: string | null;
  }): Promise<ThreadArtifact> {
    const k = this.key(input.threadKey, input.siteName);
    const now = this.clock.now();
    const existing = this.rows.get(k);
    const next: ThreadArtifact = existing
      ? {
          ...existing,
          title:
            input.title !== undefined && input.title !== null
              ? input.title
              : existing.title,
          visibility: input.visibility ?? existing.visibility,
          version: existing.version + 1,
          updatedAt: now,
        }
      : {
          threadKey: input.threadKey,
          siteName: input.siteName,
          title: input.title ?? null,
          visibility: input.visibility ?? 'unlisted',
          version: 1,
          createdBy: input.createdBy ?? null,
          pinnedToOps: false,
          pinnedTitle: null,
          createdAt: now,
          updatedAt: now,
        };
    this.rows.set(k, next);
    return next;
  }

  async patch(
    threadKey: string,
    siteName: string,
    patch: {
      title?: string | null;
      visibility?: ArtifactVisibility;
      pinnedToOps?: boolean;
      pinnedTitle?: string | null;
    },
  ): Promise<ThreadArtifact | undefined> {
    const k = this.key(threadKey, siteName);
    const existing = this.rows.get(k);
    if (!existing) return undefined;
    const next: ThreadArtifact = {
      ...existing,
      title: patch.title !== undefined ? patch.title : existing.title,
      visibility:
        patch.visibility !== undefined ? patch.visibility : existing.visibility,
      pinnedToOps:
        patch.pinnedToOps !== undefined
          ? patch.pinnedToOps
          : existing.pinnedToOps,
      pinnedTitle:
        patch.pinnedTitle !== undefined
          ? patch.pinnedTitle
          : existing.pinnedTitle,
      updatedAt: this.clock.now(),
    };
    this.rows.set(k, next);
    return next;
  }

  async delete(threadKey: string, siteName: string): Promise<boolean> {
    return this.rows.delete(this.key(threadKey, siteName));
  }
}

export interface KthxSitesConfig {
  readonly internalUrl: string;
  readonly tokenFile: string;
  readonly publicZone: string;
}

export interface SiteFilePayload {
  readonly path: string;
  readonly content: string;
  readonly encoding?: 'utf8' | 'base64';
}

export interface CallerIdentity {
  readonly ownerLogin: string;
  readonly role: 'admin' | 'member';
  readonly principalKind?: 'human' | 'agent';
  readonly createdBy?: string | null;
  readonly privatePreview?: { source?: string };
}

export type SiteGrantRole = 'viewer' | 'editor' | 'admin';

export interface SiteGrantRecord {
  readonly site: string;
  readonly subject: string;
  readonly role: SiteGrantRole;
  readonly grantedBy: string;
  readonly createdAt: string;
}

export interface IssuedSiteToken {
  readonly id: string;
  readonly token: string;
  readonly subject: string;
  readonly allowedSites: readonly string[] | null;
  readonly maxRole: SiteGrantRole;
  readonly expiresAt: string;
}

interface SiteDocumentWrite {
  collection: string;
  id: string;
  doc: Record<string, unknown>;
  expectedEtag: string | null;
}

export interface KthxSitesClient {
  createSite(
    caller: CallerIdentity,
    input: {
      name?: string;
      visibility?: ArtifactVisibility;
      files?: readonly SiteFilePayload[];
      copyAudioPaths?: string[];
      sourceGeneration?: string;
    },
  ): Promise<{
    name: string;
    url: string;
    owner: string;
    visibility: ArtifactVisibility;
    generation: string;
    previewProof?: string;
  }>;
  readFiles(
    caller: CallerIdentity,
    site: string,
    paths?: readonly string[],
    textOnly?: boolean,
  ): Promise<{
    name: string;
    visibility: ArtifactVisibility;
    generation: string;
    canWrite?: boolean;
    files: {
      path: string;
      content?: string;
      omitted?: boolean;
      encoding: 'utf8' | 'base64';
      size: number;
      contentType: string;
    }[];
  }>;
  importAudio?(
    caller: CallerIdentity,
    site: string,
    path: string,
    bytes: Buffer<ArrayBuffer>,
    generation: string,
    signal?: AbortSignal,
  ): Promise<{
    name: string;
    path: string;
    visibility: ArtifactVisibility;
    generation: string;
    bytes: number;
    sha256: string;
  }>;
  writePreview?(
    caller: CallerIdentity,
    site: string,
    generation: string,
    files: readonly SiteFilePayload[],
    previewProof?: string,
  ): Promise<{ generation: string }>;
  writeFiles(
    caller: CallerIdentity,
    site: string,
    files: readonly SiteFilePayload[],
    deleteMissing?: boolean,
  ): Promise<{
    name: string;
    url: string;
    visibility: ArtifactVisibility;
    generation: string;
    uploaded: string[];
    deleted: string[];
  }>;
  setVisibility(
    caller: CallerIdentity,
    site: string,
    visibility: ArtifactVisibility,
  ): Promise<{
    name: string;
    url: string;
    visibility: ArtifactVisibility;
    generation: string;
  }>;
  setOwner(
    caller: CallerIdentity,
    site: string,
    owner: string,
    expectedOwner?: string,
  ): Promise<{
    name: string;
    url: string;
    owner: string;
    visibility: ArtifactVisibility;
    generation: string;
  }>;
  deleteSite(caller: CallerIdentity, site: string): Promise<void>;
  listSites(
    caller: CallerIdentity,
    scope: 'mine' | 'accessible' | 'public' | 'all',
    after?: string,
  ): Promise<{
    next: string | null;
    items: {
      name: string;
      url: string;
      owner: string | null;
      deployed: string | null;
      visibility?: ArtifactVisibility;
      role?: SiteGrantRole;
    }[];
  }>;
  queryDb(
    caller: CallerIdentity,
    site: string,
    query: {
      collection?: string;
      where?: unknown;
      orderBy?: string;
      limit?: number;
      offset?: number;
      count?: boolean;
    },
  ): Promise<unknown>;
  writeDocument(
    caller: CallerIdentity,
    site: string,
    input: SiteDocumentWrite,
  ): Promise<unknown>;
  mintToken?(
    caller: CallerIdentity,
    input: {
      subject?: string;
      allowedSites?: readonly string[] | null;
      maxRole?: SiteGrantRole;
      ttlSeconds?: number;
    },
  ): Promise<IssuedSiteToken>;
  revokeToken?(
    caller: CallerIdentity,
    target: { id?: string; token?: string; subject?: string },
  ): Promise<{ revoked: number }>;
  listGrants?(
    caller: CallerIdentity,
    site: string,
  ): Promise<{
    site: string;
    owner: string;
    visibility: ArtifactVisibility;
    items: SiteGrantRecord[];
  }>;
  upsertGrant?(
    caller: CallerIdentity,
    site: string,
    subject: string,
    role: SiteGrantRole,
  ): Promise<{ grant: SiteGrantRecord }>;
  deleteGrant?(
    caller: CallerIdentity,
    site: string,
    subject: string,
  ): Promise<void>;
}

export function createHttpKthxSitesClient(
  config: KthxSitesConfig,
  fetchImpl: typeof fetch = fetch,
): KthxSitesClient {
  const base = config.internalUrl.replace(/\/+$/, '');
  const readToken = async (): Promise<string> => {
    const token = (await Bun.file(config.tokenFile).text()).trim();
    if (!token) throw new Error(`empty token in ${config.tokenFile}`);
    return token;
  };

  async function requestJson<T>(
    caller: CallerIdentity,
    path: string,
    init: {
      method?: string;
      body?: unknown;
      bytes?: Buffer<ArrayBuffer>;
      generation?: string;
      signal?: AbortSignal;
    } = {},
  ): Promise<T> {
    const token = await readToken();
    const response = await fetchImpl(`${base}${path}`, {
      method: init.method ?? 'GET',
      headers: {
        'x-kthx-proxy-auth': `Bearer ${token}`,
        'x-kthx-owner-login': caller.ownerLogin,
        'x-kthx-role': caller.role,
        ...(caller.principalKind
          ? { 'x-kthx-principal-kind': caller.principalKind }
          : {}),
        ...(caller.privatePreview
          ? { 'x-kthx-private-preview': caller.privatePreview.source ?? '-' }
          : {}),
        ...(caller.createdBy ? { 'x-kthx-created-by': caller.createdBy } : {}),
        ...(init.bytes
          ? {
              'content-type': 'application/octet-stream',
              'if-match': `"${init.generation}"`,
            }
          : {}),
        ...(init.body !== undefined
          ? { 'content-type': 'application/json' }
          : {}),
      },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      ...(init.bytes
        ? { body: init.bytes, signal: init.signal, redirect: 'error' as const }
        : {}),
    });
    const text = await response.text();
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {}
    if (!response.ok) {
      const msg =
        typeof parsed === 'object' && parsed !== null && 'message' in parsed
          ? String((parsed as { message: unknown }).message)
          : text || `kthx returned ${response.status}`;
      throw new Error(msg);
    }
    return parsed as T;
  }

  return {
    createSite: (caller, input) =>
      requestJson(
        caller,
        caller.privatePreview
          ? '/api/internal/sites/preview-create'
          : '/api/internal/sites',
        {
          method: 'POST',
          body: input,
        },
      ),
    readFiles: (caller, site, paths, textOnly) => {
      const query = new URLSearchParams();
      if (paths?.length) query.set('paths', paths.join(','));
      if (textOnly) query.set('textOnly', '1');
      return requestJson(
        caller,
        `/api/internal/sites/${encodeURIComponent(site)}/files${query.size ? `?${query}` : ''}`,
      );
    },
    importAudio: (caller, site, path, bytes, generation, signal) =>
      requestJson(
        caller,
        `/api/internal/sites/${encodeURIComponent(site)}/files?${new URLSearchParams({ path })}`,
        { method: 'POST', bytes, generation, signal },
      ),
    writePreview: (caller, site, generation, files, previewProof) =>
      requestJson(
        caller,
        `/api/internal/sites/${encodeURIComponent(site)}/preview-files`,
        { method: 'PUT', body: { generation, files, previewProof } },
      ),
    writeFiles: (caller, site, files, deleteMissing = false) =>
      requestJson(
        caller,
        `/api/internal/sites/${encodeURIComponent(site)}/files`,
        {
          method: 'PUT',
          body: { files, deleteMissing },
        },
      ),
    setVisibility: (caller, site, visibility) =>
      requestJson(caller, `/api/internal/sites/${encodeURIComponent(site)}`, {
        method: 'PATCH',
        body: { visibility },
      }),
    setOwner: (caller, site, owner, expectedOwner) =>
      requestJson(caller, `/api/internal/sites/${encodeURIComponent(site)}`, {
        method: 'PATCH',
        body: { owner, expectedOwner },
      }),
    deleteSite: async (caller, site) => {
      await requestJson(
        caller,
        `/api/internal/sites/${encodeURIComponent(site)}`,
        { method: 'DELETE' },
      );
    },
    listSites: (caller, scope, after) => {
      const query = new URLSearchParams();
      if (scope === 'mine') query.set('owner', 'me');
      if (scope === 'accessible') query.set('owner', 'accessible');
      if (scope === 'all') query.set('scope', 'all');
      if (after) query.set('after', after);
      return requestJson(
        caller,
        `/api/internal/sites${query.size ? `?${query}` : ''}`,
      );
    },
    queryDb: (caller, site, query) =>
      requestJson(
        caller,
        `/api/internal/sites/${encodeURIComponent(site)}/db/query`,
        { method: 'POST', body: query },
      ),
    writeDocument: (caller, site, input) =>
      requestJson(
        caller,
        `/api/internal/sites/${encodeURIComponent(site)}/db/write`,
        { method: 'POST', body: input },
      ),
    mintToken: (caller, input) =>
      requestJson(caller, '/api/internal/tokens', {
        method: 'POST',
        body: input,
      }),
    revokeToken: (caller, target) =>
      requestJson(caller, '/api/internal/tokens', {
        method: 'DELETE',
        body: target,
      }),
    listGrants: (caller, site) =>
      requestJson(
        caller,
        `/api/internal/sites/${encodeURIComponent(site)}/grants`,
      ),
    upsertGrant: (caller, site, subject, role) =>
      requestJson(
        caller,
        `/api/internal/sites/${encodeURIComponent(site)}/grants`,
        { method: 'PUT', body: { subject, role } },
      ),
    deleteGrant: async (caller, site, subject) => {
      await requestJson(
        caller,
        `/api/internal/sites/${encodeURIComponent(site)}/grants/${encodeURIComponent(subject)}`,
        { method: 'DELETE' },
      );
    },
  };
}

export const KTHX_SITE_GUIDANCE = `# Site Artifacts (kthx)
You can build and update live interactive web apps directly with \`site_create\` and \`site_write_files\` (no build step or container cold start).
- Default visibility is \`unlisted\` (shareable at \`https://<name>.kthx.dev\`, hidden from public directory). Use \`household\` for Internal sites (LAN or tailnet only, no sign-in). Use the returned URL.
- Include \`<script src="/api/sdk.js"></script>\` for same-origin backends via \`window.kthx\`:
  - \`await kthx.ready\`, \`kthx.site\` (\`{name, url}\`), \`kthx.me\` (\`{id, person?}\`)
  - \`kthx.db.collection('items')\`: \`.create()\`, \`.list()\`, \`.where()\`, \`.update(id, patch)\`, \`.delete(id)\`, \`.subscribe({ onCreate, onUpdate, onDelete })\`
  - \`kthx.live.join('room')\`: realtime room messaging & presence (\`.send()\`, \`.on('message'|'peers'|'join'|'leave')\`)
  - \`kthx.files.upload(path, file)\`, \`kthx.ai.chat(prompt, { stream: true })\`
- Keep design self-contained in static HTML/CSS/JS.`;

const VisibilitySchema = Type.Union([
  Type.Literal('private'),
  Type.Literal('household'),
  Type.Literal('unlisted'),
  Type.Literal('public'),
]);

const FileSchema = Type.Object({
  path: Type.String({ minLength: 1, maxLength: 512 }),
  content: Type.String(),
  encoding: Type.Optional(
    Type.Union([Type.Literal('utf8'), Type.Literal('base64')]),
  ),
});

function said(text: string, isError = false): ToolExecutionResult {
  return { output: [{ type: 'text', text }], ...(isError ? { isError } : {}) };
}

export interface ThreadSiteToolDeps {
  readonly threadKey: string;
  readonly ownerLogin: string;
  readonly allowUnboundSites: boolean;
  readonly access?: import('./github-policy.ts').SiteAccessPolicy;
  readonly principalKind?: 'human' | 'agent';
  readonly createdByHuman?: string | null;
  readonly publicZone: string;
  readonly client: KthxSitesClient;
  readonly artifacts: ArtifactStore;
  readonly onArtifact?: (payload: ArtifactEventPayload) => void;
}

export function siteToolsForThread(
  deps: ThreadSiteToolDeps,
): ToolRegistration[] {
  const principalKind = deps.principalKind ?? 'human';
  const caller: CallerIdentity = {
    ownerLogin: deps.ownerLogin,
    role:
      principalKind === 'human' && deps.allowUnboundSites ? 'admin' : 'member',
    ...(deps.principalKind ? { principalKind: deps.principalKind } : {}),
    ...(deps.createdByHuman ? { createdBy: deps.createdByHuman } : {}),
  };

  const siteUrlFor = (
    site: string,
    visibility?: ArtifactVisibility,
    url?: string,
  ) =>
    visibility === 'household'
      ? `https://${site}.internal.${deps.publicZone}`
      : url || `https://${site}.${deps.publicZone}`;

  const allowedSites = deps.access?.allowedSites;
  const allowsSite = (site: string) =>
    allowedSites == null || allowedSites.includes(site);
  const siteDenied = 'This site is outside the current site grants.';
  const ensureThreadAccess = async (site: string): Promise<string | null> => {
    if (!allowsSite(site)) return siteDenied;
    if (deps.allowUnboundSites && principalKind === 'human') return null;
    if (principalKind === 'agent' && deps.client.listGrants) {
      const grants = await deps.client
        .listGrants(caller, site)
        .catch(() => null);
      if (
        grants &&
        (grants.owner === caller.ownerLogin ||
          grants.items.some(
            (g) => g.subject === caller.ownerLogin && g.role !== 'viewer',
          ))
      ) {
        return null;
      }
    }
    const bound = await deps.artifacts.get(deps.threadKey, site);
    if (!bound) {
      return `Site "${site}" is not bound to this thread. Restricted turns can only modify artifacts created or bound in the active thread.`;
    }
    return null;
  };

  const createTool: ToolRegistration = {
    name: 'site_create',
    description:
      'Create a new kthx site and bind it to this thread as a live artifact. Visibility defaults to unlisted.',
    parameters: Type.Object({
      name: Type.Optional(Type.String()),
      title: Type.Optional(Type.String()),
      visibility: Type.Optional(VisibilitySchema),
      files: Type.Array(FileSchema),
    }),
    execute: async (params) => {
      try {
        const input = params as unknown as {
          name?: string;
          title?: string;
          visibility?: ArtifactVisibility;
          files: SiteFilePayload[];
        };
        if (allowedSites && (!input.name || !allowsSite(input.name)))
          return said(siteDenied, true);
        const visibility = input.visibility ?? 'unlisted';
        const created = await deps.client.createSite(caller, {
          ...(input.name ? { name: input.name } : {}),
          visibility,
          files: input.files,
        });
        const artifact = await deps.artifacts.upsertOnWrite({
          threadKey: deps.threadKey,
          siteName: created.name,
          title: input.title ?? null,
          visibility: created.visibility,
          createdBy: deps.ownerLogin,
        });
        deps.onArtifact?.({
          site: created.name,
          url: siteUrlFor(created.name, created.visibility, created.url),
          title: artifact.title,
          visibility: artifact.visibility,
          version: artifact.version,
          pinnedToOps: artifact.pinnedToOps,
          filesChanged: input.files.map((f) => f.path),
        });
        return said(
          JSON.stringify({
            name: created.name,
            url: siteUrlFor(created.name, created.visibility, created.url),
            visibility: artifact.visibility,
            version: artifact.version,
          }),
        );
      } catch (error) {
        return said(
          error instanceof Error ? error.message : String(error),
          true,
        );
      }
    },
  };

  const writeFilesTool: ToolRegistration = {
    name: 'site_write_files',
    description:
      'Write or update files on an existing kthx site and bump its artifact revision.',
    parameters: Type.Object({
      site: Type.String({ minLength: 1 }),
      title: Type.Optional(Type.String()),
      files: Type.Array(FileSchema),
      deleteMissing: Type.Optional(Type.Boolean()),
    }),
    execute: async (params) => {
      try {
        const input = params as unknown as {
          site: string;
          title?: string;
          files: SiteFilePayload[];
          deleteMissing?: boolean;
        };
        const denied = await ensureThreadAccess(input.site);
        if (denied) return said(denied, true);

        const res = await deps.client.writeFiles(
          caller,
          input.site,
          input.files,
          input.deleteMissing === true,
        );
        const artifact = await deps.artifacts.upsertOnWrite({
          threadKey: deps.threadKey,
          siteName: input.site,
          ...(input.title !== undefined ? { title: input.title } : {}),
          visibility: res.visibility,
          createdBy: deps.ownerLogin,
        });
        deps.onArtifact?.({
          site: input.site,
          url: siteUrlFor(input.site, res.visibility, res.url),
          title: artifact.title,
          visibility: artifact.visibility,
          version: artifact.version,
          pinnedToOps: artifact.pinnedToOps,
          filesChanged: [...res.uploaded, ...res.deleted],
        });
        return said(
          JSON.stringify({
            name: input.site,
            url: siteUrlFor(input.site, res.visibility, res.url),
            visibility: artifact.visibility,
            version: artifact.version,
            uploaded: res.uploaded,
            deleted: res.deleted,
          }),
        );
      } catch (error) {
        return said(
          error instanceof Error ? error.message : String(error),
          true,
        );
      }
    },
  };

  const readFilesTool: ToolRegistration = {
    name: 'site_read_files',
    description: 'Read current file contents of an existing kthx site.',
    parameters: Type.Object({
      site: Type.String({ minLength: 1 }),
      paths: Type.Optional(Type.Array(Type.String())),
    }),
    execute: async (params) => {
      try {
        const input = params as unknown as { site: string; paths?: string[] };
        if (!allowsSite(input.site)) return said(siteDenied, true);
        const res = await deps.client.readFiles(
          caller,
          input.site,
          input.paths,
        );
        return said(JSON.stringify(res));
      } catch (error) {
        return said(
          error instanceof Error ? error.message : String(error),
          true,
        );
      }
    },
  };

  const listTool: ToolRegistration = {
    name: 'site_list',
    description:
      'List sites: accessible/owned sites, the public directory, or (for an admin) every site with its owner.',
    parameters: Type.Object({
      after: Type.Optional(
        Type.String({
          description: 'The next cursor from the preceding page.',
        }),
      ),
      scope: Type.Optional(
        Type.Union([
          Type.Literal('mine'),
          Type.Literal('accessible'),
          Type.Literal('public'),
          Type.Literal('all'),
        ]),
      ),
    }),
    execute: async (params) => {
      try {
        const input = params as unknown as {
          scope?: 'mine' | 'accessible' | 'public' | 'all';
          after?: string;
        };
        const res = await deps.client.listSites(
          caller,
          input.scope ?? (principalKind === 'agent' ? 'accessible' : 'mine'),
          input.after,
        );
        return said(
          JSON.stringify({
            ...res,
            items: res.items
              .filter((item) => allowsSite(item.name))
              .map((item) => ({
                ...item,
                url: siteUrlFor(item.name, item.visibility, item.url),
              })),
          }),
        );
      } catch (error) {
        return said(
          error instanceof Error ? error.message : String(error),
          true,
        );
      }
    },
  };

  const visibilityTool: ToolRegistration = {
    name: 'site_set_visibility',
    description:
      'Change site visibility (private | household for Internal, LAN or tailnet only | unlisted | public).',
    parameters: Type.Object({
      site: Type.String({ minLength: 1 }),
      visibility: VisibilitySchema,
    }),
    execute: async (params) => {
      try {
        const input = params as unknown as {
          site: string;
          visibility: ArtifactVisibility;
        };
        const denied = await ensureThreadAccess(input.site);
        if (denied) return said(denied, true);

        const res = await deps.client.setVisibility(
          caller,
          input.site,
          input.visibility,
        );
        const updated = await deps.artifacts.patch(deps.threadKey, input.site, {
          visibility: res.visibility,
        });
        const artifact =
          updated ??
          (await deps.artifacts.upsertOnWrite({
            threadKey: deps.threadKey,
            siteName: input.site,
            visibility: res.visibility,
            createdBy: deps.ownerLogin,
          }));
        deps.onArtifact?.({
          site: input.site,
          url: siteUrlFor(input.site, res.visibility, res.url),
          title: artifact.title,
          visibility: artifact.visibility,
          version: artifact.version,
          pinnedToOps: artifact.pinnedToOps,
        });
        return said(
          JSON.stringify({
            ...res,
            url: siteUrlFor(input.site, res.visibility, res.url),
          }),
        );
      } catch (error) {
        return said(
          error instanceof Error ? error.message : String(error),
          true,
        );
      }
    },
  };

  const ownerTool: ToolRegistration = {
    name: 'site_set_owner',
    description:
      'Hand a kthx site to another login, or take it back. An admin only. The owner is a login such as a person’s email; omit it to make the caller the owner.',
    parameters: Type.Object({
      site: Type.String({ minLength: 1 }),
      owner: Type.Optional(
        Type.String({
          minLength: 3,
          description: 'The login that owns the site; the caller when omitted.',
        }),
      ),
    }),
    execute: async (params) => {
      try {
        const input = params as unknown as { site: string; owner?: string };
        if (caller.role !== 'admin') {
          return said('Only an admin can change a site’s owner.', true);
        }
        if (!allowsSite(input.site)) return said(siteDenied, true);
        const res = await deps.client.setOwner(
          caller,
          input.site,
          input.owner ?? caller.ownerLogin,
        );
        return said(
          JSON.stringify({
            ...res,
            url: siteUrlFor(input.site, res.visibility, res.url),
          }),
        );
      } catch (error) {
        return said(
          error instanceof Error ? error.message : String(error),
          true,
        );
      }
    },
  };

  const deleteTool: ToolRegistration = {
    name: 'site_delete',
    description: 'Delete a kthx site and unbind it from this thread.',
    parameters: Type.Object({
      site: Type.String({ minLength: 1 }),
    }),
    execute: async (params) => {
      try {
        const input = params as unknown as { site: string };
        const denied = await ensureThreadAccess(input.site);
        if (denied) return said(denied, true);

        const prev = await deps.artifacts.get(deps.threadKey, input.site);
        await deps.client.deleteSite(caller, input.site);
        await deps.artifacts.delete(deps.threadKey, input.site);
        deps.onArtifact?.({
          site: input.site,
          url: siteUrlFor(input.site, prev?.visibility),
          title: prev?.title ?? null,
          visibility: prev?.visibility ?? 'unlisted',
          version: prev?.version ?? 1,
          pinnedToOps: false,
          deleted: true,
        });
        return said(JSON.stringify({ deleted: true, site: input.site }));
      } catch (error) {
        return said(
          error instanceof Error ? error.message : String(error),
          true,
        );
      }
    },
  };

  const dbQueryTool: ToolRegistration = {
    name: 'site_db_query',
    description:
      'Query a kthx site document database collection (list collections when collection is omitted).',
    parameters: Type.Object({
      site: Type.String({ minLength: 1 }),
      collection: Type.Optional(Type.String()),
      where: Type.Optional(Type.Any()),
      orderBy: Type.Optional(Type.String()),
      limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })),
      offset: Type.Optional(Type.Integer({ minimum: 0 })),
    }),
    execute: async (params) => {
      try {
        const input = params as unknown as {
          site: string;
          collection?: string;
          where?: unknown;
          orderBy?: string;
          limit?: number;
          offset?: number;
        };
        if (!allowsSite(input.site)) return said(siteDenied, true);
        const res = await deps.client.queryDb(caller, input.site, {
          ...(input.collection !== undefined
            ? { collection: input.collection }
            : {}),
          ...(input.where !== undefined ? { where: input.where } : {}),
          ...(input.orderBy !== undefined ? { orderBy: input.orderBy } : {}),
          ...(input.limit !== undefined ? { limit: input.limit } : {}),
          ...(input.offset !== undefined ? { offset: input.offset } : {}),
        });
        return said(JSON.stringify(res));
      } catch (error) {
        return said(
          error instanceof Error ? error.message : String(error),
          true,
        );
      }
    },
  };

  const dbWriteTool: ToolRegistration = {
    name: 'site_db_write',
    description:
      'Create one site document only if absent (expectedEtag: null), or patch one only if its current etag matches. Requires site editor access.',
    parameters: Type.Object({
      site: Type.String({ minLength: 1 }),
      collection: Type.String({ minLength: 1 }),
      id: Type.String({ minLength: 1 }),
      doc: Type.Record(Type.String(), Type.Unknown()),
      expectedEtag: Type.Union([
        Type.Null(),
        Type.String({ pattern: '^[a-f0-9]{64}$' }),
      ]),
    }),
    execute: async (params) => {
      try {
        const { site, ...input } = params as SiteDocumentWrite & {
          site: string;
        };
        const denied = await ensureThreadAccess(site);
        if (denied) return said(denied, true);
        return said(
          JSON.stringify(await deps.client.writeDocument(caller, site, input)),
        );
      } catch (error) {
        return said(
          error instanceof Error ? error.message : String(error),
          true,
        );
      }
    },
  };

  if (deps.access?.maxRole === 'viewer')
    return [readFilesTool, listTool, dbQueryTool];
  if (deps.access?.maxRole === 'editor')
    return [
      createTool,
      writeFilesTool,
      readFilesTool,
      listTool,
      visibilityTool,
      dbQueryTool,
      dbWriteTool,
    ];
  return [
    createTool,
    writeFilesTool,
    readFilesTool,
    listTool,
    visibilityTool,
    ownerTool,
    deleteTool,
    dbQueryTool,
    dbWriteTool,
  ];
}

export function scopedSiteTools(
  client: KthxSitesClient,
  agent: string,
  human: string,
): ToolRegistration[] {
  const caller: CallerIdentity = {
    ownerLogin: agent,
    principalKind: 'agent',
    role: 'member',
    createdBy: human,
  };
  let source: { name: string; generation: string } | undefined;
  let preview:
    | {
        name: string;
        generation: string;
        previewProof: string;
        caller: CallerIdentity;
      }
    | undefined;
  const checkName = (site: string) => {
    if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(site))
      throw Error('Invalid site name');
  };
  return [
    {
      name: 'site_read_files',
      description: `Read files as ${agent} using Site Access. Binary and oversized contents are omitted. Use paths to narrow text reads and copyAudioPaths on site_create for audio.`,
      parameters: Type.Object({
        site: Type.String(),
        paths: Type.Optional(Type.Array(Type.String())),
      }),
      execute: async (params) => {
        const { site, paths } = params as { site: string; paths?: string[] };
        source = undefined;
        checkName(site);
        const result = await client.readFiles(caller, site, paths, true);
        source = { name: site, generation: result.generation };
        let budget = 64 * 1024;
        const files = result.files.map(({ content, ...file }) => {
          if (
            file.encoding !== 'utf8' ||
            content === undefined ||
            Buffer.byteLength(content) > budget
          )
            return { ...file, omitted: true };
          budget -= Buffer.byteLength(content);
          return { ...file, content };
        });
        return said(JSON.stringify({ ...result, files }));
      },
    },
    {
      name: 'site_create',
      description:
        'Create a new private preview with an automatic name. Only the latest preview in this session can be edited.',
      parameters: Type.Object({
        files: Type.Array(FileSchema),
        copyAudioPaths: Type.Optional(
          Type.Array(Type.String(), {
            description:
              'From the last site read, copy selected MP3, WAV or OGG paths unchanged into the preview without uploading their contents.',
          }),
        ),
      }),
      execute: async (params) => {
        const { files, copyAudioPaths } = params as {
          files: SiteFilePayload[];
          copyAudioPaths?: string[];
        };
        const from = copyAudioPaths?.length ? source : undefined;
        if (copyAudioPaths?.length && !from)
          throw Error('Read the source before copying audio');
        const previewCaller = {
          ...caller,
          privatePreview: from ? { source: from.name } : {},
        };
        const result = await client.createSite(previewCaller, {
          visibility: 'private',
          files,
          ...(from && copyAudioPaths
            ? { copyAudioPaths, sourceGeneration: from.generation }
            : {}),
        });
        if (
          result.visibility !== 'private' ||
          result.name === from?.name ||
          result.owner !== human ||
          !result.previewProof ||
          !result.generation
        )
          throw Error('Invalid preview');
        preview = {
          name: result.name,
          generation: result.generation,
          previewProof: result.previewProof,
          caller: previewCaller,
        };
        return said(
          JSON.stringify({
            name: result.name,
            url: result.url,
            visibility: result.visibility,
          }),
        );
      },
    },
    {
      name: 'site_write_files',
      description: `Patch files as ${agent} on sites where Site Access grants Editor, or edit the latest private preview. Get explicit owner approval for live changes. Other files are preserved.`,
      parameters: Type.Object({
        site: Type.String(),
        files: Type.Array(FileSchema),
      }),
      execute: async (params) => {
        const { site, files } = params as {
          site: string;
          files: SiteFilePayload[];
        };
        checkName(site);
        const target = preview;
        if (site !== target?.name) {
          return said(
            JSON.stringify(await client.writeFiles(caller, site, files, false)),
          );
        }
        if (!client.writePreview) throw Error('Private preview unavailable');
        const result = await client.writePreview(
          target.caller,
          site,
          target.generation,
          files,
          target.previewProof,
        );
        if (preview === target)
          preview = { ...target, generation: result.generation };
        return said(`Updated private preview ${site}`);
      },
    },
  ];
}
