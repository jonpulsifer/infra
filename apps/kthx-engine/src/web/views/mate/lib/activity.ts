import { formatBytes } from './format-bytes.ts';
import type { ToolCall } from './types.ts';

function action(tool: ToolCall): string {
  if (tool.subagent) {
    return `Subagent: ${tool.subagent.role}${tool.subagent.agent ? ` (${tool.subagent.agent})` : ''}`;
  }
  if (tool.title === 'wake') return 'Request a follow-up';
  if (tool.title.startsWith('handoff:') || tool.title === 'handoff') {
    return 'Context handoff';
  }
  if (tool.title.startsWith('worktree ')) return 'Manage worktree';
  if (
    tool.title.startsWith('subagent ') ||
    tool.title.startsWith('subagent_')
  ) {
    return 'Delegate subagent';
  }
  const command = tool.title
    .replace(/^\$\s*(?:cd \/workspace\s*&&\s*)?/, '')
    .replace(/^sleep\s+[\d.]+\s*&&\s*/, '');
  if (tool.title.startsWith('$ ') && /[;&|`<>]|\$\(|…$/.test(command))
    return 'Run a command';
  if (/^gh (?:run (?:list|view|watch)|pr checks)\b/.test(command))
    return 'Check CI';
  if (/^bun (?:run )?test\b/.test(command)) return 'Run tests';
  if (/^gh run rerun\b/.test(command)) return 'Rerun CI';
  if (/^gh pr create\b/.test(command)) return 'Open a pull request';
  if (/^gh pr merge\b/.test(command)) return 'Merge a pull request';
  if (/^git add\b/.test(command)) return 'Stage changes';
  if (/^git commit\b/.test(command)) return 'Commit changes';
  if (/^git push\b/.test(command)) return 'Push changes';
  if (/^(?:flux reconcile|kubectl rollout restart)\b/.test(command))
    return 'Roll out changes';
  if (
    /^(?:bun run (?:typecheck|lint)|mise run (?:format:check|lint|ts:check|docs:check)|git diff)\b/.test(
      command,
    )
  )
    return 'Verify changes';
  if (
    /^(?:flux get|kubectl (?:get|describe|logs|rollout status)|talosctl (?:get|logs|health|version))\b/.test(
      command,
    )
  )
    return 'Inspect live state';
  if (/^(?:write|edit)\b/.test(command)) return 'Edit files';
  if (/^(?:rg|grep|git grep|find|fd|search)\b/.test(command)) return 'Search';
  if (/^(?:read|ls|git (?:show|status|log|fetch))\b/.test(command))
    return 'Gather context';
  if (/^(?:git (?:switch|checkout|pull|branch))\b/.test(command))
    return 'Manage the checkout';
  if (tool.title.startsWith('kthx: ')) return tool.title.replaceAll('_', ' ');
  if (tool.title.startsWith('$ ')) return 'Run a command';
  return tool.title;
}

export function toolStatus(tool: ToolCall, live: boolean) {
  if (tool.state === 'complete') return 'Done';
  if (tool.state === 'in_progress') return live ? 'Running' : 'Outcome unknown';
  if (
    tool.failure === 'interrupted' ||
    (!tool.failure &&
      tool.diagnostic?.startsWith(
        'The tool was interrupted and may have partially run.',
      ))
  )
    return 'Interrupted — effects unknown';
  if (tool.failure === 'failed' || (!tool.failure && tool.diagnostic))
    return 'Failed';
  return 'Outcome unknown';
}

type ActivityEntry =
  | { kind: 'update'; index: number; text: string }
  | { kind: 'tool'; action: string; calls: ToolCall[] };

export function turnActivity(
  tools: readonly ToolCall[],
  steps: readonly string[],
  reply: string,
) {
  const entries: ActivityEntry[] = [];
  const models: string[] = [];
  const byStep = new Map<number, ToolCall[]>();
  const answer = reply.trimStart();
  for (const tool of tools) {
    const at = Math.min(tool.afterSteps ?? steps.length, steps.length);
    const bucket = byStep.get(at);
    if (bucket) bucket.push(tool);
    else byStep.set(at, [tool]);
  }
  for (let index = 0; index <= steps.length; index++) {
    let previous: Extract<ActivityEntry, { kind: 'tool' }> | undefined;
    for (const tool of byStep.get(index) ?? []) {
      const label = action(tool);
      if (
        tool.state === 'complete' &&
        previous?.action === label &&
        previous.calls[0]?.state === 'complete'
      ) {
        previous.calls.push(tool);
      } else {
        previous = { kind: 'tool', action: label, calls: [tool] };
        entries.push(previous);
      }
    }
    const step = steps[index]?.trim();
    if (!step) continue;
    if (step.startsWith('Model: ')) models.push(step.slice('Model: '.length));
    else if (!answer.startsWith(step) && !step.startsWith('$ ')) {
      entries.push({ kind: 'update', index, text: step });
    }
  }
  return { entries, models };
}

export type ActionStatus = ReturnType<typeof toolStatus> | 'Recovered';
export type Attempt = {
  call: ToolCall;
  number: number;
  label: string;
  step?: string;
  status: ActionStatus;
  proof?: Attempt;
};
export type ActivityTask = {
  title?: string;
  calls: Attempt[];
};

export function actionTools(tools: readonly ToolCall[]) {
  return tools.filter(
    ({ id }) =>
      id !== 'sandbox' && id !== 'context' && !id.startsWith('compression:'),
  );
}

function taskName(action: string) {
  return action
    .replaceAll('_', ' ')
    .replace(/^elevenlabs /, 'ElevenLabs · ')
    .replace(/^weather /, 'Weather · ');
}

export function unresolvedStatus(status: ActionStatus) {
  return status !== 'Done' && status !== 'Running' && status !== 'Recovered';
}

export function activityReport(entries: ActivityEntry[], live: boolean) {
  const attempts: Attempt[] = [];
  const tasks: ActivityTask[] = [];
  const byId = new Map<string, Attempt>();
  let step: { index: number; task: ActivityTask } | undefined;
  for (const entry of entries) {
    if (entry.kind === 'update') {
      const task = { title: entry.text, calls: [] };
      step = { index: entry.index, task };
      tasks.push(task);
      continue;
    }
    const label = taskName(entry.action);
    for (const call of entry.calls) {
      const current: Attempt = {
        call,
        label,
        number: attempts.length + 1,
        status: toolStatus(call, live),
      };
      if (current.status === 'Done' && !call.tests?.failed) {
        for (const id of call.retryOf ?? []) {
          const previous = byId.get(id);
          if (
            previous?.status === 'Failed' &&
            previous.call.title === call.title
          ) {
            previous.status = 'Recovered';
            previous.proof = current;
          }
        }
      }
      attempts.push(current);
      byId.set(call.id, current);
      if (step && call.afterSteps === step.index + 1) {
        current.step = step.task.title;
        step.task.calls.push(current);
      } else {
        tasks.push({ calls: [current] });
      }
    }
  }
  const counts = new Map<ActionStatus, number>();
  for (const { status } of attempts)
    counts.set(status, (counts.get(status) ?? 0) + 1);
  const unresolved = attempts.filter(({ status }) => unresolvedStatus(status));
  const recovered = attempts.filter((row) => row.proof);
  return {
    attempts,
    tasks,
    unresolved,
    recovered,
    counts,
  };
}
export type ActivityReport = ReturnType<typeof activityReport>;

export function testCounts(tests: NonNullable<ToolCall['tests']>) {
  return `${tests.passed} passed · ${tests.failed} failed${tests.skipped ? ` · ${tests.skipped} skipped` : ''}`;
}

export function duration(ms: number) {
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)}s`;
}

export function activityNote(
  { attempts, unresolved, recovered, tasks }: ActivityReport,
  live: boolean,
): { status: ActionStatus; text?: string } {
  const running = attempts.filter((row) => row.status === 'Running').at(-1);
  if (running)
    return { status: running.status, text: running.step ?? running.label };
  const issue =
    unresolved.find((row) => row.status === 'Interrupted — effects unknown') ??
    unresolved.find((row) => row.status === 'Outcome unknown') ??
    unresolved[0];
  if (issue) {
    if (issue.status !== 'Failed')
      return { status: issue.status, text: 'Outcome unknown' };
    const failed = unresolved.length === 1 && issue.call.tests?.failed;
    return {
      status: issue.status,
      text: failed
        ? `${failed} test${failed === 1 ? '' : 's'} failed`
        : `${unresolved.length} failed`,
    };
  }
  if (live)
    return {
      status: 'Running',
      text: tasks.at(-1)?.title,
    };
  if (recovered.length) return { status: 'Recovered', text: 'Passed on retry' };
  const timed =
    attempts.length > 0 && attempts.every((row) => row.call.durationMs);
  return {
    status: 'Done',
    text: timed
      ? duration(
          attempts.reduce(
            (total, row) => total + (row.call.durationMs ?? 0),
            0,
          ),
        )
      : undefined,
  };
}

export function matchesAction(row: Attempt, query: string) {
  const { call, label, number, status } = row;
  return [
    `#${number}`,
    label,
    row.step,
    call.title,
    call.diagnostic,
    call.subagent?.summary,
    status,
    call.tests && testCounts(call.tests),
  ]
    .join(' ')
    .toLowerCase()
    .includes(query.trim().toLowerCase());
}

export function idleCheckpoint(text: string) {
  const [line = '', ...details] = text.split('\n');
  const match =
    /^(?:💤 (Sandbox released|Sandbox suspended|Sandbox resumed|Session paused)|💾 (Sandbox snapshotted to S3|Sandbox archived|Snapshot created|Snapshot selected|Snapshot restored|Snapshot deleted|Snapshot expired))(?: after (\d+(?:\.\d+)?) min idle)?$/.exec(
      line,
    );
  const label =
    match?.[1] ??
    match?.[2] ??
    (text === '💤 closed for now — reply to pick this back up'
      ? 'Session paused'
      : /^💤 (worker|sandbox) closed — reply to pick this back up$/.test(text)
        ? 'Sandbox released'
        : null);
  if (!label) return null;
  return {
    label: label === 'Sandbox snapshotted to S3' ? 'Sandbox archived' : label,
    released: label === 'Sandbox released',
    minutes: match?.[3] ?? null,
    details: details.map((detail) =>
      detail.replace(/^Snapshot .+ \u00B7 ([\d,]+) bytes$/, (_, bytes) =>
        formatBytes(Number(bytes.replaceAll(',', ''))),
      ),
    ),
  };
}

export function timelineOnly(text: string) {
  const idle = idleCheckpoint(text);
  return (
    !!idle &&
    ['Sandbox suspended', 'Sandbox resumed', 'Session paused'].includes(
      idle.label,
    )
  );
}

export function lifecycleSection(text: string) {
  const idle = idleCheckpoint(text);
  if (idle) return idle.label === 'Session paused' ? 'Session' : 'Sandbox';
  if (text.startsWith('⏰ ')) return 'Wake timer';
  if (
    /^(?:🔄 mate restarted|💤 (?:sandbox|closed|gave up waiting)|⏳ waiting for a free|⚠️ (?:the sandbox|couldn't start a sandbox|mate can't reach its memory))/.test(
      text,
    )
  )
    return 'Infrastructure';
  return null;
}

export function checkpointText(text: string) {
  const idle = idleCheckpoint(text);
  if (idle && !idle.minutes) return idle.label;
  return text.replace(/^\p{Extended_Pictographic}\uFE0F? /u, '');
}

export function wakeDeadline(text: string) {
  const iso =
    /^⏰ (?:checking back at |watching PR #\d+; checking back when its checks finish, or at )(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z)$/.exec(
      text,
    )?.[1];
  return iso ? Date.parse(iso) : Number.NaN;
}
function wakeRemaining(ms: number) {
  if (ms <= 0) return 'soon';
  if (ms < 60000) return 'in less than a minute';
  const minutes = ms / 60000;
  const unit = minutes >= 1440 ? 'day' : minutes >= 60 ? 'hour' : 'minute';
  const n =
    unit === 'minute'
      ? Math.ceil(minutes)
      : Math.round(minutes / (unit === 'hour' ? 60 : 1440));
  return 'in ' + n + ' ' + unit + (n === 1 ? '' : 's');
}
export function wakeCopy(text: string, now?: number) {
  const due = wakeDeadline(text);
  if (Number.isFinite(due)) {
    if (now !== undefined) {
      const pr = /watching PR (#\d+)/.exec(text)?.[1];
      const label = 'Checking back ' + wakeRemaining(due - now);
      return {
        summary: pr
          ? 'Watching PR ' + pr + ' · ' + label + ' or when checks finish'
          : label,
        detail: '',
      };
    }
    const date = new Date(due);
    text = text.replace(
      date.toISOString(),
      date.toLocaleString('en-CA', {
        timeZone: 'America/Halifax',
        weekday: 'short',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }) + ' Atlantic',
    );
  }
  const [line = '', ...note] = text.slice('⏰ '.length).split('\n');
  const watch =
    /^watching PR (#\d+); checking back when its checks finish, or at (.+)$/.exec(
      line,
    );
  if (watch)
    return {
      summary: `Watching PR ${watch[1]} · Until checks finish or ${watch[2]}`,
      detail: note.join('\n'),
    };
  const runs = /^PR (#\d+) at ([a-f\d]+): (.+)$/.exec(line);
  if (runs) {
    const [, pr, commit, result] = runs;
    const [counts, workflows] = (result ?? '').split(/ \((.*)\)$/s);
    const passed = /^(\d+) success$/.exec(result ?? '');
    return {
      summary: passed
        ? `Checks passed · ${pr}`
        : `Follow-up started: ${pr} · ${counts}`,
      detail: [
        passed && `${passed[1]} ${passed[1] === '1' ? 'run' : 'runs'} passed`,
        `Commit: ${commit}`,
        workflows && `Workflows to check: ${workflows}`,
        ...note,
      ]
        .filter(Boolean)
        .join('\n'),
    };
  }
  return {
    summary:
      line === 'wake'
        ? 'Scheduled follow-up started'
        : line.startsWith('PR #')
          ? `Follow-up started: ${line}`
          : line.charAt(0).toUpperCase() + line.slice(1),
    detail: note.join('\n'),
  };
}
