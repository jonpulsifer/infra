import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, unlinkSync } from 'node:fs';
import {
  createConnection,
  createServer,
  type Server,
  type Socket,
} from 'node:net';
import { dirname } from 'node:path';
import type { CredKind, CredRequest, CredResponse } from './protocol.ts';

const MAX_CRED_REQUEST_BYTES = 64 * 1024;
const CRED_TIMEOUT_MS = 15_000;

export class CredBrokerServer {
  private server: Server | null = null;

  constructor(
    readonly socketPath: string,
    private readonly handler: (req: CredRequest) => Promise<CredResponse>,
  ) {}

  async start(): Promise<void> {
    mkdirSync(dirname(this.socketPath), { recursive: true });
    safeUnlink(this.socketPath);

    await new Promise<void>((resolve, reject) => {
      const server = createServer((conn) => this.handleConnection(conn));
      server.once('error', reject);
      server.listen(this.socketPath, () => {
        server.off('error', reject);
        chmodSync(this.socketPath, 0o600);
        this.server = server;
        resolve();
      });
    });
  }

  async close(): Promise<void> {
    const server = this.server;
    this.server = null;
    if (server !== null) {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    }
    safeUnlink(this.socketPath);
  }

  private handleConnection(conn: Socket): void {
    let buffer = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      conn.end(`${JSON.stringify({ ok: false, error: 'broker timeout' })}\n`);
    }, CRED_TIMEOUT_MS);
    timer.unref();

    const finish = (response: CredResponse) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      conn.end(`${JSON.stringify(response)}\n`);
    };

    conn.setEncoding('utf8');
    conn.on('data', (chunk: string) => {
      if (settled) return;
      buffer += chunk;
      if (Buffer.byteLength(buffer) > MAX_CRED_REQUEST_BYTES) {
        finish({ ok: false, error: 'credential request too large' });
        return;
      }
      const newline = buffer.indexOf('\n');
      if (newline === -1) return;
      const line = buffer.slice(0, newline).trim();
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        finish({ ok: false, error: 'malformed credential request' });
        return;
      }
      const req = parseCredRequest(parsed);
      if (req === null) {
        finish({ ok: false, error: 'invalid credential request' });
        return;
      }
      void this.handler(req)
        .then((res) => finish(res))
        .catch((err: unknown) =>
          finish({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          }),
        );
    });

    conn.on('error', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
    });
  }
}

export function requestCredOverSocket(
  socketPath: string,
  req: CredRequest,
  timeoutMs = CRED_TIMEOUT_MS,
): Promise<CredResponse> {
  return new Promise((resolve) => {
    let buffer = '';
    let settled = false;
    const conn = createConnection(socketPath);
    const done = (response: CredResponse) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      conn.destroy();
      resolve(response);
    };

    const timer = setTimeout(
      () => done({ ok: false, error: 'credential broker timeout' }),
      timeoutMs,
    );
    timer.unref();

    conn.setEncoding('utf8');
    conn.on('connect', () => {
      conn.write(`${JSON.stringify(req)}\n`);
    });
    conn.on('data', (chunk: string) => {
      buffer += chunk;
      if (Buffer.byteLength(buffer) > MAX_CRED_REQUEST_BYTES) {
        done({ ok: false, error: 'credential response too large' });
        return;
      }
      const newline = buffer.indexOf('\n');
      if (newline === -1) return;
      const line = buffer.slice(0, newline).trim();
      try {
        done(JSON.parse(line) as CredResponse);
      } catch {
        done({ ok: false, error: 'invalid credential response' });
      }
    });
    conn.on('end', () => {
      if (!settled) {
        done({ ok: false, error: 'credential broker closed connection' });
      }
    });
    conn.on('error', (err) => {
      done({ ok: false, error: err.message });
    });
  });
}

function parseCredRequest(raw: unknown): CredRequest | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  const kind = obj.kind;
  if (kind === 'unifi') {
    return typeof obj.item === 'string' && /^[a-z2-7]{26}$/.test(obj.item)
      ? { kind, item: obj.item }
      : null;
  }
  if (kind !== 'git' && kind !== 'github' && kind !== 'kthx') return null;
  const role =
    obj.role === 'viewer' || obj.role === 'editor' || obj.role === 'admin'
      ? obj.role
      : undefined;
  return {
    kind: kind as CredKind,
    ...(typeof obj.repo === 'string' && obj.repo ? { repo: obj.repo } : {}),
    ...(typeof obj.host === 'string' && obj.host ? { host: obj.host } : {}),
    ...(typeof obj.site === 'string' && obj.site ? { site: obj.site } : {}),
    ...(role ? { role } : {}),
  };
}

function safeUnlink(path: string): void {
  try {
    unlinkSync(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
}

export function parseGitHubRepoFromPath(rawPath: string): string | null {
  const cleaned = rawPath
    .trim()
    .replace(/^\/+/, '')
    .replace(/\.git$/i, '');
  const parts = cleaned.split('/').filter(Boolean);
  if (parts.length < 2) return null;
  const owner = parts[0];
  const repo = parts[1];
  if (!owner || !repo) return null;
  return `${owner}/${repo}`.toLowerCase();
}

export function parseGitHubRepoFromRemote(remoteUrl: string): string | null {
  const trimmed = remoteUrl.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('git@github.com:')) {
    return parseGitHubRepoFromPath(trimmed.slice('git@github.com:'.length));
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.hostname.toLowerCase() !== 'github.com') return null;
    return parseGitHubRepoFromPath(parsed.pathname);
  } catch {
    return null;
  }
}

function inferRepoFromCwd(): string | undefined {
  try {
    const remote = execFileSync('git', ['remote', 'get-url', 'origin'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return parseGitHubRepoFromRemote(remote) ?? undefined;
  } catch {
    return undefined;
  }
}

async function readStdinText(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function runCredCli(
  args: readonly string[],
  env: Record<string, string | undefined> = process.env,
  stdinText?: string,
): Promise<number> {
  const socketPath = env.MATE_HANDS_SOCKET?.trim();
  if (!socketPath) {
    process.stderr.write('mate-hands cred: MATE_HANDS_SOCKET is not set\n');
    return 1;
  }

  const kind = args[0];
  if (kind === 'unifi') {
    const item = env.OP_UNIFI_ITEM;
    if (args.length !== 1 || !item || !/^[a-z2-7]{26}$/.test(item)) {
      process.stderr.write(
        'Set OP_UNIFI_ITEM to the Agent Sandbox login item ID.\n',
      );
      return 1;
    }
    const res = await requestCredOverSocket(socketPath, { kind, item });
    if (!res.ok || !res.report) {
      process.stderr.write(`UniFi: ${res.error ?? 'report unavailable'}\n`);
      return 1;
    }
    process.stdout.write(`${JSON.stringify(res.report)}\n`);
    return 0;
  }
  if (kind === 'git') {
    const action = args[1] ?? 'get';
    const raw = stdinText ?? (await readStdinText());
    if (action !== 'get') return 0;

    let protocol = '';
    let host = '';
    let path = '';
    for (const line of raw.split(/\r?\n/)) {
      if (!line) break;
      const idx = line.indexOf('=');
      if (idx === -1) continue;
      const key = line.slice(0, idx).trim();
      const val = line.slice(idx + 1).trim();
      if (key === 'protocol') protocol = val.toLowerCase();
      else if (key === 'host') host = val.toLowerCase();
      else if (key === 'path') path = val;
    }

    if ((protocol && protocol !== 'https') || host !== 'github.com') {
      return 0;
    }
    const repo = parseGitHubRepoFromPath(path);
    if (repo === null) {
      process.stderr.write('mate-hands cred: missing repository path\n');
      return 1;
    }
    const res = await requestCredOverSocket(socketPath, {
      kind: 'git',
      host,
      repo,
    });
    if (!res.ok || !res.token) {
      process.stderr.write(
        `mate-hands cred: ${res.error ?? 'credential denied'}\n`,
      );
      return 1;
    }
    process.stdout.write(
      `protocol=https\nhost=github.com\nusername=${res.username ?? 'x-access-token'}\npassword=${res.token}\n\n`,
    );
    return 0;
  }

  if (kind === 'github') {
    let repo: string | undefined;
    for (let i = 1; i < args.length; i += 1) {
      const arg = args[i];
      if ((arg === '--repo' || arg === '-R') && args[i + 1]) {
        repo = args[i + 1];
        i += 1;
      } else if (arg?.startsWith('--repo=')) {
        repo = arg.slice('--repo='.length);
      }
    }
    if (!repo) repo = inferRepoFromCwd();
    const res = await requestCredOverSocket(socketPath, {
      kind: 'github',
      ...(repo ? { repo: repo.trim().toLowerCase() } : {}),
    });
    if (!res.ok || !res.token) {
      process.stderr.write(
        `mate-hands cred: ${res.error ?? 'credential denied'}\n`,
      );
      return 1;
    }
    process.stdout.write(`${res.token}\n`);
    return 0;
  }

  if (kind === 'kthx') {
    let site: string | undefined;
    let role: 'viewer' | 'editor' | 'admin' | undefined;
    let asJson = false;
    for (let i = 1; i < args.length; i += 1) {
      const arg = args[i];
      if (arg === '--site' && args[i + 1]) {
        site = args[i + 1];
        i += 1;
      } else if (arg?.startsWith('--site=')) {
        site = arg.slice('--site='.length);
      } else if (arg === '--role' && args[i + 1]) {
        const nextRole = args[i + 1];
        if (
          nextRole === 'viewer' ||
          nextRole === 'editor' ||
          nextRole === 'admin'
        ) {
          role = nextRole;
        }
        i += 1;
      } else if (arg === '--json') {
        asJson = true;
      }
    }
    const res = await requestCredOverSocket(socketPath, {
      kind: 'kthx',
      ...(site ? { site: site.trim().toLowerCase() } : {}),
      ...(role ? { role } : {}),
    });
    if (!res.ok || !res.token) {
      process.stderr.write(
        `mate-hands cred: ${res.error ?? 'credential denied'}\n`,
      );
      return 1;
    }
    process.stdout.write(
      asJson ? `${JSON.stringify(res)}\n` : `${res.token}\n`,
    );
    return 0;
  }

  process.stderr.write('usage: mate-hands cred <git|github|kthx|unifi>\n');
  return 64;
}
