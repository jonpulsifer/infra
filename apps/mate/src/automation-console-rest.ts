import { z } from 'zod';
import {
  dependencyPackage,
  exactRelease,
} from './automation-console-source.ts';
import {
  type DependencyDecision,
  dependencyDecision,
} from './workflow-review-contract.ts';

import {
  type ScheduleSpec,
  type ScheduleUpdate,
  scheduleSpec,
  scheduleUpdate,
} from './workflow-schedules.ts';

export const WORKFLOW_CONSOLE_PATH = '/api/admin/workflows';
export const isWorkflowConsolePath = (path: string) =>
  path === WORKFLOW_CONSOLE_PATH ||
  path.startsWith(`${WORKFLOW_CONSOLE_PATH}/`);

export interface AutomationConsole {
  analytics?(owner: string, days: number): Promise<unknown>;
  analyticsTrace?(owner: string, id: string): Promise<unknown | null>;
  schedules?: {
    list(owner: string): Promise<unknown>;
    create(owner: string, spec: ScheduleSpec): Promise<unknown>;
    update(
      owner: string,
      id: string,
      change: ScheduleUpdate,
    ): Promise<unknown | null>;
    delete(owner: string, id: string): Promise<boolean>;
  };
  catalogue(owner: string): Promise<unknown>;
  validate(yaml: string): unknown;
  publish(yaml: string): Promise<unknown>;
  export(name: string, version: number): Promise<unknown | null>;
  run(
    owner: string,
    name: string,
    version: number,
    input: unknown,
    key: string,
  ): Promise<unknown>;
  detail(owner: string, id: string): Promise<unknown | null>;
  signal(
    owner: string,
    id: string,
    node: string,
    output: unknown,
    key: string,
  ): Promise<unknown>;
  acknowledge(owner: string, id: string, key: string): Promise<unknown>;
  recordDependencyDecision?(
    owner: string,
    id: string,
    decision: DependencyDecision,
  ): Promise<unknown>;
  dependencyReport(
    owner: string,
    repository: string,
    pkg: string,
    to: string,
    key: string,
  ): Promise<unknown>;
}

export class AutomationConsoleError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const yamlBody = z.strictObject({ yaml: z.string().min(1).max(262_144) });
const reportBody = z.strictObject({
  repository: z
    .string()
    .max(141)
    .regex(/^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9][a-z0-9_.-]{0,99}$/i),
  package: dependencyPackage,
  to: exactRelease,
  requestKey: z.uuid(),
});
const MAX_BODY = 1_600_000;

async function body<T>(request: Request, schema: z.ZodType<T>): Promise<T> {
  const reader = request.body?.getReader();
  if (!reader)
    throw new AutomationConsoleError(400, 'A JSON body is required.');
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0;
  let text = '';
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > MAX_BODY) {
        void reader.cancel().catch(() => {});
        throw new AutomationConsoleError(413, 'Workflow request is too large.');
      }
      text += decoder.decode(chunk.value, { stream: true });
    }
    const parsed = schema.safeParse(JSON.parse(text + decoder.decode()));
    if (!parsed.success)
      throw new AutomationConsoleError(400, 'Invalid workflow request body.');
    return parsed.data;
  } catch (error) {
    if (error instanceof AutomationConsoleError) throw error;
    throw new AutomationConsoleError(400, 'A valid JSON body is required.');
  } finally {
    reader.releaseLock();
  }
}

const json = (result: unknown, status = 200) =>
  Response.json(result, {
    status,
    headers: { 'cache-control': 'no-store' },
  });

export async function workflowConsoleRoute(
  request: Request,
  path: string,
  owner: string,
  superAdmin: boolean,
  stopped: boolean,
  service: AutomationConsole | undefined,
): Promise<Response> {
  if (!superAdmin || request.headers.has('x-mate-member-view')) {
    return json({ error: 'Crew superadmin required.' }, 403);
  }
  if (!service || stopped)
    return json({ error: 'Workflow console is unavailable.' }, 503);
  const method = request.method;
  const route = path.slice(WORKFLOW_CONSOLE_PATH.length);
  try {
    if (method === 'GET' && route === '/analytics') {
      const days = new URL(request.url).searchParams.get('days') ?? '3';
      if (!/^(1|3|7|30)$/.test(days))
        return json({ error: 'Invalid workflow analytics window.' }, 400);
      if (!service.analytics)
        return json({ error: 'Workflow analytics is unavailable.' }, 503);
      return json(await service.analytics(owner, Number(days)));
    }
    const trace = /^\/analytics\/runs\/([^/]+)$/.exec(route)?.[1];
    if (method === 'GET' && trace) {
      if (!z.uuid().safeParse(trace).success)
        return json({ error: 'Workflow run not found.' }, 404);
      if (!service.analyticsTrace)
        return json({ error: 'Workflow analytics is unavailable.' }, 503);
      const result = await service.analyticsTrace(owner, trace);
      return result === null
        ? json({ error: 'Workflow run not found.' }, 404)
        : json(result);
    }
    if (service.schedules && route === '/schedules') {
      if (method === 'GET') return json(await service.schedules.list(owner));
      if (method === 'POST')
        return json(
          await service.schedules.create(
            owner,
            await body(request, scheduleSpec),
          ),
          201,
        );
    }
    const schedule = /^\/schedules\/([^/]+)$/.exec(route)?.[1];
    if (service.schedules && schedule && z.uuid().safeParse(schedule).success) {
      if (method === 'PATCH') {
        const updated = await service.schedules.update(
          owner,
          schedule,
          await body(request, scheduleUpdate),
        );
        return updated === null
          ? json({ error: 'Editable schedule not found.' }, 404)
          : json(updated);
      }
      if (method === 'DELETE') {
        return (await service.schedules.delete(owner, schedule))
          ? json({ id: schedule })
          : json({ error: 'Schedule not found.' }, 404);
      }
    }
    if (route === '' && method === 'GET')
      return json(await service.catalogue(owner));
    if (route === '/validate' && method === 'POST') {
      return json(service.validate((await body(request, yamlBody)).yaml));
    }
    if (route === '/versions' && method === 'POST') {
      return json(
        await service.publish((await body(request, yamlBody)).yaml),
        201,
      );
    }
    const version =
      /^\/versions\/([a-z][a-z0-9_-]{0,79})\/([1-9][0-9]{0,9})$/.exec(route);
    if (version && method === 'GET' && Number(version[2]) <= 2_147_483_647) {
      const result = await service.export(version[1]!, Number(version[2]));
      return result === null
        ? json({ error: 'Workflow version not found.' }, 404)
        : json(result);
    }
    if (route === '/runs' && method === 'POST') {
      const args = await body(
        request,
        z.strictObject({
          name: z.string().regex(/^[a-z][a-z0-9_-]{0,79}$/),
          version: z.number().int().min(1).max(2_147_483_647),
          input: z.json(),
          requestKey: z.uuid(),
        }),
      );
      return json(
        await service.run(
          owner,
          args.name,
          args.version,
          args.input,
          args.requestKey,
        ),
        202,
      );
    }
    const run = /^\/runs\/([^/]+)$/.exec(route);
    if (run && method === 'GET' && z.uuid().safeParse(run[1]).success) {
      const result = await service.detail(owner, run[1]!);
      return result === null
        ? json({ error: 'Workflow run not found.' }, 404)
        : json(result);
    }
    const signal = /^\/runs\/([^/]+)\/signal$/.exec(route);
    if (signal && method === 'POST' && z.uuid().safeParse(signal[1]).success) {
      const args = await body(
        request,
        z.strictObject({
          node: z.string().regex(/^[a-z][a-z0-9_-]{0,79}$/),
          output: z.json(),
          requestKey: z.uuid(),
        }),
      );
      return json(
        await service.signal(
          owner,
          signal[1]!,
          args.node,
          args.output,
          args.requestKey,
        ),
        202,
      );
    }
    const decision = /^\/runs\/([^/]+)\/dependency-decisions$/.exec(route);
    if (
      decision &&
      method === 'POST' &&
      z.uuid().safeParse(decision[1]).success
    ) {
      if (!service.recordDependencyDecision)
        return json({ error: 'Dependency decisions are unavailable.' }, 503);
      return json(
        await service.recordDependencyDecision(
          owner,
          decision[1]!,
          await body(request, dependencyDecision),
        ),
        202,
      );
    }
    const ack = /^\/runs\/([^/]+)\/acknowledge$/.exec(route);
    if (ack && method === 'POST' && z.uuid().safeParse(ack[1]).success) {
      const { requestKey } = await body(
        request,
        z.strictObject({ requestKey: z.uuid() }),
      );
      return json(await service.acknowledge(owner, ack[1]!, requestKey), 202);
    }
    if (route === '/dependency-report' && method === 'POST') {
      const args = await body(request, reportBody);
      return json(
        await service.dependencyReport(
          owner,
          args.repository.toLowerCase(),
          args.package,
          args.to,
          args.requestKey,
        ),
        202,
      );
    }
    return json({ error: 'No such workflow route.' }, 404);
  } catch (error) {
    if (error instanceof AutomationConsoleError)
      return json({ error: error.message }, error.status);
    return json({ error: 'Workflow request could not be completed.' }, 503);
  }
}
