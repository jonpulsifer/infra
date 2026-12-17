import { expect, mock, test } from 'bun:test';
import { workflowConsoleRoute } from '../src/automation-console-rest.ts';
import { dailySlots, scheduleSpec } from '../src/workflow-schedules.ts';

const spec = {
  time: '09:30',
  target: { kind: 'workflow', name: 'sample', version: 1, input: null },
};

test('daily UTC boundaries ignore local daylight savings and never schedule the current slot on resume', () => {
  for (const day of ['2026-03-08', '2026-11-01']) {
    expect(
      dailySlots(new Date(`${day}T09:29:59Z`), spec.time).next.toISOString(),
    ).toBe(`${day}T09:30:00.000Z`);
    const { latest, next } = dailySlots(
      new Date(`${day}T09:30:00Z`),
      spec.time,
    );
    expect(latest.toISOString()).toBe(`${day}T09:30:00.000Z`);
    expect(next.getTime() - latest.getTime()).toBe(86_400_000);
  }
  expect(scheduleSpec.safeParse({ ...spec, time: '24:00' }).success).toBe(
    false,
  );
  expect(scheduleSpec.safeParse({ ...spec, cron: '* * * * *' }).success).toBe(
    false,
  );
});

test('schedule controls require a real superadmin and reject caller-supplied authority', async () => {
  const id = crypto.randomUUID();
  const schedules = {
    list: mock(async () => []),
    create: mock(async () => ({ id })),
    update: mock(async () => ({ id })),
    delete: mock(async () => true),
  };
  const service = { schedules } as unknown as NonNullable<
    Parameters<typeof workflowConsoleRoute>[5]
  >;
  const call = (
    method: string,
    suffix = '',
    data?: unknown,
    admin = true,
    memberView = false,
  ) => {
    const path = `/api/admin/workflows/schedules${suffix}`;
    return workflowConsoleRoute(
      new Request(`https://example.test${path}`, {
        method,
        ...(data === undefined ? {} : { body: JSON.stringify(data) }),
        ...(memberView ? { headers: { 'x-mate-member-view': 'member' } } : {}),
      }),
      path,
      'owner',
      admin,
      false,
      service,
    );
  };
  expect((await call('POST', '', spec, false)).status).toBe(403);
  expect((await call('DELETE', `/${id}`, undefined, true, true)).status).toBe(
    403,
  );
  expect((await call('POST', '', { ...spec, owner: 'other' })).status).toBe(
    400,
  );
  expect((await call('PATCH', `/${id}`, { paused: 'false' })).status).toBe(400);
  expect(schedules.create).not.toHaveBeenCalled();
  expect(schedules.delete).not.toHaveBeenCalled();
  expect((await call('GET')).headers.get('cache-control')).toBe('no-store');
  expect((await call('POST', '', spec)).status).toBe(201);
  expect((await call('PATCH', `/${id}`, { paused: true })).status).toBe(200);
  expect((await call('DELETE', `/${id}`)).status).toBe(200);
  expect(schedules.list).toHaveBeenCalledWith('owner');
  expect(schedules.create).toHaveBeenCalledWith('owner', spec);
  expect(schedules.update).toHaveBeenCalledWith('owner', id, { paused: true });
  expect(schedules.delete).toHaveBeenCalledWith('owner', id);
});
