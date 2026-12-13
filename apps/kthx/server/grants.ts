import type { SQL } from 'bun';
import type { Marker } from './bucket.ts';

export type SiteRole = 'viewer' | 'editor' | 'admin';

export interface SiteGrant {
  readonly site: string;
  readonly subject: string;
  readonly role: SiteRole;
  readonly grantedBy: string;
  readonly createdAt: string;
}

export interface SiteTokenLimit {
  readonly allowedSites: readonly string[] | null;
  readonly maxRole: SiteRole;
}

const ROLE_RANK: Record<SiteRole, number> = {
  viewer: 1,
  editor: 2,
  admin: 3,
};

const SUBJECT = /^[^\s@]+@[^\s@]+$/;

export function normalizeSubject(raw: string): string | null {
  const normalized = raw.trim().toLowerCase();
  return SUBJECT.test(normalized) ? normalized : null;
}

export function parseSiteRole(raw: unknown): SiteRole | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim().toLowerCase();
  if (value === 'viewer' || value === 'editor' || value === 'admin') {
    return value;
  }
  return null;
}

export function roleSatisfies(
  actual: SiteRole | null,
  required: SiteRole,
): boolean {
  if (actual === null) return false;
  return ROLE_RANK[actual] >= ROLE_RANK[required];
}

export function minRole(a: SiteRole, b: SiteRole): SiteRole {
  return ROLE_RANK[a] <= ROLE_RANK[b] ? a : b;
}

interface GrantRow {
  readonly site: string;
  readonly subject: string;
  readonly role: string;
  readonly granted_by: string;
  readonly created_at: Date | string;
}

function toGrant(row: GrantRow): SiteGrant {
  const createdAt =
    row.created_at instanceof Date
      ? row.created_at.toISOString()
      : new Date(row.created_at).toISOString();
  return {
    site: row.site,
    subject: row.subject,
    role: parseSiteRole(row.role) ?? 'viewer',
    grantedBy: row.granted_by,
    createdAt,
  };
}

export async function getSiteGrant(
  sql: SQL,
  site: string,
  subject: string,
): Promise<SiteRole | null> {
  const normalized = normalizeSubject(subject);
  if (normalized === null) return null;
  const [row] = (await sql`
    select role from site_grants
    where site = ${site} and subject = ${normalized}
    limit 1
  `) as { role: string }[];
  return row === undefined ? null : parseSiteRole(row.role);
}

export async function listSiteGrants(
  sql: SQL,
  site: string,
): Promise<SiteGrant[]> {
  const rows = (await sql`
    select site, subject, role, granted_by, created_at
    from site_grants
    where site = ${site}
    order by subject asc
  `) as GrantRow[];
  return rows.map(toGrant);
}

export async function listSubjectGrants(
  sql: SQL,
  subject: string,
): Promise<SiteGrant[]> {
  const normalized = normalizeSubject(subject);
  if (normalized === null) return [];
  const rows = (await sql`
    select site, subject, role, granted_by, created_at
    from site_grants
    where subject = ${normalized}
    order by site asc
  `) as GrantRow[];
  return rows.map(toGrant);
}

export async function listAllGrants(
  sql: SQL,
  subject?: string | null,
): Promise<SiteGrant[]> {
  if (subject !== undefined && subject !== null && subject !== '') {
    return listSubjectGrants(sql, subject);
  }
  const rows = (await sql`
    select site, subject, role, granted_by, created_at
    from site_grants
    order by site asc, subject asc
  `) as GrantRow[];
  return rows.map(toGrant);
}

export async function upsertSiteGrant(
  sql: SQL,
  input: {
    readonly site: string;
    readonly subject: string;
    readonly role: SiteRole;
    readonly grantedBy: string;
  },
): Promise<SiteGrant> {
  const subject = normalizeSubject(input.subject);
  if (subject === null) {
    throw new Error(`invalid grant subject: ${input.subject}`);
  }
  const grantedBy = normalizeSubject(input.grantedBy) ?? input.grantedBy;
  const [row] = (await sql`
    insert into site_grants (site, subject, role, granted_by)
    values (${input.site}, ${subject}, ${input.role}, ${grantedBy})
    on conflict (site, subject) do update set
      role = excluded.role,
      granted_by = excluded.granted_by
    returning site, subject, role, granted_by, created_at
  `) as GrantRow[];
  if (row === undefined) {
    throw new Error('failed to persist site grant');
  }
  return toGrant(row);
}

export async function deleteSiteGrant(
  sql: SQL,
  site: string,
  subject: string,
): Promise<boolean> {
  const normalized = normalizeSubject(subject);
  if (normalized === null) return false;
  const rows = (await sql`
    delete from site_grants
    where site = ${site} and subject = ${normalized}
    returning site
  `) as { site: string }[];
  return rows.length > 0;
}

export async function deleteGrantsForSite(
  sql: SQL,
  site: string,
): Promise<void> {
  await sql`delete from site_grants where site = ${site}`;
}

export async function effectiveSiteRole(
  sql: SQL,
  marker: Marker,
  subject: string | null,
  options: {
    readonly isGlobalAdmin?: boolean;
    readonly tokenLimit?: SiteTokenLimit | null;
  } = {},
): Promise<SiteRole | null> {
  if (subject === null) return null;
  const normalized = normalizeSubject(subject);
  if (normalized === null) return null;

  let raw: SiteRole | null = null;
  if (options.isGlobalAdmin === true) {
    raw = 'admin';
  } else if (marker.owner !== '' && marker.owner === normalized) {
    raw = 'admin';
  } else {
    raw = await getSiteGrant(sql, marker.name, normalized);
  }

  if (raw === null) return null;
  const limit = options.tokenLimit ?? null;
  if (limit !== null) {
    if (
      limit.allowedSites !== null &&
      !limit.allowedSites.includes(marker.name)
    ) {
      return null;
    }
    return minRole(raw, limit.maxRole);
  }
  return raw;
}
