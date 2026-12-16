import { z } from 'zod';
import type { McpBridge, McpBridgeOptions, McpStatus } from './brain-inputs.ts';
import { type CustomMcpServer, generatedMcpName, McpSlug } from './config.ts';
import { createMcpBridge } from './mcp.ts';
import { publicEndpoint } from './mcp-endpoint.ts';
import type { RuntimeSettings } from './settings.ts';

const Endpoint = z.strictObject({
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
export const NewConnection = Endpoint.extend({ slug: McpSlug });
export const UpdateConnection = z.union([
  z.strictObject({
    name: z.string().regex(/^[a-z][a-z0-9]{0,30}$/),
    connected: z.boolean(),
  }),
  z.strictObject({ name: z.string().regex(generatedMcpName), slug: McpSlug }),
]);
const SavedConnection = Endpoint.extend({
  name: z.union([z.string().regex(generatedMcpName), McpSlug]),
});
export const McpConnectionsSchema = z.strictObject({
  added: z
    .array(SavedConnection)
    .max(32)
    .refine(
      (rows) => new Set(rows.map((row) => row.name)).size === rows.length,
    ),
  disabled: z.array(z.string().regex(/^[a-z][a-z0-9]{0,30}$/)).max(128),
});
export type McpConnections = z.infer<typeof McpConnectionsSchema>;
type Change = z.infer<typeof NewConnection> | z.infer<typeof UpdateConnection>;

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
  checkNames(saved: McpConnections) {
    if (
      saved.added.some((s) =>
        this.configured.some((other) => other.name === s.name),
      )
    )
      throw new Error(
        'A configured MCP slug conflicts with a saved connection.',
      );
  }
  private hasGrants(name: string) {
    const prefix = `${name}_`;
    return Object.values(this.settings.get().agentRoster?.entries ?? {}).some(
      ({ capabilities, definition }) =>
        [...capabilities.tools.mcp, ...(definition.tools ?? [])].some((tool) =>
          tool.startsWith(prefix),
        ),
    );
  }
  change(input: Change) {
    const request = this.writes.then(async () => {
      const saved = this.saved;
      if (!saved || this.closed) return 'Connections are not ready.';
      const servers = this.servers(saved);
      if ('slug' in input) {
        const previous = 'name' in input ? input.name : undefined;
        const { slug } = input;
        if (
          !McpSlug.safeParse(slug).success ||
          saved.disabled.includes(slug) ||
          this.hasGrants(slug) ||
          servers.some(
            (s) =>
              s.name === slug ||
              (s.label?.toLowerCase() === slug && previous !== s.name),
          )
        )
          return 'This tool slug is reserved or already in use.';
        if ('name' in input) {
          const { name } = input;
          if (
            !generatedMcpName.test(name) ||
            !saved.added.some((s) => s.name === name)
          )
            return 'Only generated tool slugs can be replaced.';
          if (this.hasGrants(name))
            return 'Clear this server’s tool grants in Agents before changing its slug.';
          await this.settings.set('mcpConnections', {
            added: saved.added.map((s) =>
              s.name === name ? { ...s, name: slug } : s,
            ),
            disabled: saved.disabled.map((n) => (n === name ? slug : n)),
          });
          return null;
        }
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
          label: input.label,
          url: input.url,
          name: slug,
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
        ? {
            host: new URL(url).host,
            generatedSlug: generatedMcpName.test(name),
          }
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
