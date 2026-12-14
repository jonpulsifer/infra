// Historical profiles, used only to bootstrap or migrate the saved roster.
import {
  BASE_TOOLS,
  builderOverrides,
  builderPreamble,
  DREAMER_PROFILE,
  dreamerOverrides,
  dreamerPreamble,
  type Grants,
  investigatorOverrides,
  investigatorPreamble,
  operatorOverrides,
  operatorPreamble,
  type Profile,
  responderPreamble,
} from './profiles.ts';

const FULL: Grants = {
  kube: 'admin',
  github: true,
  ssh: true,
  talos: true,
  kthxSites: true,
  switchboard: true,
  vault: true,
};
const READER: Grants = {
  kube: 'reader',
  github: false,
  ssh: false,
  talos: false,
  kthxSites: false,
  switchboard: false,
  vault: false,
};

const DREAMER: Grants = {
  kube: null,
  github: false,
  ssh: false,
  talos: false,
  kthxSites: false,
  switchboard: false,
  vault: false,
};

const BUILDER: Grants = {
  kube: null,
  github: false,
  ssh: false,
  talos: false,
  kthxSites: true,
  switchboard: false,
  vault: false,
};

const operator: Profile = {
  id: 'operator',
  mode: 'interactive',
  preamble: operatorPreamble,
  ownerSections: null,
  overrides: operatorOverrides,
  model: null,
  tools: {
    base: BASE_TOOLS,
    mcp: ['kthx_*', 'weather_*'],
    wake: true,
    recall: true,
    subagents: 'full',
    handoff: true,
    worktree: true,
  },
  grants: FULL,
  sandbox: { network: 'mate-sandbox', spares: true },
  budget: { turnMinutes: null, turnsPerThread: null, turnsPerDay: null },
};

const investigator: Profile = {
  id: 'investigator',
  mode: 'interactive',
  preamble: investigatorPreamble,
  ownerSections: ['Protect', 'Communicate'],
  overrides: investigatorOverrides,
  model: { spec: 'opencode-go/qwen3.8-max', thinking: 'medium' },
  tools: {
    base: BASE_TOOLS,
    mcp: ['weather_*'],
    wake: false,
    recall: false,
    subagents: 'readonly',
    handoff: true,
    worktree: false,
  },
  grants: READER,
  sandbox: { network: 'mate-sandbox-reader', spares: false },
  budget: { turnMinutes: 20, turnsPerThread: 10, turnsPerDay: null },
};

const household: Profile = { ...investigator, id: 'default' };

const dreamer: Profile = {
  id: DREAMER_PROFILE,
  mode: 'job',
  preamble: dreamerPreamble,
  ownerSections: null,
  overrides: dreamerOverrides,
  model: null,
  tools: { base: ['read'], mcp: [], wake: false, recall: true },
  grants: DREAMER,
  sandbox: { network: 'mate-sandbox-reader', spares: false },
  budget: { turnMinutes: 30, turnsPerThread: 5, turnsPerDay: 5 },
};

const responder: Profile = {
  ...investigator,
  id: 'responder',
  mode: 'job',
  preamble: responderPreamble,
  tools: {
    ...investigator.tools,
    subagents: false,
    handoff: false,
    worktree: false,
  },
  budget: { turnMinutes: 20, turnsPerThread: 10, turnsPerDay: 30 },
};

const builder: Profile = {
  id: 'builder',
  mode: 'interactive',
  preamble: (channel) => builderPreamble(channel),
  ownerSections: ['Protect', 'Communicate'],
  overrides: builderOverrides,
  model: null,
  tools: { base: [], mcp: ['weather_*'], wake: false, recall: false },
  grants: BUILDER,
  sandbox: { network: 'mate-sandbox-reader', spares: false },
  budget: { turnMinutes: 20, turnsPerThread: 30, turnsPerDay: null },
};

export const LEGACY_PROFILES: ReadonlyMap<string, Profile> = new Map(
  [operator, investigator, household, builder, responder, dreamer].map(
    (profile) => [profile.id, profile],
  ),
);
