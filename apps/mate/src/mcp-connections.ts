import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { McpBridge, McpBridgeOptions, McpStatus } from './brain-inputs.ts';
import type { CustomMcpServer } from './config.ts';
import { createMcpBridge } from './mcp.ts';
import { publicEndpoint } from './mcp-endpoint.ts';
import type { RuntimeSettings } from './settings.ts';

export const NewConnection = z.strictObject({
  label: z
    .string()
    .trim()
    .min(1)
    .max(60)
    .regex(/^[\p{L}\p{N}][\p{L}\p{N} ._-]*$/u),
  url: z
    .string()
    .trim()
    .max(1024)
    .refine(
      publicEndpoint,
      'Enter a public HTTPS endpoint without credentials, query or fragment.',
    )
    .transform((value) => new URL(value).href)
    .pipe(z.string().max(1024)),
});
const SavedConnection = NewConnection.extend({
  name: z.string().regex(/^custom[a-f0-9]{16}$/),
});
export const McpConnectionsSchema = z.strictObject({
  added: z.array(SavedConnection).max(32),
  disabled: z.array(z.string().regex(/^[a-z][a-z0-9]{0,30}$/)).max(128),
});
export type McpConnections = z.infer<typeof McpConnectionsSchema>;
type Change =
  | z.infer<typeof NewConnection>
  | { name: string; connected: boolean };

export class CustomConnections implements McpBridge {
  private readonly live = new Map<string, McpBridge>();
  private readonly listeners = new Set<() => void>();
  private saved: McpConnections | undefined;
  private writes = Promise.resolve();
  private closed = false;
  constructor(
    private readonly settings: RuntimeSettings,
    private readonly configured: readonly CustomMcpServer[],
    private readonly options: Pick<
      McpBridgeOptions,
      'log' | 'clock' | 'metrics'
    >,
    readonly relay?: string,
  ) {
    settings.onChange((current) => {
      if (current.agentRoster && this.saved !== current.mcpConnections)
        this.sync(current.mcpConnections);
    });
  }
  get canAdd() {
    return !!this.relay && !!this.saved && !this.closed;
  }
  private servers(saved = this.saved) {
    if (!saved) return [];
    return [
      ...this.configured,
      ...saved.added.map((s) => ({ ...s, access: 'owner' as const })),
    ];
  }
  change(input: Change) {
    const request = this.writes.then(async () => {
      const saved = this.saved;
      if (!saved || this.closed) return 'Connections are not ready.';
      const servers = this.servers(saved);
      if ('url' in input) {
        if (!this.canAdd) return 'Public MCP connections are unavailable.';
        if (saved.added.length >= 32) return 'The custom server limit is 32.';
        const label = input.label.toLowerCase();
        if (
          ['kthx', 'elevenlabs', 'crew'].includes(label) ||
          servers.some(
            (s) =>
              s.name === label ||
              s.label?.toLowerCase() === label ||
              s.url === input.url,
          )
        )
          return 'This name or URL is already registered.';
        const row = SavedConnection.parse({
          ...input,
          name: `custom${randomBytes(8).toString('hex')}`,
        });
        await this.settings.set('mcpConnections', {
          ...saved,
          added: [...saved.added, row],
        });
      } else {
        if (!servers.some((s) => s.name === input.name))
          return 'Unknown custom server.';
        const disabled = new Set(saved.disabled);
        if (input.connected) disabled.delete(input.name);
        else disabled.add(input.name);
        await this.settings.set(
          'mcpConnections',
          McpConnectionsSchema.parse({ ...saved, disabled: [...disabled] }),
        );
      }
      return null;
    });
    this.writes = request.then(
      () => {},
      () => {},
    );
    return request;
  }
  private sync(saved: McpConnections) {
    if (this.closed) return;
    this.saved = saved;
    const active = this.servers().filter(
      (server) => !saved.disabled.includes(server.name),
    );
    for (const [name, bridge] of this.live) {
      if (active.some((s) => s.name === name)) continue;
      this.live.delete(name);
      void bridge.close();
      this.options.metrics?.mcpUp(name, false);
    }
    for (const custom of active) {
      const { name, url } = custom;
      const external = saved.added.some((s) => s.name === name);
      if (this.live.has(name) || (external && !this.relay)) continue;
      const bridge = createMcpBridge({
        ...this.options,
        custom,
        name,
        url,
        prefix: `${name}_`,
        ...(external && this.relay ? { relay: this.relay } : {}),
      });
      this.live.set(name, bridge);
      bridge.onChange(() => this.notify());
      bridge.start();
    }
    this.notify();
  }
  status(): McpStatus[] {
    return this.servers().map(({ name, label, url, access }) => ({
      name,
      access,
      ...(label ? { label } : {}),
      online: false,
      tools: [],
      ...(this.live.get(name)?.status?.()[0] ?? {}),
      ...(this.saved?.added.some((s) => s.name === name)
        ? { host: new URL(url).host }
        : {}),
      disconnected: this.saved?.disabled.includes(name) === true,
    }));
  }
  private notify() {
    for (const listener of this.listeners) listener();
  }
  onChange(listener: () => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  start() {
    const current = this.settings.get();
    if (current.agentRoster) this.sync(current.mcpConnections);
  }
  tools() {
    return [...this.live.values()].flatMap((s) => s.tools());
  }
  ownerTools() {
    return [...this.live.values()].flatMap((s) => s.ownerTools?.() ?? []);
  }
  async ready(timeout: number) {
    return (
      await Promise.all(
        this.configured.flatMap(
          (s) => this.live.get(s.name)?.ready(timeout) ?? [],
        ),
      )
    ).every(Boolean);
  }
  async close() {
    this.closed = true;
    this.listeners.clear();
    const all = [...this.live.values()];
    this.live.clear();
    await Promise.all(all.map((s) => s.close()));
  }
}
