import {
  BASE_TOOLS,
  DEFAULT_PROFILE,
  type Grants,
  operatorOverrides,
  operatorPreamble,
  type Profile,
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

export const OPERATOR: Profile = {
  id: DEFAULT_PROFILE,
  mode: 'interactive',
  preamble: operatorPreamble,
  overrides: operatorOverrides,
  model: null,
  tools: {
    base: BASE_TOOLS,
    mcp: ['kthx_*'],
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
