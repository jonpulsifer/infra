export const tasks = [
  'repo:context',
  'pr:inspect',
  'pr:preflight',
  'k8s:diagnose',
  'flux:diagnose',
  'deploy:verify',
] as const;
const programs = [
  'git',
  'mise',
  'bun',
  'rg',
  'cat',
  'flux',
  'rex',
  'ls',
  'find',
  'grep',
  'sed',
  'awk',
  'head',
  'tail',
  'wc',
  'jq',
  'curl',
  'bash',
  'sh',
  'node',
  'python3',
  'gh',
  'diff',
  'echo',
  'printf',
  'mkdir',
  'cp',
  'sleep',
  'tofu',
  'nix',
  'go',
  'cargo',
  'docker',
  'helm',
  'which',
  'sort',
  'date',
  'nl',
  'cut',
  'xargs',
];
const tools = [
  'read',
  'edit',
  'write',
  'wake',
  'recall_thread',
  'recall_threads',
];
const gh = ['pr', 'run', 'api', 'repo', 'issue'];
export const categories = [
  ...tasks,
  ...tools,
  ...programs.map((p) => `bash ${p}`),
  ...gh.map((p) => `gh ${p}`),
  'other',
  'bash setup',
  'bash control',
  'bash other',
  'kubectl',
  'kubectl logs',
];
export interface ToolSample {
  category: string;
  candidate?: string;
  textChars: number;
}
export function category(name: string, args: unknown) {
  if (name !== 'bash') return tools.includes(name) ? name : 'other';
  const raw =
    args && typeof args === 'object' && 'command' in args
      ? args.command
      : undefined;
  const command = typeof raw === 'string' ? raw.slice(0, 2048).trim() : '';
  const segments = command.split(/(?:&&|;|\n)/, 8);
  for (const part of segments) {
    const words = part
      .trim()
      .replace(/^[({]+\s*/, '')
      .split(/\s+/, 32);
    while (
      words[0] &&
      (/^[A-Za-z_]\w*=/.test(words[0]) ||
        ['env', 'command', 'time', 'export'].includes(words[0]))
    )
      words.shift();
    const program = words.shift()?.split('/').pop() ?? '';
    if (['cd', 'set', 'pwd', ''].includes(program)) continue;
    if (program === 'gh' && gh.includes(words[0] ?? ''))
      return `gh ${words[0]}`;
    if (program === 'mise') {
      const task = tasks.find(
        (t) => t === (words[0] === 'run' ? words[1] : words[0]),
      );
      if (task) return task;
    }
    if (program === 'kubectl')
      return words.includes('logs') ? 'kubectl logs' : 'kubectl';
    if (['for', 'if', 'while', 'case', 'until'].includes(program))
      return 'bash control';
    if (programs.includes(program)) return `bash ${program}`;
    return 'bash other';
  }
  return 'bash setup';
}

export function candidate(previous: string, label: string): string | undefined {
  if ([previous, label].includes('wake') && [previous, label].includes('gh pr'))
    return 'PR follow-up';
  if (previous === 'bash git' && label === 'bash git') return 'pr:preflight';
  const lookup = [
    'bash rg',
    'bash cat',
    'bash ls',
    'bash find',
    'bash grep',
    'bash sed',
    'read',
  ];
  if (lookup.includes(previous) && lookup.includes(label))
    return 'repo:context';
  if (previous.startsWith('gh ') && label.startsWith('gh '))
    return 'pr:inspect';
  if (previous.startsWith('kubectl') && label.startsWith('kubectl'))
    return 'k8s:diagnose';
  if (
    [previous, label].includes('bash flux') &&
    [previous, label].includes('kubectl')
  )
    return 'flux:diagnose';
  return undefined;
}
