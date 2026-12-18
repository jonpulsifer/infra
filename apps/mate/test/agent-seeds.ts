import { OPERATOR } from '../src/agent-seeds.ts';
import {
  type AgentDefinition,
  AgentRosterSchema,
  agentEntry,
  freshAgentRoster,
} from '../src/agents.ts';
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
  type Profile,
  responderPreamble,
} from '../src/profiles.ts';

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

const investigator: Profile = {
  id: 'investigator',
  mode: 'interactive',
  preamble: investigatorPreamble,
  overrides: investigatorOverrides,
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

export const PROFILES: ReadonlyMap<string, Profile> = new Map(
  [OPERATOR, investigator, household, builder, responder, dreamer].map(
    (profile) => [profile.id, profile],
  ),
);

export function testRoster(
  definitions: Record<string, AgentDefinition> = {},
  retired: readonly string[] = [],
) {
  const roster = freshAgentRoster();
  roster.retired = [...new Set([...roster.retired, ...retired])];
  for (const [id, definition] of Object.entries(definitions)) {
    if (id === roster.roles.operator) {
      roster.entries[id]!.definition = {
        ...definition,
        displayName: 'Default',
      };
    } else if (!roster.retired.includes(id)) {
      roster.entries[id] = agentEntry(definition);
    }
  }
  return AgentRosterSchema.parse(roster);
}
