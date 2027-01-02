import { timingSafeEqual } from 'node:crypto';
import type { TeamStore, TeamTask } from './team-store.ts';

export const ALERTMANAGER_HOOK_PATH = '/api/hooks/alertmanager';
export const GITHUB_HOOK_PATH = '/api/hooks/github';

export interface TriggerDeps {
  readonly store: TeamStore;
  readonly token?: string | null;
  readonly onWake?: (opts: {
    readonly targetAgentId: string;
    readonly task: TeamTask;
    readonly prompt: string;
  }) => Promise<void> | void;
}

function authorized(
  request: Request,
  token: string | null | undefined,
): boolean {
  if (!token) return true;
  const header = request.headers.get('authorization') ?? '';
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  const provided = match?.[1]?.trim() ?? '';
  const a = Buffer.from(provided);
  const b = Buffer.from(token);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

interface AlertPayload {
  readonly status?: string;
  readonly alerts?: readonly {
    readonly status?: string;
    readonly fingerprint?: string;
    readonly labels?: Record<string, string>;
    readonly annotations?: Record<string, string>;
  }[];
}

interface GithubPayload {
  readonly action?: string;
  readonly repository?: { readonly full_name?: string };
  readonly pull_request?: {
    readonly number?: number;
    readonly title?: string;
    readonly html_url?: string;
    readonly state?: string;
  };
  readonly workflow_run?: {
    readonly name?: string;
    readonly conclusion?: string;
    readonly html_url?: string;
    readonly head_branch?: string;
  };
}

export async function handleAlertmanagerWebhook(
  request: Request,
  deps: TriggerDeps,
): Promise<Response> {
  if (request.method !== 'POST') {
    return new Response('method not allowed', { status: 405 });
  }
  if (!authorized(request, deps.token)) {
    return new Response('unauthorized', { status: 401 });
  }
  const payload = (await request
    .json()
    .catch(() => null)) as AlertPayload | null;
  if (!payload)
    return Response.json({ error: 'invalid JSON' }, { status: 400 });
  const created: string[] = [];
  const deduplicated: string[] = [];
  for (const alert of payload.alerts ?? []) {
    const status = alert.status ?? payload.status ?? 'firing';
    const name = alert.labels?.alertname ?? 'Alert';
    const ns = alert.labels?.namespace ?? 'cluster';
    const dedupeKey = `alert:${alert.fingerprint ?? `${ns}:${name}`}`;
    const existing = await deps.store.findOpenTaskByDedupeKey(dedupeKey);
    if (status === 'resolved') {
      if (existing) {
        await deps.store.updateTask(existing.id, { status: 'done' });
        await deps.store.postMessage({
          taskId: existing.id,
          author: 'alertmanager',
          body: `Resolved: ${name} (${ns})`,
        });
      }
      continue;
    }
    if (existing) {
      deduplicated.push(existing.id);
      continue;
    }
    const summary =
      alert.annotations?.description ?? alert.annotations?.message ?? name;
    const task = await deps.store.createTask({
      title: `[Alert] ${name} (${ns})`,
      description: summary,
      createdBy: 'alertmanager',
      ownerAgentId: 'sre',
      dedupeKey,
      metadata: { labels: alert.labels ?? {} },
    });
    created.push(task.id);
    await deps.store.postMessage({
      taskId: task.id,
      author: 'alertmanager',
      mentions: ['sre'],
      body: `${name} firing in ${ns}: ${summary}`,
    });
    await deps.onWake?.({
      targetAgentId: 'sre',
      task,
      prompt: `Investigate firing alert ${name} in ${ns}: ${summary}`,
    });
  }
  return Response.json({ ok: true, created, deduplicated });
}

export async function handleGithubWebhook(
  request: Request,
  deps: TriggerDeps,
): Promise<Response> {
  if (request.method !== 'POST') {
    return new Response('method not allowed', { status: 405 });
  }
  if (!authorized(request, deps.token)) {
    return new Response('unauthorized', { status: 401 });
  }
  const event = request.headers.get('x-github-event') ?? 'unknown';
  const payload = (await request
    .json()
    .catch(() => null)) as GithubPayload | null;
  if (!payload)
    return Response.json({ error: 'invalid JSON' }, { status: 400 });
  const repo = payload.repository?.full_name ?? 'unknown/repo';
  let dedupeKey: string | null = null;
  let title = '';
  let description = '';
  let target = 'lead';

  if (event === 'pull_request' && payload.pull_request?.number) {
    const pr = payload.pull_request;
    dedupeKey = `gh:pr:${repo}#${pr.number}:${payload.action ?? 'event'}`;
    title = `[PR] ${repo}#${pr.number} ${pr.title ?? ''}`.trim();
    description = pr.html_url ?? '';
    target = 'reviewer';
  } else if (
    event === 'workflow_run' &&
    payload.workflow_run?.conclusion === 'failure'
  ) {
    const run = payload.workflow_run;
    dedupeKey = `gh:ci:${repo}:${run.head_branch ?? 'main'}:${run.name ?? 'ci'}`;
    title = `[CI] ${repo} ${run.name ?? 'workflow'} failed on ${run.head_branch ?? 'main'}`;
    description = run.html_url ?? '';
    target = 'builder';
  } else {
    return Response.json({ ok: true, ignored: true, event });
  }

  const existing = await deps.store.findOpenTaskByDedupeKey(dedupeKey);
  if (existing) {
    return Response.json({ ok: true, deduplicated: [existing.id] });
  }
  const task = await deps.store.createTask({
    title,
    description,
    createdBy: 'github',
    ownerAgentId: target,
    dedupeKey,
    metadata: { event, repo, action: payload.action ?? null },
  });
  await deps.store.postMessage({
    taskId: task.id,
    author: 'github',
    mentions: [target],
    body: `${title}${description ? `\n${description}` : ''}`,
  });
  await deps.onWake?.({
    targetAgentId: target,
    task,
    prompt: `${title}${description ? `\n${description}` : ''}`,
  });
  return Response.json({ ok: true, created: [task.id] });
}
