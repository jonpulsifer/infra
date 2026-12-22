import { expect, test } from 'bun:test';
import { readMateRole, readSessionConfig } from '../src/config.ts';
import { People } from '../src/people.ts';
import { sessionRoutes } from '../src/session-server.ts';

test('sessions role does not need gateway or model credentials', () => {
  expect(readMateRole({ MATE_ROLE: 'sessions' })).toBe('sessions');
  expect(
    readSessionConfig({
      MATE_PEOPLE_FILE: '/people',
      MATE_OWNER_LOGIN: 'owner@example.test',
      MATE_CREW_PROXY_ISSUER: 'https://issuer.example',
      DATABASE_URL: 'postgres://db/example',
    }).port,
  ).toBe(8081);
});

test('session replica only serves verified internal requests', async () => {
  let calls = 0;
  const fetch = sessionRoutes(
    { verify: async (token) => token === 'valid' },
    new People([]),
    {
      handle: async () => {
        calls++;
        return { revoked: true };
      },
    },
  );
  const request = (path: string, token = 'valid', body?: object) =>
    fetch(
      new Request('https://example.test/api/' + path, {
        headers: { 'x-mate-proxy-auth': `Bearer ${token}` },
        method: body ? 'POST' : 'GET',
        body: JSON.stringify(body),
      }),
    );
  expect((await request('me')).status).toBe(404);
  expect((await request('internal/people?other')).status).toBe(404);
  expect((await request('internal/people', 'invalid')).status).toBe(403);
  expect((await request('internal/people')).status).toBe(200);
  const path = 'internal/crew-session';
  const command = {
    action: 'revoke',
    issuer: 'https://example.test',
    host: 'crew.example.test',
    client: 'crew',
    digest: 'a'.repeat(64),
  };
  expect((await request(path, 'invalid', command)).status).toBe(403);
  expect((await request(path, 'valid', {})).status).toBe(400);
  expect(calls).toBe(0);
  expect((await request(path, 'valid', command)).status).toBe(200);
  expect(calls).toBe(1);
});
