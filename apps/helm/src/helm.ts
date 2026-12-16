export type Thread = {
  id: string;
  title: string;
  state: 'running' | 'queued' | 'idle' | 'closed';
  onCall?: boolean;
};

export const shortcuts = [
  ['New chat', '/mate'],
  ['Sessions', '/mate/sessions'],
  ['Agents', '/settings/mate/agents'],
  ['Schedules', '/mate/automations'],
  ['Overview', '/overview'],
  ['Apps', '/apps'],
  ['Builds', '/builds'],
  ['Deploys', '/deploys'],
  ['Targets', '/targets'],
  ['Data', '/datastores'],
  ['Functions', '/functions'],
  ['Settings', '/settings/connections'],
  ['Switch deck', 'switch'],
  ['Edit keys', 'edit'],
  ['Unassigned', ''],
] as const;

export const colors = [
  '#6fe4ff',
  '#b692ff',
  '#ff86c8',
  '#bafa72',
  '#ffb950',
  '#ff617a',
  '#c4cedf',
];
export const decks = ['Crew', 'Platform'] as const;
export type Deck = (typeof decks)[number];
export type Binding = { action: string; color: string; pulse: boolean };
export type Layout = Record<Deck, Binding[]>;
export type Key = Binding & { label: string; detail: string };

export function defaults(): Layout {
  const make = (actions: string[]) =>
    actions.map((action, i) => ({
      action,
      color: colors[Math.floor(i / 4)]!,
      pulse: false,
    }));
  const routes = shortcuts.slice(0, 12).map(([, action]) => action);
  return {
    Crew: make([
      '',
      '',
      '',
      '',
      ...routes.slice(0, 8),
      '',
      '',
      'switch',
      'edit',
    ]),
    Platform: make([
      ...routes.slice(4),
      ...routes.slice(0, 4),
      '',
      '',
      'switch',
      'edit',
    ]),
  };
}

export function restore(raw: string | null): Layout {
  if (raw) {
    try {
      const saved = JSON.parse(raw);
      if (
        decks.every(
          (deck) =>
            Array.isArray(saved[deck]) &&
            saved[deck].length === 16 &&
            saved[deck].every(
              (b: Binding) =>
                typeof b.action === 'string' &&
                colors.includes(b.color) &&
                typeof b.pulse === 'boolean',
            ),
        )
      )
        return saved;
    } catch {}
  }
  return defaults();
}

export function keyFor(binding: Binding, threads: readonly Thread[]): Key {
  const { action } = binding;
  const shortcut = shortcuts.find(([, value]) => value === action);
  if (shortcut && action)
    return { ...binding, label: shortcut[0], detail: 'Shortcut' };
  const thread = threads.find((t) => `thread:${t.id}` === action);
  if (!thread)
    return {
      label: action ? 'Offline' : 'Assign',
      detail: action ? 'Session unavailable' : 'Unassigned',
      action: '',
      color: '#000000',
      pulse: false,
    };
  const label = thread.title || 'Untitled session';
  const base = {
    ...binding,
    label,
    action: `/mate/${encodeURIComponent(thread.id)}`,
  };
  if (thread.state === 'running')
    return { ...base, detail: 'Running', color: colors[0]!, pulse: true };
  if (thread.state === 'queued')
    return { ...base, detail: 'Queued', color: colors[4]!, pulse: true };
  if (thread.onCall)
    return { ...base, detail: 'On call', color: colors[2]!, pulse: true };
  if (thread.state === 'closed')
    return { ...base, detail: 'Closed', color: '#979fb7', pulse: false };
  return { ...base, detail: 'Idle' };
}

export function ledFrame(keys: readonly Binding[], brightness = 30): string {
  const pixels = keys.map((key) => {
    const rgb = key.color.slice(1).replace(/../g, (channel) =>
      Math.round(
        (Number.parseInt(channel, 16) * Math.max(0, Math.min(40, brightness))) /
          100,
      )
        .toString(16)
        .padStart(2, '0'),
    );
    return (key.pulse ? 'P' : 'S') + rgb;
  });
  return `L${pixels.join('')}\n`;
}
