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
  ['Rex terminal', '/terminal'],
  ['Switch deck', 'switch'],
  ['Edit keys', 'edit'],
  ['Unassigned', ''],
] as const;

export const desktop = [
  ['Lookout', 'lookout'],
  ['Tailscale', 'tailscale'],
  ['Sound', 'sound'],
  ['Volume −', 'quieter'],
  ['Volume +', 'louder'],
  ['Mute audio', 'mute'],
  ['Previous track', 'previous'],
  ['Play / pause', 'play'],
  ['Next track', 'next'],
  ['Steam library', 'steam'],
  ['Launch CS2', 'cs2'],
  ['Game captures', 'captures'],
  ['Follow game', 'auto'],
  ['API 1', 'api1'],
  ['API 2', 'api2'],
  ['API 3', 'api3'],
  ['API 4', 'api4'],
] as const;

export function isDesktop(action: string) {
  return desktop.some(([, id]) => action === id);
}

export const colors = [
  '#6fe4ff',
  '#b692ff',
  '#ff86c8',
  '#bafa72',
  '#ffb950',
  '#ff617a',
  '#c4cedf',
];
export const decks = ['Desktop', 'Gaming', 'Operations'] as const;
export type Deck = (typeof decks)[number];
export type Binding = {
  action: string;
  double?: string;
  hold?: string;
  color: string;
  pulse: boolean;
};
export type Layout = Record<Deck, Binding[]>;
export type Key = Binding & { label: string; detail: string };

export function defaults(): Layout {
  const make = (actions: string[]) =>
    actions.map((action, i) => ({
      action,
      color: colors[Math.floor(i / 4)]!,
      pulse: false,
    }));
  return {
    Desktop: make([
      '/mate',
      '/mate/sessions',
      '/terminal',
      'lookout',
      'quieter',
      'louder',
      'mute',
      'sound',
      'previous',
      'play',
      'next',
      'steam',
      'tailscale',
      'auto',
      'switch',
      'edit',
    ]),
    Gaming: make([
      'steam',
      'cs2',
      'captures',
      'sound',
      'quieter',
      'louder',
      'mute',
      'play',
      'previous',
      'next',
      'lookout',
      'tailscale',
      '',
      'auto',
      'switch',
      'edit',
    ]),
    Operations: make([
      '/overview',
      '/apps',
      '/builds',
      '/deploys',
      '/targets',
      '/datastores',
      '/functions',
      '/settings/connections',
      '/terminal',
      '/mate/automations',
      'lookout',
      'tailscale',
      '/settings/mate/agents',
      'auto',
      'switch',
      'edit',
    ]),
  };
}

function validAction(action: unknown) {
  return (
    typeof action === 'string' &&
    (isDesktop(action) ||
      shortcuts.some(([, id]) => id === action) ||
      /^thread:[^\p{Cc}]{1,160}$/u.test(action))
  );
}

export function profile(layout: Layout, brightness: number, games: string) {
  if (!Number.isInteger(brightness) || brightness < 1 || brightness > 40)
    throw new Error('Brightness must be between 1 and 40.');
  const names = [
    ...new Set(
      games
        .split(',')
        .map((name) =>
          name
            .trim()
            .toLowerCase()
            .replace(/\.exe$/, ''),
        )
        .filter(Boolean),
    ),
  ];
  if (
    names.length > 32 ||
    names.some((name) => !/^[-a-z0-9_. ]{1,64}$/.test(name))
  )
    throw new Error(
      'Use up to 32 game process names, separated by commas. No paths.',
    );
  return { version: 1, brightness, games: names, decks: layout };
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
                validAction(b.action) &&
                (b.double === undefined || validAction(b.double)) &&
                (b.hold === undefined || validAction(b.hold)) &&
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
  if (!action && (binding.double || binding.hold)) {
    const gesture =
      desktop.find(([, id]) => id === (binding.double || binding.hold)) ??
      shortcuts.find(([, id]) => id === (binding.double || binding.hold));
    return {
      ...binding,
      label: gesture?.[0] ?? 'Gesture',
      detail: binding.double ? 'Double tap' : 'Hold',
    };
  }
  const local = desktop.find(([, id]) => id === action);
  if (local) return { ...binding, label: local[0], detail: 'Windows tray' };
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
