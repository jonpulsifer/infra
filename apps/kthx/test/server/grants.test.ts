import { afterAll, describe, expect, test } from 'bun:test';
import { base64urlEncode } from '@repo/archive/bytes';
import type { EngineConfig } from '../../server/env.ts';
import { HOUSEHOLD_COOKIE } from '../../server/me.ts';
import { ask, withServer, ZONE } from '../harness/server.ts';

const CONTROL = 'ops.kthx-grants.test';
const ALICE = 'alice@example.test';
const BOB = 'bob@example.test';
const ADMIN = 'admin@example.test';
const AGENT = 'coder-agent@kthx.dev';
const OTHER_AGENT = 'reviewer-agent@kthx.dev';
const MATE_SUB = 'system:serviceaccount:mate:mate';
const PROXY_SUB = 'system:serviceaccount:kthx-engine:kthx-proxy';

const KID = 'kthx-grants-key';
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

afterAll(() => {
  oidcServer.stop(true);
});

const b64 = (value: unknown) =>
  base64urlEncode(new TextEncoder().encode(JSON.stringify(value)));

async function mint(sub: string): Promise<string> {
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

const engineConfig: EngineConfig = {
  issuer: issuerUrl,
  audience: 'kthx',
  subject: MATE_SUB,
};

const kthx = withServer({
  controlHost: CONTROL,
  adminLogins: [ADMIN],
  engine: engineConfig,
  internalSubjects: [MATE_SUB, PROXY_SUB],
});

const MATE_TOKEN = await mint(MATE_SUB);
const PROXY_TOKEN = await mint(PROXY_SUB);

function internalAsk(
  path: string,
  owner: string | null,
  options: {
    method?: string;
    body?: unknown;
    role?: 'admin' | 'member';
    kind?: 'human' | 'agent';
    createdBy?: string;
    person?: { id: string; name: string; login?: string };
  } = {},
): Request {
  const headers: Record<string, string> = {
    'x-kthx-proxy-auth': `Bearer ${MATE_TOKEN}`,
  };
  if (owner !== null) headers['x-kthx-owner-login'] = owner;
  if (options.role) headers['x-kthx-role'] = options.role;
  if (options.kind) headers['x-kthx-principal-kind'] = options.kind;
  if (options.createdBy) headers['x-kthx-created-by'] = options.createdBy;
  if (options.person) {
    headers['x-kthx-person-id'] = options.person.id;
    headers['x-kthx-person-name'] = options.person.name;
    if (options.person.login)
      headers['x-kthx-person-login'] = options.person.login;
  }
  if (options.body !== undefined) {
    headers['content-type'] = 'application/json';
  }
  return ask(path, {
    host: 'kthx.kthx.svc.cluster.local',
    method: options.method ?? 'GET',
    headers,
    ...(options.body !== undefined
      ? { body: JSON.stringify(options.body) }
      : {}),
  });
}

describe('site grants, principal isolation, private sites, and cli tokens', () => {
  test('auto-grants creator, createdBy, and global admins without agent admin bypass', async () => {
    const created = await kthx().fetch(
      internalAsk('/api/internal/sites', AGENT, {
        method: 'POST',
        kind: 'agent',
        role: 'admin',
        createdBy: ALICE,
        body: {
          name: 'agent-site',
          visibility: 'private',
          files: [{ path: 'index.html', content: '<h1>agent</h1>' }],
        },
      }),
    );
    expect(created.status).toBe(201);
    expect(await created.json()).toMatchObject({ owner: ALICE });

    const grantsResp = await kthx().fetch(
      internalAsk('/api/internal/sites/agent-site/grants', ALICE),
    );
    expect(grantsResp.status).toBe(200);
    const grantsJson = (await grantsResp.json()) as {
      items: Array<{ subject: string; role: string }>;
    };
    expect(grantsJson.items).toEqual([
      expect.objectContaining({ subject: ADMIN, role: 'admin' }),
      expect.objectContaining({ subject: ALICE, role: 'admin' }),
      expect.objectContaining({ subject: AGENT, role: 'admin' }),
    ]);

    const otherAgentFiles = await kthx().fetch(
      internalAsk('/api/internal/sites/agent-site/files', OTHER_AGENT, {
        kind: 'agent',
        role: 'admin',
      }),
    );
    expect(otherAgentFiles.status).toBe(403);

    const agentScopeAll = await kthx().fetch(
      internalAsk('/api/internal/sites?scope=all', OTHER_AGENT, {
        kind: 'agent',
        role: 'admin',
      }),
    );
    expect(agentScopeAll.status).toBe(403);
  });

  test('enforces viewer, editor, and admin roles and grant revocation', async () => {
    await kthx().fetch(
      internalAsk('/api/internal/sites', ALICE, {
        method: 'POST',
        body: {
          name: 'rbac-site',
          visibility: 'unlisted',
          files: [{ path: 'index.html', content: '<h1>v1</h1>' }],
        },
      }),
    );

    const denyBob = await kthx().fetch(
      internalAsk('/api/internal/sites/rbac-site/files', BOB),
    );
    expect(denyBob.status).toBe(403);

    const grantViewer = await kthx().fetch(
      internalAsk('/api/internal/sites/rbac-site/grants', ALICE, {
        method: 'PUT',
        body: { subject: OTHER_AGENT, role: 'viewer' },
      }),
    );
    expect(grantViewer.status).toBe(200);

    const viewerRead = await kthx().fetch(
      internalAsk('/api/internal/sites/rbac-site/files', OTHER_AGENT, {
        kind: 'agent',
      }),
    );
    expect(viewerRead.status).toBe(200);
    expect((await viewerRead.json()).canWrite).toBe(false);

    const viewerWrite = await kthx().fetch(
      internalAsk('/api/internal/sites/rbac-site/files', OTHER_AGENT, {
        method: 'PUT',
        kind: 'agent',
        body: { files: [{ path: 'index.html', content: '<h1>hacked</h1>' }] },
      }),
    );
    expect(viewerWrite.status).toBe(403);

    const grantEditor = await kthx().fetch(
      internalAsk('/api/internal/sites/rbac-site/grants', ALICE, {
        method: 'PUT',
        body: { subject: OTHER_AGENT, role: 'editor' },
      }),
    );
    expect(grantEditor.status).toBe(200);

    const editorRead = await kthx().fetch(
      internalAsk('/api/internal/sites/rbac-site/files', OTHER_AGENT, {
        kind: 'agent',
      }),
    );
    expect(editorRead.status).toBe(200);
    expect((await editorRead.json()).canWrite).toBe(true);

    const editorWrite = await kthx().fetch(
      internalAsk('/api/internal/sites/rbac-site/files', OTHER_AGENT, {
        method: 'PUT',
        kind: 'agent',
        body: { files: [{ path: 'index.html', content: '<h1>v2</h1>' }] },
      }),
    );
    expect(editorWrite.status).toBe(200);

    const editorPatch = await kthx().fetch(
      internalAsk('/api/internal/sites/rbac-site', OTHER_AGENT, {
        method: 'PATCH',
        kind: 'agent',
        body: { visibility: 'public' },
      }),
    );
    expect(editorPatch.status).toBe(403);

    const revoke = await kthx().fetch(
      internalAsk(
        `/api/internal/sites/rbac-site/grants/${encodeURIComponent(OTHER_AGENT)}`,
        ALICE,
        { method: 'DELETE' },
      ),
    );
    expect(revoke.status).toBe(200);

    const afterRevoke = await kthx().fetch(
      internalAsk('/api/internal/sites/rbac-site/files', OTHER_AGENT, {
        kind: 'agent',
      }),
    );
    expect(afterRevoke.status).toBe(403);

    const cannotRemoveOwner = await kthx().fetch(
      internalAsk(
        `/api/internal/sites/rbac-site/grants/${encodeURIComponent(ALICE)}`,
        ALICE,
        { method: 'DELETE' },
      ),
    );
    expect(cannotRemoveOwner.status).toBe(403);
  });

  test.each(['public', 'unlisted', 'household'])(
    'moves %s content to private viewing without granting source access',
    async (visibility) => {
      const name = `view-${visibility}`;
      const path = `/api/internal/sites/${name}`;
      const content = 'x'.repeat(2 * 1024 * 1024 + 1);
      const create = await kthx().fetch(
        internalAsk('/api/internal/sites', ALICE, {
          method: 'POST',
          body: {
            name,
            visibility,
            files: [{ path: 'notes/index.html', content }],
          },
        }),
      );
      expect(create.status).toBe(201);
      const change = await kthx().fetch(
        internalAsk(path, ALICE, {
          method: 'PATCH',
          body: { visibility: 'private' },
        }),
      );
      expect(change.status).toBe(200);
      expect(
        kthx().gcs.get(kthx().bucket, `${name}/notes/index.html`),
      ).toBeUndefined();
      const invite = await kthx().fetch(
        internalAsk(`${path}/viewers`, ALICE, {
          method: 'PUT',
          kind: 'human',
          person: { id: 'a', name: 'Alice', login: ALICE },
          body: { subject: BOB, invited: true },
        }),
      );
      expect(invite.status).toBe(200);
      const next = '/notes/?one=1&two=2';
      const handoff = await kthx().fetch(
        internalAsk(`${path}/handoff`, BOB, {
          kind: 'human',
          method: 'POST',
          person: { id: 'b', name: 'Bob', login: BOB },
          body: { next, restricted: true },
        }),
      );
      expect(handoff.status).toBe(200);
      const url = new URL(((await handoff.json()) as { url: string }).url);
      expect(url.hostname).toBe(`${name}.${ZONE}`);
      const redeem = await kthx().fetch(
        ask(url.pathname + url.search, { host: url.host }),
      );
      expect(redeem.status).toBe(302);
      expect(redeem.headers.get('location')).toBe(next);
      const cookie = redeem.headers.get('set-cookie')?.split(';')[0] ?? '';
      const page = await kthx().fetch(
        ask(`/_internal/private-site/${name}/notes/`, {
          host: CONTROL,
          headers: { cookie },
        }),
      );
      expect(page.status).toBe(200);
      expect((await page.text()) === content).toBe(true);
      expect(
        (await kthx().fetch(internalAsk(`${path}/files`, BOB))).status,
      ).toBe(403);
    },
  );

  test('only the current signed-in owner and invited viewers can browse a private site', async () => {
    await kthx().fetch(
      internalAsk('/api/internal/sites', ALICE, {
        method: 'POST',
        body: {
          name: 'secret-site',
          visibility: 'private',
          files: [{ path: 'index.html', content: '<h1>secret</h1>' }],
        },
      }),
    );

    expect(
      kthx().gcs.get(kthx().bucket, 'secret-site/index.html'),
    ).toBeUndefined();

    const deniedHandoff = await kthx().fetch(
      internalAsk('/api/internal/sites/secret-site/handoff', BOB, {
        method: 'POST',
        person: { id: 'bob-id', name: 'Bob', login: BOB },
        body: { next: '/' },
      }),
    );
    expect(deniedHandoff.status).toBe(403);

    await kthx().fetch(
      internalAsk('/api/internal/sites/secret-site/grants', ALICE, {
        method: 'PUT',
        body: { subject: BOB, role: 'viewer' },
      }),
    );

    const handoff = (login: string, kind: 'human' | 'agent' = 'human') =>
      kthx().fetch(
        internalAsk('/api/internal/sites/secret-site/handoff', login, {
          method: 'POST',
          kind,
          person: { id: 'id', name: 'Person', login },
          body: { next: '/' },
        }),
      );
    expect((await handoff(BOB)).status).toBe(403);
    const removeAdminGrant = await kthx().fetch(
      internalAsk(
        `/api/internal/sites/secret-site/grants/${encodeURIComponent(ADMIN)}`,
        ALICE,
        { method: 'DELETE' },
      ),
    );
    expect(removeAdminGrant.status).toBe(200);
    const directory = await kthx().fetch(
      internalAsk('/api/internal/sites?owner=accessible', ADMIN),
    );
    expect(
      ((await directory.json()) as { items: unknown[] }).items,
    ).toContainEqual(
      expect.objectContaining({ name: 'secret-site', role: 'admin' }),
    );
    const agentDirectory = await kthx().fetch(
      internalAsk('/api/internal/sites?owner=accessible', ADMIN, {
        kind: 'agent',
        role: 'admin',
      }),
    );
    expect(
      ((await agentDirectory.json()) as { items: unknown[] }).items,
    ).not.toContainEqual(expect.objectContaining({ name: 'secret-site' }));
    expect((await handoff(ADMIN, 'agent')).status).toBe(403);
    const grant = await kthx().fetch(
      internalAsk('/api/internal/sites/secret-site/grants', ALICE, {
        method: 'PUT',
        body: { subject: BOB, role: 'admin' },
      }),
    );
    expect(grant.status).toBe(200);
    expect((await handoff(BOB)).status).toBe(403);
    expect((await handoff(ALICE, 'agent')).status).toBe(403);
    const okHandoff = await handoff(ALICE);
    expect(okHandoff.status).toBe(200);
    const { url } = (await okHandoff.json()) as { url: string };
    const redeemPath = new URL(url).pathname + new URL(url).search;
    const site = (path: string, cookie = '') =>
      kthx().fetch(
        ask(path, {
          host: 'secret-site.' + ZONE,
          headers: { cookie },
        }),
      );
    const redeem = await site(redeemPath);
    expect(redeem.status).toBe(302);
    const cookieHeader = redeem.headers.get('set-cookie') ?? '';
    expect(cookieHeader).toContain(HOUSEHOLD_COOKIE + '=');
    expect(cookieHeader).toContain('Partitioned');
    const cookie = cookieHeader.split(';')[0] ?? '';
    const page = (headers: Record<string, string>) =>
      kthx().fetch(
        ask('/_internal/private-site/secret-site/', {
          host: CONTROL,
          headers,
        }),
      );
    const invite = (
      login: string,
      invited: boolean,
      kind: 'human' | 'agent' = 'human',
    ) =>
      kthx().fetch(
        internalAsk('/api/internal/sites/secret-site/viewers', login, {
          method: 'PUT',
          kind,
          person: { id: 'id', name: 'Person', login },
          body: { subject: ADMIN, invited },
        }),
      );
    expect((await handoff(ADMIN)).status).toBe(403);
    expect((await invite(ADMIN, true)).status).toBe(403);
    expect((await invite(ALICE, true, 'agent')).status).toBe(403);
    expect((await invite(ALICE, true)).status).toBe(200);
    const list = async (login: string) =>
      (
        await kthx().fetch(
          internalAsk('/api/internal/sites/secret-site/grants', login, {
            kind: 'human',
            person: { id: 'id', name: 'Person', login },
          }),
        )
      ).json();
    expect(await list(ALICE)).toMatchObject({ viewers: [ADMIN] });
    expect(await list(ADMIN)).not.toHaveProperty('viewers');
    const admin = await handoff(ADMIN);
    expect(admin.status).toBe(200);
    const adminUrl = new URL(((await admin.json()) as { url: string }).url);
    const adminRedeem = await site(adminUrl.pathname + adminUrl.search);
    expect(adminRedeem.status).toBe(302);
    const adminCookie = adminRedeem.headers.get('set-cookie')!.split(';')[0]!;
    expect((await page({ cookie: adminCookie })).status).toBe(200);
    expect((await site('/api/db', adminCookie)).status).toBe(200);
    expect((await invite(ALICE, false)).status).toBe(200);
    expect((await handoff(ADMIN)).status).toBe(403);
    expect((await page({ cookie: adminCookie })).status).toBe(401);
    expect((await site('/api/db', adminCookie)).status).toBe(401);
    expect((await site(adminUrl.pathname + adminUrl.search)).status).toBe(403);
    expect((await invite(ALICE, true)).status).toBe(200);
    const allowed = await page({ cookie });
    expect(allowed.status).toBe(200);
    expect(await allowed.text()).toBe('<h1>secret</h1>');
    expect((await site('/api', cookie)).status).toBe(200);
    expect(
      (await page({ 'x-kthx-proxy-auth': 'Bearer ' + PROXY_TOKEN })).status,
    ).toBe(401);
    expect(
      (
        await page({
          'x-kthx-proxy-auth': 'Bearer ' + PROXY_TOKEN,
          'x-kthx-person-login': ALICE,
        })
      ).status,
    ).toBe(401);
    await kthx().fetch(
      internalAsk(
        '/api/internal/sites/secret-site/grants/' + encodeURIComponent(BOB),
        ALICE,
        { method: 'DELETE' },
      ),
    );
    expect((await handoff(BOB)).status).toBe(403);
    const move = await kthx().fetch(
      internalAsk('/api/internal/sites/secret-site', ADMIN, {
        method: 'PATCH',
        body: { owner: BOB },
      }),
    );
    expect(move.status).toBe(200);
    expect((await handoff(ADMIN)).status).toBe(403);
    expect((await handoff(BOB)).status).toBe(200);
    expect((await handoff(ALICE)).status).toBe(403);
    expect((await page({ cookie })).status).toBe(401);
    for (const path of [
      '/api',
      '/api/me',
      '/api/db',
      '/api/ws',
      '/files/item',
      redeemPath,
    ]) {
      expect((await site(path, cookie)).status).toBe(401);
    }
  });

  test('mints, enforces, and revokes scoped kthx_st_ tokens on /api/cli/sites', async () => {
    await kthx().fetch(
      internalAsk('/api/internal/sites', ALICE, {
        method: 'POST',
        body: {
          name: 'cli-allowed',
          visibility: 'private',
          files: [{ path: 'index.html', content: '<h1>one</h1>' }],
        },
      }),
    );
    await kthx().fetch(
      internalAsk('/api/internal/sites', ALICE, {
        method: 'POST',
        body: {
          name: 'cli-hidden',
          visibility: 'unlisted',
          files: [{ path: 'index.html', content: '<h1>two</h1>' }],
        },
      }),
    );
    await kthx().fetch(
      internalAsk('/api/internal/sites/cli-allowed/grants', ALICE, {
        method: 'PUT',
        body: { subject: AGENT, role: 'admin' },
      }),
    );
    await kthx().fetch(
      internalAsk('/api/internal/sites/cli-hidden/grants', ALICE, {
        method: 'PUT',
        body: { subject: AGENT, role: 'admin' },
      }),
    );

    const issued = await kthx().fetch(
      internalAsk('/api/internal/tokens', AGENT, {
        method: 'POST',
        kind: 'agent',
        body: {
          subject: AGENT,
          allowedSites: ['cli-allowed'],
          maxRole: 'editor',
          ttlSeconds: 300,
        },
      }),
    );
    expect(issued.status).toBe(201);
    const { id, token } = (await issued.json()) as {
      id: string;
      token: string;
    };
    expect(token.startsWith('kthx_st_')).toBe(true);

    const lsResp = await kthx().fetch(
      ask('/api/cli/sites', {
        host: 'kthx.kthx.svc.cluster.local',
        headers: { authorization: `Bearer ${token}` },
      }),
    );
    expect(lsResp.status).toBe(200);
    expect(await lsResp.json()).toMatchObject({
      subject: AGENT,
      items: [{ name: 'cli-allowed', role: 'editor' }],
    });

    const uploadOk = await kthx().fetch(
      ask('/api/cli/sites/cli-allowed/files', {
        host: 'kthx.kthx.svc.cluster.local',
        method: 'PUT',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          files: [{ path: 'index.html', content: '<h1>updated</h1>' }],
        }),
      }),
    );
    expect(uploadOk.status).toBe(200);

    const deleteDeniedByMaxRole = await kthx().fetch(
      ask('/api/cli/sites/cli-allowed', {
        host: 'kthx.kthx.svc.cluster.local',
        method: 'DELETE',
        headers: { authorization: `Bearer ${token}` },
      }),
    );
    expect(deleteDeniedByMaxRole.status).toBe(403);

    const hiddenDenied = await kthx().fetch(
      ask('/api/cli/sites/cli-hidden/files', {
        host: 'kthx.kthx.svc.cluster.local',
        headers: { authorization: `Bearer ${token}` },
      }),
    );
    expect(hiddenDenied.status).toBe(403);

    const revoked = await kthx().fetch(
      internalAsk(`/api/internal/tokens?id=${encodeURIComponent(id)}`, AGENT, {
        method: 'DELETE',
        kind: 'agent',
      }),
    );
    expect(revoked.status).toBe(200);

    const afterRevoke = await kthx().fetch(
      ask('/api/cli/sites', {
        host: 'kthx.kthx.svc.cluster.local',
        headers: { authorization: `Bearer ${token}` },
      }),
    );
    expect(afterRevoke.status).toBe(401);
  });
});
