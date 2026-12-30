import { afterEach, describe, expect, test } from 'bun:test';
import type {
  ToolExecutionResult,
  ToolRegistration,
} from '@earendil-works/pi-durable';
import { threadKey } from '../src/channel.ts';
import { readConfig } from '../src/config.ts';
import { PersonalInstructions } from '../src/instructions.ts';
import { parsePeople } from '../src/people.ts';
import { lists, validateProfiles, withinCeiling } from '../src/profiles.ts';
import {
  type ArtifactEventPayload,
  type ArtifactVisibility,
  type CallerIdentity,
  createHttpKthxSitesClient,
  type KthxSitesClient,
  MemoryArtifactStore,
  scopedSiteTools,
  siteToolsForThread,
} from '../src/site-tools.ts';
import { MemoryThreadStore } from '../src/store.ts';
import { Threads } from '../src/threads.ts';
import { WebChannel, webRef } from '../src/web.ts';
import {
  busy,
  PROXY_AUTH_HEADER,
  PROXY_LOGIN_HEADER,
  WebApi,
} from '../src/web-api.ts';
import { MemoryWebStore } from '../src/web-store.ts';
import { FIXTURE_PROFILES as PROFILES } from './fixtures-profiles.ts';
import { StubBrain } from './stub-brain.ts';
import { FakeClock, RecordingInstruments, RecordingLog } from './support.ts';

const minimalConfig = {
  DISCORD_TOKEN: 'token',
  MATE_GUILD_ID: '1509024936717455381',
  MATE_ALLOWED_USER_IDS: '308072071949320204',
  MATE_ALLOWED_CHANNEL_IDS: '1509024937422356532',
  MATE_SANDBOX_IMAGE_FILE: '/var/run/mate/sandbox-image/image',
};

function textOf(res: ToolExecutionResult): string {
  const first = res.output?.[0];
  if (first?.type !== 'text') {
    throw new Error('expected text tool result');
  }
  return first.text;
}

async function runTool(
  tool: ToolRegistration,
  args: Record<string, unknown>,
): Promise<ToolExecutionResult> {
  const res = await tool.execute(args as never, {} as never, {} as never);
  if (res.kind !== undefined) {
    throw new Error('unexpected ToolPark');
  }
  return res;
}

function fakeKthxClient(
  calls: {
    method: string;
    caller: CallerIdentity;
    site?: string;
    arg?: unknown;
  }[],
): KthxSitesClient {
  const sites = new Map<
    string,
    {
      visibility: ArtifactVisibility;
      owner: string;
      files: Map<string, string>;
    }
  >();
  return {
    async createSite(caller, input) {
      const name = input.name ?? 'generated-site';
      const payload = input.files ?? [];
      const files = new Map(payload.map((f) => [f.path, f.content]));
      const visibility = input.visibility ?? 'unlisted';
      sites.set(name, { visibility, owner: caller.ownerLogin, files });
      calls.push({ method: 'createSite', caller, site: name, arg: input });
      return {
        name,
        url: `https://${name}.kthx.dev`,
        owner: caller.ownerLogin,
        visibility,
        generation: '1',
      };
    },
    async writeFiles(caller, site, files, deleteMissing) {
      const entry = sites.get(site) ?? {
        visibility: 'unlisted' as ArtifactVisibility,
        owner: caller.ownerLogin,
        files: new Map<string, string>(),
      };
      if (deleteMissing) entry.files.clear();
      for (const f of files) entry.files.set(f.path, f.content);
      sites.set(site, entry);
      calls.push({
        method: 'writeFiles',
        caller,
        site,
        arg: { files, deleteMissing },
      });
      return {
        name: site,
        url: `https://${site}.kthx.dev`,
        visibility: entry.visibility,
        generation: '2',
        uploaded: files.map((f) => f.path),
        deleted: [],
      };
    },
    async readFiles(caller, site, paths) {
      calls.push({ method: 'readFiles', caller, site, arg: paths });
      const entry = sites.get(site);
      if (!entry) throw new Error('site not found');
      const selected = [...entry.files.entries()].filter(
        ([path]) => !paths || paths.includes(path),
      );
      return {
        name: site,
        visibility: entry.visibility,
        generation: '2',
        files: selected.map(([path, content]) => ({
          path,
          content,
          encoding: 'utf8' as const,
          size: Buffer.byteLength(content),
          contentType: 'text/plain',
        })),
      };
    },
    async setVisibility(caller, site, visibility) {
      calls.push({ method: 'setVisibility', caller, site, arg: visibility });
      const entry = sites.get(site);
      if (!entry) throw new Error('site not found');
      entry.visibility = visibility;
      return {
        name: site,
        url: `https://${site}.kthx.dev`,
        visibility,
        generation: '3',
      };
    },
    async setOwner(caller, site, owner) {
      calls.push({ method: 'setOwner', caller, site, arg: owner });
      const entry = sites.get(site);
      if (!entry) throw new Error('site not found');
      entry.owner = owner;
      return {
        name: site,
        url: `https://${site}.kthx.dev`,
        owner,
        visibility: entry.visibility,
        generation: '4',
      };
    },
    async deleteSite(caller, site) {
      calls.push({ method: 'deleteSite', caller, site });
      if (!sites.delete(site)) throw new Error('site not found');
    },
    async listSites(caller, scope) {
      calls.push({ method: 'listSites', caller, arg: scope });
      return {
        next: null,
        items: [...sites.entries()].map(([name, entry]) => ({
          name,
          url: `https://${name}.kthx.dev`,
          owner: entry.owner,
          deployed: new Date(0).toISOString(),
          visibility: entry.visibility,
        })),
      };
    },
    async writeDocument(caller, site, input) {
      calls.push({ method: 'writeDocument', caller, site, arg: input });
      return { id: input.id };
    },
    async queryDb(caller, site, query) {
      calls.push({ method: 'queryDb', caller, site, arg: query });
      return { rows: [{ id: '1', ok: true }] };
    },
  };
}

describe('builder profile and config', () => {
  test('builder is validated, interactive under operator, and grants site tools without sandbox tools', () => {
    expect(() =>
      validateProfiles(PROFILES, { turnTimeoutMs: 60 * 60_000 }, 'operator'),
    ).not.toThrow();
    const builder = PROFILES.get('builder')!;
    const operator = PROFILES.get('operator')!;
    const investigator = PROFILES.get('investigator')!;

    expect(builder).toBeDefined();
    expect(builder.mode).toBe('interactive');
    expect(builder.tools.base).toEqual([]);
    expect(builder.grants.kthxSites).toBe(true);
    expect(builder.sandbox.network).toBe('mate-sandbox-reader');
    expect(builder.sandbox.spares).toBe(false);

    expect(lists(builder, 'site_create')).toBe(true);
    expect(lists(builder, 'site_write_files')).toBe(true);
    expect(lists(builder, 'bash')).toBe(false);
    expect(lists(builder, 'wake')).toBe(false);
    expect(lists(operator, 'site_create')).toBe(true);
    expect(lists(investigator, 'site_create')).toBe(false);

    expect(withinCeiling(operator, PROFILES).map((p) => p.id)).toContain(
      'builder',
    );
    expect(
      withinCeiling(investigator, PROFILES).map((p) => p.id),
    ).not.toContain('builder');
  });

  test('readConfig parses MATE_KTHX_INTERNAL_URL, MATE_KTHX_TOKEN_FILE, and MATE_KTHX_PUBLIC_ZONE', () => {
    expect(readConfig(minimalConfig).kthxSites).toBeNull();
    const configured = readConfig({
      ...minimalConfig,
      MATE_KTHX_INTERNAL_URL: 'http://kthx.kthx.svc.cluster.local/',
      MATE_KTHX_TOKEN_FILE: '/tmp/kthx-token',
      MATE_KTHX_PUBLIC_ZONE: '.Lab.KTHX.dev',
    });
    expect(configured.kthxSites).toEqual({
      internalUrl: 'http://kthx.kthx.svc.cluster.local',
      tokenFile: '/tmp/kthx-token',
      publicZone: 'lab.kthx.dev',
    });
  });
});

describe('MemoryArtifactStore and HTTP client', () => {
  test('MemoryArtifactStore tracks revisions, patches visibility and pinning, and deletes', async () => {
    const clock = new FakeClock(1_000);
    const store = new MemoryArtifactStore(clock);

    const v1 = await store.upsertOnWrite({
      threadKey: 'web:web:t1',
      siteName: 'demo-app',
      title: 'Demo',
      createdBy: 'jo@example.com',
    });
    expect(v1.version).toBe(1);
    expect(v1.visibility).toBe('unlisted');

    clock.advance(500);
    const v2 = await store.upsertOnWrite({
      threadKey: 'web:web:t1',
      siteName: 'demo-app',
      visibility: 'household',
      createdBy: 'jo@example.com',
    });
    expect(v2.version).toBe(2);
    expect(v2.title).toBe('Demo');
    expect(v2.visibility).toBe('household');

    clock.advance(500);
    const pinned = await store.patch('web:web:t1', 'demo-app', {
      pinnedToOps: true,
      pinnedTitle: 'Ops Widget',
    });
    expect(pinned?.pinnedToOps).toBe(true);
    expect(pinned?.pinnedTitle).toBe('Ops Widget');
    expect((await store.listPinned()).map((a) => a.siteName)).toEqual([
      'demo-app',
    ]);

    expect(await store.delete('web:web:t1', 'demo-app')).toBe(true);
    expect(await store.listPinned()).toEqual([]);
  });

  test('createHttpKthxSitesClient sends caller headers and bearer token from file', async () => {
    const tokenPath = `/tmp/mate-kthx-token-${crypto.randomUUID()}`;
    await Bun.write(tokenPath, 'sa-jwt-token\n');
    const seen: {
      url: string;
      method: string;
      headers: Headers;
      body: string;
    }[] = [];
    const client = createHttpKthxSitesClient(
      {
        internalUrl: 'http://kthx.internal',
        tokenFile: tokenPath,
        publicZone: 'kthx.dev',
      },
      (async (input: string | URL | Request, init?: RequestInit) => {
        const req = new Request(input, init);
        seen.push({
          url: req.url,
          method: req.method,
          headers: req.headers,
          body: await req.text(),
        });
        if (req.url.includes('/files?'))
          return Response.json({
            name: 'radio',
            visibility: 'private',
            generation: '1',
            files: [],
          });
        return Response.json({
          name: 'alpha',
          url: 'https://alpha.kthx.dev',
          owner: 'jo@example.com',
          visibility: 'unlisted',
          generation: '1',
        });
      }) as typeof fetch,
    );

    const res = await client.createSite(
      { ownerLogin: 'jo@example.com', role: 'admin' },
      {
        name: 'alpha',
        visibility: 'unlisted',
        files: [{ path: 'index.html', content: '<h1>hi</h1>' }],
      },
    );
    expect(res.name).toBe('alpha');
    expect(seen).toHaveLength(1);
    expect(seen[0]!.url).toBe('http://kthx.internal/api/internal/sites');
    expect(seen[0]!.headers.get('x-kthx-proxy-auth')).toBe(
      'Bearer sa-jwt-token',
    );
    expect(seen[0]!.headers.get('x-kthx-owner-login')).toBe('jo@example.com');
    expect(seen[0]!.headers.get('x-kthx-role')).toBe('admin');
    const caller = { ownerLogin: 'jo@example.com', role: 'member' } as const;
    await client.listSites(caller, 'mine');
    await client.listSites(caller, 'public', 'alpha');
    await client.listSites(caller, 'all');
    expect(seen.slice(1).map(({ url }) => url)).toEqual([
      'http://kthx.internal/api/internal/sites?owner=me',
      'http://kthx.internal/api/internal/sites?after=alpha',
      'http://kthx.internal/api/internal/sites?scope=all',
    ]);
    await client.createSite(
      {
        ownerLogin: 'builder-agent@kthx.dev',
        role: 'member',
        principalKind: 'agent',
        createdBy: 'jo@example.com',
      },
      {
        name: 'secret-notes',
        visibility: 'private',
        files: [{ path: 'index.html', content: '<p>private</p>' }],
      },
    );
    const agentCall = seen[4]!;
    expect(agentCall.headers.get('x-kthx-owner-login')).toBe(
      'builder-agent@kthx.dev',
    );
    expect(agentCall.headers.get('x-kthx-principal-kind')).toBe('agent');
    expect(agentCall.headers.get('x-kthx-created-by')).toBe('jo@example.com');
    expect(JSON.parse(agentCall.body).visibility).toBe('private');
    expect(agentCall.headers.has('x-kthx-private-preview')).toBe(false);
    const [read, , write] = scopedSiteTools(
      client,
      'agent@example.com',
      'jo@example.com',
    );
    await runTool(read!, {
      site: 'radio',
      paths: ['clip.mp3'],
      createdBy: 'other@example.com',
    });
    const scoped = seen[5]!;
    expect(scoped.headers.has('x-kthx-private-preview')).toBe(false);
    expect(scoped.headers.get('x-kthx-created-by')).toBe('jo@example.com');
    expect(scoped.url).toBe(
      'http://kthx.internal/api/internal/sites/radio/files?paths=clip.mp3&textOnly=1',
    );
    const files = [{ path: 'index.html', content: 'new' }];
    await runTool(write!, {
      site: 'radio',
      files,
      deleteMissing: true,
      ownerLogin: 'other@example.com',
    });
    const update = seen[6]!;
    expect(update.url).toBe(
      'http://kthx.internal/api/internal/sites/radio/files',
    );
    expect(update.method).toBe('PUT');
    expect(JSON.parse(update.body)).toEqual({ files, deleteMissing: false });
    for (const { headers } of [scoped, update]) {
      expect(headers.get('x-kthx-owner-login')).toBe('agent@example.com');
      expect(headers.get('x-kthx-principal-kind')).toBe('agent');
      expect(headers.get('x-kthx-role')).toBe('member');
      expect(headers.has('x-kthx-private-preview')).toBe(false);
    }
    await client.importAudio!(
      {
        ownerLogin: 'agent@example.com',
        role: 'member',
        principalKind: 'agent',
      },
      'radio',
      'vol2/song.ogg',
      Buffer.from('OggS'),
      '1',
    );
    const binary = seen[7]!;
    expect(binary.url).toBe(
      'http://kthx.internal/api/internal/sites/radio/files?path=vol2%2Fsong.ogg',
    );
    expect(binary.method).toBe('POST');
    expect(binary.headers.get('if-match')).toBe('"1"');
    expect(binary.headers.get('content-type')).toBe('application/octet-stream');
    expect(binary.headers.get('x-kthx-principal-kind')).toBe('agent');
    expect(binary.body).toBe('OggS');
    await Bun.file(tokenPath).delete();
  });
});

describe('siteToolsForThread', () => {
  test('creates, updates, queries, changes visibility, emits events, and enforces thread binding for non-operators', async () => {
    const clock = new FakeClock(10_000);
    const artifacts = new MemoryArtifactStore(clock);
    const calls: {
      method: string;
      caller: CallerIdentity;
      site?: string;
      arg?: unknown;
    }[] = [];
    const client = fakeKthxClient(calls);
    const events: ArtifactEventPayload[] = [];

    const memberTools = new Map(
      siteToolsForThread({
        threadKey: 'web:web:thread-a',
        ownerLogin: 'kid@example.com',
        allowUnboundSites: false,
        publicZone: 'kthx.dev',
        client,
        artifacts,
        onArtifact: (e) => events.push(e),
      }).map((t) => [t.name, t]),
    );

    const created = await runTool(memberTools.get('site_create')!, {
      name: 'chores',
      title: 'Chore Board',
      files: [{ path: 'index.html', content: '<h1>Chores</h1>' }],
    });
    expect(created.isError).toBeUndefined();
    expect(events[0]).toMatchObject({
      site: 'chores',
      visibility: 'unlisted',
      version: 1,
      filesChanged: ['index.html'],
    });

    const updated = await runTool(memberTools.get('site_write_files')!, {
      site: 'chores',
      files: [{ path: 'app.js', content: 'console.log(1);' }],
    });
    expect(updated.isError).toBeUndefined();
    expect(events[1]).toMatchObject({ site: 'chores', version: 2 });

    const vis = await runTool(memberTools.get('site_set_visibility')!, {
      site: 'chores',
      visibility: 'household',
    });
    expect(vis.isError).toBeUndefined();
    expect(JSON.parse(textOf(vis)).url).toBe(
      'https://chores.internal.kthx.dev',
    );
    expect(events[2]).toMatchObject({
      url: 'https://chores.internal.kthx.dev',
      site: 'chores',
      visibility: 'household',
    });

    const readRes = await runTool(memberTools.get('site_read_files')!, {
      site: 'chores',
    });
    expect(JSON.parse(textOf(readRes)).files).toHaveLength(2);

    const dbRes = await runTool(memberTools.get('site_db_query')!, {
      site: 'chores',
      collection: 'tasks',
    });
    expect(JSON.parse(textOf(dbRes)).rows).toHaveLength(1);

    const input = {
      collection: 'tasks',
      id: 'sweep',
      doc: { status: 'done' },
      expectedEtag: null,
    };
    const writeResult = await runTool(memberTools.get('site_db_write')!, {
      site: 'chores',
      ...input,
    });
    expect(JSON.parse(textOf(writeResult))).toEqual({ id: 'sweep' });
    expect(calls.at(-1)).toMatchObject({
      method: 'writeDocument',
      site: 'chores',
      arg: input,
    });

    const memberOwner = await runTool(memberTools.get('site_set_owner')!, {
      site: 'chores',
      owner: 'jo@example.com',
    });
    expect(memberOwner.isError).toBe(true);
    expect(textOf(memberOwner)).toContain('Only an admin');
    expect(calls.some((c) => c.method === 'setOwner')).toBe(false);

    const otherThreadTools = new Map(
      siteToolsForThread({
        threadKey: 'web:web:thread-b',
        ownerLogin: 'kid@example.com',
        allowUnboundSites: false,
        publicZone: 'kthx.dev',
        client,
        artifacts,
      }).map((t) => [t.name, t]),
    );
    const blockedWrite = await runTool(
      otherThreadTools.get('site_write_files')!,
      {
        site: 'chores',
        files: [{ path: 'index.html', content: 'pwn' }],
      },
    );
    expect(blockedWrite.isError).toBe(true);
    expect(textOf(blockedWrite)).toContain('not bound to this thread');

    const blockedDbWrite = await runTool(
      otherThreadTools.get('site_db_write')!,
      {
        site: 'chores',
        ...input,
      },
    );
    expect(blockedDbWrite.isError).toBe(true);
    expect(calls.filter((c) => c.method === 'writeDocument')).toHaveLength(1);

    const blockedDelete = await runTool(otherThreadTools.get('site_delete')!, {
      site: 'chores',
    });
    expect(blockedDelete.isError).toBe(true);

    const operatorOtherThreadTools = new Map(
      siteToolsForThread({
        threadKey: 'web:web:thread-b',
        ownerLogin: 'jo@example.com',
        allowUnboundSites: true,
        publicZone: 'kthx.dev',
        client,
        artifacts,
      }).map((t) => [t.name, t]),
    );
    const opWrite = await runTool(
      operatorOtherThreadTools.get('site_write_files')!,
      {
        site: 'chores',
        files: [
          { path: 'index.html', content: '<h1>Updated by operator</h1>' },
        ],
      },
    );
    expect(opWrite.isError).toBeUndefined();

    const opOwn = await runTool(
      operatorOtherThreadTools.get('site_set_owner')!,
      { site: 'chores', owner: 'jo@example.com' },
    );
    expect(opOwn.isError).toBeUndefined();
    expect(JSON.parse(textOf(opOwn)).owner).toBe('jo@example.com');
    expect(calls.find((c) => c.method === 'setOwner')).toMatchObject({
      site: 'chores',
      arg: 'jo@example.com',
    });

    const opTake = await runTool(
      operatorOtherThreadTools.get('site_set_owner')!,
      { site: 'chores' },
    );
    expect(JSON.parse(textOf(opTake)).owner).toBe('jo@example.com');

    const opAll = await runTool(operatorOtherThreadTools.get('site_list')!, {
      scope: 'all',
    });
    expect(opAll.isError).toBeUndefined();
    expect(JSON.parse(textOf(opAll)).items).toHaveLength(1);
    expect(calls.find((c) => c.method === 'listSites')).toMatchObject({
      arg: 'all',
    });

    const del = await runTool(memberTools.get('site_delete')!, {
      site: 'chores',
    });
    expect(del.isError).toBeUndefined();
    expect(events[3]).toMatchObject({ site: 'chores', deleted: true });
    expect(await artifacts.listForThread('web:web:thread-a')).toEqual([]);
  });
});

describe('WebApi artifact routes', () => {
  const servers: { stop(): void }[] = [];

  afterEach(() => {
    for (const s of servers.splice(0)) s.stop();
  });

  test('lists thread artifacts, patches visibility/pin, lists pinned ops widgets, and deletes', async () => {
    const clock = new FakeClock(20_000);
    const people = parsePeople({
      people: [
        {
          id: 'jo',
          name: 'Jo',
          logins: ['jo@example.com'],
          profile: 'operator',
          voiceId: null,
        },
      ],
    });
    const log = new RecordingLog();
    const metrics = new RecordingInstruments();
    const rows = new MemoryThreadStore(clock);
    const messages = new MemoryWebStore(clock);
    const artifacts = new MemoryArtifactStore(clock);
    const calls: {
      method: string;
      caller: CallerIdentity;
      site?: string;
      arg?: unknown;
    }[] = [];
    const client = fakeKthxClient(calls);
    await client.createSite(
      { ownerLogin: 'jo@example.com', role: 'admin' },
      {
        name: 'tracker',
        files: [{ path: 'index.html', content: '<h1>hi</h1>' }],
      },
    );

    const brain = new StubBrain({
      clock,
      script: (prompt) => [{ text: `ok: ${prompt}` }],
    });
    const threads = new Threads({
      defaultProfile: () => 'operator',
      profiles: PROFILES,
      channels: [],
      brain,
      store: rows,
      clock,
      log,
      config: {
        quietMs: 30 * 60_000,
        maxConcurrent: 3,
      },
      editCadenceMs: 1_000,
      runGraceMs: 100,
      metrics,
    });
    const channel = new WebChannel({
      people,
      store: messages,
      clock,
      log,
      busy: (id) => busy(threads, id),
    });
    await threads.add(channel);

    const prefs = new Map<string, string>();
    const instructions = new PersonalInstructions(
      {
        read: async (p) => prefs.get(p) ?? '',
        write: async (p, t) => {
          prefs.set(p, t);
        },
      },
      people,
      log,
    );
    const api = new WebApi({
      profiles: PROFILES,
      threads,
      rows,
      messages,
      fallback: () => false,
      instructions,
      channel,
      people,
      proxyAuth: { verify: async (token) => token === 'valid' },
      defaultVoice: () => false,
      artifacts,
      kthxSites: client,
      kthxPublicZone: 'kthx.dev',
      clock,
      log,
      metrics,
    });
    const server = Bun.serve({
      port: 0,
      fetch: (req, s) => api.fetch(req, s),
    });
    servers.push(server);
    const base = `http://127.0.0.1:${server.port}`;

    const req = async (
      path: string,
      init: { method?: string; body?: unknown } = {},
    ) =>
      fetch(`${base}${path}`, {
        method: init.method ?? 'GET',
        headers: {
          [PROXY_AUTH_HEADER]: 'Bearer valid',
          [PROXY_LOGIN_HEADER]: 'jo@example.com',
          origin: base,
          ...(init.body !== undefined
            ? { 'content-type': 'application/json' }
            : {}),
        },
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      });

    const createdRes = await req('/api/threads', {
      method: 'POST',
      body: { text: 'build tracker', profile: 'builder' },
    });
    expect(createdRes.status).toBe(201);
    const { thread } = (await createdRes.json()) as { thread: { id: string } };
    await artifacts.upsertOnWrite({
      threadKey: threadKey(webRef(thread.id)),
      siteName: 'tracker',
      title: 'Tracker',
      createdBy: 'jo@example.com',
    });

    const listRes = await req(`/api/threads/${thread.id}/artifacts`);
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as {
      artifacts: { site: string; visibility: string; pinnedToOps: boolean }[];
    };
    expect(listBody.artifacts).toHaveLength(1);
    expect(listBody.artifacts[0]!.site).toBe('tracker');

    const patchRes = await req(`/api/threads/${thread.id}/artifacts/tracker`, {
      method: 'PATCH',
      body: {
        visibility: 'household',
        pinnedToOps: true,
        pinnedTitle: 'Family Tracker',
      },
    });
    expect(patchRes.status).toBe(200);
    const patchBody = (await patchRes.json()) as {
      artifact: {
        visibility: string;
        pinnedToOps: boolean;
        pinnedTitle: string;
      };
    };
    expect(patchBody.artifact).toMatchObject({
      visibility: 'household',
      pinnedToOps: true,
      pinnedTitle: 'Family Tracker',
    });
    expect(
      calls.some((c) => c.method === 'setVisibility' && c.site === 'tracker'),
    ).toBe(true);

    const pinnedRes = await req('/api/artifacts/pinned');
    expect(pinnedRes.status).toBe(200);
    const pinnedBody = (await pinnedRes.json()) as {
      artifacts: { site: string; pinnedTitle: string }[];
    };
    expect(pinnedBody.artifacts).toMatchObject([
      { site: 'tracker', threadId: thread.id },
    ]);

    const privateRes = await req(
      `/api/threads/${thread.id}/artifacts/tracker`,
      {
        method: 'PATCH',
        body: { visibility: 'private' },
      },
    );
    expect(privateRes.status).toBe(200);
    expect(await privateRes.json()).toMatchObject({
      artifact: { visibility: 'private' },
    });
    expect(calls).toContainEqual(
      expect.objectContaining({
        method: 'setVisibility',
        site: 'tracker',
        arg: 'private',
      }),
    );

    const delRes = await req(`/api/threads/${thread.id}/artifacts/tracker`, {
      method: 'DELETE',
    });
    expect(delRes.status).toBe(200);
    expect(
      calls.some((c) => c.method === 'deleteSite' && c.site === 'tracker'),
    ).toBe(true);
    const afterDel = (await (
      await req(`/api/threads/${thread.id}/artifacts`)
    ).json()) as { artifacts: unknown[] };
    expect(afterDel.artifacts).toEqual([]);
  });
});

test('native site tools enforce the current site allowlist and role before delegation', async () => {
  const calls: Parameters<typeof fakeKthxClient>[0] = [];
  const tools = siteToolsForThread({
    threadKey: 'web:web:restricted',
    ownerLogin: 'notes-agent@kthx.dev',
    allowUnboundSites: false,
    principalKind: 'agent',
    publicZone: 'kthx.dev',
    client: fakeKthxClient(calls),
    artifacts: new MemoryArtifactStore(new FakeClock(0)),
    access: { allowedSites: ['allowed'], maxRole: 'viewer' },
  });
  expect(tools.map(({ name }) => name)).toEqual([
    'site_read_files',
    'site_list',
    'site_db_query',
  ]);
  const read = tools.find(({ name }) => name === 'site_read_files')!;
  expect((await runTool(read, { site: 'outside' })).isError).toBe(true);
  expect(calls).toEqual([]);
  await runTool(read, { site: 'allowed' });
  expect(calls.at(-1)).toMatchObject({ method: 'readFiles', site: 'allowed' });
});

test('scoped previews never use generic writes or caller-selected create targets', async () => {
  const client = fakeKthxClient([]);
  const created = client.createSite;
  client.createSite = async (caller, input) => {
    expect(input).toEqual({ visibility: 'private', files: [] });
    return {
      ...(await created(caller, input)),
      owner: 'owner',
      previewProof: 'fixture-proof',
    };
  };
  const denied: string[] = [];
  client.writeFiles = async (caller, site) => {
    denied.push(site);
    expect(caller.ownerLogin).toBe('disco');
    throw Error('Forbidden');
  };
  const writes: string[] = [];
  client.writePreview = async (_, site, generation, _files, proof) => {
    expect(proof).toBe('fixture-proof');
    writes.push(`${site}:${generation}`);
    return { generation: '2' };
  };
  const [read, create, write] = scopedSiteTools(client, 'disco', 'owner');
  await expect(runTool(read!, { site: 'other' })).rejects.toThrow();
  await expect(
    runTool(write!, { site: 'generated-site', files: [] }),
  ).rejects.toThrow();
  const response = await runTool(create!, {
    name: 'radio',
    visibility: 'public',
    files: [],
  });
  expect(textOf(response)).not.toContain('fixture-proof');
  await expect(runTool(write!, { site: 'radio', files: [] })).rejects.toThrow();
  await runTool(write!, { site: 'generated-site', files: [] });
  await runTool(write!, { site: 'generated-site', files: [] });
  expect(writes).toEqual(['generated-site:1', 'generated-site:2']);
  expect(denied).toEqual(['generated-site', 'radio']);
  await expect(
    runTool(write!, { site: '../other', files: [] }),
  ).rejects.toThrow('Invalid site');
});

test('scoped reads bound tool context and copy audio by path at the observed generation', async () => {
  const client = fakeKthxClient([]);
  const audio = 'tracks/song.mp3';
  client.readFiles = async () => ({
    name: 'radio',
    visibility: 'private',
    generation: 'v1',
    files: [
      {
        path: audio,
        encoding: 'base64',
        content: 'A'.repeat(11_184_812),
        size: 8388608,
        contentType: 'audio/mpeg',
      },
      {
        path: 'big.js',
        encoding: 'utf8',
        content: 'x'.repeat(65537),
        size: 65537,
        contentType: 'text/javascript',
      },
      {
        path: 'index.html',
        encoding: 'utf8',
        content: 'hello',
        size: 5,
        contentType: 'text/html',
      },
    ],
  });
  client.createSite = async (_, input) => {
    expect(input).toEqual({
      files: [],
      visibility: 'private',
      copyAudioPaths: [audio],
      sourceGeneration: 'v1',
    });
    return {
      name: 'preview',
      visibility: 'private',
      generation: 'v2',
      owner: 'owner',
      url: 'https://preview.example',
      previewProof: 'fixture-proof',
    };
  };
  const [read, create] = scopedSiteTools(client, 'agent', 'owner');
  const params = {
    files: [],
    copyAudioPaths: [audio],
    sourceGeneration: 'ignored',
  };
  await expect(runTool(create!, params)).rejects.toThrow();
  const text = textOf(await runTool(read!, { site: 'radio' }));
  expect(text.length).toBeLessThan(1024);
  expect(JSON.parse(text).files).toMatchObject([
    { path: audio, omitted: true },
    { path: 'big.js', omitted: true },
    { path: 'index.html', content: 'hello' },
  ]);
  await runTool(create!, params);
});
