import { createHash, randomBytes } from 'node:crypto';
import type { SQL } from 'bun';
import { z } from 'zod';
import { originalElevenLabsTools } from './agents.ts';

export const elevenLabs = {
  name: 'elevenlabs',
  resource: 'https://api.elevenlabs.io/v1/mcp',
  issuer: 'https://api.us.elevenlabs.io',
  authorize: 'https://elevenlabs.io/app/oauth/authorize',
  token: 'https://api.us.elevenlabs.io/v1/oauth/token',
  revoke: 'https://api.us.elevenlabs.io/v1/oauth/revoke',
  client: 'https://docs.kthx.dev/assets/crew-oauth.json',
  redirect:
    'https://kthx.lolwtf.ca/api/mate/admin/connectors/elevenlabs/callback',
  scope: 'convai_read text_to_speech voice_generation flows',
};

const Tokens = z.object({
  access_token: z.string().min(1),
  token_type: z.string().regex(/^bearer$/i),
  expires_in: z.number().positive(),
  refresh_token: z.string().min(1).optional(),
});
const Grant = z.object({
  access: z.string(),
  refresh: z.string(),
  expires: z.number(),
  tools: z.array(z.string()),
  catalogueVersion: z.literal(1).optional(),
  approvedForAgents: z.boolean().optional(),
});
type Grant = z.infer<typeof Grant>;
export interface GrantStore {
  load(): Promise<Grant | null>;
  save(grant: Grant | null): Promise<void>;
}
export function postgresGrant(sql: SQL, name: string): GrantStore {
  return {
    async load() {
      const [row] =
        await sql`SELECT credential FROM mate_mcp_grants WHERE server=${name}`;
      if (!row) return null;
      const grant = Grant.parse(JSON.parse(row.credential));
      if (!grant.catalogueVersion) {
        grant.tools = grant.tools.filter((name) =>
          originalElevenLabsTools.includes(name),
        );
      }
      return grant;
    },
    async save(grant) {
      if (!grant) {
        await sql`DELETE FROM mate_mcp_grants WHERE server=${name}`;
        return;
      }
      await sql`INSERT INTO mate_mcp_grants (server,credential) VALUES (${name},${JSON.stringify(grant)}) ON CONFLICT(server) DO UPDATE SET credential=excluded.credential`;
    },
  };
}

const nonce = () => randomBytes(32).toString('base64url');
export class McpOAuth {
  private pending:
    | { person: string; state: string; verifier: string; expires: number }
    | undefined;
  private queue = Promise.resolve();
  private grant: Grant | null = null;
  private loaded = false;
  constructor(
    readonly provider: typeof elevenLabs,
    private readonly store: GrantStore,
    private readonly request: (
      url: string,
      init: RequestInit,
    ) => Promise<Response> = fetch,
  ) {}

  get connected() {
    return this.grant !== null;
  }
  get enabled(): readonly string[] {
    return this.grant?.tools ?? [];
  }

  get agentTools(): readonly string[] | undefined {
    return this.grant?.approvedForAgents ? this.enabled : undefined;
  }

  private serial<T>(work: () => Promise<T>) {
    const result = this.queue.then(async () => {
      if (!this.loaded) {
        this.grant = await this.store.load();
        this.loaded = true;
      }
      return work();
    });
    this.queue = result.then(
      () => {},
      () => {},
    );
    return result;
  }

  private async save(value: Grant | null) {
    await this.store.save(value);
    this.grant = value;
  }

  start(person: string) {
    const verifier = nonce();
    const state = nonce();
    this.pending = { person, state, verifier, expires: Date.now() + 600_000 };
    const p = this.provider;
    const url = new URL(p.authorize);
    url.search = new URLSearchParams({
      client_id: p.client,
      response_type: 'code',
      redirect_uri: p.redirect,
      resource: p.resource,
      scope: p.scope,
      state,
      code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    }).toString();
    return url.href;
  }

  finish(person: string, query: URLSearchParams) {
    const pending = this.pending;
    if (
      !pending ||
      pending.person !== person ||
      pending.state !== query.get('state')
    )
      throw Error('Invalid authorization state');
    this.pending = undefined;
    const code = query.get('code');
    if (
      !code ||
      pending.expires <= Date.now() ||
      (query.has('iss') && query.get('iss') !== this.provider.issuer)
    )
      throw Error('Authorization refused');
    return this.serial(() =>
      this.exchange(
        {
          grant_type: 'authorization_code',
          code,
          redirect_uri: this.provider.redirect,
          code_verifier: pending.verifier,
        },
        null,
      ),
    );
  }

  private post(url: string, fields: Record<string, string>) {
    return this.request(url, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
      body: new URLSearchParams({ client_id: this.provider.client, ...fields }),
    });
  }

  private async exchange(
    fields: Record<string, string>,
    previous: Grant | null,
  ) {
    const res = await this.post(this.provider.token, {
      ...fields,
      resource: this.provider.resource,
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      if (previous && data?.error === 'invalid_grant') await this.save(null);
      throw Error('MCP authorization failed');
    }
    const result = Tokens.safeParse(data);
    const refresh = result.data?.refresh_token ?? previous?.refresh;
    if (!result.success || !refresh) throw Error('Incomplete MCP grant');
    await this.save({
      access: result.data.access_token,
      refresh,
      expires: Date.now() + result.data.expires_in * 1000,
      tools: previous?.tools ?? [],
      approvedForAgents: previous?.approvedForAgents ?? false,
      catalogueVersion: 1,
    });
  }

  access() {
    return this.serial(async () => {
      if (this.grant && this.grant.expires <= Date.now() + 60_000) {
        await this.exchange(
          { grant_type: 'refresh_token', refresh_token: this.grant.refresh },
          this.grant,
        );
      }
      return this.grant?.access ?? null;
    });
  }

  enable(tools: string[], approvedForAgents = false) {
    return this.serial(async () => {
      if (!this.grant) throw Error('Not connected');
      await this.save({
        ...this.grant,
        tools,
        catalogueVersion: 1,
        approvedForAgents,
      });
    });
  }

  disconnect() {
    this.pending = undefined;
    return this.serial(async () => {
      const old = this.grant;
      await this.save(null);
      if (!old) return true;
      return this.post(this.provider.revoke, {
        token: old.refresh,
        token_type_hint: 'refresh_token',
      }).then(
        (r) => r.ok,
        () => false,
      );
    });
  }
}
