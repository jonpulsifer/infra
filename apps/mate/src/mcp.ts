import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Context } from '@earendil-works/chord/context';
import { validateToolArguments } from '@earendil-works/pi-ai';
import type { ToolExecutionResult } from '@earendil-works/pi-durable';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import {
  StreamableHTTPClientTransport,
  StreamableHTTPError,
} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  ErrorCode,
  McpError,
  type Tool as McpTool,
} from '@modelcontextprotocol/sdk/types.js';
import type { TSchema } from 'typebox';
import { scopedVoice } from './agents.ts';
import type {
  BridgedTool,
  McpBridge,
  McpBridgeOptions,
} from './brain-inputs.ts';
import { type Clock, type Handle, systemClock } from './clock.ts';
import { plain } from './log.ts';
import { redact } from './redact.ts';
import { TAKE_LIMIT } from './web-audio.ts';

export const MCP_CONNECT_TIMEOUT_MS = 10_000;
export const MCP_CALL_TIMEOUT_MS = 120_000;
export const MCP_RETRY_MS = 60_000;
export const unreachable = (name: string) => `${name} is unreachable`;
export const MAX_RESULT_CHARS = 50 * 1024;
const MAX_NAME = 64;
const SUFFIX = 7;

const UNBOUNDED_BY_HARNESS = {
  maxBytes: MAX_RESULT_CHARS * 4 + 1024,
  maxLines: Number.MAX_SAFE_INTEGER,
} as const;

type CallResult = Awaited<ReturnType<Client['callTool']>>;

interface Listed {
  readonly signature: string;
  readonly tool: BridgedTool;
}

interface Connection {
  readonly client: Client;
  inflight: number;
  retired: boolean;
  checking: Promise<void> | null;
}

type Failure = 'answered' | 'unclear' | 'down';

export const mcpAudio = new AsyncLocalStorage<
  (data: Buffer, index: number) => Promise<boolean>
>();
const mcpTurnHeaders = new AsyncLocalStorage<Record<string, string>>();

export function withMcpHeaders<T>(
  headers: Record<string, string>,
  run: () => Promise<T>,
): Promise<T> {
  return mcpTurnHeaders.run(headers, run);
}

export function createMcpBridge(options: McpBridgeOptions): McpBridge {
  return new ServerBridge(options);
}

class ServerBridge implements McpBridge {
  private readonly clock: Clock;
  private readonly listed = new Map<string, Listed>();
  private readonly names = new Map<string, string>();
  private readonly owners = new Map<string, string>();
  private readonly listeners = new Set<() => void>();
  private readonly waiters = new Set<(up: boolean) => void>();
  private readonly open = new Set<Connection>();
  private current: Connection | null = null;
  private readonly shutdown = new AbortController();
  private connecting: Promise<void> | null = null;
  private timer: Handle | null = null;
  private started = false;
  private closed = false;
  private everListed = false;

  constructor(private readonly options: McpBridgeOptions) {
    this.clock = options.clock ?? systemClock;
  }

  status(includeDescriptions = false) {
    if (this.options.prefix !== '' || this.listed.size === 0) {
      return [
        {
          name: this.options.name,
          online: !!this.current,
          tools: [...this.listed.keys()].sort(),
          ...(includeDescriptions && this.options.oauth
            ? {
                descriptions: Object.fromEntries(
                  [...this.listed].map(([name, entry]) => [
                    name,
                    entry.tool.description.slice(0, 1024),
                  ]),
                ),
              }
            : {}),
        },
      ];
    }
    const grouped = new Map<string, string[]>();
    for (const name of [...this.listed.keys()].sort()) {
      const cut = name.indexOf('_');
      const server = cut > 0 ? name.slice(0, cut) : this.options.name;
      const list = grouped.get(server) ?? [];
      list.push(name);
      grouped.set(server, list);
    }
    return [...grouped.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([name, tools]) => ({
        name,
        online: !!this.current,
        tools,
      }));
  }

  async reload(name: string) {
    if (this.options.name !== name || this.closed) return;
    await this.connecting;
    const old = this.current;
    this.current = null;
    if (old) {
      old.retired = true;
      if (old.inflight === 0) await this.shut(old);
    }
    this.listed.clear();
    this.notify();
    await this.connect();
  }

  ownerTools(): readonly BridgedTool[] {
    const { oauth } = this.options;
    if (!oauth || !this.current) return [];
    return [...this.listed.values()]
      .map(({ tool }) => tool)
      .filter((tool) => oauth.enabled.includes(tool.name));
  }

  tools(): readonly BridgedTool[] {
    if (this.options.oauth) return [];
    return [...this.listed.values()].map((entry) => entry.tool);
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  start(): void {
    if (this.started || this.closed) return;
    this.started = true;
    void this.connect();
  }

  ready(timeoutMs: number): Promise<boolean> {
    if (this.everListed || this.options.oauth) return Promise.resolve(true);
    if (this.closed) return Promise.resolve(false);
    return new Promise((resolve) => {
      const done = (up: boolean) => {
        this.clock.cancel(timer);
        this.waiters.delete(done);
        resolve(up);
      };
      const timer = this.clock.after(timeoutMs, () => done(false));
      this.waiters.add(done);
    });
  }

  async close(): Promise<void> {
    this.closed = true;
    this.shutdown.abort();
    this.listed.clear();
    if (this.timer) this.clock.cancel(this.timer);
    this.timer = null;
    for (const done of [...this.waiters]) done(false);
    this.current = null;
    await Promise.all([...this.open].map((c) => this.shut(c)));
  }

  private connect(): Promise<void> {
    if (this.closed || this.current) return Promise.resolve();
    this.connecting ??= this.attempt().finally(() => {
      this.connecting = null;
    });
    return this.connecting;
  }

  private async attempt(): Promise<void> {
    const { name, url, token, tokenFile, discoveryHeaders, log, metrics } =
      this.options;
    const client = new Client({ name: 'mate', version: '1' });
    try {
      const { oauth } = this.options;
      if (oauth && !(await oauth.access())) {
        metrics?.mcpUp(name, false);
        this.listed.clear();
        this.notify();
        return;
      }
      await client.connect(
        new StreamableHTTPClientTransport(new URL(url), {
          requestInit: token
            ? { headers: { Authorization: `Bearer ${token}` } }
            : {},
          fetch: async (input, init) => {
            const headers = new Headers(init?.headers);
            if (oauth) {
              const access = await oauth.access();
              if (!access || String(input) !== oauth.provider.resource)
                throw new Error('Unauthorized MCP request');
              headers.set('Authorization', `Bearer ${access}`);
              return fetch(input, { ...init, headers, redirect: 'error' });
            }
            if (tokenFile) {
              try {
                const jwt = readFileSync(tokenFile, 'utf8').trim();
                if (jwt) headers.set('Authorization', `Bearer ${jwt}`);
              } catch (error) {
                log.warn('MCP token file could not be read', {
                  file: tokenFile,
                  error: redact(plain(error)),
                });
              }
              if (!headers.has('Authorization'))
                throw new Error('MCP credential unavailable');
            }
            const extra = mcpTurnHeaders.getStore();
            const applied = extra ?? discoveryHeaders;
            if (applied) {
              for (const [k, v] of Object.entries(applied)) {
                headers.set(k, v);
              }
            }
            if (!tokenFile && !applied) return fetch(input, init);
            return fetch(input, { ...init, headers });
          },
        }),
        { timeout: MCP_CONNECT_TIMEOUT_MS },
      );
      const tools = await listAll(client);
      if (this.closed) {
        await client.close();
        return;
      }
      const connection: Connection = {
        client,
        inflight: 0,
        retired: false,
        checking: null,
      };
      this.open.add(connection);
      this.current = connection;
      this.merge(tools);
      metrics?.mcpUp(name, true);
      log.info(`${name} MCP listed`, {
        tools: tools.length,
        ...(oauth
          ? {
              listed: this.listed.size,
              available: scopedVoice.filter((name) => this.listed.has(name)),
              approved: scopedVoice.filter(
                (name) => this.listed.has(name) && oauth.enabled.includes(name),
              ),
            }
          : {}),
      });
      this.everListed = true;
      for (const done of [...this.waiters]) done(true);
    } catch (error) {
      await client.close().catch(() => {});
      if (this.closed) return;
      metrics?.mcpUp(name, false);
      log.warn(`${name} MCP unreachable`, {
        error: this.options.oauth
          ? 'Hosted MCP connection failed'
          : redact(plain(error)),
        retryMs: MCP_RETRY_MS,
      });
    }
    this.schedule();
  }

  private schedule(): void {
    if (this.closed || this.timer) return;
    this.timer = this.clock.after(MCP_RETRY_MS, () => {
      this.timer = null;
      void (this.current ? this.check(this.current) : this.connect());
    });
  }

  private check(connection: Connection): Promise<void> {
    if (this.current !== connection) return Promise.resolve();
    connection.checking ??= this.relist(connection).finally(() => {
      connection.checking = null;
    });
    return connection.checking;
  }

  private async relist(connection: Connection): Promise<void> {
    try {
      const tools = await this.using(connection, listAll);
      if (this.current !== connection) return;
      this.merge(tools);
      this.options.metrics?.mcpUp(this.options.name, true);
    } catch (error) {
      this.down(connection, error);
    }
    this.schedule();
  }

  private async using<T>(
    connection: Connection,
    work: (client: Client) => Promise<T>,
  ): Promise<T> {
    connection.inflight += 1;
    try {
      return await work(connection.client);
    } finally {
      connection.inflight -= 1;
      if (connection.retired && connection.inflight === 0) {
        void this.shut(connection);
      }
    }
  }

  private down(connection: Connection, error: unknown): void {
    if (this.current !== connection) return;
    this.current = null;
    connection.retired = true;
    if (connection.inflight === 0) void this.shut(connection);
    this.options.metrics?.mcpUp(this.options.name, false);
    this.options.log.warn(`${this.options.name} MCP connection lost`, {
      error: this.options.oauth
        ? 'Hosted MCP connection failed'
        : redact(plain(error)),
    });
    void this.connect();
  }

  private async shut(connection: Connection): Promise<void> {
    if (!this.open.delete(connection)) return;
    await connection.client.close().catch(() => {});
  }

  private merge(tools: readonly McpTool[]): void {
    let changed = false;
    if (this.options.oauth) {
      const live = new Set(tools.map((tool) => tool.name));
      for (const name of this.listed.keys()) {
        if (!live.has(this.owners.get(name) ?? '')) {
          this.listed.delete(name);
          changed = true;
        }
      }
    }
    for (const tool of namingOrder(tools, this.options.prefix)) {
      const name = this.nameFor(tool.name);
      const signature = JSON.stringify([tool.description, tool.inputSchema]);
      if (this.listed.get(name)?.signature === signature) continue;
      const bridged = this.bridge(tool, name);
      const problem = compileProblem(bridged);
      if (problem) {
        if (this.options.oauth && this.listed.delete(name)) changed = true;
        this.options.log.warn(`${this.options.name} MCP tool dropped`, {
          tool: tool.name,
          error: problem,
        });
        continue;
      }
      this.listed.set(name, { signature, tool: bridged });
      changed = true;
    }
    if (changed) this.notify();
  }

  private notify() {
    for (const listener of [...this.listeners]) {
      try {
        listener();
      } catch (error) {
        this.options.log.error(`${this.options.name} MCP listener failed`, {
          error: plain(error),
        });
      }
    }
  }

  private nameFor(mcpName: string): string {
    const known = this.names.get(mcpName);
    if (known) return known;
    const { prefix } = this.options;
    const base = piName(prefix, mcpName);
    let n = 0;
    let name =
      base === `${prefix}${mcpName}` ? base : suffixed(base, mcpName, n++);
    while (this.owners.has(name)) name = suffixed(base, mcpName, n++);
    if (name !== base) {
      this.options.log.warn(`${this.options.name} MCP tool renamed`, {
        tool: mcpName,
        name,
        taken: this.owners.get(base),
      });
    }
    this.names.set(mcpName, name);
    this.owners.set(name, mcpName);
    return name;
  }

  private bridge(tool: McpTool, name: string): BridgedTool {
    return {
      name,
      description:
        tool.description ?? `The ${this.options.name} ${tool.name} tool.`,
      parameters: tool.inputSchema as unknown as TSchema,
      replay: 'unsafe',
      outputLimits: UNBOUNDED_BY_HARNESS,
      execute: (args, _api, context) =>
        this.call(tool.name, args as Record<string, unknown>, context),
    };
  }

  private async call(
    name: string,
    args: Record<string, unknown>,
    { abortSignal: signal }: Context,
  ): Promise<ToolExecutionResult> {
    const { name: server, metrics, oauth } = this.options;
    const exposed = this.names.get(name) ?? '';
    if (
      this.closed ||
      (oauth && (!this.listed.has(exposed) || !oauth.enabled.includes(exposed)))
    )
      return failed('Tool not enabled');
    const connection = this.current;
    if (!connection) {
      metrics?.mcpCall(server, 'unavailable');
      return failed(unreachable(server));
    }
    let result: CallResult;
    try {
      result = await this.using(connection, (client) =>
        client.callTool({ name, arguments: args }, undefined, {
          signal,
          timeout: MCP_CALL_TIMEOUT_MS,
        }),
      );
    } catch (error) {
      if (signal?.aborted) {
        metrics?.mcpCall(server, 'aborted');
        throw new Error(`${server} ${name} was cancelled`);
      }
      const failure = classify(error);
      if (failure === 'down') {
        metrics?.mcpCall(server, 'unavailable');
        this.down(connection, error);
        return failed(
          oauth
            ? unreachable(server)
            : `${unreachable(server)}: ${redact(plain(error))}`,
        );
      }
      metrics?.mcpCall(server, 'error');
      if (failure === 'unclear') void this.check(connection);
      return failed(oauth ? 'Hosted MCP request failed' : redact(plain(error)));
    }
    const attach = mcpAudio.getStore();
    const receipt =
      attach && !result.isError && !signal?.aborted
        ? await attachAudio(result, attach, signal)
        : '';
    const text = bounded(server, receipt + resultText(result, !!attach));
    if (result.isError) {
      metrics?.mcpCall(server, 'error');
      return failed(text || `${server} ${name} failed`);
    }
    metrics?.mcpCall(server, 'ok');
    return { output: [{ type: 'text', text }] };
  }
}

function failed(text: string): ToolExecutionResult {
  return { output: [{ type: 'text', text }], isError: true };
}

async function listAll(client: Client): Promise<McpTool[]> {
  const tools: McpTool[] = [];
  let cursor: string | undefined;
  const seen = new Set<string>();
  do {
    if (cursor && (seen.has(cursor) || seen.size >= 100))
      throw new Error('Invalid MCP pagination');
    if (cursor) seen.add(cursor);
    const page = await client.listTools(cursor ? { cursor } : undefined, {
      timeout: MCP_CONNECT_TIMEOUT_MS,
    });
    if (tools.length + page.tools.length > 4096)
      throw new Error('MCP inventory too large');
    tools.push(...page.tools);
    cursor = page.nextCursor;
  } while (cursor);
  return tools;
}

function piName(prefix: string, mcpName: string): string {
  return `${prefix}${mcpName}`
    .replace(/[^A-Za-z0-9_-]/g, '_')
    .slice(0, MAX_NAME);
}

function suffixed(base: string, mcpName: string, n: number): string {
  const hex = createHash('sha256')
    .update(n === 0 ? mcpName : `${mcpName}#${n}`)
    .digest('hex');
  return `${base.slice(0, MAX_NAME - SUFFIX)}_${hex.slice(0, SUFFIX - 1)}`;
}

function namingOrder(tools: readonly McpTool[], prefix: string): McpTool[] {
  const rank = (tool: McpTool) =>
    piName(prefix, tool.name) === `${prefix}${tool.name}` ? 0 : 1;
  return [...tools].sort(
    (a, b) =>
      rank(a) - rank(b) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
  );
}

function compileProblem(tool: BridgedTool): string | null {
  try {
    validateToolArguments(tool, {
      type: 'toolCall',
      id: 'schema-check',
      name: tool.name,
      arguments: {},
    });
    return null;
  } catch (error) {
    const message = plain(error);
    return message.startsWith('Validation failed for tool') ? null : message;
  }
}

function classify(error: unknown): Failure {
  if (error instanceof McpError) {
    if (error.code === ErrorCode.ConnectionClosed) return 'down';
    return error.code === ErrorCode.RequestTimeout ? 'unclear' : 'answered';
  }
  if (error instanceof TypeError) return 'down';
  if (
    error instanceof StreamableHTTPError &&
    (error.code === 401 || error.code === 403)
  ) {
    return 'down';
  }
  return 'unclear';
}

async function attachAudio(
  result: CallResult,
  attach: (data: Buffer, index: number) => Promise<boolean>,
  signal?: AbortSignal | null,
): Promise<string> {
  if (!('content' in result) || !Array.isArray(result.content)) return '';
  let takes = 0;
  let attached = 0;
  for (const block of result.content) {
    if (takes === 4 || signal?.aborted) break;
    if (block.type !== 'audio' && block.type !== 'resource') continue;
    const resource = block.type === 'resource' ? block.resource : block;
    if (resource.mimeType !== 'audio/mpeg' && resource.mimeType !== 'audio/mp3')
      continue;
    const encoded =
      block.type === 'audio'
        ? block.data
        : 'blob' in block.resource
          ? block.resource.blob
          : undefined;
    if (typeof encoded !== 'string') continue;
    takes++;
    if (
      !encoded ||
      encoded.length > 4 * Math.ceil(TAKE_LIMIT / 3) ||
      encoded.length % 4 ||
      Buffer.byteLength(encoded, 'base64') > TAKE_LIMIT
    )
      continue;
    const data = Buffer.from(encoded, 'base64');
    if (data.length > TAKE_LIMIT || data.toString('base64') !== encoded)
      continue;
    try {
      if (await attach(data, takes)) attached++;
    } catch {}
  }
  return takes
    ? `Private chat audio: ${attached} of ${takes} takes attached. Do not repeat a generation to retry attachment.\n`
    : '';
}

function resultText(result: CallResult, privateAudio: boolean): string {
  if (!('content' in result) || !Array.isArray(result.content)) {
    return JSON.stringify(
      'toolResult' in result ? result.toolResult : result,
      null,
      2,
    );
  }
  const parts = result.content.map((block) => {
    switch (block.type) {
      case 'text':
        return block.text;
      case 'resource':
        if (block.resource.mimeType?.startsWith('audio/')) return '[resource]';
        return 'text' in block.resource
          ? block.resource.text
          : resourceLabel(block.resource, privateAudio);
      case 'resource_link':
        return resourceLabel(block, privateAudio);
      default:
        return `[${block.type} ${block.mimeType}]`;
    }
  });
  if (parts.length === 0 && result.structuredContent !== undefined) {
    return JSON.stringify(result.structuredContent, null, 2);
  }
  return parts.join('\n');
}

function resourceLabel(
  resource: { uri: string; mimeType?: string },
  privateAudio: boolean,
) {
  return privateAudio ||
    resource.mimeType?.startsWith('audio/') ||
    /^data:/i.test(resource.uri)
    ? '[resource]'
    : `[resource ${resource.uri}]`;
}

function bounded(server: string, text: string): string {
  if (text.length <= MAX_RESULT_CHARS) return text;
  return `${text.slice(0, MAX_RESULT_CHARS)}\n[${server} output cut to ${MAX_RESULT_CHARS} of ${text.length} characters]`;
}

export function combineMcp(bridges: readonly McpBridge[]): McpBridge {
  return {
    ownerTools: () => bridges.flatMap((b) => b.ownerTools?.() ?? []),
    status: (includeDescriptions) =>
      bridges.flatMap((b) => b.status?.(includeDescriptions) ?? []),
    async reload(name) {
      await Promise.all(bridges.map((b) => b.reload?.(name)));
    },
    tools: () => bridges.flatMap((b) => b.tools()),
    onChange(listener) {
      const offs = bridges.map((b) => b.onChange(listener));
      return () => {
        for (const off of offs) off();
      };
    },
    start() {
      for (const b of bridges) b.start();
    },
    async ready(timeoutMs) {
      const results = await Promise.all(bridges.map((b) => b.ready(timeoutMs)));
      return results.every(Boolean);
    },
    async close() {
      await Promise.all(bridges.map((b) => b.close()));
    },
  };
}
