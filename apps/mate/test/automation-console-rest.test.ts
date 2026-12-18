import { expect, mock, test } from 'bun:test';
import {
  type AutomationConsole,
  WORKFLOW_CONSOLE_PATH,
  workflowConsoleRoute,
} from '../src/automation-console-rest.ts';

const id = '00000000-0000-4000-8000-000000000001';
const body = {
  repository: 'Crew/Repo',
  package: '@example/foo',
  to: '2.0.0',
  requestKey: id,
};

function fixture() {
  const service = {
    catalogue: mock(async () => ({})),
    analytics: mock(async () => ({})),
    analyticsTrace: mock(async () => null),
    validate: mock(() => ({})),
    publish: mock(async () => ({})),
    export: mock(async () => null),
    detail: mock(async () => null),
    acknowledge: mock(async () => ({})),
    signal: mock(async () => ({ id })),
    run: mock(async () => ({ id })),
    dependencyReport: mock(async () => ({ id })),
  } satisfies AutomationConsole;
  const call = (
    route: string,
    value?: unknown,
    superAdmin = true,
    memberView = false,
  ) => {
    const path = `${WORKFLOW_CONSOLE_PATH}${route}`;
    const request = new Request(`https://example.test${path}`, {
      method: value === undefined ? 'GET' : 'POST',
      headers: memberView ? { 'x-mate-member-view': 'view-id' } : undefined,
      body: value === undefined ? undefined : JSON.stringify(value),
    });
    return workflowConsoleRoute(
      request,
      new URL(request.url).pathname,
      'signed-in-owner',
      superAdmin,
      false,
      service,
    );
  };
  return { service, call };
}

test('rejects non-superadmins and member views before calling workflow services', async () => {
  const { call, service } = fixture();
  expect((await call('', undefined, false)).status).toBe(403);
  expect((await call('/dependency-report', body, true, true)).status).toBe(403);
  expect(service.catalogue).not.toHaveBeenCalled();
  expect(service.dependencyReport).not.toHaveBeenCalled();
});

test('exposes owner-scoped history, shadow launch and acknowledgment; rejects incomplete generic launches', async () => {
  const { call, service } = fixture();
  const launch = await call('/dependency-report', body);
  expect(launch.status).toBe(202);
  expect(launch.headers.get('cache-control')).toBe('no-store');
  expect(service.dependencyReport).toHaveBeenCalledWith(
    'signed-in-owner',
    'crew/repo',
    '@example/foo',
    '2.0.0',
    id,
  );
  expect((await call(`/runs/${id}`)).status).toBe(404);
  expect(service.detail).toHaveBeenCalledWith('signed-in-owner', id);
  expect(
    (await call(`/runs/${id}/acknowledge`, { requestKey: id })).status,
  ).toBe(202);
  expect(service.acknowledge).toHaveBeenCalledWith('signed-in-owner', id, id);
  expect(
    (await call('/runs', { name: 'any-workflow', input: null })).status,
  ).toBe(400);
  expect(service.run).not.toHaveBeenCalled();
  expect(
    (await call('/dependency-report', { ...body, mode: 'live' })).status,
  ).toBe(400);
  expect(
    (await call('/dependency-report', { ...body, license: 'allowed' })).status,
  ).toBe(400);
  expect(
    (await call('/validate', { yaml: 'x'.repeat(1_600_001) })).status,
  ).toBe(413);
});

test('workflow analytics is read-only, owner scoped and unavailable in member view', async () => {
  const { call, service } = fixture();
  expect((await call('/analytics', undefined, false)).status).toBe(403);
  expect(
    (await call(`/analytics/runs/${id}`, undefined, true, true)).status,
  ).toBe(403);
  expect((await call('/analytics', {})).status).toBe(404);
  expect((await call('/analytics?days=90')).status).toBe(400);
  expect((await call('/analytics/runs/not-a-uuid')).status).toBe(404);
  expect(service.analytics).not.toHaveBeenCalled();
  expect(service.analyticsTrace).not.toHaveBeenCalled();
  const result = await call('/analytics?days=7');
  expect(result.status).toBe(200);
  expect(result.headers.get('cache-control')).toBe('no-store');
  expect(service.analytics).toHaveBeenCalledWith('signed-in-owner', 7);
  for (const days of [1, 3, 30]) {
    expect((await call(`/analytics?days=${days}`)).status).toBe(200);
    expect(service.analytics).toHaveBeenCalledWith('signed-in-owner', days);
  }
  expect((await call(`/analytics/runs/${id}`)).status).toBe(404);
  expect(service.analyticsTrace).toHaveBeenCalledWith('signed-in-owner', id);
  expect(service.detail).not.toHaveBeenCalled();
});
