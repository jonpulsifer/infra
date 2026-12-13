import type { SQL } from 'bun';
import {
  normalizeSubject,
  parseSiteRole,
  type SiteRole,
  type SiteTokenLimit,
} from './grants.ts';

export const SITE_TOKEN_PREFIX = 'kthx_st_';
export const DEFAULT_SITE_TOKEN_TTL_S = 900;
const MIN_TTL_S = 30;
const MAX_TTL_S = 24 * 60 * 60;

export interface MintedSiteToken {
  readonly id: string;
  readonly token: string;
  readonly subject: string;
  readonly allowedSites: readonly string[] | null;
  readonly maxRole: SiteRole;
  readonly expiresAt: string;
}

export interface ResolvedSiteToken {
  readonly id: string;
  readonly subject: string;
  readonly limit: SiteTokenLimit;
  readonly expiresAt: Date;
}

export function isSiteToken(token: string | null | undefined): boolean {
  return typeof token === 'string' && token.startsWith(SITE_TOKEN_PREFIX);
}

export function hashSiteToken(token: string): string {
  return new Bun.CryptoHasher('sha256').update(token).digest('hex');
}

function randomSecret(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Buffer.from(bytes).toString('base64url');
}

function normalizeAllowedSites(
  sites: readonly string[] | null | undefined,
): readonly string[] | null {
  if (sites === undefined || sites === null) return null;
  const cleaned = [
    ...new Set(
      sites.map((s) => s.trim().toLowerCase()).filter((s) => s !== ''),
    ),
  ];
  return cleaned;
}

export async function mintSiteToken(
  sql: SQL,
  input: {
    readonly subject: string;
    readonly allowedSites?: readonly string[] | null;
    readonly maxRole?: SiteRole;
    readonly createdBy: string;
    readonly ttlSeconds?: number;
  },
): Promise<MintedSiteToken> {
  const subject = normalizeSubject(input.subject);
  if (subject === null) {
    throw new Error(`invalid token subject: ${input.subject}`);
  }
  const createdBy = normalizeSubject(input.createdBy) ?? input.createdBy;
  const maxRole = input.maxRole ?? 'editor';
  const ttl = Math.min(
    MAX_TTL_S,
    Math.max(
      MIN_TTL_S,
      Math.trunc(input.ttlSeconds ?? DEFAULT_SITE_TOKEN_TTL_S),
    ),
  );
  const allowedSites = normalizeAllowedSites(input.allowedSites);
  const id = crypto.randomUUID();
  const token = `${SITE_TOKEN_PREFIX}${randomSecret()}`;
  const tokenHash = hashSiteToken(token);
  const expiresAt = new Date(Date.now() + ttl * 1000);

  await sql`
    insert into site_tokens (
      id,
      subject,
      token_hash,
      allowed_sites,
      max_role,
      created_by,
      expires_at
    ) values (
      ${id},
      ${subject},
      ${tokenHash},
      ${allowedSites === null ? null : JSON.stringify(allowedSites)},
      ${maxRole},
      ${createdBy},
      ${expiresAt}
    )
  `;

  return {
    id,
    token,
    subject,
    allowedSites,
    maxRole,
    expiresAt: expiresAt.toISOString(),
  };
}

interface TokenRow {
  readonly id: string;
  readonly subject: string;
  readonly allowed_sites: unknown;
  readonly max_role: string;
  readonly expires_at: Date | string;
}

function parseSitesJson(raw: unknown): readonly string[] | null {
  if (raw === null || raw === undefined) return null;
  let parsed: unknown = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.filter((item): item is string => typeof item === 'string');
}

export async function resolveSiteToken(
  sql: SQL,
  token: string,
): Promise<ResolvedSiteToken | null> {
  if (!isSiteToken(token)) return null;
  const tokenHash = hashSiteToken(token);
  const [row] = (await sql`
    select id, subject, allowed_sites, max_role, expires_at
    from site_tokens
    where token_hash = ${tokenHash}
      and revoked_at is null
      and expires_at > now()
    limit 1
  `) as TokenRow[];
  if (row === undefined) return null;
  const maxRole = parseSiteRole(row.max_role) ?? 'viewer';
  const expiresAt =
    row.expires_at instanceof Date ? row.expires_at : new Date(row.expires_at);
  return {
    id: row.id,
    subject: row.subject,
    limit: {
      allowedSites: parseSitesJson(row.allowed_sites),
      maxRole,
    },
    expiresAt,
  };
}

export async function revokeSiteToken(
  sql: SQL,
  target: {
    readonly id?: string;
    readonly token?: string;
    readonly subject?: string;
  },
): Promise<number> {
  if (target.id) {
    const rows = (await sql`
      update site_tokens
      set revoked_at = now()
      where id = ${target.id} and revoked_at is null
      returning id
    `) as { id: string }[];
    return rows.length;
  }
  if (target.token) {
    const rows = (await sql`
      update site_tokens
      set revoked_at = now()
      where token_hash = ${hashSiteToken(target.token)} and revoked_at is null
      returning id
    `) as { id: string }[];
    return rows.length;
  }
  if (target.subject) {
    const subject = normalizeSubject(target.subject);
    if (subject === null) return 0;
    const rows = (await sql`
      update site_tokens
      set revoked_at = now()
      where subject = ${subject} and revoked_at is null
      returning id
    `) as { id: string }[];
    return rows.length;
  }
  return 0;
}
