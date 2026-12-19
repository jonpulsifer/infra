import {
  BASE_TOOLS,
  DREAMER_PROFILE,
  deploymentPreamble,
  type Grants,
  githubProjectGuidance,
  type PreambleOptions,
  type Profile,
  worker,
} from '../src/profiles.ts';

export function readOnlyPreamble(
  channel: string,
  options: PreambleOptions,
): string {
  return [
    `You are investigating in a ${channel} thread. Report findings, evidence, and the change you recommend; do not make the change.`,
    options.hasWorkspace !== false &&
      worker(options.workspace, options.checkoutRef),
    options.effectiveGrants?.kube === 'reader' &&
      'The Kubernetes reader may inspect both contexts, but not read Secrets, exec, or port-forward. Use the Alertmanager or Prometheus service proxy, and docs/runbooks/query-grafana-as-mate.md for retained logs and metrics.',
  ]
    .filter(Boolean)
    .join('\n\n');
}

export function responderPreamble(
  channel: string,
  options: PreambleOptions,
): string {
  return (
    readOnlyPreamble(channel, options) +
    '\n\nStart from the alert rule and its description. Check whether it still fires, and report what owns the fix. The worker is released at turn end.'
  );
}

export function readOnlyGuidance(): string {
  return 'Operate read-only. Do not change files, create worktrees, or modify live state. Delegate only to available read-only roles.';
}

export function dreamerPreamble(channel: string): string {
  return `You are reviewing past threads in a ${channel} thread. Propose lessons for the owner to review and save in the web app.`;
}

export function dreamerOverrides(): string {
  return 'Only report recommendations. Do not edit files, open a pull request, change live state, or save shared memory.';
}

export function builderPreamble(channel: string): string {
  return `You are building quick sites in a ${channel} thread.`;
}

export function builderOverrides(): string {
  return 'Work only within the quick-site permissions granted for this turn.';
}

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
  installationAuthority: true,
  enginePolicy: { role: 'admin' },
  mode: 'interactive',
  preamble: deploymentPreamble,
  overrides: githubProjectGuidance,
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

const investigator: Profile = {
  id: 'investigator',
  mode: 'interactive',
  preamble: readOnlyPreamble,
  overrides: readOnlyGuidance,
  model: { spec: 'opencode-go/qwen3.8-max', thinking: 'medium' },
  tools: {
    base: BASE_TOOLS,
    mcp: [],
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
  overrides: builderOverrides,
  model: null,
  tools: { base: [], mcp: [], wake: false, recall: false },
  grants: BUILDER,
  sandbox: { network: 'mate-sandbox-reader', spares: false },
  budget: { turnMinutes: 20, turnsPerThread: 30, turnsPerDay: null },
};

export const FIXTURE_PROFILES: ReadonlyMap<string, Profile> = new Map(
  [operator, investigator, household, builder, responder, dreamer].map(
    (profile) => [profile.id, profile],
  ),
);
