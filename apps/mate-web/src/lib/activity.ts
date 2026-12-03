import type { ToolCall } from './types.ts';

// Titles are the server's redacted display strings, including in older threads.
const activities: readonly [RegExp, string][] = [
  [/^(read\b|\$ (cat|head|tail|less|sed -n)\b)/, 'File reading'],
  [/^(edit|write)\b/, 'File changes'],
  [/^(search\b|recall\b|\$ (rg|grep|find|ls|fd)\b)/, 'Search'],
  [/^\$ gh run\b/, 'GitHub workflows'],
  [/^\$ gh pr\b/, 'Pull requests'],
  [/^\$ (git|gh)\b/, 'Repository work'],
  [/^\$ (bun|npm|pnpm|mise) (run )?(test|lint|typecheck|build)\b/, 'Checks'],
  [/^\$ (kubectl|flux)\b/, 'Cluster activity'],
  [/^\$/, 'Shell tasks'],
  [/^kthx:/, 'kthx sites'],
  [/^wake$/, 'Follow-up scheduling'],
];

export function groupActivity(tools: ToolCall[]) {
  const groups = new Map<string, ToolCall[]>();
  for (const tool of tools) {
    const label =
      activities.find(([pattern]) => pattern.test(tool.title))?.[1] ??
      'Tool activity';
    const group = groups.get(label);
    if (group) group.push(tool);
    else groups.set(label, [tool]);
  }
  return groups;
}
