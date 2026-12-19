import { describe, expect, test } from 'bun:test';
import { ConfigError } from '../src/config.ts';
import {
  type BaseTool,
  deploymentPreamble,
  effectiveGrants,
  type Grants,
  grantsWithin,
  lists,
  type Network,
  type Profile,
  profileTag,
  strayTag,
  sweepable,
  validateProfiles,
  withinCeiling,
} from '../src/profiles.ts';
import {
  FIXTURE_PROFILES as PROFILES,
  readOnlyPreamble,
} from './fixtures-profiles.ts';

const LIMITS = { turnTimeoutMs: 45 * 60_000 };
const OPTIONS = { workspace: '/workspace', checkoutRef: 'main' };
const operator = PROFILES.get('operator') as Profile;
const investigator = PROFILES.get('investigator') as Profile;
const responder = PROFILES.get('responder') as Profile;

function declared(
  profile: Profile,
  key = profile.id,
): ReadonlyMap<string, Profile> {
  return new Map([...PROFILES, [key, profile]]);
}

function refused(profiles: ReadonlyMap<string, Profile>, id: string): void {
  const run = () =>
    validateProfiles(profiles, LIMITS, 'operator', ['weather_']);
  expect(run).toThrow(ConfigError);
  expect(run).toThrow(`profile ${id}`);
}

const reader = (grants: Partial<Grants>, mcp: string[] = []): Profile => ({
  ...investigator,
  grants: { ...investigator.grants, ...grants },
  tools: {
    base: investigator.tools.base,
    mcp: ['weather_*', ...mcp],
    wake: false,
    recall: false,
  },
});

describe('validateProfiles', () => {
  test('read-only server access comes from the deployment, not the connector name', () => {
    const run = (prefixes: string[]) =>
      validateProfiles(declared(reader({})), LIMITS, 'operator', prefixes);
    expect(() => run([])).toThrow(/read-only MCP/);
    expect(() => run(['weather_'])).not.toThrow();
    const tides = {
      ...investigator,
      tools: { ...investigator.tools, mcp: ['tides_today'] },
    };
    expect(() =>
      validateProfiles(declared(tides), LIMITS, 'operator', ['tides_']),
    ).not.toThrow();
  });
  test('passes the declared profiles', () => {
    expect(() => validateProfiles(PROFILES, LIMITS, 'operator')).not.toThrow();
  });

  test('refuses a key that is not the id', () => {
    refused(
      declared({ ...investigator, id: 'looker' }, 'investigator'),
      'investigator',
    );
  });

  test.each(['Investigator', '1st', 'a_b', `a${'b'.repeat(31)}`])(
    'refuses the id %s, which is no label value',
    (id) => {
      refused(declared({ ...investigator, id }), id);
    },
  );

  test('refuses a set with no default profile', () => {
    const profiles = new Map([...PROFILES].filter(([id]) => id !== 'operator'));
    const run = () => validateProfiles(profiles, LIMITS, 'operator');
    expect(run).toThrow(ConfigError);
    expect(run).toThrow('no profile operator');
  });

  test('refuses a default profile that is not interactive', () => {
    refused(
      declared({ ...operator, mode: 'automation', budget: responder.budget }),
      'operator',
    );
  });

  test.each<[BaseTool[]]>([
    [['read', 'shell' as BaseTool]],
    [['read', 'read']],
  ])('refuses the base tools %p', (base) => {
    refused(
      declared({
        ...investigator,
        tools: { base, mcp: ['weather_*'], wake: false, recall: false },
      }),
      'investigator',
    );
  });

  test.each(['*', '_*', 'deploy', 'kthx_', 'Kthx_*'])(
    'refuses the MCP pattern %s',
    (pattern) => {
      refused(
        declared({
          ...operator,
          tools: {
            base: operator.tools.base,
            mcp: [pattern],
            wake: true,
            recall: true,
          },
        }),
        'operator',
      );
    },
  );

  test('refuses turnMinutes above MATE_TURN_MINUTES', () => {
    refused(
      declared({
        ...investigator,
        budget: { ...investigator.budget, turnMinutes: 46 },
      }),
      'investigator',
    );
  });

  test('refuses an interactive profile with turnsPerDay', () => {
    refused(
      declared({
        ...investigator,
        budget: { ...investigator.budget, turnsPerDay: 5 },
      }),
      'investigator',
    );
  });

  test('refuses a job profile without turnsPerDay', () => {
    refused(
      declared({
        ...responder,
        budget: { ...responder.budget, turnsPerDay: null },
      }),
      'responder',
    );
  });

  test('refuses a network no policy selects', () => {
    refused(
      declared({
        ...investigator,
        sandbox: { network: 'mate-sandbox-world' as Network, spares: false },
      }),
      'investigator',
    );
  });

  test.each<[string, Profile]>([
    ['the admin identity', reader({ kube: 'admin' })],
    ['a GitHub token', reader({ github: true })],
    ['an SSH key', reader({ ssh: true })],
    ['a talosconfig', reader({ talos: true })],
    ['the kthx sites file', reader({ kthxSites: true })],
    ['the ring token', reader({ switchboard: true })],
    ['1Password Connect', reader({ vault: true })],
    ['kthx tools', reader({}, ['kthx_*'])],
    ['a kthx tool by name', reader({}, ['kthx_listApps'])],
  ])('refuses the reader network with %s', (_, profile) => {
    refused(declared(profile), 'investigator');
  });

  test('refuses the reader identity on mate-sandbox', () => {
    refused(
      declared({
        ...investigator,
        sandbox: { network: 'mate-sandbox', spares: false },
      }),
      'investigator',
    );
  });

  test('refuses spares on a profile whose pod is not the default one', () => {
    refused(
      declared({
        ...investigator,
        sandbox: { network: 'mate-sandbox-reader', spares: true },
      }),
      'investigator',
    );
  });
});

describe('the declared profiles', () => {
  test('operator holds every grant, and investigator only the reader identity', () => {
    expect(operator.grants).toEqual({
      kube: 'admin',
      github: true,
      ssh: true,
      talos: true,
      kthxSites: true,
      switchboard: true,
      vault: true,
    });
    expect(investigator.grants).toEqual({
      kube: 'reader',
      github: false,
      ssh: false,
      talos: false,
      kthxSites: false,
      switchboard: false,
      vault: false,
    });
  });

  test('investigator lists explicitly granted weather tools and no kthx tool', () => {
    expect(lists(investigator, 'weather_forecast')).toBe(false);
    const granted = reader({});
    expect(lists(investigator, 'kthx_deleteApp')).toBe(false);
    expect(lists(granted, 'weather_forecast')).toBe(true);
    expect(lists(granted, 'kthx_deleteApp')).toBe(false);
    expect(lists(investigator, 'bash')).toBe(true);
    expect(lists(operator, 'kthx_deleteApp')).toBe(true);
  });

  test('operator lists wake and investigator does not', () => {
    expect(lists(operator, 'wake')).toBe(true);
    expect(lists(investigator, 'wake')).toBe(false);
  });

  test('retention sweeps only the profiles with the default grants', () => {
    expect(sweepable(PROFILES, 'operator')).toEqual(['operator']);
  });
});

describe('grantsWithin', () => {
  const none: Grants = {
    kube: null,
    github: false,
    ssh: false,
    talos: false,
    kthxSites: false,
    switchboard: false,
    vault: false,
  };

  test('kube reaches admin over reader over none', () => {
    const kube = (k: Grants['kube']): Grants => ({ ...none, kube: k });
    expect(grantsWithin(kube('reader'), kube('admin'))).toBe(true);
    expect(grantsWithin(kube(null), kube('reader'))).toBe(true);
    expect(grantsWithin(kube('admin'), kube('admin'))).toBe(true);
    expect(grantsWithin(kube('admin'), kube('reader'))).toBe(false);
    expect(grantsWithin(kube('reader'), kube(null))).toBe(false);
  });

  test('each true needs a true above it, and a false fits under anything', () => {
    for (const flag of [
      'github',
      'ssh',
      'talos',
      'kthxSites',
      'switchboard',
      'vault',
    ] as const) {
      const on: Grants = { ...none, [flag]: true };
      expect(grantsWithin(on, none)).toBe(false);
      expect(grantsWithin(on, on)).toBe(true);
      expect(grantsWithin(none, on)).toBe(true);
    }
  });

  test('investigator fits under operator, and not the other way', () => {
    expect(grantsWithin(investigator.grants, operator.grants)).toBe(true);
    expect(grantsWithin(operator.grants, investigator.grants)).toBe(false);
  });

  test('a ceiling offers only the interactive profiles under it', () => {
    expect(withinCeiling(operator, PROFILES).map((p) => p.id)).toEqual([
      'operator',
      'investigator',
      'default',
      'builder',
    ]);
    expect(withinCeiling(investigator, PROFILES).map((p) => p.id)).toEqual([
      'investigator',
      'default',
    ]);
  });
});

describe('profileTag', () => {
  test.each([
    '+investigator check',
    '+investigator, check',
    '+investigator: check',
    '+Investigator check',
    '+INVESTIGATOR check',
    '+investigator\u2014check',
    '\uff0binvestigator check',
  ])('reads %p', (text) => {
    expect(profileTag(text)).toEqual({ id: 'investigator', text: 'check' });
  });

  test.each([
    ["+investigator's view", 'investigator'],
    ['+Nope x', 'nope'],
    ['+LGTM', 'lgtm'],
    ['+investigatorx', 'investigatorx'],
  ])('reads %p as +%s, so a mistake is refused', (text, id) => {
    expect(profileTag(text)?.id).toBe(id);
  });

  test.each(['+1 nice', 'c++ thing', 'can you +investigator check'])(
    'reads no tag in %p',
    (text) => {
      expect(profileTag(text)).toBeNull();
    },
  );
});

describe('strayTag', () => {
  const ids = [...PROFILES.keys()];

  test.each([
    'can you +investigator check',
    'can you +Investigator check',
    '(+investigator) check',
    'can you \uff0binvestigator check',
  ])('finds a declared tag that is not the first word in %p', (text) => {
    expect(strayTag(text, ids)).toBe('investigator');
  });

  test.each(['c++ thing', '+investigatorx', 'a+investigator'])(
    'finds none in %p',
    (text) => {
      expect(strayTag(text, ids)).toBeNull();
    },
  );
});

describe('the preambles', () => {
  test('operator preamble scopes workspace and credential guidance', () => {
    const text = deploymentPreamble('Slack', {
      ...OPTIONS,
      effectiveGrants: operator.grants,
    });
    expect(text).toContain('answering in a Slack thread');
    expect(text).toContain('checked out at /workspace at `main`');
    expect(text).toContain(
      'background processes and turn credentials expire at turn end',
    );
    expect(text).toContain('inspect its effects before retrying');
    expect(text).toContain('Nix builds run in CI');
    expect(text).toContain('docs/runbooks/query-grafana-as-mate.md');
    expect(text).toContain('Talos credentials are read-only');
    const noWorkspace = deploymentPreamble('Slack', {
      ...OPTIONS,
      hasWorkspace: false,
      effectiveGrants: operator.grants,
    });
    expect(noWorkspace).toBe('You are answering in a Slack thread.');
    const noGrants = deploymentPreamble('Slack', OPTIONS);
    expect(noGrants).not.toContain('Talos credentials');
    expect(noGrants).not.toContain('Grafana');
  });

  test('investigator asks for read-only evidence and scopes Kubernetes guidance to the reader', () => {
    const text = readOnlyPreamble('Discord', {
      ...OPTIONS,
      effectiveGrants: investigator.grants,
    });
    expect(text).toContain('in a Discord thread');
    expect(text).toContain('do not make the change');
    expect(text).toContain('not read Secrets, exec, or port-forward');
    expect(text).toContain('Alertmanager or Prometheus service proxy');
    expect(text).not.toContain('Commit and push');
    expect(text).not.toContain('kthx_');
    expect(readOnlyPreamble('Discord', OPTIONS)).not.toContain(
      'Kubernetes reader',
    );
  });

  test.each([
    ['operator', deploymentPreamble],
    ['investigator', readOnlyPreamble],
  ])('%s leaves the identity to the persona', (_, preamble) => {
    expect(preamble('Slack', OPTIONS)).not.toContain('You are Crew');
  });
});

describe('the overrides', () => {
  test('operator authorization names the GitHub actor and bounds merge and apply', () => {
    for (const login of [null, 'jonpulsifer[bot]', 'my-bot[bot]']) {
      const text = operator.overrides(operator.grants, login);
      expect(text).toContain(
        `merge PRs you opened as ${login ?? 'the configured GitHub App'} after required checks pass and no review blocks them`,
      );
      expect(text).toContain(
        '`atlantis apply` on a PR you opened only after reading its plan',
      );
      expect(text).toContain(
        'A task restriction against merging or applying takes precedence',
      );
    }
  });

  test('claims no GitHub authorization without a GitHub grant', () => {
    const text = operator.overrides({ ...operator.grants, github: false });
    expect(text).not.toContain('Project authorization');
    expect(text).not.toContain('merge PRs');
    expect(text).not.toContain('`atlantis apply`');
    expect(text).toContain('run tofu apply against remote state');
    expect(text).toContain('Durable infrastructure changes go through Git');
  });

  test('effective grants drop what config leaves out', () => {
    const none = {
      github: false,
      vault: false,
      kube: { admin: false, reader: false },
    };
    expect(effectiveGrants(operator.grants, none)).toEqual({
      ...operator.grants,
      github: false,
      vault: false,
      kube: null,
    });
    expect(
      effectiveGrants(investigator.grants, {
        ...none,
        kube: { admin: false, reader: true },
      }),
    ).toEqual(investigator.grants);
    expect(
      effectiveGrants(investigator.grants, {
        github: true,
        vault: true,
        kube: { admin: true, reader: false },
      }),
    ).toEqual({ ...investigator.grants, kube: null });
  });

  test("investigator's grant nothing", () => {
    const text = investigator.overrides(investigator.grants);
    expect(text).toContain('Operate read-only');
    expect(text).toContain(
      'Do not change files, create worktrees, or modify live state',
    );
    expect(text).not.toContain('jonpulsifer[bot]');
    expect(text).not.toContain('atlantis apply');
    expect(text).not.toContain('cluster-admin');
  });
});

describe('responder', () => {
  const responder = PROFILES.get('responder') as Profile;

  test('is investigator on a trusted trigger, released when its turn ends', () => {
    expect(responder.mode).toBe('job');
    expect(responder.grants).toEqual(investigator.grants);
    expect(responder.sandbox).toEqual(investigator.sandbox);
    expect(responder.tools).toEqual({
      ...investigator.tools,
      subagents: false,
      handoff: false,
      worktree: false,
    });
    expect(lists(responder, 'subagent_run')).toBe(false);
    expect(lists(responder, 'handoff')).toBe(false);
    expect(lists(responder, 'worktree')).toBe(false);
    expect(responder.overrides(responder.grants)).toBe(
      investigator.overrides(investigator.grants),
    );
    expect(responder.budget).toEqual({
      turnMinutes: 20,
      turnsPerThread: 10,
      turnsPerDay: 30,
    });
    expect(lists(responder, 'wake')).toBe(false);
    expect(sweepable(PROFILES, 'operator')).not.toContain('responder');
  });

  test('its preamble keeps the read-only guidance and starts from the alert', () => {
    const context = { ...OPTIONS, effectiveGrants: responder.grants };
    const text = responder.preamble('Slack', context);
    expect(text).toStartWith(readOnlyPreamble('Slack', context));
    expect(text).toContain('Start from the alert rule and its description');
    expect(text).toContain(
      'Check whether it still fires, and report what owns the fix',
    );
    expect(text).toContain('worker is released at turn end');
  });
});

describe('dreamer', () => {
  const dreamer = PROFILES.get('dreamer') as Profile;

  test('is a read-only job with recall tools and its own budget', () => {
    expect(dreamer.mode).toBe('job');
    expect(dreamer.grants).toEqual({
      kube: null,
      github: false,
      ssh: false,
      talos: false,
      kthxSites: false,
      switchboard: false,
      vault: false,
    });
    expect(dreamer.sandbox).toEqual({
      network: 'mate-sandbox-reader',
      spares: false,
    });
    expect(dreamer.tools).toEqual({
      base: ['read'],
      mcp: [],
      wake: false,
      recall: true,
    });
    expect(dreamer.budget).toEqual({
      turnMinutes: 30,
      turnsPerThread: 5,
      turnsPerDay: 5,
    });
    expect(lists(dreamer, 'recall_threads')).toBe(true);
    expect(lists(dreamer, 'recall_thread')).toBe(true);
    expect(lists(dreamer, 'wake')).toBe(false);
    expect(lists(dreamer, 'weather_forecast')).toBe(false);
    expect(sweepable(PROFILES, 'operator')).not.toContain('dreamer');
  });

  test('operator lists the recall tools and the other profiles do not', () => {
    expect(lists(operator, 'recall_thread')).toBe(true);
    expect(lists(investigator, 'recall_threads')).toBe(false);
    expect(lists(PROFILES.get('responder') as Profile, 'recall_thread')).toBe(
      false,
    );
  });

  test('subagent, handoff, and worktree tool listings follow profile capabilities', () => {
    const def = PROFILES.get('default') as Profile;
    const builder = PROFILES.get('builder') as Profile;
    const dreamer = PROFILES.get('dreamer') as Profile;

    for (const tool of [
      'subagent_run',
      'subagent_spawn',
      'subagent_message',
      'subagent_wait',
      'subagent_manage',
      'worktree',
      'handoff',
    ]) {
      expect(lists(operator, tool)).toBe(true);
    }

    for (const ro of [investigator, def]) {
      expect(lists(ro, 'subagent_run')).toBe(true);
      expect(lists(ro, 'subagent_spawn')).toBe(true);
      expect(lists(ro, 'handoff')).toBe(true);
      expect(lists(ro, 'worktree')).toBe(false);
    }

    for (const none of [responder, dreamer, builder]) {
      expect(lists(none, 'subagent_run')).toBe(false);
      expect(lists(none, 'handoff')).toBe(false);
      expect(lists(none, 'worktree')).toBe(false);
    }
  });

  test('its preamble asks for reviewable lessons without workspace guidance', () => {
    const text = dreamer.preamble('Slack', OPTIONS);
    expect(text).toContain('reviewing past threads in a Slack thread');
    expect(text).toContain(
      'Propose lessons for the owner to review and save in the web app',
    );
    expect(text).not.toContain(OPTIONS.workspace);
    expect(text).not.toContain('kubectl');
  });

  test('its overrides keep changes in owner review', () => {
    expect(dreamer.overrides(dreamer.grants)).toContain('Do not edit files');
    expect(dreamer.overrides(dreamer.grants)).toContain(
      'or save shared memory',
    );
  });
});
