import { expect, test } from 'bun:test';
import { getDeveloperSurfaces } from '../../src/commands/developer/surfaces.ts';
import { dispatch } from '../../src/commands/registry.ts';
import { EXTERNAL_MCP_APPS_VAR } from '../../src/config/manifest.ts';
import {
  loadStoredManifest,
  writeStoredManifest,
} from '../../src/config/manifest-store.ts';
import { unreachableContext } from '../harness/context.ts';
import { withIsolatedDatabase } from '../harness/db.ts';
import { authoredFixture } from '../harness/installation.ts';

const database = withIsolatedDatabase();

test('external directory changes persist across restarts without contacting the app', async () => {
  const { db } = database();
  const base = await unreachableContext();
  const app = { app: 'example', host: 'demo.example.test', access: 'Paid' };
  const env = { [EXTERNAL_MCP_APPS_VAR]: JSON.stringify([app]) };
  await writeStoredManifest(db, await authoredFixture());
  const principal = {
    ...base.principal,
    kind: 'human' as const,
    role: 'admin' as const,
  };
  const context = async () => ({
    ...base,
    principal,
    db,
    manifest: await loadStoredManifest(db, env),
  });
  const name = 'setExternalMcpConnection';
  const change = { host: app.host, connected: false };
  expect(
    await dispatch(name, change, {
      ...(await context()),
      principal: { ...principal, role: 'member' },
    }),
  ).toMatchObject({ ok: false, failure: { code: 'FORBIDDEN' } });
  expect(
    await dispatch(
      name,
      { ...change, host: 'unknown.example.test' },
      await context(),
    ),
  ).toMatchObject({ ok: false, failure: { code: 'NOT_FOUND' } });
  expect((await dispatch(name, change, await context())).ok).toBe(true);
  const paused = await context();
  const inactive = await getDeveloperSurfaces({}, paused);
  expect(inactive).toMatchObject({
    ok: true,
    value: { disconnectedMcpApps: [app] },
  });
  if (inactive.ok) expect(inactive.value.externalMcpApps).toBeUndefined();
  const agent = await getDeveloperSurfaces(
    {},
    { ...paused, principal: { ...principal, kind: 'agent' } },
  );
  expect(JSON.stringify(agent)).not.toContain(app.host);
  expect(
    (await dispatch(name, { ...change, connected: true }, paused)).ok,
  ).toBe(true);
  expect(await getDeveloperSurfaces({}, await context())).toMatchObject({
    ok: true,
    value: { externalMcpApps: [app] },
  });
});
