import type { ToolCall } from './types.ts';

function action(tool: ToolCall): string {
  if (tool.title === 'wake') return 'Request a follow-up';
  const command = tool.title
    .replace(/^\$\s*(?:cd \/workspace\s*&&\s*)?/, '')
    .replace(/^sleep\s+[\d.]+\s*&&\s*/, '');
  if (tool.title.startsWith('$ ') && /[;&|`<>]|\$\(|…$/.test(command))
    return 'Run a command';
  if (/^gh (?:run (?:list|view|watch)|pr checks)\b/.test(command))
    return 'Check CI';
  if (/^gh run rerun\b/.test(command)) return 'Rerun CI';
  if (/^gh pr create\b/.test(command)) return 'Open a pull request';
  if (/^gh pr merge\b/.test(command)) return 'Merge a pull request';
  if (/^git add\b/.test(command)) return 'Stage changes';
  if (/^git commit\b/.test(command)) return 'Commit changes';
  if (/^git push\b/.test(command)) return 'Push changes';
  if (/^(?:flux reconcile|kubectl rollout restart)\b/.test(command))
    return 'Roll out changes';
  if (
    /^(?:bun (?:test|run (?:typecheck|lint|test))|mise run (?:format:check|lint|ts:check|docs:check)|git diff)\b/.test(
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
  live: boolean,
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
    for (const tool of byStep.get(index) ?? []) {
      const label = action(tool);
      const previous = entries.at(-1);
      if (
        !live &&
        tool.state === 'complete' &&
        (label === 'Search' || label === 'Gather context') &&
        previous?.kind === 'tool' &&
        previous.action === label &&
        previous.calls[0]?.state === 'complete'
      ) {
        previous.calls.push(tool);
      } else {
        entries.push({ kind: 'tool', action: label, calls: [tool] });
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

export function idleCheckpoint(text: string) {
  const idle =
    /^💤 (Sandbox released|Session paused) after (\d+) min idle$/.exec(text);
  if (idle)
    return {
      released: idle[1] === 'Sandbox released',
      minutes: idle[2] ?? null,
    };
  if (text === '💤 closed for now — reply to pick this back up')
    return { released: false, minutes: null };
  if (/^💤 (worker|sandbox) closed — reply to pick this back up$/.test(text))
    return { released: true, minutes: null };
  return null;
}

export function lifecycleSection(text: string) {
  const idle = idleCheckpoint(text);
  if (idle) return idle.released ? 'Sandbox' : 'Session';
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
  if (idle && !idle.minutes)
    return idle.released ? 'Sandbox released' : 'Session paused';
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
