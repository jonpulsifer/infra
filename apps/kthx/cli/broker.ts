import { createConnection } from 'node:net';
import { KthxError } from './error.ts';

export interface BrokeredCliAuth {
  readonly token: string;
  readonly apiUrl: string;
}

interface CredSocketResponse {
  readonly ok?: boolean;
  readonly token?: string;
  readonly apiUrl?: string;
  readonly error?: string;
}

export async function requestBrokerToken(
  socketPath: string,
  req: {
    readonly kind: 'kthx';
    readonly site?: string;
    readonly role?: 'viewer' | 'editor' | 'admin';
  },
  timeoutMs = 15_000,
): Promise<CredSocketResponse> {
  return new Promise((resolve, reject) => {
    let buffer = '';
    let settled = false;
    const conn = createConnection(socketPath);
    const finish = (err: Error | null, res?: CredSocketResponse) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      conn.destroy();
      if (err) reject(err);
      else resolve(res ?? { ok: false, error: 'empty response' });
    };
    const timer = setTimeout(() => {
      finish(new KthxError('UNAUTHENTICATED', 'credential broker timed out'));
    }, timeoutMs);
    timer.unref();
    conn.setEncoding('utf8');
    conn.on('connect', () => {
      conn.write(`${JSON.stringify(req)}\n`);
    });
    conn.on('data', (chunk: string) => {
      buffer += chunk;
      const newline = buffer.indexOf('\n');
      if (newline === -1) return;
      try {
        finish(
          null,
          JSON.parse(buffer.slice(0, newline)) as CredSocketResponse,
        );
      } catch {
        finish(
          new KthxError(
            'UNAUTHENTICATED',
            'invalid response from credential broker',
          ),
        );
      }
    });
    conn.on('error', (err) => {
      finish(
        new KthxError(
          'UNAUTHENTICATED',
          `credential broker unavailable: ${err.message}`,
        ),
      );
    });
  });
}

export async function resolveCliApiAuth(
  options: {
    readonly site?: string;
    readonly role?: 'viewer' | 'editor' | 'admin';
  } = {},
  env: Record<string, string | undefined> = process.env,
): Promise<BrokeredCliAuth | null> {
  const envUrl = env.KTHX_API_URL?.trim().replace(/\/+$/, '');
  const envToken = env.KTHX_TOKEN?.trim();
  if (envToken && envUrl) {
    return { token: envToken, apiUrl: envUrl };
  }

  const socketPath = env.MATE_HANDS_SOCKET?.trim();
  if (!socketPath) return null;

  const res = await requestBrokerToken(socketPath, {
    kind: 'kthx',
    ...(options.site ? { site: options.site } : {}),
    ...(options.role ? { role: options.role } : {}),
  });
  if (!res.ok || !res.token) {
    throw new KthxError(
      'UNAUTHENTICATED',
      res.error || 'kthx site credential request denied by host broker',
    );
  }
  const apiUrl = (
    res.apiUrl?.trim() ||
    envUrl ||
    env.KTHX_ORIGIN?.trim() ||
    'https://kthx.dev'
  ).replace(/\/+$/, '');
  return { token: res.token, apiUrl };
}

export function cliApiEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  if (env.MATE_HANDS_SOCKET?.trim()) return true;
  return Boolean(env.KTHX_TOKEN?.trim() && env.KTHX_API_URL?.trim());
}
