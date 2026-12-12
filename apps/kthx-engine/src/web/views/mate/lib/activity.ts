import type { ToolCall } from './types.ts';

function phase(title: string): string {
  const command = title
    .replace(/^\$\s*(?:cd \/workspace\s*&&\s*)?/, '')
    .replace(/^sleep\s+[\d.]+\s*&&\s*/, '');
  if (/^(?:gh pr (?:merge|create)|git (?:add|commit|push))\b/.test(command))
    return 'Ship the change';
  if (/^(?:flux reconcile|kubectl rollout restart)\b/.test(command))
    return 'Roll out the change';
  if (
    /^(?:gh (?:run|pr checks)|(?:bun|mise) (?:run|test)|git diff)\b/.test(
      command,
    )
  )
    return 'Check the work';
  if (/^(?:flux get|kubectl|talosctl)\b/.test(command))
    return 'Inspect live state';
  if (/^(?:write|edit)\b/.test(command)) return 'Make changes';
  if (/^(?:rg|grep|git grep|find|fd|search)\b/.test(command)) return 'Search';
  if (/^(?:read|ls|git (?:show|status|log|fetch))\b/.test(command))
    return 'Gather context';
  if (/^(?:git (?:switch|checkout|pull|branch))\b/.test(command))
    return 'Manage the checkout';
  return 'Run tools';
}

export function turnActivity(tools: readonly ToolCall[]) {
  const infrastructure: ToolCall[] = [];
  const wakes: ToolCall[] = [];
  const phases: { label: string; calls: ToolCall[] }[] = [];
  for (const tool of tools) {
    if (tool.id === 'sandbox') infrastructure.push(tool);
    else if (tool.title === 'wake') wakes.push(tool);
    else {
      const label = phase(tool.title);
      const last = phases.at(-1);
      if (last?.label === label) last.calls.push(tool);
      else phases.push({ label, calls: [tool] });
    }
  }
  return { infrastructure, wakes, phases };
}

export function lifecycleSection(text: string) {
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
  return text.replace(/^\p{Extended_Pictographic}\uFE0F? /u, '');
}

export function wakeCopy(text: string) {
  const [line = '', ...note] = text.slice('⏰ '.length).split('\n');
  const passed = /^PR (#\d+) at ([a-f\d]+): (\d+) success$/.exec(line);
  const summary = passed
    ? `${passed[1]} · ${passed[3]} ${passed[3] === '1' ? 'check' : 'checks'} passed`
    : line === 'wake'
      ? 'Time to check back'
      : line.charAt(0).toUpperCase() + line.slice(1);
  return {
    resumed: line === 'wake' || line.startsWith('PR #'),
    summary,
    detail: [passed?.[2], ...note].filter(Boolean).join('\n'),
  };
}
