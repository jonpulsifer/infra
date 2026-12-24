#!/usr/bin/env bun
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import bundledSkill from '@repo/kthx/skill.md' with { type: 'text' };
import {
  type Bucket,
  claimMarker,
  isPrivateStorage,
  listMarkers,
  type Marker,
  readMarker,
  removeSite,
  SiteRaced,
  syncSite,
} from '../server/bucket.ts';
import { nameProblem } from '../server/names.ts';
import { type Credentials, loadCredentials } from './adc.ts';
import {
  type BrokeredCliAuth,
  cliApiEnabled,
  resolveCliApiAuth,
} from './broker.ts';
import { KthxError, refusal } from './error.ts';
import { collect } from './files.ts';
import { banner, faint, link, rainbow, tint } from './paint.ts';
import { buildId, updateNudge, upgrade, versionLine } from './upgrade.ts';

export { KthxError } from './error.ts';

export const origin = () =>
  (process.env.KTHX_ORIGIN?.trim() || 'https://kthx.dev').replace(/\/+$/, '');

export const DEFAULT_SITES_BUCKET = 'bluenose-kthx-sites';

export const sitesBucket = () =>
  process.env.KTHX_SITES_BUCKET?.trim() || DEFAULT_SITES_BUCKET;

export interface Io {
  readonly tty: boolean;
  ask(question: string): string | null;
}

export const terminal: Io = {
  get tty() {
    return process.stdin.isTTY === true && process.stdout.isTTY === true;
  },
  ask: (question) => prompt(question),
};

let held: Credentials | null = null;

export function credentials(): Credentials {
  held ??= loadCredentials();
  return held;
}

export function forgetCredentials(): void {
  held = null;
}

function bucket(): Bucket {
  const creds = credentials();
  return {
    bucketName: sitesBucket(),
    auth: { token: () => creds.accessToken() },
  };
}

let apex: Promise<{ url: string }> | null = null;

export async function siteUrl(
  name: string,
  visibility?: Marker['visibility'],
): Promise<string> {
  apex ??= api<{ url: string }>('/api');
  const { protocol, host } = new URL((await apex).url);
  return `${protocol}//${name}.${visibility === 'household' ? 'internal.' : ''}${host}`;
}

function readJson<T>(path: string, fallback: T): T {
  if (!existsSync(path)) return fallback;
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T;
  } catch (error) {
    throw new KthxError('UNREADABLE', `${path}: ${(error as Error).message}`);
  }
}

function named(dir: string): string | undefined {
  for (const at of [join(dir, 'kthx.json'), 'kthx.json']) {
    const { name } = readJson<{ name?: unknown }>(at, {});
    if (name === undefined) continue;
    if (typeof name !== 'string') {
      throw new KthxError(
        'INVALID_NAME',
        `${at} names ${JSON.stringify(name)}, which is not a name`,
      );
    }
    const problem = nameProblem(name);
    if (problem !== null) {
      throw new KthxError(
        problem,
        `${at} names ${JSON.stringify(name)}, which is not a name a site can have`,
      );
    }
    return name;
  }
  return undefined;
}

function nameOf(dir: string): string {
  const name = named(dir);
  if (name === undefined) {
    throw new KthxError(
      'NO_NAME',
      `no kthx.json in ${resolve(dir)} or here; run kthx init to claim a name`,
    );
  }
  return name;
}

async function cliApi<T>(
  auth: BrokeredCliAuth,
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set('authorization', `Bearer ${auth.token}`);
  if (init.body !== undefined && !headers.has('content-type')) {
    headers.set('content-type', 'application/json');
  }
  const response = await fetch(`${auth.apiUrl}${path}`, {
    ...init,
    headers,
  }).catch((cause: Error) => {
    throw new KthxError('UNREACHABLE', `${auth.apiUrl}: ${cause.message}`);
  });
  if (!response.ok) throw await refusal(response);
  return (await response.json().catch(() => ({}))) as T;
}

async function api<T>(
  path: string,
  init: RequestInit & { token?: string } = {},
): Promise<T> {
  const { token, ...rest } = init;
  const headers = new Headers(rest.headers);
  if (token !== undefined) headers.set('authorization', `Bearer ${token}`);
  const response = await fetch(`${origin()}${path}`, {
    ...rest,
    headers,
  }).catch((cause: Error) => {
    throw new KthxError('UNREACHABLE', `${origin()}: ${cause.message}`);
  });
  if (!response.ok) throw await refusal(response);
  return (await response.json().catch(() => ({}))) as T;
}

const ADJ = 'plum brisk quiet amber loose tiny wired damp clever spare'.split(
  ' ',
);
const ANI =
  'otter heron marten raven shrew lynx grebe wombat tapir civet'.split(' ');
const pick = (list: readonly string[]) =>
  list[Math.floor(Math.random() * list.length)];
export const mint = () =>
  `${pick(ADJ)}-${pick(ANI)}-${10 + Math.floor(Math.random() * 89)}`;

interface Standing {
  readonly available: boolean;
  readonly why: string | null;
}

async function claim(
  target: Bucket,
  name: string,
  me: string,
): Promise<Marker> {
  const standing = await api<Standing>(
    `/api/names/${encodeURIComponent(name)}`,
  );
  if (!standing.available && standing.why !== 'TAKEN') {
    throw new KthxError(
      standing.why ?? 'TAKEN',
      `${name} is not a name a site can have`,
    );
  }
  if (standing.available) {
    const claimed = await claimMarker(target, name, me);
    if (claimed !== null) return claimed;
  }
  const marker = await readMarker(target, name);
  if (marker !== null) return marker;
  throw new KthxError('TAKEN', `${name} is held for a built app`);
}

async function nameFor(
  dir: string,
  chosen: string | undefined,
  writeTo: string,
  me: string,
): Promise<string> {
  const already = named(dir);
  if (already !== undefined) {
    if (chosen !== undefined && chosen !== already) {
      throw new KthxError(
        'NAMED',
        `kthx.json already names ${already}; remove it to claim ${chosen}`,
      );
    }
    return already;
  }
  if (chosen !== undefined) {
    const problem = nameProblem(chosen);
    if (problem !== null) {
      throw new KthxError(problem, `${chosen} is not a name a site can have`);
    }
    write(writeTo, chosen);
    return chosen;
  }
  const target = bucket();
  for (let attempt = 1; ; attempt += 1) {
    const name = mint();
    const marker = await claim(target, name, me).catch((error: unknown) => {
      if (error instanceof KthxError && error.code === 'TAKEN') return null;
      throw error;
    });
    if (marker !== null && marker.owner === me) {
      write(writeTo, name);
      console.log(`  no name set — uses ${name}`);
      return name;
    }
    if (attempt >= 5) {
      throw new KthxError('TAKEN', 'five minted names in a row were taken');
    }
  }
}

function write(dir: string, name: string): void {
  writeFileSync(
    join(dir, 'kthx.json'),
    `${JSON.stringify({ name }, null, 2)}\n`,
  );
}

async function skill(): Promise<string> {
  const response = await fetch(`${origin()}/skill.md`, {
    signal: AbortSignal.timeout(10_000),
  }).catch(() => null);
  if (response === null || !response.ok) return bundledSkill;
  const text = await response.text().catch(() => '');
  return text.trim() === '' ? bundledSkill : text;
}

const STARTER = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>kthx</title>
<script src="/api/sdk.js"></script>
<h1>It works.</h1>
<p>Edit index.html, then run <code>kthx deploy</code>.</p>
`;

const when = (iso: string | null): string =>
  iso === null ? 'never' : `${iso.slice(0, 16).replace('T', ' ')} UTC`;

function overrule(
  marker: Marker,
  verb: 'Overwrite' | 'Delete',
  force: boolean,
  io: Io,
): void {
  if (force) return;
  const question = `site "${marker.name}" is owned by ${marker.owner || 'nobody'} (last deploy ${when(marker.deployed)}). ${verb}? [y/N] `;
  if (!io.tty) {
    throw new KthxError(
      'NOT_YOURS',
      `site "${marker.name}" is owned by ${marker.owner || 'nobody'}; with no terminal to ask, pass --force to ${verb.toLowerCase()} it`,
    );
  }
  const answer = io.ask(question)?.trim().toLowerCase();
  if (answer !== 'y' && answer !== 'yes') {
    throw new KthxError('DECLINED', `${marker.name} is left as it is`);
  }
}

async function cliClaimName(
  dir: string,
  chosen: string | undefined,
  writeDir: string,
): Promise<string> {
  const already = named(dir);
  if (already !== undefined) {
    if (chosen !== undefined && chosen !== already) {
      throw new KthxError(
        'NAMED',
        `kthx.json already names ${already}; remove it to claim ${chosen}`,
      );
    }
    const auth = await resolveCliApiAuth({ site: already, role: 'admin' });
    if (auth === null) {
      throw new KthxError('UNAUTHENTICATED', 'no CLI API token available');
    }
    await cliApi<{ name: string }>(auth, '/api/cli/sites', {
      method: 'POST',
      body: JSON.stringify({ name: already, files: [] }),
    }).catch(async (error: unknown) => {
      if (error instanceof KthxError && error.code === 'TAKEN') {
        const existing = await cliApi<{ role?: string; owner?: string }>(
          auth,
          `/api/cli/sites/${encodeURIComponent(already)}`,
        ).catch(() => null);
        if (existing?.role === 'admin') return { name: already };
        throw new KthxError(
          'TAKEN',
          `${already} is owned by ${existing?.owner || 'someone else'}`,
        );
      }
      throw error;
    });
    return already;
  }
  if (chosen !== undefined) {
    const problem = nameProblem(chosen);
    if (problem !== null) {
      throw new KthxError(problem, `${chosen} is not a name a site can have`);
    }
    const auth = await resolveCliApiAuth({ site: chosen, role: 'admin' });
    if (auth === null) {
      throw new KthxError('UNAUTHENTICATED', 'no CLI API token available');
    }
    await cliApi<{ name: string }>(auth, '/api/cli/sites', {
      method: 'POST',
      body: JSON.stringify({ name: chosen, files: [] }),
    }).catch(async (error: unknown) => {
      if (error instanceof KthxError && error.code === 'TAKEN') {
        const existing = await cliApi<{ role?: string; owner?: string }>(
          auth,
          `/api/cli/sites/${encodeURIComponent(chosen)}`,
        ).catch(() => null);
        if (existing?.role === 'admin') return { name: chosen };
        throw new KthxError(
          'TAKEN',
          `${chosen} is owned by ${existing?.owner || 'someone else'}`,
        );
      }
      throw error;
    });
    write(writeDir, chosen);
    return chosen;
  }
  const auth = await resolveCliApiAuth({ role: 'admin' });
  if (auth === null) {
    throw new KthxError('UNAUTHENTICATED', 'no CLI API token available');
  }
  const created = await cliApi<{ name: string }>(auth, '/api/cli/sites', {
    method: 'POST',
    body: JSON.stringify({ files: [] }),
  });
  write(writeDir, created.name);
  return created.name;
}

export async function init(
  dir = '.',
  options: { name?: string } = {},
): Promise<string> {
  mkdirSync(dir, { recursive: true });
  const empty = readdirSync(dir).length === 0;
  let name: string;
  if (cliApiEnabled()) {
    name = await cliClaimName(dir, options.name, dir);
  } else {
    const me = await credentials().email();
    name = await nameFor(dir, options.name, dir, me);
    const marker = await claim(bucket(), name, me);
    if (marker.owner !== me) {
      throw new KthxError(
        'TAKEN',
        `${name} is owned by ${marker.owner || 'nobody'} (last deploy ${when(marker.deployed)})`,
      );
    }
  }
  const kept = !empty && existsSync(join(dir, 'SKILL.md'));
  if (!kept) writeFileSync(join(dir, 'SKILL.md'), await skill());
  if (empty) writeFileSync(join(dir, 'index.html'), STARTER);
  console.log(hello());
  console.log(
    `  ${rainbow(name)} — kthx.json${kept ? ' written; SKILL.md kept' : `, SKILL.md${empty ? ' and index.html' : ''} written`}; run kthx deploy`,
  );
  return name;
}

export interface Deployed {
  readonly name: string;
  readonly url: string;
  readonly uploaded: readonly string[];
  readonly unchanged: number;
  readonly deleted: readonly string[];
}

export async function deploy(
  dir = '.',
  options: { name?: string; force?: boolean } = {},
  io: Io = terminal,
): Promise<Deployed> {
  const started = Date.now();
  const existingName = named(dir);
  const files = collect(dir);
  if (cliApiEnabled()) {
    if (
      existingName !== undefined &&
      options.name !== undefined &&
      options.name !== existingName
    ) {
      throw new KthxError(
        'NAMED',
        `kthx.json already names ${existingName}; remove it to claim ${options.name}`,
      );
    }
    const requestedName = existingName ?? options.name;
    if (requestedName !== undefined) {
      const problem = nameProblem(requestedName);
      if (problem !== null) {
        throw new KthxError(
          problem,
          `${requestedName} is not a name a site can have`,
        );
      }
    }
    const encoded = files.map((file) => ({
      path: file.path,
      content: Buffer.from(file.bytes).toString('base64'),
      encoding: 'base64' as const,
    }));
    let result: {
      name: string;
      url: string;
      uploaded: string[];
      unchanged: number;
      deleted: string[];
    };
    if (requestedName !== undefined) {
      const auth = await resolveCliApiAuth({
        site: requestedName,
        role: 'editor',
      });
      if (auth === null) {
        throw new KthxError('UNAUTHENTICATED', 'no CLI API token available');
      }
      try {
        const updated = await cliApi<{
          name: string;
          url: string;
          uploaded: string[];
          deleted: string[];
        }>(auth, `/api/cli/sites/${encodeURIComponent(requestedName)}/files`, {
          method: 'PUT',
          body: JSON.stringify({ files: encoded, deleteMissing: true }),
        });
        if (existingName === undefined) write('.', updated.name);
        result = {
          name: updated.name,
          url: updated.url,
          uploaded: updated.uploaded,
          unchanged: Math.max(0, files.length - updated.uploaded.length),
          deleted: updated.deleted,
        };
      } catch (error) {
        if (!(error instanceof KthxError && error.code === 'NOT_FOUND')) {
          throw error;
        }
        const adminAuth = await resolveCliApiAuth({
          site: requestedName,
          role: 'admin',
        });
        if (adminAuth === null) {
          throw new KthxError('UNAUTHENTICATED', 'no CLI API token available');
        }
        const created = await cliApi<{ name: string; url: string }>(
          adminAuth,
          '/api/cli/sites',
          {
            method: 'POST',
            body: JSON.stringify({ name: requestedName, files: encoded }),
          },
        );
        if (existingName === undefined) write('.', created.name);
        result = {
          name: created.name,
          url: created.url,
          uploaded: files.map((file) => file.path),
          unchanged: 0,
          deleted: [],
        };
      }
    } else {
      const adminAuth = await resolveCliApiAuth({ role: 'admin' });
      if (adminAuth === null) {
        throw new KthxError('UNAUTHENTICATED', 'no CLI API token available');
      }
      const created = await cliApi<{ name: string; url: string }>(
        adminAuth,
        '/api/cli/sites',
        {
          method: 'POST',
          body: JSON.stringify({ files: encoded }),
        },
      );
      write('.', created.name);
      result = {
        name: created.name,
        url: created.url,
        uploaded: files.map((file) => file.path),
        unchanged: 0,
        deleted: [],
      };
    }
    const size = files.reduce((sum, file) => sum + file.bytes.byteLength, 0);
    console.log(
      `  ${files.length} files · ${kb(size)} · ${result.uploaded.length} uploaded, ${result.unchanged} unchanged, ${result.deleted.length} deleted`,
    );
    console.log(
      `  ${tint('→', 0.9)} ${link(result.url)}  ${faint(`(${((Date.now() - started) / 1000).toFixed(1)}s)`)}`,
    );
    return result;
  }

  const me = await credentials().email();
  const name = await nameFor(dir, options.name, '.', me);
  const target = bucket();
  const marker =
    (await readMarker(target, name)) ?? (await claim(target, name, me));
  if (marker.owner !== me)
    overrule(marker, 'Overwrite', options.force === true, io);

  if (isPrivateStorage(marker.visibility)) {
    throw new KthxError(
      'FORBIDDEN',
      'use the site API to publish restricted sites',
    );
  }

  let synced: Awaited<ReturnType<typeof syncSite>>;
  try {
    synced = await syncSite(
      target,
      name,
      files,
      me,
      marker.generation,
      undefined,
      marker.visibility,
    );
  } catch (error) {
    if (error instanceof SiteRaced) throw new KthxError('RACED', error.message);
    throw error;
  }
  const url = await siteUrl(name);
  const size = files.reduce((sum, file) => sum + file.bytes.byteLength, 0);
  console.log(
    `  ${files.length} files · ${kb(size)} · ${synced.uploaded.length} uploaded, ${synced.unchanged} unchanged, ${synced.deleted.length} deleted`,
  );
  console.log(
    `  ${tint('→', 0.9)} ${link(url)}  ${faint(`(${((Date.now() - started) / 1000).toFixed(1)}s)`)}`,
  );
  return {
    name,
    url,
    uploaded: synced.uploaded,
    unchanged: synced.unchanged,
    deleted: synced.deleted,
  };
}

interface Listed {
  readonly name: string;
  readonly url: string;
  readonly deployed: string | null;
}

function printUsage(
  usageMap: Record<string, number>,
  quotasMap: Record<string, number>,
): void {
  for (const [what, used, limit] of [
    ['db', usageMap.db_bytes, quotasMap.db_bytes],
    ['files', usageMap.files_bytes, quotasMap.files_bytes],
  ] as const) {
    if (used === undefined || limit === undefined) continue;
    console.log(`  ${what.padEnd(6)} ${kb(used)} of ${kb(limit)}`);
  }
  const { ai_requests_today, ai_tokens_today } = usageMap;
  if (ai_requests_today !== undefined && ai_tokens_today !== undefined) {
    console.log(
      `  ai     ${ai_requests_today} of ${quotasMap.ai_requests_day} requests, ${ai_tokens_today} of ${quotasMap.ai_tokens_day} tokens today`,
    );
  }
}

export async function ls(
  dir = '.',
  options: { all?: boolean } = {},
): Promise<Omit<Marker, 'accessEpoch'> | undefined> {
  if (options.all === true) {
    await listEverySite();
    return undefined;
  }
  const name = named(dir);
  if (cliApiEnabled()) {
    if (name === undefined) {
      const auth = await resolveCliApiAuth({ role: 'viewer' });
      if (auth === null) {
        throw new KthxError('UNAUTHENTICATED', 'no CLI API token available');
      }
      const listed = await cliApi<{
        subject: string;
        items: Array<{
          name: string;
          url: string;
          deployed: string | null;
          role: string;
        }>;
      }>(auth, '/api/cli/sites');
      if (listed.items.length === 0) {
        console.log(`  ${listed.subject} has no accessible sites`);
        return undefined;
      }
      for (const item of listed.items) {
        console.log(
          `  ${item.name.padEnd(24)} ${link(item.url)}  ${item.role}  ${when(item.deployed)}`,
        );
      }
      return undefined;
    }
    const auth = await resolveCliApiAuth({ site: name, role: 'viewer' });
    if (auth === null) {
      throw new KthxError('UNAUTHENTICATED', 'no CLI API token available');
    }
    const site = await cliApi<{
      name: string;
      url: string;
      owner: string;
      visibility: Marker['visibility'];
      deployed: string | null;
      role: string;
      usage?: Record<string, number>;
      quotas?: Record<string, number>;
    }>(auth, `/api/cli/sites/${encodeURIComponent(name)}`);
    console.log(`  ${rainbow(site.name)}  ${link(site.url)}`);
    console.log(
      `  owned by ${site.owner || 'nobody'} · visibility ${site.visibility === 'household' ? 'Internal' : site.visibility} · role ${site.role} · last deploy ${when(site.deployed)}`,
    );
    if (site.usage && site.quotas) {
      printUsage(site.usage, site.quotas);
    }
    return {
      name: site.name,
      owner: site.owner,
      deployed: site.deployed,
      written: site.deployed,
      generation: '0',
      visibility: site.visibility,
    };
  }

  if (name === undefined) {
    await listMySites();
    return undefined;
  }
  const marker = await readMarker(bucket(), name);
  if (marker === null) {
    throw new KthxError('NOT_FOUND', `${name} has no site; run kthx deploy`);
  }
  console.log(
    `  ${rainbow(name)}  ${link(await siteUrl(name, marker.visibility))}`,
  );
  console.log(
    `  owned by ${marker.owner || 'nobody'} · last deploy ${when(marker.deployed)}`,
  );
  if (marker.owner === (await credentials().email())) await usage(name);
  return marker;
}

async function usage(name: string): Promise<void> {
  const found = await credentials()
    .idToken()
    .then((token) =>
      api<{
        usage: Record<string, number>;
        quotas: Record<string, number>;
      }>(`/api/sites/${name}`, { token }),
    )
    .catch(() => null);
  if (found === null) return;
  printUsage(found.usage, found.quotas);
}

async function listMySites(): Promise<void> {
  const me = await credentials().email();
  const mine = (await listMarkers(bucket())).filter((one) => one.owner === me);
  if (mine.length === 0) {
    console.log(`  ${me} owns no site in gs://${sitesBucket()}`);
    console.log('  run kthx init here, or kthx ls --all for every site');
    return;
  }
  for (const marker of mine) {
    console.log(
      `  ${marker.name.padEnd(24)} ${link(await siteUrl(marker.name, marker.visibility))}  ${when(marker.deployed)}`,
    );
  }
}

async function listEverySite(): Promise<void> {
  const page = await api<{ items: Listed[]; next: string | null }>(
    '/api/sites',
  );
  if (page.items.length === 0) {
    console.log(`  ${origin()} has no sites yet`);
    return;
  }
  for (const found of page.items) {
    console.log(
      `  ${found.name.padEnd(24)} ${link(found.url)}${' '.repeat(Math.max(0, 32 - found.url.length))} ${when(found.deployed)}`,
    );
  }
  if (page.next !== null) {
    console.log(`  … more after ${page.next}`);
  }
}

export async function rm(
  dir = '.',
  options: { force?: boolean } = {},
  io: Io = terminal,
): Promise<void> {
  const name = nameOf(dir);
  if (cliApiEnabled()) {
    const typed = io.ask(`  type ${name} to delete it, and everything in it: `);
    if (typed?.trim() !== name) {
      console.log('  nothing deleted');
      return;
    }
    const auth = await resolveCliApiAuth({ site: name, role: 'admin' });
    if (auth === null) {
      throw new KthxError('UNAUTHENTICATED', 'no CLI API token available');
    }
    await cliApi(auth, `/api/cli/sites/${encodeURIComponent(name)}`, {
      method: 'DELETE',
    });
    console.log(`  ${name} is gone, and the name is free`);
    return;
  }

  const target = bucket();
  const marker = await readMarker(target, name);
  if (marker === null) {
    throw new KthxError('NOT_FOUND', `${name} has no site`);
  }
  const me = await credentials().email();
  if (marker.owner !== me)
    overrule(marker, 'Delete', options.force === true, io);
  const typed = io.ask(`  type ${name} to delete it, and everything in it: `);
  if (typed?.trim() !== name) {
    console.log('  nothing deleted');
    return;
  }
  if (marker.owner === me) {
    await credentials()
      .idToken()
      .then((token) => api(`/api/sites/${name}`, { method: 'DELETE', token }))
      .catch((error: unknown) => {
        const code = error instanceof KthxError ? error.code : String(error);
        console.log(
          faint(`  the server did not delete it (${code}); the bucket will`),
        );
      });
  }
  await removeSite(target, name);
  console.log(`  ${name} is gone, and the name is free`);
}

export async function nuke(
  { yes = false } = {},
  confirm = prompt,
): Promise<void> {
  if (!yes) {
    const typed = confirm(`  type NUKE to delete every site on ${origin()}: `);
    if (typed?.trim() !== 'NUKE') {
      console.log('  nothing deleted');
      return;
    }
  }
  let counts: { deleted: number; failed: number };
  try {
    counts = await api<{ deleted: number; failed: number }>('/api/sites', {
      method: 'DELETE',
    });
  } catch (cause) {
    if (cause instanceof KthxError && cause.code === 'NOT_FOUND') {
      throw new KthxError(
        'NO_NUKE',
        `${origin()} has no nuke. It opens for a named tailnet login on the identity host — point KTHX_ORIGIN at that host from a device on the tailnet.`,
      );
    }
    throw cause;
  }
  console.log(
    `  ${counts.deleted} deleted${counts.failed ? `, ${counts.failed} failed` : ''}; every site's name is free, and names reserved for built apps stay taken`,
  );
}

export async function openSite(dir = '.'): Promise<string> {
  const name = nameOf(dir);
  let url: string;
  if (cliApiEnabled()) {
    const auth = await resolveCliApiAuth({ site: name, role: 'viewer' });
    if (auth === null) {
      url = await siteUrl(name);
    } else {
      const site = await cliApi<{ url?: string }>(
        auth,
        `/api/cli/sites/${encodeURIComponent(name)}`,
      ).catch(() => null);
      url = site?.url || (await siteUrl(name));
    }
  } else {
    const marker = await readMarker(bucket(), name).catch(() => null);
    url = await siteUrl(name, marker?.visibility);
  }
  console.log(`  ${link(url)}`);
  const opener = process.platform === 'darwin' ? 'open' : 'xdg-open';
  try {
    Bun.spawn([opener, url], { stdio: ['ignore', 'ignore', 'ignore'] }).unref();
  } catch {}
  return url;
}

const kb = (n: number) =>
  n < 1024
    ? `${n} B`
    : n < 1048576
      ? `${(n / 1024).toFixed(1)} KB`
      : `${(n / 1048576).toFixed(1)} MB`;

const hello = () =>
  banner(
    `${versionLine()} — kthx upgrade · bun add -g ${origin()}/cli/kthx.tgz`,
  );

const USAGE = `usage: kthx <command> [dir] [--name <name>] [--force] [--all] [--version]
  init      claim a name; write kthx.json, SKILL.md and a starter page
  deploy    sync the directory to the site; --force writes over someone else's
  dev       serve the directory on :4321 against the site's live backends
  ls        the site's owner and last deploy; with no kthx.json, every site of yours
  ls --all  every site on the apex
  rm        delete the site and free the name
  open      open the site in a browser
  upgrade   replace this copy with the one the apex serves
  nuke      delete every site on the apex (tailnet admin; --yes skips the prompt)

Credentials are Google Application Default Credentials:
  gcloud auth application-default login`;

if (import.meta.main) {
  let values: {
    name?: string;
    version?: boolean;
    all?: boolean;
    help?: boolean;
    yes?: boolean;
    force?: boolean;
  } = {};
  let positionals: string[] = [];
  try {
    ({ values, positionals } = parseArgs({
      options: {
        name: { type: 'string' },
        version: { type: 'boolean' },
        all: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
        yes: { type: 'boolean' },
        force: { type: 'boolean' },
      },
      allowPositionals: true,
    }));
  } catch {
    console.error(USAGE);
    process.exit(2);
  }
  const [command, argument] = positionals;
  const dir = argument ?? '.';
  const nudge = updateNudge({
    origin: origin(),
    mine: buildId(),
    command,
    versionAsked: values.version === true,
  });
  try {
    if (values.version === true && command === undefined) {
      console.log(versionLine());
    } else if (command === undefined || values.help === true) {
      console.log(hello());
      console.log(USAGE);
    } else {
      switch (command) {
        case 'init':
          await init(dir, values);
          break;
        case 'deploy':
          await deploy(dir, values);
          break;
        case 'dev': {
          const creds = credentials();
          const me = await creds.email();
          const name = await nameFor(dir, values.name, '.', me);
          const target = bucket();
          if ((await readMarker(target, name)) === null) {
            await claim(target, name, me);
          }
          (await import('./dev.ts')).dev(dir, {
            name,
            authorization: () => creds.idToken().catch(() => null),
            site: await siteUrl(name),
          });
          break;
        }
        case 'ls':
          await ls(dir, values);
          break;
        case 'rm':
          await rm(dir, values);
          break;
        case 'open':
          await openSite(dir);
          break;
        case 'upgrade':
          await upgrade(origin());
          break;
        case 'nuke':
          await nuke(values);
          break;
        case 'mcp':
          console.error(
            `MCP: not in this build — point the editor at ${await siteUrl(nameOf(dir))}/api/mcp with an ID token: gcloud auth print-identity-token`,
          );
          process.exitCode = 1;
          break;
        default:
          console.error(USAGE);
          process.exit(2);
      }
    }
  } catch (error) {
    if (!(error instanceof KthxError)) throw error;
    console.error(`${error.code}: ${error.message}`);
    process.exit(1);
  }
  const available = await nudge;
  if (available !== null) console.log(available);
}
