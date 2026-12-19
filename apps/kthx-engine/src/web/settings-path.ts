import type { SessionsState } from './views/mate/lib/sessions-store.ts';

export function canSeeChatAdministration(
  { me, web }: SessionsState,
  owner = false,
) {
  return (me ? me.person.admin === true : owner) && web !== 'refused';
}

export const SETTINGS_GROUPS = [
  'Personal',
  'Chat administration',
  'Platform administration',
] as const;

export const SETTINGS = [
  {
    id: 'account',
    description: 'Your identity, sign-in method and chat usage.',
    label: 'Account',
    group: 'Personal',
    keywords: 'profile usage theme appearance turns',
  },
  {
    id: 'mate',
    description: 'Choose your default avatar and personal prompt for Crew.',
    label: 'Chat',
    group: 'Personal',
    keywords: 'instructions prompt general avatar sprite inky pirate',
  },
  {
    id: 'memory',
    description: 'Review and edit what Crew remembers.',
    label: 'Memory',
    group: 'Personal',
    keywords: 'notes',
  },
  {
    id: 'limits',
    description: 'Manage roles, agent access and usage limits.',
    label: 'People & Access',
    group: 'Chat administration',
    keywords: 'quota users turns',
  },
  {
    id: 'spaces',
    description: 'Manage the household’s shared chat spaces.',
    label: 'Spaces',
    group: 'Chat administration',
    keywords: 'groups',
  },
  {
    id: 'channels',
    description: 'Manage tools, providers and messaging channels for Crew.',
    label: 'Connections & channels',
    group: 'Chat administration',
    keywords: 'integrations slack discord mcp elevenlabs',
  },
  {
    id: 'controls',
    description: 'Manage Crew’s models, prompts and shared policy.',
    label: 'Controls',
    group: 'Chat administration',
    keywords: 'models routing defaults guardrails',
  },
  {
    id: 'workers',
    description: 'Configure worker sandboxes and manage Rex hosts.',
    label: 'Workers & Rex hosts',
    group: 'Chat administration',
    keywords: 'sandbox terminal',
  },
  {
    id: 'repositories',
    label: 'Repositories',
    group: 'Platform administration',
    keywords: 'source github git repos',
  },
  {
    id: 'build',
    label: 'Build infrastructure',
    group: 'Platform administration',
    keywords: 'storage connectors',
  },
  {
    id: 'targets',
    label: 'Deployment targets',
    group: 'Platform administration',
    keywords: 'hosting cluster destinations',
  },
  {
    id: 'installation',
    label: 'Installation',
    group: 'Platform administration',
    keywords: 'manifest policy rank',
  },
  {
    id: 'identity',
    label: 'Agent tokens',
    group: 'Platform administration',
    keywords: 'identity access automation',
  },
] as const;

export type SettingsPage = (typeof SETTINGS)[number];

export function visibleSettings(owner: boolean, chatAdmin = owner) {
  return SETTINGS.filter(
    ({ group }) =>
      group === 'Personal' ||
      (group === 'Chat administration' ? chatAdmin : owner),
  );
}

const aliases = new Map([
  ['/settings', 'account'],
  ['/targets', 'targets'],
  ['/repos', 'repositories'],
  ['/storage', 'build/buckets'],
  ['/settings/connections', 'targets'],
  ['/settings/buckets', 'build/buckets'],
  ['/settings/registries', 'build/registries'],
  ['/settings/chat', 'mate'],
  ['/settings/mate/general', 'mate'],
  ['/settings/mate/memory', 'memory'],
  ['/settings/mate/limits', 'limits'],
  ['/settings/mate/spaces', 'spaces'],
  ['/settings/mate/channels', 'channels'],
  ['/settings/mate/controls', 'controls'],
  ['/settings/mate/rex', 'workers'],
  ['/settings/mate/sandboxes', 'workers'],
  ['/settings/people', 'limits'],
  ['/settings/models', 'controls'],
  ['/settings/usage', 'account'],
  ['/settings/integrations', 'channels'],
  ['/settings/security', 'identity'],
]);

export function settingsRoute(path: string) {
  if (!/^\/(settings|targets|repos|storage)(\/|$)/.test(path)) return null;
  const clean = path.replace(/\/$/, '');
  const alias = aliases.get(clean);
  const canonical = alias
    ? `/settings/${alias}`
    : clean
        .replace(/^\/targets\//, '/settings/targets/')
        .replace(
          /^\/settings\/mate\/connections(?=\/|$)/,
          '/settings/channels',
        );
  const [, root, id, ...parts] = canonical.split('/');
  const focus = parts.join('/');
  const page = SETTINGS.find((page) => page.id === id);
  if (root !== 'settings' || !page) return {};
  if (parts.length) {
    try {
      if (id === 'targets' && parts.length === 1 && focus) {
        return {
          page,
          targetId: decodeURIComponent(focus),
          path: canonical,
        };
      }
      if (
        id === 'build' &&
        /^(builders|(?:buckets|registries)(?:\/[^/]+)?)$/.test(focus)
      ) {
        decodeURIComponent(focus);
      } else if (
        id !== 'channels' ||
        !/^(connected|failed|elevenlabs)$/.test(focus)
      )
        return {};
    } catch {
      return {};
    }
  }
  return {
    page,
    path: canonical,
    focus: focus || undefined,
  };
}
