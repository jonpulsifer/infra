import { afterAll, afterEach, describe, expect, test } from 'bun:test';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { base64urlEncode } from '@repo/archive/bytes';
import { deploy, type Io, init, ls, openSite, rm } from '../cli/main.ts';
import type { EngineConfig } from '../server/env.ts';
import { withServer } from './harness/server.ts';

const CONTROL = 'ops.kthx-cli-test.test';
const ALICE = 'alice@example.test';
const AGENT = 'coder-agent@kthx.dev';
const MATE_SUB = 'system:serviceaccount:mate:mate';

const KID = 'kthx-cli-key';
const PAIR = (await crypto.subtle.generateKey(
  {
    name: 'RSASSA-PKCS1-v1_5',
    modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]),
    hash: 'SHA-256',
  },
  true,
  ['sign', 'verify'],
)) as CryptoKeyPair;
const JWK = {
  ...(await crypto.subtle.exportKey('jwk', PAIR.publicKey)),
  kid: KID,
  use: 'sig',
  alg: 'RS256',
};

let issuerUrl = '';
const oidcServer = Bun.serve({
  port: 0,
  fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === '/.well-known/openid-configuration') {
      return Response.json({
        issuer: issuerUrl,
        jwks_uri: `${issuerUrl}/openid/v1/jwks`,
      });
    }
    if (path === '/openid/v1/jwks') {
      return Response.json({ keys: [JWK] });
    }
    return new Response('not found', { status: 404 });
  },
});
issuerUrl = `http://127.0.0.1:${oidcServer.port}`;

const b64 = (value: unknown) =>
  base64urlEncode(new TextEncoder().encode(JSON.stringify(value)));

async function mintJwt(sub: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const head = b64({ alg: 'RS256', kid: KID, typ: 'JWT' });
  const body = b64({
    iss: issuerUrl,
    aud: ['kthx'],
    sub,
    iat: now,
    nbf: now,
    exp: now + 3600,
  });
  const sig = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    PAIR.privateKey,
    new TextEncoder().encode(`${head}.${body}`),
  );
  return `${head}.${body}.${base64urlEncode(sig)}`;
}

const MATE_TOKEN = await mintJwt(MATE_SUB);
const engineConfig: EngineConfig = {
  issuer: issuerUrl,
  audience: 'kthx',
  subject: MATE_SUB,
};

const kthx = withServer({
  controlHost: CONTROL,
  engine: engineConfig,
  internalSubjects: [MATE_SUB],
});

const tempDirs: string[] = [];
const stoppers: Array<() => void> = [];
const originalCwd = process.cwd();
const savedEnv = {
  KTHX_TOKEN: process.env.KTHX_TOKEN,
  KTHX_API_URL: process.env.KTHX_API_URL,
  KTHX_ORIGIN: process.env.KTHX_ORIGIN,
  MATE_HANDS_SOCKET: process.env.MATE_HANDS_SOCKET,
};

function makeDir(files: Record<string, string | Uint8Array> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), 'kthx-cli-test-'));
  tempDirs.push(dir);
  for (const [rel, body] of Object.entries(files)) {
    const full = join(dir, rel);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, body);
  }
  return dir;
}

function restoreEnv(key: keyof typeof savedEnv): void {
  const val = savedEnv[key];
  if (val === undefined) delete process.env[key];
  else process.env[key] = val;
}

afterEach(() => {
  process.chdir(originalCwd);
  for (const stop of stoppers.splice(0)) stop();
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
  restoreEnv('KTHX_TOKEN');
  restoreEnv('KTHX_API_URL');
  restoreEnv('KTHX_ORIGIN');
  restoreEnv('MATE_HANDS_SOCKET');
});

afterAll(() => {
  oidcServer.stop(true);
});

async function mintSiteToken(
  origin: string,
  subject: string,
  options: {
    allowedSites?: string[] | null;
    maxRole?: 'viewer' | 'editor' | 'admin';
  } = {},
): Promise<string> {
  const res = await fetch(`${origin}/api/internal/tokens`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-kthx-proxy-auth': `Bearer ${MATE_TOKEN}`,
      'x-kthx-owner-login': subject,
      'x-kthx-principal-kind': 'agent',
    },
    body: JSON.stringify({
      subject,
      allowedSites: options.allowedSites ?? null,
      maxRole: options.maxRole ?? 'admin',
      ttlSeconds: 300,
    }),
  });
  expect(res.status).toBe(201);
  const body = (await res.json()) as { token: string };
  return body.token;
}

function answer(text: string): Io {
  return { tty: true, ask: () => text };
}

async function capture(run: () => Promise<unknown>): Promise<string> {
  const lines: string[] = [];
  const orig = console.log;
  console.log = (...args: unknown[]) => lines.push(args.join(' '));
  try {
    await run();
  } finally {
    console.log = orig;
  }
  return lines.join('\n');
}

describe('kthx CLI token and broker mode', () => {
  test('deploys binary/text files, updates, lists, and deletes using KTHX_TOKEN + KTHX_API_URL', async () => {
    const h = kthx();
    const srv = h.listen();
    stoppers.push(() => srv.stop(true));
    const apiOrigin = srv.url.origin;

    const token = await mintSiteToken(apiOrigin, AGENT);
    process.env.KTHX_TOKEN = token;
    process.env.KTHX_API_URL = apiOrigin;
    process.env.KTHX_ORIGIN = apiOrigin;

    const binary = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]);
    const dir = makeDir({
      'index.html': '<h1>cli-api</h1>',
      'img/icon.png': binary,
    });
    process.chdir(dir);

    const first = await deploy('.', { name: 'cli-alpha' });
    expect(first.name).toBe('cli-alpha');
    expect(first.uploaded).toEqual(['img/icon.png', 'index.html']);
    expect(JSON.parse(readFileSync(join(dir, 'kthx.json'), 'utf8'))).toEqual({
      name: 'cli-alpha',
    });

    const marker = h.gcs.get(h.bucket, 'cli-alpha/img/icon.png');
    expect(marker?.bytes).toEqual(binary);

    writeFileSync(join(dir, 'index.html'), '<h1>v2</h1>');
    const second = await deploy('.');
    expect(second.name).toBe('cli-alpha');

    const listedOne = await capture(() => ls('.'));
    expect(listedOne).toContain('cli-alpha');
    expect(listedOne).toContain(`owned by ${AGENT}`);

    const emptyDir = makeDir();
    process.chdir(emptyDir);
    const listedAll = await capture(() => ls('.'));
    expect(listedAll).toContain('cli-alpha');

    process.chdir(dir);
    const opened = await openSite('.');
    expect(opened).toContain('cli-alpha.kthx.test');

    await rm('.', {}, answer('cli-alpha'));
    await expect(ls('.')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  test('requests short-lived scoped tokens over MATE_HANDS_SOCKET and enforces site/role ACL', async () => {
    const h = kthx();
    const srv = h.listen();
    stoppers.push(() => srv.stop(true));
    const apiOrigin = srv.url.origin;

    const sockDir = makeDir();
    const sockPath = join(sockDir, 'cred.sock');
    const requests: Array<{ kind?: string; site?: string; role?: string }> = [];
    let brokerRole: 'viewer' | 'editor' | 'admin' = 'admin';
    let brokerAllowedSites: string[] | null = null;

    const sockServer = createServer((socket) => {
      let buf = '';
      socket.setEncoding('utf8');
      socket.on('data', (chunk) => {
        buf += chunk;
        const nl = buf.indexOf('\n');
        if (nl === -1) return;
        const req = JSON.parse(buf.slice(0, nl)) as {
          kind?: string;
          site?: string;
          role?: string;
        };
        requests.push(req);
        void mintSiteToken(apiOrigin, AGENT, {
          allowedSites: brokerAllowedSites,
          maxRole: brokerRole,
        }).then((token) => {
          socket.end(
            `${JSON.stringify({ ok: true, token, apiUrl: apiOrigin })}\n`,
          );
        });
      });
    });
    await new Promise<void>((resolve) => sockServer.listen(sockPath, resolve));
    stoppers.push(() => sockServer.close());

    process.env.MATE_HANDS_SOCKET = sockPath;
    process.env.KTHX_API_URL = apiOrigin;
    process.env.KTHX_ORIGIN = apiOrigin;

    const projectDir = makeDir();
    const siteName = await init(projectDir, { name: 'broker-site' });
    expect(siteName).toBe('broker-site');
    expect(requests.at(-1)).toEqual({
      kind: 'kthx',
      site: 'broker-site',
      role: 'admin',
    });

    writeFileSync(join(projectDir, 'index.html'), '<h1>brokered</h1>');
    process.chdir(projectDir);
    await deploy('.');
    expect(requests.at(-1)).toEqual({
      kind: 'kthx',
      site: 'broker-site',
      role: 'editor',
    });

    brokerRole = 'editor';
    await expect(rm('.', {}, answer('broker-site'))).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });

    brokerRole = 'admin';
    brokerAllowedSites = ['other-site'];
    await expect(ls('.')).rejects.toMatchObject({ code: 'FORBIDDEN' });

    const ownerToken = await mintSiteToken(apiOrigin, ALICE);
    process.env.KTHX_TOKEN = ownerToken;
    delete process.env.MATE_HANDS_SOCKET;
    const ownerDir = makeDir({ 'index.html': '<p>alice</p>' });
    process.chdir(ownerDir);
    await deploy('.', { name: 'alice-private' });
    process.env.MATE_HANDS_SOCKET = sockPath;
    delete process.env.KTHX_TOKEN;
    brokerAllowedSites = null;
    await expect(deploy('.', { name: 'alice-private' })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });
});
