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
  const seen = new Set<string>();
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
    else if (!seen.has(step) && !answer.startsWith(step)) {
      seen.add(step);
      entries.push({ kind: 'update', index, text: step });
    }
  }
  return { entries, models };
}

export function completedAction(action: string, n: number) {
  const plural = n === 1 ? '' : 's';
  if (action === 'Run a command') return `Ran ${n} command${plural}`;
  if (action === 'Edit files') return `Made ${n} edit${plural}`;
}

const active = new Map([
  ['Check CI', 'Checking CI'],
  ['Run tests', 'Running tests'],
  ['Verify changes', 'Verifying changes'],
  ['Inspect live state', 'Checking live state'],
  ['Gather context', 'Gathering context'],
  ['Edit files', 'Editing files'],
  ['Search', 'Searching'],
  ['Open a pull request', 'Opening a pull request'],
  ['Commit changes', 'Committing changes'],
  ['Push changes', 'Pushing changes'],
  ['Merge a pull request', 'Merging a pull request'],
  ['Roll out changes', 'Rolling out changes'],
  ['Delegate subagent', 'Running subagent'],
  ['Manage worktree', 'Managing worktree'],
  ['Context handoff', 'Handing off context'],
]);

export function activityTitle(entries: ActivityEntry[], live: boolean) {
  const steps = entries.filter((entry) => entry.kind === 'tool');
  const current =
    live &&
    steps.filter((step) => step.calls[0]?.state === 'in_progress').at(-1);
  if (current) {
    if (current.action !== 'Run a command')
      return active.get(current.action) ?? current.action;
    const update = entries.find(
      (entry) =>
        entry.kind === 'update' &&
        entry.index + 1 === current.calls[0]?.afterSteps,
    );
    if (update?.kind === 'update') return update.text;
    const program = /^\$ (git|gh|kubectl|mise|bun|flux|rg|curl|sed|cat)\b/.exec(
      current.calls[0]?.title ?? '',
    );
    return program ? `Running ${program[1]}` : 'Running commands';
  }
  const last = entries.at(-1);
  if (live && last?.kind === 'update') return last.text;
  const first = steps[0];
  if (!first) return 'Agent activity';
  if (steps.length === 1) {
    if (first.calls[0]?.state !== 'complete') return first.action;
    return (
      completedAction(first.action, first.calls.length) ??
      (first.calls.length === 1
        ? first.action
        : `${first.action} · ${first.calls.length} calls`)
    );
  }
  const count = steps.reduce((total, step) => total + step.calls.length, 0);
  return `${count} actions in ${steps.length} steps`;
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
    label,
    released: label === 'Sandbox released',
    minutes: match?.[3] ?? null,
    details,
  };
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

export function wakeCopy(text: string) {
  const [line = '', ...note] = text.slice('⏰ '.length).split('\n');
  const runs = /^PR (#\d+) at ([a-f\d]+): (.+)$/.exec(line);
  if (runs) {
    const [, pr, commit, result] = runs;
    const passed = /^(\d+) success$/.exec(result ?? '');
    return {
      summary: passed
        ? `Follow-up started: ${passed[1]} GitHub Actions ${passed[1] === '1' ? 'run' : 'runs'} passed for ${pr}`
        : `Follow-up started: GitHub Actions finished for ${pr}`,
      detail: [
        `Commit: ${commit}`,
        !passed && `Workflow results: ${result}`,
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
