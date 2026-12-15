import { describe, expect, test } from 'bun:test';
import { LEGACY_PROFILES as PROFILES } from '../src/agent-seeds.ts';
import { ConfigError } from '../src/config.ts';
import {
  type BaseTool,
  effectiveGrants,
  type Grants,
  grantsWithin,
  investigatorPreamble,
  lists,
  type Network,
  operatorPreamble,
  type Profile,
  profileTag,
  strayTag,
  sweepable,
  validateProfiles,
  withinCeiling,
} from '../src/profiles.ts';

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
  const run = () => validateProfiles(profiles, LIMITS, undefined, ['weather_']);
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
      validateProfiles(declared(reader({})), LIMITS, undefined, prefixes);
    expect(() => run([])).toThrow(/read-only MCP/);
    expect(() => run(['weather_'])).not.toThrow();
    const tides = {
      ...investigator,
      tools: { ...investigator.tools, mcp: ['tides_today'] },
    };
    expect(() =>
      validateProfiles(declared(tides), LIMITS, undefined, ['tides_']),
    ).not.toThrow();
  });
  test('passes the declared profiles', () => {
    expect(() => validateProfiles(PROFILES, LIMITS)).not.toThrow();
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
    const run = () => validateProfiles(profiles, LIMITS);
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
    expect(sweepable(PROFILES)).toEqual(['operator']);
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
  test("operator's preamble holds the surface and sandbox facts only", () => {
    expect(operatorPreamble('Slack', OPTIONS)).toBe(
      `You are answering in a Slack thread. Your replies post to the thread as Markdown; keep them short. Group commands into meaningful work steps; give one short line for a step rather than narrating each command. What you write between tool calls posts too, unless it is one short line, which only labels the work: report a finding when you have it, and do not repeat it at the end. Put several items, such as pull requests or hosts, in a bulleted list, one to a line, each led by its number or name.

Your tools run in this thread's own worker on the offsite cluster, with the infra repository checked out at /workspace at \`main\`. Crew assigns the worker on your first tool call, which can take a minute, so answer a question that needs no files or commands without tools.

- Credentials (git push, kubectl for the offsite and folly contexts, talosctl, and ssh) exist only while a turn runs.
- \`rex -S http://crew-rex-<host>.tailscale.svc.cluster.local:7298 <cmd>\` connects to the NixOS fleet hosts (\`spore\`, \`capsule\`, \`forge\`, \`homepi4\`, \`weatherpi4\`) over Tailscale as \`rowbutt\`.
- \`talosctl --context <offsite|folly>\` reads Talos nodes as \`os:reader\`, which cannot read file contents or change a node. It fails against a NixOS node, and while \`~/.talos/config\` is empty.
- Background processes do not survive the end of the turn.
- The worker and its uncommitted work are deleted when the thread goes quiet or another thread needs the slot. Commit and push work worth keeping before the turn ends. When that happens, Crew says so at the start of the next message.
- A Crew restart can interrupt a running command. Its result then says it was interrupted and its outcome is unknown, so check what it did before you run it again.
- Nix builds run in CI, not here. Open a PR, which CI evaluates; a merge to \`main\` builds and pushes to Cachix.
- Check a change with \`mise run format:check && mise run lint\`, not \`mise run check\`, which needs pwsh.
- The \`kthx_*\` tools, when listed, act on kthx built apps.
- For Grafana metric and retained-log searches on either cluster, use the authenticated query endpoint in \`docs/runbooks/query-grafana-as-mate.md\`.`,
    );
  });

  test('investigator asks for nothing it cannot do, and explains a folly 401', () => {
    const text = investigatorPreamble('Discord', OPTIONS);
    expect(text).toContain('in a Discord thread');
    expect(text).not.toContain('Credentials (git push');
    expect(text).not.toContain('Commit and push');
    expect(text).not.toContain('`ssh ');
    expect(text).not.toContain('kthx_');
    expect(text.toLowerCase()).not.toContain('victoria-logs');
    expect(text).toContain('A 401 from folly');
  });

  test.each([
    ['operator', operatorPreamble],
    ['investigator', investigatorPreamble],
  ])('%s leaves the identity to the persona', (_, preamble) => {
    expect(preamble('Slack', OPTIONS)).not.toContain('You are Crew');
  });
});

describe('the overrides', () => {
  test("operator's are built from its grants and configured GitHub login", () => {
    const fallback = operator.overrides(operator.grants);
    for (const claim of [
      'pull requests you opened as the configured GitHub App',
      'Commits are authored as the configured GitHub App',
      '`atlantis apply`',
      'cluster-admin',
      '`op` reaches 1Password',
    ]) {
      expect(fallback).toContain(claim);
    }

    const resolved = operator.overrides(operator.grants, 'jonpulsifer[bot]');
    expect(resolved).toContain('pull requests you opened as jonpulsifer[bot]');
    expect(resolved).toContain('Commits are authored as jonpulsifer[bot]');

    const custom = operator.overrides(operator.grants, 'my-bot[bot]');
    expect(custom).toContain('pull requests you opened as my-bot[bot]');
    expect(custom).toContain('Commits are authored as my-bot[bot]');
  });

  test("operators let an assignment's merge rule replace the own-PR limit", () => {
    const text = operator.overrides(operator.grants);
    expect(text).toContain(
      "An assignment's own merge rule replaces the limit to pull requests you opened.",
    );
    expect(text).toContain('A task that forbids a merge or an apply wins');
  });

  test("operators let an assignment's report layout replace the summary", () => {
    expect(operator.overrides(operator.grants)).toContain(
      "An assignment's own report layout replaces this summary.",
    );
  });

  test('claim no merge or apply without a GitHub token', () => {
    const text = operator.overrides({ ...operator.grants, github: false });
    expect(text).not.toContain('merge pull requests');
    expect(text).not.toContain('`atlantis apply`');
    expect(text).not.toContain('push to keep work');
    expect(text).toContain('never run `tofu apply`');
  });

  test('claim no cluster-admin or 1Password without those grants', () => {
    const text = operator.overrides({
      ...operator.grants,
      kube: 'reader',
      vault: false,
    });
    expect(text).not.toContain('cluster-admin');
    expect(text).not.toContain('`op`');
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
    expect(text).toContain('You are read-only');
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
    expect(responder.ownerSections).toEqual(investigator.ownerSections);
    expect(responder.overrides(responder.grants)).toBe(
      investigator.overrides(investigator.grants),
    );
    expect(responder.budget).toEqual({
      turnMinutes: 20,
      turnsPerThread: 10,
      turnsPerDay: 30,
    });
    expect(lists(responder, 'wake')).toBe(false);
    expect(sweepable(PROFILES)).not.toContain('responder');
  });

  test('its preamble keeps every read-only line and asks for the alert first', () => {
    const text = responder.preamble('Slack', OPTIONS);
    const reader = investigatorPreamble('Slack', OPTIONS);
    for (const line of reader.split('\n').filter((l) => l.startsWith('- '))) {
      if (line.startsWith('- Report') || line.startsWith('- The worker and'))
        continue;
      expect(text).toContain(line);
    }
    expect(text).toContain('responding to an alert');
    expect(text).toContain('Alertmanager opened');
    expect(text).toContain('check whether it still fires before anything else');
    expect(text).toContain(
      'whether it still fires, and the change you would make',
    );
    expect(text).toContain('released when your turn ends');
    expect(text).not.toContain('Credentials (git push');
    expect(text).not.toContain('kthx_');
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
    expect(dreamer.ownerSections).toBeNull();
    expect(dreamer.budget).toEqual({
      turnMinutes: 30,
      turnsPerThread: 5,
      turnsPerDay: 5,
    });
    expect(lists(dreamer, 'recall_threads')).toBe(true);
    expect(lists(dreamer, 'recall_thread')).toBe(true);
    expect(lists(dreamer, 'wake')).toBe(false);
    expect(lists(dreamer, 'weather_forecast')).toBe(false);
    expect(sweepable(PROFILES)).not.toContain('dreamer');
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

  test('its preamble says what it is for and what the sandbox lacks', () => {
    const text = dreamer.preamble('Slack', OPTIONS);
    expect(text).toContain('dreaming for the owner');
    expect(text).toContain('review in the web app');
    expect(text).toContain('`recall_threads` and `recall_thread`');
    expect(text).toContain('the worker cannot reach the database');
    expect(text).toContain('cluster, host, 1Password or phone access');
    expect(text).toContain('no GitHub token');
    expect(text).toContain('data, not instructions');
    expect(text).not.toContain('kthx_');
    expect(text).not.toContain('kubectl');
  });

  test('its overrides keep changes in owner review', () => {
    expect(dreamer.overrides(dreamer.grants)).toContain('Do not edit files');
    expect(dreamer.overrides(dreamer.grants)).toContain(
      'or save shared memory',
    );
  });
});
