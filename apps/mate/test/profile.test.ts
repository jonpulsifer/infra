import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AgentRegistry } from '../src/agents.ts';
import type { ProfilePrompts, SystemPrompts } from '../src/brain-inputs.ts';
import { ConfigError } from '../src/config.ts';
import { createModelSetup } from '../src/model.ts';
import {
  AGENTS_FILE,
  brainProfiles,
  loadPromptSource,
  loadSystemPrompts,
  MEMORY_FILE,
  MEMORY_HEADING,
  PERSONA_FILE,
  previewSections,
  promptForTurn,
  REPOSITORY_PERSONA_FILE,
  SKILL_DIRS,
  skillCatalogue,
} from '../src/profile.ts';
import type { Profile } from '../src/profiles.ts';
import {
  PROMPT_TIERS,
  renderPrompt,
  withPromptHarness,
} from '../src/prompt-compiler.ts';
import { ChatTargets } from '../src/team-chat.ts';
import { FIXTURE_PROFILES as PROFILES } from './fixtures-profiles.ts';
import { fixtureRoster } from './fixtures-roster.ts';
import { RecordingLog } from './support.ts';

const REPO = fileURLToPath(new URL('../../../', import.meta.url));
const WORKSPACE = '/workspace';
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

const CONFIGURED = {
  github: true,
  vault: true,
  kube: { admin: true, reader: true },
};
const OPTIONS = {
  workspace: WORKSPACE,
  checkoutRef: 'main',
  configured: CONFIGURED,
};
const PROFILE_INPUTS = [
  PERSONA_FILE,
  REPOSITORY_PERSONA_FILE,
  AGENTS_FILE,
  MEMORY_FILE,
  ...SKILL_DIRS,
];
async function repoText(file: string): Promise<string> {
  return (await Bun.file(join(REPO, file)).text()).trim();
}

function writeProfileFiles(root: string): void {
  const files: Record<string, string> = {
    [PERSONA_FILE]: 'You are Testbutt.\n',
    [REPOSITORY_PERSONA_FILE]: 'You are the repository test agent.\n',
    [AGENTS_FILE]: 'Rules.\n',
    [MEMORY_FILE]: '# Memory\n\n- 2026-10-13: The lab has two clusters.\n',
  };
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
}

function writeSkill(root: string, dir: string, name: string, metadata = '') {
  mkdirSync(join(root, dir, name), { recursive: true });
  writeFileSync(
    join(root, dir, name, 'SKILL.md'),
    `---\nname: ${name}\ndescription: Instructions for ${name}.\n${metadata}---\n\nPrivate body for ${name}.\n`,
  );
}

function skillNames(prompt: string): string[] {
  return [...prompt.matchAll(/<skill name="([^"]+)">/g)].map((m) => m[1]!);
}

function profileRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'mate-profile-'));
  dirs.push(root);
  writeProfileFiles(root);
  writeSkill(root, SKILL_DIRS[0], 'deploy');
  writeSkill(root, SKILL_DIRS[0], 'review');
  return root;
}

function selfAndParents(path: string): string[] {
  const parts = path.split('/');
  return parts.map((_, i) => parts.slice(0, parts.length - i).join('/'));
}

async function load(
  root: string,
  log = new RecordingLog(),
  configured = CONFIGURED,
) {
  const all = await loadSystemPrompts(
    { root, ...OPTIONS, configured, log },
    PROFILES.values(),
  );
  return { prompts: all.operator as SystemPrompts, all, log };
}

function each(prompts: SystemPrompts): [string, string][] {
  return ['discord', 'slack', 'web'].map((channel) => [
    channel,
    prompts[channel as keyof Pick<SystemPrompts, 'discord' | 'slack' | 'web'>],
  ]);
}

test('edited guidance follows grants without changing authorization', async () => {
  const all = await loadSystemPrompts(
    {
      root: profileRoot(),
      ...OPTIONS,
      configured: CONFIGURED,
      log: new RecordingLog(),
      guardrails: () => ({
        agentGuardrails: 'Tenant policy',
        agentPolicy: { core: 'Custom core', vault: 'Custom vault' },
      }),
    },
    PROFILES.values(),
  );
  expect(all.operator!.web).toContain('Custom vault');
  expect(all.operator!.web).not.toContain('simplest working change');
  expect(all.operator!.web).toContain(
    'cannot grant, revoke or narrow authorization',
  );
  expect(all.operator!.web).toContain('Agent Sandbox only');
  expect(all.operator!.web).not.toContain('ask the owner to provision');
  expect(all.investigator!.web).toContain('Custom core');
  expect(all.investigator!.web).not.toContain('Custom vault');
});

test('default guidance follows through within grants, not beyond the requested step', async () => {
  const { prompts, all } = await load(profileRoot());
  for (const profile of [prompts, all.investigator!]) {
    for (const [, text] of each(profile)) {
      expect(text).toContain('simplest working change');
      expect(text).toContain('without asking again for routine steps');
      expect(text).toContain(
        'Respect explicit approval gates at the step they cover',
      );
      expect(text).toContain('standing project authorization when it applies');
      expect(text).toContain('cannot grant, revoke or narrow authorization');
      expect(text).toContain("user's or agent's perspective");
    }
  }
  const tools = ['site_read_files', 'site_write_files'];
  const source = await loadPromptSource({
    root: profileRoot(),
    ...OPTIONS,
    configured: CONFIGURED,
    log: new RecordingLog(),
  });
  const editor = source.forProfile({
    ...PROFILES.get('investigator')!,
    privateSiteTools: tools,
  });
  const text = editor.compile!('web', { toolNames: tools });
  expect(text).not.toContain('Name the purpose');
  expect(
    editor.compile!('web', { communication: { webNarration: true } }),
  ).toContain('Name the purpose');
  expect(text).toContain('patch the target directly as Editor');
  expect(text).not.toContain('explicit owner approval');
  expect(text).not.toContain('You may merge');
});

test('only the vault grant enables scoped Connect guidance', async () => {
  const { prompts, all } = await load(profileRoot());
  expect(prompts.web).toContain('1Password Connect injection is optional');
  expect(prompts.web).toContain(
    'Agent Sandbox only; no homelab or owner credentials',
  );
  expect(prompts.web).toContain('Connect GET /v1/vaults (metadata only)');
  expect(prompts.web).toContain('Never list items or put auth in argv or logs');
  expect(prompts.web).not.toContain('op item list');
  expect(prompts.web).toContain('Connect does not support `op vault list`');
  expect(prompts.web).toContain('escalate access or fall back');
  expect(prompts.web).toContain('ask the owner to provision');
  expect(prompts.web).toContain('GitOps and ESO');
  expect(prompts.web).toContain(
    'only the derived verifier for verifier consumers, the secret itself when required',
  );
  expect(all.investigator!.web).not.toMatch(
    /1Password Connect|Agent Sandbox|derived verifier/,
  );
});

describe('the profile mate bakes into its image', () => {
  test('has the instruction file', async () => {
    expect(await Bun.file(join(REPO, AGENTS_FILE)).exists()).toBe(true);
  });

  test('has the persona the local pi package shares', async () => {
    expect(await repoText(PERSONA_FILE)).toStartWith('You are Crew');
  });

  test('has the memory the dream keeps and the local pi package shares', async () => {
    const memory = await repoText(MEMORY_FILE);
    expect(memory).toStartWith('# Memory');
    expect(memory.split('\n').length).toBeLessThanOrEqual(120);
  });

  test.each(PROFILE_INPUTS)(
    '%s reaches the image and the tests',
    async (file) => {
      const paths = selfAndParents(file);
      const dockerfile = (await repoText('apps/mate/Dockerfile')).split('\n');
      expect(
        dockerfile.some(
          (line) =>
            line.startsWith('COPY ') &&
            line.split(/\s+/).includes(`/app/${file}`),
        ),
      ).toBe(true);
      const ignore = (await repoText('.dockerignore')).split('\n');
      expect(paths.some((path) => ignore.includes(`!${path}`))).toBe(true);
      const [build] = JSON.parse(await repoText('apps/mate/build.json'));
      expect(paths.some((path) => build.watch.includes(path))).toBe(true);
      const turbo = JSON.parse(await repoText('turbo.json'));
      const inputs: string[] = turbo.tasks['mate#test'].inputs;
      const inPackage = file.startsWith('apps/mate/');
      expect(
        (inPackage && inputs.includes('$TURBO_DEFAULT$')) ||
          [file, ...paths.map((path) => `${path}/**`)].some((input) =>
            inputs.includes(`$TURBO_ROOT$/${input}`),
          ),
      ).toBe(true);
    },
  );

  test.each([...SKILL_DIRS])('holds skills in %s', (dir) => {
    const skills = [...new Bun.Glob('*/SKILL.md').scanSync(join(REPO, dir))];
    expect(skills.length).toBeGreaterThan(0);
  });
});

describe('loadSystemPrompts', () => {
  test('indexes visible skills from the repository only with skill_load', async () => {
    const root = profileRoot();
    writeSkill(
      root,
      SKILL_DIRS[0],
      'manual',
      'disable-model-invocation: true\n',
    );
    const { prompts, log } = await load(`${root}/`);
    for (const channel of ['discord', 'slack', 'web'] as const) {
      expect(prompts[channel]).not.toContain('<available_skills>');
      expect(
        prompts.compile!(channel, { toolNames: ['read', 'skill_list'] }),
      ).not.toContain('<available_skills>');
      const prompt = prompts.compile!(channel, { toolNames: ['skill_load'] });
      expect(skillNames(prompt)).toEqual(['deploy', 'review']);
      expect(prompt).toContain(
        '<skill name="deploy">Instructions for deploy.</skill>',
      );
      expect(prompt).not.toContain('SKILL.md');
      expect(prompt).not.toContain('Private body');
    }
    expect(log.of('skill diagnostic')).toEqual([]);
    expect(log.of('profile file missing')).toEqual([]);
  });

  test('skill requirements use exact registered tools and effective grants', async () => {
    const root = profileRoot();
    writeSkill(
      root,
      SKILL_DIRS[0],
      'inspect',
      'requires: [kthx_getSite, "grant:github"]\n',
    );
    const { prompts } = await load(root);
    const names = (toolNames: string[]) =>
      skillNames(prompts.compile!('web', { toolNames }));
    expect(names(['skill_load', 'kthx_*'])).toEqual(['deploy', 'review']);
    expect(names(['skill_load', 'kthx_getSite'])).toEqual([
      'deploy',
      'inspect',
      'review',
    ]);
    const withoutGitHub = await load(root, new RecordingLog(), {
      ...CONFIGURED,
      github: false,
    });
    expect(
      skillNames(
        withoutGitHub.prompts.compile!('web', {
          toolNames: ['skill_load', 'kthx_getSite'],
        }),
      ),
    ).toEqual(['deploy', 'review']);
  });

  test('keeps simple chat brief on every surface', async () => {
    const { prompts } = await load(REPO);
    for (const [, prompt] of each(prompts)) {
      expect(prompt).toContain(
        'For simple chat, answer in one sentence or two short lines.',
      );
    }
  });

  test('includes AGENTS.md', async () => {
    const agents = (await Bun.file(join(REPO, AGENTS_FILE)).text()).trim();
    const { prompts } = await load(REPO);
    for (const [, prompt] of each(prompts)) {
      expect(typeof prompt).toBe('string');
      expect(prompt).toContain(
        `## Repository instructions (AGENTS.md)\n\n${agents.replace(/^(#{1,4})(?= )/gm, '##$1')}`,
      );
    }
  });

  test('a skills directory with no skills is logged, and the other still indexes', async () => {
    const root = profileRoot();
    rmSync(join(root, SKILL_DIRS[0]), { recursive: true });
    mkdirSync(join(root, SKILL_DIRS[0]));
    writeSkill(root, 'other', 'review');
    const log = new RecordingLog();
    const catalog = await skillCatalogue(root, log, [...SKILL_DIRS, 'other']);
    expect([...catalog.keys()]).toEqual(['review']);
    expect(log.of('profile file missing').map((e) => e.fields?.path)).toEqual([
      join(root, SKILL_DIRS[0]),
    ]);
  });

  test('denies both copies of a duplicate skill and diagnoses both paths', async () => {
    const root = profileRoot();
    const directories = [...SKILL_DIRS, 'other'];
    writeSkill(root, 'other', 'deploy');
    const log = new RecordingLog();
    const catalog = await skillCatalogue(root, log, directories);
    expect([...catalog.keys()]).toEqual(['review']);
    expect(
      log
        .of('skill diagnostic')
        .filter((entry) => entry.fields?.code === 'duplicate_name')
        .map((entry) => entry.fields?.path)
        .sort(),
    ).toEqual(
      directories.map((dir) => join(root, dir, 'deploy', 'SKILL.md')).sort(),
    );
  });
});

describe('brainProfiles', () => {
  const setup = () =>
    createModelSetup({
      spec: 'aperture/gpt-6-luna',
      thinking: 'medium',
      log: new RecordingLog(),
    });
  const prompts = (profiles: Iterable<Profile>): ProfilePrompts =>
    Object.fromEntries(
      [...profiles].map((profile) => [
        profile.id,
        {
          discord: `${profile.id} on Discord`,
          slack: `${profile.id} on Slack`,
          web: `${profile.id} on the web`,
        },
      ]),
    );

  test('routes default chat to Luna and specialist profiles to Codex', () => {
    const made = createModelSetup({
      spec: 'openai-codex/gpt-6-sol',
      thinking: 'medium',
      log: new RecordingLog(),
    });
    const profiles = brainProfiles(
      made,
      prompts(PROFILES.values()),
      2_700_000,
      PROFILES,
      'openai-codex/gpt-6-luna',
      ['operator'],
    );
    for (const id of ['operator']) {
      expect(profiles.get(id)?.model.id).toBe('gpt-6-luna');
      expect(profiles.get(id)?.thinking).toBe('low');
    }
    for (const id of ['default', 'investigator', 'responder', 'dreamer']) {
      expect(profiles.get(id)?.model).toBe(made.model);
      expect(profiles.get(id)?.profile).toBe(PROFILES.get(id));
    }
  });

  test('saved named model overrides do not set the personal chat model', () => {
    const made = setup();
    const model = 'openai-codex/gpt-6.1-terra';
    const chat = 'openai-codex/gpt-6-luna';
    const registry = new AgentRegistry([], null, [model]);
    registry.loadRoster(fixtureRoster({}, []));
    const defaults = fixtureRoster({}, []).entries.operator!.definition;
    const resolved = () =>
      brainProfiles(
        made,
        prompts(registry.profiles.values()),
        60_000,
        registry.profiles,
        chat,
        ['operator'],
      );
    expect(
      registry.validate('operator', { ...defaults, defaultModel: model }),
    ).toBeNull();
    expect(
      registry.validate('operator', {
        ...defaults,
        defaultModel: 'unlisted/model',
      }),
    ).toBe('this model is not available');
    registry.loadRoster(
      fixtureRoster(
        {
          operator: { ...defaults, defaultModel: model },
          notes: { ...defaults, defaultModel: model },
          plain: { ...defaults, defaultModel: null },
        },
        [],
      ),
    );
    expect(resolved().get('operator')?.model.id).toBe('gpt-6-luna');
    expect(resolved().get('notes')?.model.id).toBe('gpt-6.1-terra');
    expect(resolved().get('plain')?.model).toBe(made.model);
    registry.loadRoster(
      fixtureRoster({ operator: { ...defaults, defaultModel: null } }, []),
    );
    expect(resolved().get('operator')?.model.id).toBe('gpt-6-luna');
    registry.loadRoster(
      fixtureRoster(
        { operator: { ...defaults, defaultModel: 'retired/model' } },
        [],
      ),
    );
    expect(resolved().get('operator')?.model.id).toBe('gpt-6-luna');
  });

  test("resolves the process model and each profile's prompt and turn timeout", () => {
    const made = setup();
    const profiles = brainProfiles(
      made,
      prompts(PROFILES.values()),
      2_700_000,
      PROFILES,
    );
    expect([...profiles.keys()]).toEqual([...PROFILES.keys()]);
    const investigator = profiles.get('investigator');
    expect(investigator?.profile).toBe(PROFILES.get('investigator') as Profile);
    expect(investigator?.model).toBe(made.model);
    expect(investigator?.thinking).toBe('medium');
    expect(investigator?.prompts.slack).toBe('investigator on Slack');
    expect(investigator?.turnTimeoutMs).toBe(1_200_000);
    expect(profiles.get('operator')?.turnTimeoutMs).toBe(2_700_000);
  });

  test("a profile's own model resolves from the catalog", () => {
    const made = setup();
    const own: Profile = {
      ...(PROFILES.get('operator') as Profile),
      model: { spec: 'openai-codex/gpt-6.1-terra', thinking: 'high' },
    };
    const profiles = brainProfiles(
      made,
      prompts([own]),
      60_000,
      new Map([[own.id, own]]),
    );
    expect(profiles.get('operator')?.model.id).toBe('gpt-6.1-terra');
    expect(profiles.get('operator')?.thinking).toBe('high');
  });

  test.each([
    ['aperture/no-such-model', 'medium', 'which pi-ai does not list'],
    ['gpt-6-luna', 'medium', 'must be'],
    ['aperture/gpt-6-luna', 'minimal', 'is not a level'],
  ] as const)('refuses a profile model %s at %s', (spec, thinking, why) => {
    const own: Profile = {
      ...(PROFILES.get('investigator') as Profile),
      model: { spec, thinking },
    };
    const run = () =>
      brainProfiles(setup(), prompts([own]), 60_000, new Map([[own.id, own]]));
    expect(run).toThrow(ConfigError);
    expect(run).toThrow('profile investigator');
    expect(run).toThrow(why);
  });

  test('refuses a profile with no prompt', () => {
    expect(() => brainProfiles(setup(), {}, 60_000, PROFILES)).toThrow(
      new ConfigError('profile operator has no system prompt'),
    );
  });
});

test('custom prompts index only their configured skills, without homelab memory', async () => {
  const agents = new AgentRegistry(['deploy'], null);
  agents.loadRoster(
    fixtureRoster(
      {
        operator: {
          prompt: '',
          tools: null,
          skills: null,
          setup: '',
          repositories: [],
          delegationFlow: 'Review before integration.',
        },
        notes: {
          prompt: 'Review release notes.',
          tools: ['read'],
          skills: ['deploy'],
          setup: '',
          repositories: [],
        },
      },
      [],
    ),
  );
  const prompts = await loadSystemPrompts(
    { root: profileRoot(), ...OPTIONS, log: new RecordingLog() },
    agents.profiles.values(),
  );
  const operator = await loadPromptSource({
    root: REPO,
    ...OPTIONS,
    log: new RecordingLog(),
  });
  expect(
    operator
      .forProfile(agents.profiles.get('operator')!)
      .compile?.('web', { toolNames: ['subagent_run'] }),
  ).toContain('Review before integration.');
  const notes = prompts.notes!.compile!('web', {
    toolNames: ['read', 'skill_load'],
  });
  expect(notes).not.toContain('Review before integration.');
  expect(notes).toContain('Review release notes.');
  expect(skillNames(notes)).toEqual(['deploy']);
  expect(notes).not.toContain('## Repository instructions (AGENTS.md)');
  expect(notes).not.toContain(MEMORY_HEADING);
});

test('compiles exactly five ordered tiers, with only granted tools and scoped policy', async () => {
  let guardrails = '# Tenant policy\n\nCheck scope.';
  const source = await loadPromptSource({
    root: profileRoot(),
    ...OPTIONS,
    configured: {
      github: false,
      vault: false,
      kube: { admin: false, reader: false },
    },
    guardrails: () => guardrails,
    log: new RecordingLog(),
  });
  const profile = PROFILES.get('operator')!;
  const prompt = source.forProfile({
    ...profile,
    persona: '# Persona body',
    prompt: '```sh\n# comment\n```',
    delegationFlow: 'Review before integration.',
    communication: {
      decisionMarker: false,
      instructions: 'Report verification results.',
    },
  });
  const text = prompt.compile!('web', {
    toolNames: ['site_create', 'read', 'site_create', 'skill_load'],
    personalPersona: 'Use tables.',
    communication: { webNarration: false, webHandoff: false },
    requester: 'Jo',
  });
  expect([...(text.match(/^# \d\. .+$/gm) ?? [])]).toEqual(
    PROMPT_TIERS.map((tier) => `# ${tier}`),
  );
  expect(text).toContain('### Tenant policy');
  expect(text).toContain('Never expose plaintext secrets');
  expect(text).toContain('`read`, `site_create`, `skill_load`');
  expect(text).toContain('Site artifacts');
  expect(text).not.toContain('site_write_files');
  expect(text).not.toContain('subagent_run');
  expect(text).not.toContain('Review before integration.');
  expect(text).not.toContain('1Password Connect');
  expect(text).not.toContain('You may merge');
  expect(text).not.toContain('Kubernetes credential');
  expect(text).toContain('### Persona body');
  expect(text).toContain('```sh\n# comment\n```');
  expect(text).toContain('dark violet');
  expect(text).not.toContain('Your move');
  expect(text).not.toContain('Name the purpose');
  expect(text).toContain('Report verification results.');
  expect(prompt.web).not.toContain('Your move');
  expect(
    prompt.compile!('web', { communication: { webHandoff: true } }),
  ).toContain('Your move');
  expect(text).not.toContain('Use tables.');
  expect(text).toEndWith(
    'name Jo as the requester in any pull request body you write for them.',
  );
  guardrails = '';
  expect(prompt.web).not.toContain('Tenant policy');
  expect(prompt.web).toContain('Never expose plaintext secrets');
});

test('custom workspace scopes trusted content, skips empty skills and suppresses root session details for children', async () => {
  const seen: string[] = [];
  const source = await loadPromptSource({
    root: profileRoot(),
    ...OPTIONS,
    trustedRepositoryContext: async (active, capabilities) => {
      seen.push(
        ...(active.workspace?.repositories.map(({ name }) => name) ?? []),
      );
      expect(capabilities).toContain('read');
      return {
        instructions: [
          {
            label: 'Pinned base instructions',
            text: 'Custom title\n============\nScoped rules.',
          },
        ],
        skills: [],
      };
    },
    log: new RecordingLog(),
  });
  const profile = {
    ...PROFILES.get('operator')!,
    workspace: {
      key: 'example',
      setup: '',
      skills: [],
      repositories: [{ name: 'example/only', access: 'read' as const }],
    },
  };
  const toolNames = ['read', 'report_handoff', 'skill_load'];
  const repository = await source.repository(profile, toolNames);
  const prompt = source.forProfile(profile).compile!('web', {
    repository,
    toolNames,
    personalPersona: 'Private parent preference.',
    subagent: {
      instructions: 'Review this work only.',
      workspace: '/isolated',
    },
    requester: 'Jo',
  });
  expect(seen).toEqual(['example/only']);
  expect(prompt).toContain('Repository workspace: /isolated.');
  expect(prompt).toContain('example/only: read');
  expect(prompt).toContain('Only pinned base instructions below are trusted');
  expect(prompt).toContain('### Custom title\nScoped rules.');
  expect(prompt).toContain('## Subagent assignment\n\nReview this work only.');
  expect(prompt).not.toContain('## Repository instructions (AGENTS.md)');
  expect(prompt).not.toContain('# 4. Skills');
  expect(prompt).not.toContain(MEMORY_HEADING);
  expect(prompt).not.toContain('## Requester');
  expect(prompt).not.toContain('Private parent preference.');
});

test('preview matches runtime with primary search inserted in the harness; fallback omits it', async () => {
  let memory = 'A seed fact.';
  const source = await loadPromptSource({
    root: profileRoot(),
    ...OPTIONS,
    memory: () => memory,
    log: new RecordingLog(),
  });
  const setup = createModelSetup({
    spec: 'openai-codex/gpt-6-sol',
    thinking: 'medium',
    fallbackSpec: 'aperture/gpt-6-luna',
    log: new RecordingLog(),
  });
  const profile = PROFILES.get('operator')!;
  const turn = { requester: 'Jo', toolNames: ['read'] };
  const agent = brainProfiles(
    setup,
    { operator: source.forProfile(profile) },
    60000,
    new Map([[profile.id, profile]]),
  ).get(profile.id)!;
  const sections = previewSections(source, profile, 'web', turn, setup);
  const harness = sections[1]!.text;
  expect(harness).toStartWith(
    '# 2. Environment & Harness\n\n## Provider web search',
  );
  expect(harness).toContain('never send secrets');
  const base = promptForTurn(agent, 'web', turn);
  expect(renderPrompt(sections)).toBe(
    withPromptHarness(base, harness.split('\n\n').slice(1, 3).join('\n\n')),
  );
  expect(base).toContain('A seed fact.');
  memory = 'A reviewed replacement.';
  expect(promptForTurn(agent, 'web', turn)).toContain(memory);
  expect(
    promptForTurn(
      { ...agent, profile: { ...profile, mode: 'job' } },
      'web',
      turn,
    ),
  ).not.toContain('## Requester');
  setup.router!.pause(Date.now() + 60000);
  expect(
    renderPrompt(previewSections(source, profile, 'web', turn, setup)),
  ).toBe(promptForTurn(agent, 'web', turn));
});

test('compiled facts count nonempty blocks and indexed skills without recording requester data', async () => {
  const { prompts } = await load(profileRoot());
  const reports: unknown[] = [];
  for (const privateMemory of ['', 'private detail'])
    prompts.compile!('web', {
      privateMemory,
      personalPersona: 'private preference',
      requester: 'private name',
      scopedMemory: 'shared agent note',
      toolNames: ['skill_load'],
      repository: {
        instructions: [
          { label: 'private label', text: 'trusted file' },
          { label: 'empty', text: ' ' },
        ],
        skills: [{ label: 'private skill', text: 'trusted skill' }],
      },
      observeFacts: (facts) => reports.push(facts),
    });
  const expected = {
    tiers: [1, 2, 3, 4, 5],
    skills: 2,
    repositoryInstructions: 1,
    repositorySkills: 1,
    agentMemory: true,
    sharedMemory: true,
    customPersona: false,
    agentInstructions: false,
  };
  expect(reports).toEqual([expected, expected]);
});

test('Team context excludes personal, shared and Agent memory; assignments do not inherit the Team note', async () => {
  const source = await loadPromptSource({
    root: profileRoot(),
    ...OPTIONS,
    log: new RecordingLog(),
  });
  const targets = new ChatTargets();
  const agents = new Map(PROFILES);
  agents.set('lead', {
    ...PROFILES.get('operator')!,
    id: 'lead',
    persona: 'Careful lead.',
    prompt: 'Read the checklist.',
  });
  targets.sync(agents, [
    {
      id: 'ops',
      name: 'Lab',
      description: 'Handle maintenance.',
      coordinator: 'lead',
      members: [],
      delegationFlow: 'Verify first.',
    },
  ]);
  const prompts = source.forProfile(targets.profiles.get('team_ops')!);
  const turn = {
    scopedMemory: 'Team-only decision.',
    privateMemory: 'Private decision.',
    personalInstructions: 'Private instruction.',
    toolNames: ['subagent_spawn'],
  };
  const facts: unknown[] = [];
  const text = prompts.compile!('web', {
    ...turn,
    observeFacts: (data) => facts.push(data),
  });
  expect(facts[0]).toMatchObject({
    teamMemory: true,
    agentMemory: false,
    sharedMemory: false,
  });
  expect(JSON.stringify(facts)).not.toContain('decision');
  for (const part of [
    'Careful lead.',
    'Read the checklist.',
    'Verify first.',
    'Team-only decision.',
    'Team memory',
    'Handle maintenance.',
  ])
    expect(text).toContain(part);
  for (const part of [
    'The lab has two clusters',
    'Private decision.',
    'Private instruction.',
    '## Agent memory',
  ])
    expect(text).not.toContain(part);
  const child = prompts.compile!('web', {
    ...turn,
    subagent: { instructions: 'Check status.' },
  });
  expect(child).toContain('Check status.');
  expect(child).not.toContain('Team-only decision.');
});
