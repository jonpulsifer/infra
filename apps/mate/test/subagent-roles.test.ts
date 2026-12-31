import { describe, expect, test } from 'bun:test';
import { createModels, type Model } from '@earendil-works/pi-ai';
import { fauxProvider } from '@earendil-works/pi-ai/providers/faux';
import type { ModelSetup } from '../src/brain-inputs.ts';
import type { Profile } from '../src/profiles.ts';
import type { ModelRouter } from '../src/route.ts';
import {
  enabledSubagentRoles,
  modelFamily,
  needsIsolatedSandbox,
  peerToolBoundaryFingerprint,
  resolveSubagentModel,
  SUBAGENT_ROLE_IDS,
  SUBAGENT_ROLES,
  validateSubagentDelegation,
} from '../src/subagent-roles.ts';
import { FIXTURE_PROFILES as PROFILES } from './fixtures-profiles.ts';

const price = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 };

function makeModel(provider: string, id: string): Model<'openai-completions'> {
  return {
    id,
    name: id,
    api: 'openai-completions',
    provider,
    baseUrl: 'https://example.invalid/v1',
    reasoning: true,
    input: ['text'],
    cost: price,
    contextWindow: 128_000,
    maxTokens: 16_384,
    compat: {
      supportsStore: false,
      supportsStrictMode: true,
      maxTokensField: 'max_tokens',
    },
    thinkingLevelMap: {
      off: null,
      minimal: null,
      low: 'low',
      medium: 'medium',
      high: 'high',
      xhigh: null,
      max: null,
    },
  };
}

function makeSetup(opts: {
  parentSpec: string;
  specs: readonly string[];
  chatgptFallback?: boolean;
}): { setup: ModelSetup; parentModel: Model<'openai-completions'> } {
  const models = createModels();
  const byProvider = new Map<string, Model<'openai-completions'>[]>();
  for (const spec of opts.specs) {
    const slash = spec.indexOf('/');
    const provider = spec.slice(0, slash);
    const id = spec.slice(slash + 1);
    const list = byProvider.get(provider) ?? [];
    list.push(makeModel(provider, id));
    byProvider.set(provider, list);
  }
  for (const [providerId, list] of byProvider) {
    models.setProvider({
      id: providerId,
      name: providerId,
      getModels: () => list,
      getModel: (id: string) => list.find((m) => m.id === id),
      streamSimple: fauxProvider({
        api: 'faux',
        provider: providerId,
        models: list.map((m) => ({ id: m.id, reasoning: true, cost: price })),
      }).provider.streamSimple,
      completeSimple: async () => {
        throw new Error('unused');
      },
    } as unknown as Parameters<typeof models.setProvider>[0]);
  }
  const slash = opts.parentSpec.indexOf('/');
  const parentModel = models.getModel(
    opts.parentSpec.slice(0, slash),
    opts.parentSpec.slice(slash + 1),
  ) as Model<'openai-completions'>;
  if (!parentModel) {
    throw new Error(`missing parent model ${opts.parentSpec}`);
  }
  const router: ModelSetup['router'] = opts.chatgptFallback
    ? ({
        status: () => ({
          now: { route: 'fallback', reason: 'rate_limit' },
          primary: 'openai-codex/gpt-6-sol',
          fallback: 'fixture/glm-5.4',
          failures: 1,
          until: null,
        }),
      } as unknown as ModelRouter)
    : null;
  return {
    setup: {
      models,
      direct: models,
      model: parentModel,
      thinking: 'medium',
      router,
    },
    parentModel,
  };
}

describe('subagent roles and model routing', () => {
  test('SUBAGENT_ROLES defines expected factory role capabilities', () => {
    expect(SUBAGENT_ROLE_IDS).toEqual([
      'researcher',
      'planner',
      'implementer',
      'reviewer',
      'verifier',
    ]);
    expect(SUBAGENT_ROLES.researcher.defaultIsolation).toBe('shared');
    expect(SUBAGENT_ROLES.researcher.readOnly).toBe(false);
    expect(SUBAGENT_ROLES.researcher.baseTools).toEqual(['read', 'bash']);
    expect(SUBAGENT_ROLES.researcher.modelTier).toBe('fast');
    expect(SUBAGENT_ROLES.planner.readOnly).toBe(false);
    expect(SUBAGENT_ROLES.planner.baseTools).toEqual(['read', 'bash']);
    expect(SUBAGENT_ROLES.planner.modelTier).toBe('strong');
    expect(SUBAGENT_ROLES.implementer.defaultIsolation).toBe('worktree');
    expect(SUBAGENT_ROLES.implementer.readOnly).toBe(false);
    expect(SUBAGENT_ROLES.implementer.baseTools).toEqual([
      'read',
      'write',
      'edit',
      'bash',
    ]);
    expect(SUBAGENT_ROLES.verifier.readOnly).toBe(false);
    expect(SUBAGENT_ROLES.verifier.baseTools).toEqual(['read', 'bash']);
    expect(SUBAGENT_ROLES.verifier.modelTier).toBe('fast');
    expect(SUBAGENT_ROLES.reviewer.readOnly).toBe(false);
    expect(SUBAGENT_ROLES.reviewer.baseTools).toEqual(['read', 'bash']);
    expect(SUBAGENT_ROLES.reviewer.modelTier).toBe('cross-family');
    for (const id of SUBAGENT_ROLE_IDS) {
      expect(SUBAGENT_ROLES[id].baseTools).toContain('bash');
    }
  });

  test('modelFamily maps providers and ids accurately', () => {
    expect(modelFamily('openai-codex/gpt-6-sol')).toBe('openai');
    expect(modelFamily('aperture/gpt-6-luna')).toBe('openai');
    expect(modelFamily('fixture/claude-haiku-5-5')).toBe('anthropic');
    expect(modelFamily('fixture/deepseek-v4.1-flash')).toBe('deepseek');
    expect(modelFamily('fixture/glm-5.4')).toBe('glm');
    expect(modelFamily('fixture/kimi-k3.1-pro')).toBe('kimi');
  });

  test('resolveSubagentModel handles overrides, agent defaults, fast tier, and cross-family routing', () => {
    const { setup, parentModel } = makeSetup({
      parentSpec: 'openai-codex/gpt-6-sol',
      specs: [
        'openai-codex/gpt-6-sol',
        'openai-codex/gpt-6-luna',
        'fixture/deepseek-v4.1-flash',
        'fixture/glm-5.4',
        'fixture/claude-haiku-5-5',
      ],
    });

    const explicit = resolveSubagentModel({
      roleSpec: SUBAGENT_ROLES.researcher,
      requestedModel: 'fixture/glm-5.4',
      requestedThinking: 'high',
      parentModel,
      parentThinking: 'medium',
      setup,
    });
    expect(`${explicit.model.provider}/${explicit.model.id}`).toBe(
      'fixture/glm-5.4',
    );
    expect(explicit.thinking).toBe('high');

    expect(() =>
      resolveSubagentModel({
        roleSpec: SUBAGENT_ROLES.researcher,
        requestedModel: 'fixture/glm-5.4',
        parentModel,
        parentThinking: 'medium',
        setup,
        availableModels: ['fixture/deepseek-v4.1-flash'],
      }),
    ).toThrow(/not available/);

    const fromAgent = resolveSubagentModel({
      roleSpec: SUBAGENT_ROLES.researcher,
      agentDefaultModel: 'fixture/claude-haiku-5-5',
      parentModel,
      parentThinking: 'medium',
      setup,
    });
    expect(fromAgent.model.id).toBe('claude-haiku-5-5');

    for (const [routing, expected] of [
      ['parent', parentModel.id],
      ['fast', 'gpt-6-luna'],
      ['cross-family', parentModel.id],
    ] as const) {
      const result = resolveSubagentModel({
        routing,
        roleSpec: SUBAGENT_ROLES.implementer,
        parentModel,
        parentThinking: 'medium',
        setup,
      });
      expect(result.model.id).toBe(expected);
    }
    const fast = resolveSubagentModel({
      roleSpec: SUBAGENT_ROLES.verifier,
      parentModel,
      parentThinking: 'high',
      setup,
    });
    expect(fast.model.id).toBe('gpt-6-luna');
    expect(fast.thinking).toBe('low');

    const cross = resolveSubagentModel({
      availableModels: ['fixture/glm-5.4'],
      roleSpec: SUBAGENT_ROLES.reviewer,
      parentModel,
      parentThinking: 'high',
      setup,
    });
    expect(cross.model.id).toBe('glm-5.4');
    expect(modelFamily(`${cross.model.provider}/${cross.model.id}`)).not.toBe(
      'openai',
    );
  });

  test('fast switches to Aperture while keeping both Luna providers in the OpenAI family', () => {
    const specs = ['openai-codex/gpt-6-luna', 'aperture/gpt-6-luna'];
    const { setup, parentModel } = makeSetup({
      parentSpec: 'openai-codex/gpt-6-luna',
      specs,
      chatgptFallback: true,
    });
    const fast = resolveSubagentModel({
      roleSpec: SUBAGENT_ROLES.verifier,
      parentModel,
      parentThinking: 'medium',
      setup,
    });
    expect(fast.model.provider).toBe('aperture');
    expect(modelFamily('aperture/gpt-6-luna')).toBe('openai');
  });

  test('resolveSubagentModel skips openai-codex during chatgpt fallback', () => {
    const { setup, parentModel } = makeSetup({
      parentSpec: 'fixture/glm-5.4',
      specs: [
        'fixture/glm-5.4',
        'openai-codex/gpt-6-sol',
        'fixture/claude-haiku-5-5',
      ],
      chatgptFallback: true,
    });
    const cross = resolveSubagentModel({
      roleSpec: SUBAGENT_ROLES.reviewer,
      parentModel,
      parentThinking: 'medium',
      setup,
      availableModels: ['openai-codex/gpt-6-sol', 'fixture/claude-haiku-5-5'],
    });
    expect(`${cross.model.provider}/${cross.model.id}`).toBe(
      'fixture/claude-haiku-5-5',
    );
  });

  test('needsIsolatedSandbox and validateSubagentDelegation enforce security boundaries', () => {
    const operator = PROFILES.get('operator') as Profile;
    const investigator = PROFILES.get('investigator') as Profile;
    const responder = PROFILES.get('responder') as Profile;
    const dreamer = PROFILES.get('dreamer') as Profile;
    const builder = PROFILES.get('builder') as Profile;

    expect(needsIsolatedSandbox(operator, operator)).toBe(false);
    expect(needsIsolatedSandbox(operator, investigator)).toBe(true);
    expect(
      needsIsolatedSandbox(operator, {
        ...operator,
        workspace: {
          key: 'ws-custom',
          repositories: [],
          setup: '',
          skills: [],
        },
      }),
    ).toBe(true);

    for (const denied of [responder, dreamer, builder]) {
      expect(
        validateSubagentDelegation({
          parentProfile: denied,
          roleSpec: SUBAGENT_ROLES.researcher,
        }),
      ).toMatch(/cannot launch subagents/);
    }

    expect(
      validateSubagentDelegation({
        parentProfile: investigator,
        roleSpec: SUBAGENT_ROLES.implementer,
      }),
    ).toMatch(/cannot launch implementer/);
    expect(
      validateSubagentDelegation({
        parentProfile: investigator,
        roleSpec: { ...SUBAGENT_ROLES.researcher, readOnly: true },
        requestedIsolation: 'shared',
      }),
    ).toBeNull();
    expect(
      validateSubagentDelegation({
        parentProfile: investigator,
        roleSpec: { ...SUBAGENT_ROLES.researcher, readOnly: true },
        requestedIsolation: 'worktree',
      }),
    ).toMatch(/writable worktrees/);
    expect(
      validateSubagentDelegation({
        parentProfile: investigator,
        roleSpec: SUBAGENT_ROLES.researcher,
        agentProfile: operator,
      }),
    ).toMatch(/exceeds investigator permission grants/);

    expect(
      validateSubagentDelegation({
        parentProfile: operator,
        roleSpec: SUBAGENT_ROLES.implementer,
        agentProfile: investigator,
      }),
    ).toBeNull();
  });
});

test('read-only delegation narrows shared roles and specialists without changing full access', () => {
  const parent = PROFILES.get('investigator')!;
  const roles = enabledSubagentRoles({
    ...parent,
    specialists: {
      audit: { baseRole: 'reviewer', description: 'Audit' },
      build: { baseRole: 'implementer', description: 'Build' },
    },
  });
  expect(roles.map(({ roleSpec }) => roleSpec.id)).toEqual([
    'researcher',
    'planner',
    'reviewer',
    'audit',
  ]);
  for (const { roleSpec } of roles) {
    expect(roleSpec.readOnly).toBe(true);
    expect(roleSpec.baseTools).toEqual(['read']);
    expect(roleSpec.instructions).not.toContain('bash');
    expect(
      validateSubagentDelegation({ parentProfile: parent, roleSpec }),
    ).toBeNull();
    expect(
      validateSubagentDelegation({
        parentProfile: parent,
        roleSpec,
        requestedIsolation: 'worktree',
      }),
    ).toMatch(/writable worktrees/);
  }
  expect(SUBAGENT_ROLES.researcher.baseTools).toContain('bash');
  expect(
    enabledSubagentRoles({
      ...parent,
      tools: { ...parent.tools, subagents: false },
    }),
  ).toEqual([]);
});

test('parents can enable a specialist independently of its base', () => {
  const parent = PROFILES.get('operator')!;
  const roles = enabledSubagentRoles({
    ...parent,
    disabledSubagentRoles: [...SUBAGENT_ROLE_IDS],
    specialists: {
      audit: { baseRole: 'reviewer', description: 'Check migrations' },
      dormant: {
        baseRole: 'planner',
        description: 'Plan migrations',
        disabled: true,
      },
    },
  });
  expect(roles.map((r) => r.roleSpec)).toEqual([
    { ...SUBAGENT_ROLES.reviewer, id: 'audit', label: 'Check migrations' },
  ]);
  expect(enabledSubagentRoles(parent).map((r) => r.roleSpec.id)).not.toContain(
    'audit',
  );
});

test('cross-profile delegation enforces grant, sandbox network, and isolation boundaries', () => {
  const operator = PROFILES.get('operator')!;
  const investigator = PROFILES.get('investigator')!;
  const roleSpec = SUBAGENT_ROLES.researcher;
  const validate = (parentProfile: Profile, agentProfile?: Profile) =>
    validateSubagentDelegation({
      parentProfile,
      roleSpec,
      agentProfile,
    });
  expect(validate(operator, investigator)).toBeNull();
  expect(validate({ ...operator, teammates: [] })).toBeNull();
  expect(
    validateSubagentDelegation({
      parentProfile: operator,
      agentProfile: investigator,
      roleSpec,
      requestedIsolation: 'shared',
    }),
  ).toMatch(/requires ephemeral-sandbox/);
  expect(
    validate(
      { ...investigator, tools: { ...investigator.tools, subagents: 'full' } },
      {
        ...investigator,
        id: 'peer',
        sandbox: operator.sandbox,
      },
    ),
  ).toMatch(/sandbox network/);
  expect(
    validate(
      { ...investigator, tools: { ...investigator.tools, subagents: 'full' } },
      operator,
    ),
  ).toMatch(/exceeds investigator permission grants/);
});

describe('peer tool boundary fingerprint', () => {
  const parent = PROFILES.get('operator')!;
  const peer = PROFILES.get('investigator')!;
  const role = SUBAGENT_ROLES.researcher;
  const launch = peerToolBoundaryFingerprint(parent, peer, role);

  test('is stable across object key order and non-tool settings', () => {
    const reordered = <T extends object>(value: T) =>
      Object.fromEntries(Object.entries(value).reverse()) as T;
    expect(launch).toMatch(/^v1:[0-9a-f]{64}$/);
    expect(
      peerToolBoundaryFingerprint(
        { ...parent, tools: reordered(parent.tools), displayName: 'Renamed' },
        {
          ...peer,
          grants: reordered(peer.grants),
          defaultModel: 'another/model',
        },
        { ...role, instructions: 'Updated instructions', defaultMaxTurns: 10 },
      ),
    ).toBe(launch);
  });

  test('changes on parent or peer tool, grant, or access policy drift', () => {
    const changes = (profile: Profile): Profile[] => [
      { ...profile, tools: { ...profile.tools, base: [] } },
      { ...profile, tools: { ...profile.tools, mcp: ['example_*'] } },
      { ...profile, grants: { ...profile.grants, ssh: !profile.grants.ssh } },
      {
        ...profile,
        githubPolicy: {
          mode: 'selected',
          repos: [{ repo: 'example/repo', preset: 'read' }],
        },
      },
      { ...profile, siteAccess: { maxRole: 'viewer', allowedSites: [] } },
      {
        ...profile,
        enginePolicy: { role: 'viewer', allowedCommands: ['listApps'] },
      },
    ];
    for (const changed of changes(parent)) {
      expect(peerToolBoundaryFingerprint(changed, peer, role)).not.toBe(launch);
    }
    for (const changed of changes(peer)) {
      expect(peerToolBoundaryFingerprint(parent, changed, role)).not.toBe(
        launch,
      );
    }
  });

  test('changes when a role keeps its ID but selects different tools', () => {
    for (const changed of [
      { ...role, baseTools: [] },
      { ...role, allowRecall: !role.allowRecall },
      { ...role, readOnly: !role.readOnly },
    ]) {
      expect(peerToolBoundaryFingerprint(parent, peer, changed)).not.toBe(
        launch,
      );
    }
  });
});
