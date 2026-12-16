import { createHmac } from 'node:crypto';

import { timingSafeEquals } from './http.ts';

export const ME_COOKIE = '__Host-kthx_me';
const ME_LIFETIME_S = 365 * 24 * 60 * 60;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface Me {
  readonly id: string;
  readonly setCookie: string | null;
}

function sign(key: string, site: string, id: string): string {
  return createHmac('sha256', key)
    .update(`me:${site}:${id}`)
    .digest('base64url');
}

function cookies(request: Request, name: string): string[] {
  const found: string[] = [];
  for (const part of (request.headers.get('cookie') ?? '').split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) found.push(rest.join('='));
  }
  return found;
}

export function meOf(
  request: Request,
  site: string,
  key: string,
  previous: string | null = null,
): Me {
  const sent = cookies(request, ME_COOKIE);
  if (sent.length === 1) {
    const [id = '', signature = ''] = (sent[0] ?? '').split('.');
    if (UUID.test(id)) {
      if (timingSafeEquals(signature, sign(key, site, id)))
        return { id, setCookie: null };
      if (
        previous !== null &&
        timingSafeEquals(signature, sign(previous, site, id))
      ) {
        return { id, setCookie: cookie(id, sign(key, site, id)) };
      }
    }
  }
  const id = crypto.randomUUID();
  return { id, setCookie: cookie(id, sign(key, site, id)) };
}

function cookie(id: string, signature: string): string {
  return `${ME_COOKIE}=${id}.${signature}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${ME_LIFETIME_S}`;
}

export const HOUSEHOLD_COOKIE = '__Host-kthx_hh';
const HOUSEHOLD_LIFETIME_S = 12 * 60 * 60;
const HANDOFF_LIFETIME_S = 60;

export interface HouseholdPerson {
  readonly id: string;
  readonly name: string;
  readonly login?: string;
}

function signPayload(key: string, scope: string, payload: string): string {
  return createHmac('sha256', key)
    .update(`${scope}:${payload}`)
    .digest('base64url');
}

function verifySignedPayload(
  key: string,
  previous: string | null,
  scope: string,
  token: string,
  site: string,
  accessEpoch: string,
  nowS: number,
): HouseholdPerson | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload = '', signature = ''] = parts;
  if (!payload || !signature) return null;
  const matchesKey = (secret: string) =>
    timingSafeEquals(signature, signPayload(secret, scope, payload));
  if (!matchesKey(key) && (previous === null || !matchesKey(previous))) {
    return null;
  }
  try {
    const parsed = JSON.parse(
      Buffer.from(payload, 'base64url').toString('utf8'),
    ) as {
      s?: unknown;
      id?: unknown;
      n?: unknown;
      l?: unknown;
      e?: unknown;
      a?: unknown;
    };
    if (
      parsed.s !== site ||
      parsed.a !== accessEpoch ||
      typeof parsed.id !== 'string' ||
      !parsed.id ||
      typeof parsed.n !== 'string' ||
      !parsed.n ||
      typeof parsed.e !== 'number' ||
      parsed.e < nowS
    ) {
      return null;
    }
    const login =
      typeof parsed.l === 'string' && parsed.l.trim() !== ''
        ? parsed.l.trim().toLowerCase()
        : undefined;
    return login === undefined
      ? { id: parsed.id, name: parsed.n }
      : { id: parsed.id, name: parsed.n, login };
  } catch {
    return null;
  }
}

export function mintHandoffToken(
  key: string,
  site: string,
  accessEpoch: string,
  person: HouseholdPerson,
  nowMs = Date.now(),
  ttlSeconds = HANDOFF_LIFETIME_S,
): string {
  const exp = Math.floor(nowMs / 1000) + ttlSeconds;
  const login = person.login?.trim().toLowerCase();
  const payload = Buffer.from(
    JSON.stringify({
      s: site,
      a: accessEpoch,
      id: person.id,
      n: person.name,
      ...(login ? { l: login } : {}),
      e: exp,
    }),
  ).toString('base64url');
  return `${payload}.${signPayload(key, 'handoff', payload)}`;
}

export function verifyHandoffToken(
  key: string,
  site: string,
  accessEpoch: string,
  token: string,
  nowMs = Date.now(),
  previous: string | null = null,
): HouseholdPerson | null {
  return verifySignedPayload(
    key,
    previous,
    'handoff',
    token,
    site,
    accessEpoch,
    Math.floor(nowMs / 1000),
  );
}

export function householdCookie(
  key: string,
  site: string,
  accessEpoch: string,
  person: HouseholdPerson,
  nowMs = Date.now(),
): string {
  const exp = Math.floor(nowMs / 1000) + HOUSEHOLD_LIFETIME_S;
  const login = person.login?.trim().toLowerCase();
  const payload = Buffer.from(
    JSON.stringify({
      s: site,
      a: accessEpoch,
      id: person.id,
      n: person.name,
      ...(login ? { l: login } : {}),
      e: exp,
    }),
  ).toString('base64url');
  const sig = signPayload(key, 'hh', payload);
  return `${HOUSEHOLD_COOKIE}=${payload}.${sig}; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=${HOUSEHOLD_LIFETIME_S}`;
}

export function householdPersonOf(
  request: Request,
  site: string,
  accessEpoch: string,
  key: string,
  previous: string | null = null,
  nowMs = Date.now(),
): HouseholdPerson | null {
  const sent = cookies(request, HOUSEHOLD_COOKIE);
  if (sent.length !== 1) return null;
  return verifySignedPayload(
    key,
    previous,
    'hh',
    sent[0] ?? '',
    site,
    accessEpoch,
    Math.floor(nowMs / 1000),
  );
}
