import type { SessionsState } from './views/mate/lib/sessions-store.ts';

export function canSeeChatAdministration(
  { me, web }: SessionsState,
  owner = false,
) {
  return (me ? me.person.admin === true : owner) && web !== 'refused';
}

export const SETTINGS_GROUPS = [
  'Personal',
  'Crew administration',
  'Infrastructure',
  'kthx platform',
] as const;

export const SETTINGS = [
  {
    id: 'account',
    description: 'Your sign-in, access and chat activity.',
    label: 'Account',
    group: 'Personal',
    keywords: 'profile login usage turns',
  },
  {
    id: 'mate',
    description: 'Personalize your chats without changing shared agents.',
    label: 'My assistant',
    group: 'Personal',
    keywords:
      'chat general instructions personality soul prompt name default model response preferences',
  },
  {
    id: 'appearance',
    description: 'Choose your theme and chat avatar.',
    label: 'Appearance',
    group: 'Personal',
    keywords: 'theme dark light system sprite avatar Inky pirate',
  },
  {
    id: 'memory',
    description: 'Choose what Crew may recall in private chats.',
    label: 'Privacy & memory',
    group: 'Personal',
    keywords: 'private notes remember forget facts suggestions recall pause',
  },
  {
    id: 'people',
    description:
      'Review household roles and manage access one person at a time.',
    label: 'People & Access',
    group: 'Crew administration',
    keywords:
      'agent access roles grants users permissions members impersonate superadmin history teams',
  },
  {
    id: 'spaces',
    description: 'Choose where the household can chat together.',
    label: 'Spaces',
    group: 'Crew administration',
    keywords: 'groups shared channels',
  },
  {
    id: 'models',
    description:
      'Configure model providers, fallback routing and session titles.',
    label: 'Models & routing',
    group: 'Crew administration',
    keywords:
      'controls providers codex chatgpt fallback pause titles default model',
  },
  {
    id: 'channels',
    description: 'Manage Crew’s interfaces, voice and connected tools.',
    label: 'Voice & channels',
    group: 'Crew administration',
    keywords:
      'connections integrations discord mcp elevenlabs connectors github calls tools audio',
  },
  {
    id: 'knowledge',
    description:
      'Review what shared agents and workflows can use. Keep private details out.',
    label: 'Shared knowledge',
    group: 'Crew administration',
    keywords: 'shared memory notes workflow team agent context',
  },
  {
    id: 'policies',
    description:
      'Set standing instructions for agents and the template for new assistants.',
    label: 'Policies & guardrails',
    group: 'Crew administration',
    keywords: 'controls policy safety prompt new user template defaults',
  },
  {
    id: 'workers',
    description: 'Manage sandboxes, concurrency and Rex hosts.',
    label: 'Workers & Rex hosts',
    group: 'Infrastructure',
    keywords: 'sandbox terminal cpu memory timeout',
  },
  {
    id: 'repositories',
    label: 'Repositories',
    group: 'kthx platform',
    keywords: 'source github git repos',
  },
  {
    id: 'build',
    label: 'Build infrastructure',
    group: 'kthx platform',
    keywords: 'storage connectors',
  },
  {
    id: 'targets',
    label: 'Deployment targets',
    group: 'kthx platform',
    keywords: 'hosting cluster destinations',
  },
  {
    id: 'installation',
    label: 'Installation',
    group: 'kthx platform',
    keywords: 'manifest policy rank',
  },
  {
    id: 'identity',
    label: 'Agent tokens',
    group: 'kthx platform',
    keywords: 'identity automation api',
  },
] as const;

export type SettingsPage = (typeof SETTINGS)[number];

export function visibleSettings(
  owner: boolean,
  chatAdmin = owner,
  superAdmin = owner,
  crewOwner = owner,
) {
  return SETTINGS.filter(({ group, id }) => {
    if (group === 'Personal') return true;
    if (group === 'kthx platform') return owner;
    if (id === 'people') return chatAdmin && crewOwner;
    if (id === 'policies') return chatAdmin && superAdmin;
    return chatAdmin;
  });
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
  ['/settings/assistant', 'mate'],
  ['/settings/mate/general', 'mate'],
  ['/settings/mate/memory', 'memory'],
  ['/settings/mate/limits', 'people'],
  ['/settings/mate/spaces', 'spaces'],
  ['/settings/mate/channels', 'channels'],
  ['/settings/mate/controls', 'models'],
  ['/settings/mate/rex', 'workers'],
  ['/settings/mate/sandboxes', 'workers'],
  ['/settings/limits', 'people'],
  ['/settings/controls', 'models'],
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
