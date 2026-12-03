import { createHash } from 'node:crypto';
import { readGcsBytes } from '@repo/archive/gcs';
import { enter, utcDay } from './ai.ts';
import { SiteRaced } from './bucket.ts';
import { bodyOf, isPlainObject } from './documents.ts';
import {
  type Code,
  isJson,
  logCause,
  ok,
  problem,
  refuse,
  sameOrigin,
  siteUrl,
} from './http.ts';
import { secondsToMidnight } from './limits.ts';
import { nameProblem, RESERVED_NAMES } from './names.ts';
import { type Ctx, nameStanding, opensSite } from './sites.ts';

export const MAX_ASK_CHARS = 4000;
const MAX_BUILD_BODY_BYTES = 64 * 1024;
export const MAX_DOCUMENT_BYTES = 512 * 1024;
export const MAX_BUILD_REQUESTS_DAY = 60;
export const MAX_BUILD_TOKENS_DAY = 1_000_000;
const FIRST_BYTE_MS = 150_000;
export const HEADERS_MS = 20_000;
const GAP_MS = 60_000;
const IDLE_SECONDS = 240;
const PROGRESS_MS = 250;
const WAITING_MS = 1_000;
const MAX_IN_FLIGHT = 4;

const SYSTEM = `You build small, complete websites as ONE self-contained HTML document.

Your answer is exactly two things, in this order and nothing else:
1. A first line that is only an HTML comment naming the site:
   <!-- kthx-name: some-short-name -->
   The name is 3 to 40 characters, lowercase letters, digits and single hyphens only, starting and ending with
   a letter or digit. Make it short and recognisable from what the person described. Never use any of these
   reserved names: ${[...RESERVED_NAMES].sort().join(' ')}.
2. The complete HTML document, starting with <!DOCTYPE html>.

No markdown fences, no commentary, no explanation.

Hard rules for the document:
- Everything inline: one <style> block, and a <script> only if the page truly needs one. NEVER reference an
  external URL for anything. Use system font stacks, CSS gradients, inline SVG and emoji instead of images.
- Invent NOTHING factual. Never write a testimonial, a review, an award, a year founded, an address, a price
  or a phone number the person did not give you. If a section needs a detail you were not given, write a short
  honest placeholder in square brackets.
- Responsive from 320px, semantic landmarks, one h1, real alt text, contrast that passes, and support
  prefers-color-scheme and prefers-reduced-motion.

When asked to change something, return the WHOLE answer again — the name comment and the whole document — with
only that change applied.`;

export async function buildUsage(
  ctx: Ctx,
  login: string,
  day = utcDay(),
): Promise<{ requests: number; tokens: number }> {
  const [row] = (await ctx.sql`
    select requests, tokens from build_usage
    where login = ${login} and day = ${day} limit 1
  `) as { requests: number; tokens: string | number }[];
  return {
    requests: Number(row?.requests ?? 0),
    tokens: Number(row?.tokens ?? 0),
  };
}

async function spendRequest(
  ctx: Ctx,
  login: string,
  day: string,
): Promise<boolean> {
  const spent = (await ctx.sql`
    insert into build_usage (login, day, requests, tokens)
    values (${login}, ${day}, 1, 0)
    on conflict (login, day) do update
      set requests = build_usage.requests + 1
      where build_usage.requests < ${MAX_BUILD_REQUESTS_DAY}
        and build_usage.tokens < ${MAX_BUILD_TOKENS_DAY}
    returning requests
  `) as { requests: number }[];
  return spent.length > 0;
}

function bill(ctx: Ctx, login: string, day: string, tokens: number): void {
  if (tokens <= 0) return;
  void ctx.sql`
    update build_usage set tokens = tokens + ${tokens}
    where login = ${login} and day = ${day}
  `.catch((cause: unknown) => logCause(ctx.id, 'billing build tokens', cause));
}

function refundRequest(ctx: Ctx, login: string, day: string): void {
  void ctx.sql`
    update build_usage set requests = greatest(requests - 1, 0)
    where login = ${login} and day = ${day}
  `.catch((cause: unknown) =>
    logCause(ctx.id, 'refunding a build attempt', cause),
  );
}

const DOCTYPE = /<!doctype\s+html/i;
const CLOSE = '</html>';

export function documentIn(text: string): string | 'NO_DOCUMENT' | 'TOO_LARGE' {
  const start = text.search(DOCTYPE);
  if (start < 0) return 'NO_DOCUMENT';
  const end = text.toLowerCase().lastIndexOf(CLOSE);
  if (end < start) return 'NO_DOCUMENT';
  const document = text.slice(start, end + CLOSE.length);
  return Buffer.byteLength(document) > MAX_DOCUMENT_BYTES
    ? 'TOO_LARGE'
    : document;
}

const NAME_COMMENT = /^\s*<!--\s*kthx-name:\s*([^\s>]+)\s*-->/;

export function nameIn(text: string, ask: string): string {
  const proposed = NAME_COMMENT.exec(text)?.[1]?.trim().toLowerCase() ?? '';
  return nameProblem(proposed) === null ? proposed : slugOf(ask);
}

export function slugOf(ask: string): string {
  const words = ask
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const cut =
    words.length <= 40 ? words : words.slice(0, 41).replace(/-[^-]*$/, '');
  const trimmed = cut.replace(/-+$/, '');
  if (nameProblem(trimmed) === null) return trimmed;
  return `site-${crypto.randomUUID().slice(0, 8)}`;
}

class Deltas {
  private held = '';
  private readonly decoder = new TextDecoder();
  tokens: number | null = null;

  read(chunk: Uint8Array): string {
    this.held += this.decoder.decode(chunk, { stream: true });
    const lines = this.held.split('\n');
    this.held = lines.pop() ?? '';
    let written = '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) continue;
      const payload = trimmed.slice(5).trim();
      if (payload === '' || payload === '[DONE]') continue;
      let frame: unknown;
      try {
        frame = JSON.parse(payload);
      } catch {
        continue;
      }
      if (!isPlainObject(frame)) continue;
      const usage = frame.usage;
      if (isPlainObject(usage) && typeof usage.total_tokens === 'number') {
        this.tokens = usage.total_tokens;
      }
      const choices = Array.isArray(frame.choices) ? frame.choices : [];
      for (const choice of choices) {
        if (!isPlainObject(choice)) continue;
        const delta = choice.delta;
        if (!isPlainObject(delta)) continue;
        if (typeof delta.content === 'string') written += delta.content;
      }
    }
    return written;
  }
}

function sessionOf(login: string): string {
  const digest = createHash('sha256').update(login).digest('hex');
  return `kthx-build-${digest.slice(0, 32)}`;
}

interface Writing {
  readonly model: string;
  text: string;
  readonly deltas: Deltas;
  readonly body: ReadableStreamDefaultReader<Uint8Array>;
  settle(): void;
  tick(): void;
}

type Attempt = Writing | { readonly code: Code };

interface Job {
  readonly login: string;
  readonly day: string;
  readonly site: string | null;
  readonly ask: string;
  readonly base: string | null;
}

async function dispatch(
  ctx: Ctx,
  job: Job,
  model: string,
  messages: readonly { role: string; content: string }[],
  gone: AbortSignal,
): Promise<Attempt> {
  const { login, day } = job;
  const key = ctx.config.aiKey;
  if (key === null) {
    logCause(ctx.id, 'the build upstream', new Error('KTHX_AI_KEY is not set'));
    return { code: 'AI_UPSTREAM' };
  }
  const counted = await spendRequest(ctx, login, day).catch(
    (cause: unknown) => {
      logCause(ctx.id, 'counting a build attempt', cause);
      return null;
    },
  );
  if (counted === null) return { code: 'STORAGE_FAILURE' };
  if (!counted) return { code: 'AI_BUDGET' };

  const ceiling = ctx.config.aiBuildMaxTokens;
  const upstream = new AbortController();
  let deadline: ReturnType<typeof setTimeout> | undefined = setTimeout(
    () => upstream.abort(),
    HEADERS_MS,
  );
  let done = false;
  const deltas = new Deltas();
  const settle = (tokens: number): void => {
    if (done) return;
    done = true;
    clearTimeout(deadline);
    upstream.abort();
    bill(ctx, login, day, tokens);
  };
  const spent = (): number => deltas.tokens ?? ceiling;
  const tick = (): void => {
    clearTimeout(deadline);
    deadline = setTimeout(() => upstream.abort(), GAP_MS);
  };
  if (gone.aborted) upstream.abort();
  gone.addEventListener('abort', () => upstream.abort(), { once: true });

  let answer: Response;
  try {
    answer = await fetch(`${ctx.config.aiUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${key}`,
        'content-type': 'application/json',
        'user-agent': 'kthx',
        'x-opencode-session': sessionOf(login),
      },
      body: JSON.stringify({
        model,
        messages,
        max_tokens: ceiling,
        stream: true,
        stream_options: { include_usage: true },
      }),
      signal: upstream.signal,
    });
  } catch (cause) {
    settle(0);
    if (!gone.aborted) refundRequest(ctx, login, day);
    logCause(ctx.id, `the build upstream on ${model}`, cause);
    return { code: 'AI_UPSTREAM' };
  }

  clearTimeout(deadline);
  deadline = setTimeout(() => upstream.abort(), FIRST_BYTE_MS);

  if (!answer.ok) {
    void answer.body?.cancel();
    settle(0);
    const ours =
      answer.status === 401 ||
      answer.status === 403 ||
      answer.status === 404 ||
      answer.status === 429 ||
      answer.status >= 500;
    if (ours) refundRequest(ctx, login, day);
    logCause(
      ctx.id,
      `the build upstream on ${model} refused`,
      new Error(`upstream ${answer.status}`),
    );
    return { code: 'AI_UPSTREAM' };
  }

  if (answer.body === null) {
    settle(0);
    refundRequest(ctx, login, day);
    logCause(
      ctx.id,
      `the build upstream on ${model}`,
      new Error('a 200 with no body'),
    );
    return { code: 'AI_UPSTREAM' };
  }

  const body = answer.body.getReader();
  let arrived = false;
  for (;;) {
    let chunk: Awaited<ReturnType<typeof body.read>>;
    try {
      chunk = await body.read();
    } catch (cause) {
      settle(spent());
      logCause(ctx.id, `reading from ${model}`, cause);
      return { code: 'AI_UPSTREAM' };
    }
    if (chunk.done || chunk.value === undefined) {
      if (!arrived) {
        settle(0);
        refundRequest(ctx, login, day);
        logCause(
          ctx.id,
          `the build upstream on ${model}`,
          new Error('a 200 with an empty body'),
        );
        return { code: 'AI_UPSTREAM' };
      }
      settle(spent());
      return { code: 'AI_UPSTREAM' };
    }
    arrived = true;
    tick();
    const written = deltas.read(chunk.value);
    if (written !== '') {
      return {
        model,
        text: written,
        deltas,
        body,
        settle: () => settle(spent()),
        tick,
      };
    }
  }
}

export async function buildApi(
  request: Request,
  ctx: Ctx,
  segments: readonly string[],
): Promise<Response> {
  const login = ctx.caller.login;
  if (login === null) return refuse('UNAUTHENTICATED', ctx.id);

  if (segments.length === 4 && segments[3] === 'publish') {
    if (request.method !== 'POST') return refuse('METHOD_NOT_ALLOWED', ctx.id);
    if (!sameOrigin(request, ctx.host, ctx.port)) {
      return refuse('FORBIDDEN', ctx.id);
    }
    if (!isJson(request)) return refuse('MALFORMED_REQUEST', ctx.id);
    return publish(request, ctx, login);
  }
  if (segments.length === 4) {
    if (request.method !== 'GET') return refuse('METHOD_NOT_ALLOWED', ctx.id);
    return draft(ctx, login, segments[3] ?? '');
  }
  if (segments.length !== 3) return refuse('NOT_FOUND', ctx.id);
  if (request.method !== 'POST') return refuse('METHOD_NOT_ALLOWED', ctx.id);
  if (!sameOrigin(request, ctx.host, ctx.port)) {
    return refuse('FORBIDDEN', ctx.id);
  }
  if (!isJson(request)) return refuse('MALFORMED_REQUEST', ctx.id);
  return build(request, ctx, login);
}

async function draft(ctx: Ctx, login: string, id: string): Promise<Response> {
  const [row] = (await ctx.sql`
    select id, name, ask, site, document, at from builds
    where id::text = ${id} and owner_login = ${login} limit 1
  `) as {
    id: string;
    name: string;
    ask: string;
    site: string | null;
    document: string;
    at: Date;
  }[];
  if (row === undefined) return refuse('NOT_FOUND', ctx.id);
  return ok(
    {
      id: row.id,
      name: row.name,
      ask: row.ask,
      site: row.site,
      document: row.document,
      at: row.at.toISOString(),
    },
    ctx.id,
  );
}

async function build(
  request: Request,
  ctx: Ctx,
  login: string,
): Promise<Response> {
  const read = await bodyOf(request, MAX_BUILD_BODY_BYTES);
  if ('code' in read) return refuse(read.code, ctx.id);
  if (!isPlainObject(read.json)) return refuse('MALFORMED_REQUEST', ctx.id);
  const ask = typeof read.json.ask === 'string' ? read.json.ask.trim() : '';
  if (ask === '' || ask.length > MAX_ASK_CHARS) {
    return refuse('MALFORMED_REQUEST', ctx.id);
  }
  const named =
    typeof read.json.site === 'string'
      ? read.json.site.trim().toLowerCase()
      : null;

  let base: string | null = null;
  if (named !== null) {
    const opened = await changeable(ctx, named);
    if ('code' in opened) return refuse(opened.code, ctx.id);
    base = opened.document;
  }

  const slot = enter([
    [`build:${login}`, 1],
    ['build:*', MAX_IN_FLIGHT],
  ]);
  if (slot === null) {
    return refuse('RATE_LIMITED', ctx.id, { 'retry-after': '60' });
  }

  let handed = false;
  const day = utcDay();
  try {
    const already = await buildUsage(ctx, login, day);
    if (
      already.requests >= MAX_BUILD_REQUESTS_DAY ||
      already.tokens >= MAX_BUILD_TOKENS_DAY
    ) {
      return refuse('AI_BUDGET', ctx.id, {
        'retry-after': String(secondsToMidnight()),
      });
    }
    ctx.server?.timeout(request, IDLE_SECONDS);
    handed = true;
    return streamed(request, ctx, { login, day, site: named, ask, base }, slot);
  } finally {
    if (!handed) slot();
  }
}

function conversation(
  ask: string,
  base: string | null,
): { role: string; content: string }[] {
  const system = { role: 'system', content: SYSTEM };
  if (base === null) return [system, { role: 'user', content: ask }];
  return [
    system,
    {
      role: 'user',
      content: `Change this website: ${ask}\n\nReturn the whole answer again — the name comment and the whole document — with only that change applied.\n\n--- the website as it stands ---\n${base}`,
    },
  ];
}

async function changeable(
  ctx: Ctx,
  name: string,
): Promise<{ document: string } | { code: Code }> {
  if (nameProblem(name) !== null) return { code: 'NOT_FOUND' };
  const marker = await ctx.sites.marker(name, true);
  if (marker === null) return { code: 'NOT_FOUND' };
  if (!(await opensSite(ctx, marker))) return { code: 'FORBIDDEN' };

  const paths = await ctx.sites.paths(name);
  if (paths.length !== 1 || paths[0] !== 'index.html') {
    return { code: 'NOT_FOUND' };
  }
  try {
    const bytes = await readGcsBytes({
      bucketName: ctx.sites.bucket.bucketName,
      objectName: `${name}/index.html`,
      auth: ctx.sites.bucket.auth,
      maxBytes: MAX_DOCUMENT_BYTES,
    });
    return bytes === null
      ? { code: 'NOT_FOUND' }
      : { document: new TextDecoder().decode(bytes) };
  } catch (cause) {
    logCause(ctx.id, 'reading a page to change it', cause);
    return { code: 'TOO_LARGE' };
  }
}

async function publish(
  request: Request,
  ctx: Ctx,
  login: string,
): Promise<Response> {
  const read = await bodyOf(request, MAX_DOCUMENT_BYTES + MAX_BUILD_BODY_BYTES);
  if ('code' in read) return refuse(read.code, ctx.id);
  if (!isPlainObject(read.json)) return refuse('MALFORMED_REQUEST', ctx.id);
  const name =
    typeof read.json.name === 'string'
      ? read.json.name.trim().toLowerCase()
      : '';
  const document =
    typeof read.json.document === 'string' ? read.json.document : '';
  const problemWithName = nameProblem(name);
  if (problemWithName !== null) return refuse(problemWithName, ctx.id);
  if (document.trim() === '') return refuse('MALFORMED_REQUEST', ctx.id);
  const bytes = new TextEncoder().encode(document);
  if (bytes.byteLength > MAX_DOCUMENT_BYTES) return refuse('TOO_LARGE', ctx.id);

  let marker = await ctx.sites.marker(name, true);
  if (marker === null) {
    const standing = await nameStanding(ctx, name);
    if (!standing.available) return refuse('TAKEN', ctx.id);
    marker = await ctx.sites.claim(name, login);
    if (marker === null) return refuse('TAKEN', ctx.id);
  } else if (!(await opensSite(ctx, marker))) {
    return refuse('TAKEN', ctx.id);
  }
  try {
    await ctx.sites.publish(
      name,
      [{ path: 'index.html', bytes }],
      login,
      marker.generation,
    );
  } catch (cause) {
    if (cause instanceof SiteRaced)
      return refuse('PRECONDITION_FAILED', ctx.id);
    logCause(ctx.id, `publishing ${name}`, cause);
    return refuse('STORAGE_FAILURE', ctx.id);
  }
  return ok(
    { name, url: siteUrl(ctx.config.zone, name, ctx.port) },
    ctx.id,
    201,
  );
}

function streamed(
  request: Request,
  ctx: Ctx,
  job: Job,
  slot: () => void,
): Response {
  const encoder = new TextEncoder();
  const models = [
    ctx.config.aiBuildModel,
    ctx.config.aiBuildFallbackModel,
  ].filter((model): model is string => model !== null);
  const messages = conversation(job.ask, job.base);
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let writable = true;
      const send = (frame: Record<string, unknown>): void => {
        if (!writable) return;
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(frame)}\n`));
        } catch {
          writable = false;
        }
      };

      const opened = Date.now();
      let told = opened;
      let asking: string | null = null;
      let writing: Writing | null = null;
      const heartbeat = setInterval(() => {
        if (Date.now() - told < WAITING_MS) return;
        if (writing !== null) {
          told = Date.now();
          send({ t: 'writing', chars: writing.text.length });
        } else if (asking !== null) {
          told = Date.now();
          send({ t: 'thinking', model: asking, ms: told - opened });
        }
      }, PROGRESS_MS);
      const cut = (): void => writing?.settle();
      request.signal.addEventListener('abort', cut, { once: true });

      try {
        send({ t: 'accepted' });
        let last: Code = 'AI_UPSTREAM';
        for (const model of models) {
          if (request.signal.aborted) break;
          asking = model;
          told = Date.now();
          send({ t: 'thinking', model, ms: told - opened });
          const attempt = await dispatch(
            ctx,
            job,
            model,
            messages,
            request.signal,
          );
          if (!('code' in attempt)) {
            writing = attempt;
            told = Date.now();
            send({ t: 'start', model: attempt.model });
            break;
          }
          last = attempt.code;
          if (last === 'AI_BUDGET' || last === 'STORAGE_FAILURE') break;
        }
        if (writing === null) {
          send({ t: 'error', ...problem(last) });
          return;
        }
        for (;;) {
          const chunk = await writing.body.read();
          if (chunk.done || chunk.value === undefined) break;
          writing.tick();
          writing.text += writing.deltas.read(chunk.value);
          if (Date.now() - told >= PROGRESS_MS) {
            told = Date.now();
            send({ t: 'writing', chars: writing.text.length });
          }
        }
        send({ t: 'writing', chars: writing.text.length });
        send(await ending(ctx, job, writing.text));
      } catch (cause) {
        logCause(ctx.id, 'reading a build', cause);
        send({ t: 'error', ...problem('AI_UPSTREAM') });
      } finally {
        clearInterval(heartbeat);
        request.signal.removeEventListener('abort', cut);
        writing?.settle();
        slot();
        try {
          controller.close();
        } catch {}
      }
    },
  });
  return new Response(stream, {
    headers: {
      'content-type': 'application/x-ndjson',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'x-request-id': ctx.id,
    },
  });
}

async function ending(
  ctx: Ctx,
  job: Job,
  text: string,
): Promise<Record<string, unknown>> {
  const { login, site, ask, base } = job;
  const document = documentIn(text);
  if (document === 'NO_DOCUMENT' || document === 'TOO_LARGE') {
    return { t: 'error', ...problem(document) };
  }
  if (base !== null && document === base) {
    return { t: 'done', build: null, name: site, site, unchanged: true };
  }

  const name = site ?? nameIn(text, ask);
  const standing = site === null ? await nameStanding(ctx, name) : null;
  const id = crypto.randomUUID();
  try {
    await ctx.sql`
      insert into builds (id, owner_login, site, name, ask, document)
      values (${id}, ${login}, ${site}, ${name}, ${ask}, ${document})
    `;
  } catch (cause) {
    logCause(ctx.id, 'keeping a build', cause);
    return { t: 'error', ...problem('STORAGE_FAILURE') };
  }
  return {
    t: 'done',
    build: id,
    name,
    site,
    available: standing?.available ?? null,
    yours: standing?.yours ?? null,
    url: siteUrl(ctx.config.zone, name, ctx.port),
    unchanged: false,
    document,
  };
}
