import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LEGACY_PROFILES as PROFILES } from '../src/agent-seeds.ts';
import { AgentRegistry, importAgentRoster } from '../src/agents.ts';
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
  OWNER_AGENTS_FILE,
  PERSONA_FILE,
  previewSections,
  promptForTurn,
  REPOSITORY_PERSONA_FILE,
  SKILL_DIRS,
} from '../src/profile.ts';
import {
  dreamerPreamble,
  investigatorPreamble,
  operatorPreamble,
  type Profile,
} from '../src/profiles.ts';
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
  OWNER_AGENTS_FILE,
  AGENTS_FILE,
  MEMORY_FILE,
  ...SKILL_DIRS,
];
const OWNER_HEADING = "# Owner's standing instructions (global AGENTS.md)";
const OVERRIDES_HEADING = '# Overrides for this deployment';
const REPO_HEADING = '# Repository instructions (AGENTS.md)';

async function repoText(file: string): Promise<string> {
  return (await Bun.file(join(REPO, file)).text()).trim();
}

function writeProfileFiles(root: string, without?: string): void {
  const files: Record<string, string> = {
    [PERSONA_FILE]: 'You are Testbutt.\n',
    [REPOSITORY_PERSONA_FILE]: 'You are the repository test agent.\n',
    [OWNER_AGENTS_FILE]:
      '# Owner\n\nPriority.\n\n## Protect\n\n- Guard.\n\n## Communicate\n\n- Talk.\n',
    [AGENTS_FILE]: 'Rules.\n',
    [MEMORY_FILE]: '# Memory\n\n- 2026-10-13: The lab has two clusters.\n',
  };
  for (const [file, text] of Object.entries(files)) {
    if (file === without) continue;
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
}

function rootWithout(without: string): string {
  const root = mkdtempSync(join(tmpdir(), 'mate-profile-'));
  dirs.push(root);
  writeProfileFiles(root, without);
  for (const dir of SKILL_DIRS) {
    mkdirSync(join(root, dir, 'deploy'), { recursive: true });
    writeFileSync(
      join(root, dir, 'deploy', 'SKILL.md'),
      '---\nname: deploy\ndescription: Deploy it.\n---\n\nSteps.\n',
    );
  }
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

test('a saved persona replaces just the default on every text surface', async () => {
  const source = await loadPromptSource({
    root: REPO,
    ...OPTIONS,
    log: new RecordingLog(),
  });
  const operator = PROFILES.get('operator')!;
  const prompt = 'Review before making changes.';
  for (const workspace of [
    undefined,
    { key: 'test', repositories: [], setup: '', skills: [] },
  ]) {
    const profile = { ...operator, workspace, prompt };
    const inherited =
      source.defaultPersonas[workspace ? 'repositories' : 'deployment'];
    expect(inherited).not.toBe('');
    for (const channel of ['web', 'discord', 'slack'] as const) {
      const sections = source.sectionsFor(profile)(channel);
      expect(sections.map((part) => part.text).join('\n\n')).toBe(
        source.forProfile(profile)[channel],
      );
      expect(sections.find((part) => part.title === 'Persona')?.source).toBe(
        'Inherited',
      );
      expect(sections.some((part) => part.title === 'Web chat guidance')).toBe(
        channel === 'web',
      );
      expect(
        sections.some((part) => part.title === 'Repository instructions'),
      ).toBe(!workspace);
      expect(
        sections.find((part) => part.title === 'Additional instructions')
          ?.source,
      ).toBe('Configured');
    }
    for (const [, text] of each(source.forProfile(profile))) {
      expect(text).toContain(`## Persona\n\n${inherited}`);
    }
    for (const [, text] of each(
      source.forProfile({ ...profile, persona: 'You are a careful editor.' }),
    )) {
      expect(text).toContain('## Persona\n\nYou are a careful editor.');
      expect(text).not.toContain(inherited);
      expect(text).not.toContain('For simple chat');
      expect(text).not.toContain('sharp-witted, slightly gruff');
      expect(text).toContain(`## Additional instructions\n\n${prompt}`);
      expect(text.includes(REPO_HEADING)).toBe(!workspace);
    }
    expect(source.forProfile({ ...profile, persona: '  ' }).web).toBe(
      source.forProfile(profile).web,
    );
  }
});

function locations(prompt: string): string[] {
  return [...prompt.matchAll(/<location>([^<]*)<\/location>/g)].map(
    (m) => m[1]!,
  );
}

function skillFiles(root: string): string[] {
  return SKILL_DIRS.flatMap((dir) =>
    [...new Bun.Glob('*/SKILL.md').scanSync(join(root, dir))].map(
      (file) => `${dir}/${file}`,
    ),
  );
}

function each(prompts: SystemPrompts): [string, string][] {
  return Object.entries(prompts);
}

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

  test("has the owner's instructions with the sections the investigator reads", async () => {
    const text = await repoText(OWNER_AGENTS_FILE);
    expect(text).toMatch(/^## Protect$/m);
    expect(text).toMatch(/^## Communicate$/m);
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
  test('indexes every skill in both directories once, at its sandbox path', async () => {
    const { prompts, log } = await load(`${REPO}/`);
    const expected = skillFiles(REPO)
      .map((file) => `${WORKSPACE}/${file}`)
      .sort();
    expect(expected.length).toBeGreaterThan(0);
    for (const [, prompt] of each(prompts)) {
      expect(locations(prompt).sort()).toEqual(expected);
    }
    expect(log.of('duplicate skill name')).toEqual([]);
    expect(log.of('profile file missing')).toEqual([]);
    expect(log.of('owner instructions section missing')).toEqual([]);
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
        `# Repository instructions (AGENTS.md)\n\n${agents.replace(/^#/gm, '##')}`,
      );
    }
  });

  test('tells the model how its sandbox behaves, on both surfaces', async () => {
    const { prompts } = await load(REPO);
    expect(prompts.discord).toContain('answering in a Discord thread');
    expect(prompts.slack).toContain('answering in a Slack thread');
    for (const [, prompt] of each(prompts)) {
      for (const fact of [
        "this thread's own worker",
        'checked out at /workspace at `main`',
        'Crew assigns the worker on your first tool call',
        'exist only while a turn runs',
        'Background processes do not survive the end of the turn',
        'Commit and push work worth keeping before the turn ends',
        'Crew says so at the start of the next message',
        'its outcome is unknown, so check what it did before you run it again',
        'Nix builds run in CI, not here. Open a PR, which CI evaluates; a merge to `main` builds and pushes to Cachix',
        '`mise run format:check && mise run lint`, not `mise run check`',
        'The `kthx_*` tools, when listed, act on kthx built apps',
      ]) {
        expect(prompt).toContain(fact);
      }
    }
  });

  test('a missing root keeps the preamble and overrides and logs missing files', async () => {
    const root = join(tmpdir(), `mate-profile-missing-${Date.now()}`);
    const { all, log } = await load(root);
    for (const prompts of Object.values(all)) {
      for (const [, prompt] of each(prompts)) {
        expect(prompt).not.toContain('## Persona');
        expect(prompt).not.toContain('# Owner');
        expect(prompt).toContain(OVERRIDES_HEADING);
        expect(prompt).not.toContain('# Repository instructions');
        expect(prompt).not.toContain('<available_skills>');
      }
    }
    const missing = log.of('profile file missing').map((e) => e.fields?.path);
    expect(missing.sort()).toEqual(
      PROFILE_INPUTS.map((file) => `${root}/${file}`).sort(),
    );
  });

  test('a missing persona drops its section and logs it', async () => {
    const root = rootWithout(PERSONA_FILE);
    const { all, log } = await load(root);
    for (const prompts of Object.values(all)) {
      for (const [, prompt] of each(prompts)) {
        expect(prompt).not.toContain('## Persona');
        expect(prompt).toContain(OWNER_HEADING);
        expect(prompt).toContain(`${REPO_HEADING}\n\nRules.`);
      }
    }
    expect(log.of('profile file missing').map((e) => e.fields?.path)).toEqual([
      `${root}/${PERSONA_FILE}`,
    ]);
  });

  test("a missing owner's file drops its section and keeps the overrides", async () => {
    const root = rootWithout(OWNER_AGENTS_FILE);
    const { all, log } = await load(root);
    for (const prompts of Object.values(all)) {
      for (const [, prompt] of each(prompts)) {
        expect(prompt).toContain('## Persona\n\nYou are Testbutt.');
        expect(prompt).not.toContain('# Owner');
        expect(prompt).toContain(OVERRIDES_HEADING);
        expect(prompt).toContain(`${REPO_HEADING}\n\nRules.`);
      }
    }
    expect(log.of('profile file missing').map((e) => e.fields?.path)).toEqual([
      `${root}/${OWNER_AGENTS_FILE}`,
    ]);
  });

  test('the memory comes last under its own heading, and a missing one drops the heading', async () => {
    const { all } = await load(rootWithout('nothing'));
    for (const prompts of Object.values(all)) {
      for (const [, prompt] of each(prompts)) {
        expect(prompt).toContain(`${REPO_HEADING}\n\nRules.`);
        expect(prompt).toEndWith(
          `${MEMORY_HEADING}\n\n## Memory\n\n- 2026-10-13: The lab has two clusters.`,
        );
      }
    }
    const root = rootWithout(MEMORY_FILE);
    const { all: without, log } = await load(root);
    for (const prompts of Object.values(without)) {
      for (const [, prompt] of each(prompts)) {
        expect(prompt).not.toContain(MEMORY_HEADING);
        expect(prompt).toContain(`${REPO_HEADING}\n\nRules.`);
      }
    }
    expect(log.of('profile file missing').map((e) => e.fields?.path)).toEqual([
      `${root}/${MEMORY_FILE}`,
    ]);
  });

  test("an owner's file without a section the investigator reads is logged", async () => {
    const root = rootWithout(OWNER_AGENTS_FILE);
    mkdirSync(dirname(join(root, OWNER_AGENTS_FILE)), { recursive: true });
    writeFileSync(
      join(root, OWNER_AGENTS_FILE),
      '# Owner\n\n## Protect\n\n- Guard.\n\n## Delegate\n\n- Hand off.',
    );
    const { all, log } = await load(root);
    expect(all.investigator?.slack).toContain(
      `${OWNER_HEADING}\n\n## Owner\n\n### Protect\n\n- Guard.\n\n${OVERRIDES_HEADING}`,
    );
    expect(log.of('owner instructions section missing')).toEqual(
      ['investigator', 'default', 'builder', 'responder'].map((profile) => ({
        level: 'warn',
        msg: 'owner instructions section missing',
        fields: { profile, section: 'Communicate' },
      })),
    );
  });

  test('a skills directory with no skills is logged, and the other still indexes', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mate-profile-'));
    dirs.push(root);
    writeProfileFiles(root);
    mkdirSync(join(root, 'apps/mate/profile/skills'), { recursive: true });
    mkdirSync(join(root, '.agents/skills/deploy'), { recursive: true });
    writeFileSync(
      join(root, '.agents/skills/deploy/SKILL.md'),
      '---\nname: deploy\ndescription: Deploy it.\n---\n\nSteps.\n',
    );

    const { prompts, log } = await load(root);
    expect(locations(prompts.slack)).toEqual([
      `${WORKSPACE}/.agents/skills/deploy/SKILL.md`,
    ]);
    expect(log.of('profile file missing').map((e) => e.fields?.path)).toEqual([
      `${root}/apps/mate/profile/skills`,
    ]);
  });

  test('a skill name in both directories keeps the .agents/skills one, with a warning', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mate-profile-'));
    dirs.push(root);
    for (const dir of SKILL_DIRS) {
      mkdirSync(join(root, dir, 'deploy'), { recursive: true });
      writeFileSync(
        join(root, dir, 'deploy', 'SKILL.md'),
        `---\nname: deploy\ndescription: Deploy from ${dir}.\n---\n\nSteps.\n`,
      );
    }
    writeProfileFiles(root);

    const { prompts, log } = await load(root);
    expect(locations(prompts.discord)).toEqual([
      `${WORKSPACE}/.agents/skills/deploy/SKILL.md`,
    ]);
    expect(prompts.discord).toContain('Deploy from .agents/skills.');
    expect(log.of('duplicate skill name')).toHaveLength(1);
    expect(log.of('profile file missing')).toEqual([]);
  });
});

describe('each profile', () => {
  test('has a prompt for every surface', async () => {
    const { all } = await load(REPO);
    expect(Object.keys(all).sort()).toEqual([
      'builder',
      'default',
      'dreamer',
      'investigator',
      'operator',
      'responder',
    ]);
    for (const prompts of Object.values(all)) {
      expect(Object.keys(prompts).sort()).toEqual(['discord', 'slack', 'web']);
      const label = 'Name the purpose, not the command.';
      expect(prompts.web).toContain(label);
      expect(prompts.slack).not.toContain(label);
      expect(prompts.discord).not.toContain(label);
    }
    expect(all.operator?.web).toContain(
      'You are answering in a web chat thread.',
    );
  });

  test('starts with its own preamble and shares AGENTS.md, skills and the inherited persona', async () => {
    const persona = await repoText(PERSONA_FILE);
    const source = await loadPromptSource({
      root: REPO,
      ...OPTIONS,
      log: new RecordingLog(),
    });
    const shared = (id: string, preamble: string) => {
      const sections = source.sectionsFor(PROFILES.get(id)!)('slack');
      expect(sections[0]?.text).toBe(preamble);
      expect(
        sections.find((section) => section.title === 'Persona')?.text,
      ).toBe(`## Persona\n\n${persona}`);
      expect(
        sections.some((section) => section.title === 'Site guidance'),
      ).toBe(id === 'operator');
      return sections.filter((section) =>
        [
          'Repository instructions',
          'Skills index',
          'Agent profile',
          'Persona',
          'Memory',
        ].includes(section.title),
      );
    };
    const operator = shared('operator', operatorPreamble('Slack', OPTIONS));
    const investigator = shared(
      'investigator',
      investigatorPreamble('Slack', OPTIONS),
    );
    expect(operator).toHaveLength(5);
    expect(investigator).toEqual(operator);
    expect(investigator[0]?.text).toStartWith(REPO_HEADING);
    expect(investigator[1]?.text).toContain('<available_skills>');
  });

  test('reads the latest shared memory without rebuilding the profile', async () => {
    let memory = 'A seed fact.';
    const prompts = await loadSystemPrompts(
      { ...OPTIONS, root: REPO, log: new RecordingLog(), memory: () => memory },
      PROFILES.values(),
    );
    const prefix = prompts.operator!.web.split(MEMORY_HEADING)[0];
    expect(prefix).toContain('<available_skills>');
    expect(prefix).toContain('# Agent profile');
    expect(prompts.operator?.web).toContain('A seed fact.');
    memory = 'A reviewed replacement.';
    expect(prompts.operator?.web).toBe(
      `${prefix}${MEMORY_HEADING}\n\nA reviewed replacement.`,
    );
    expect(prompts.dreamer?.web).not.toContain('A seed fact.');
    memory = '';
    expect(prompts.operator?.web).not.toContain(MEMORY_HEADING);
  });

  test('puts rules before manuals, preferences, profile and volatile memory', async () => {
    const persona = await repoText(PERSONA_FILE);
    const { all } = await load(REPO);
    for (const [id, preamble] of [
      ['operator', operatorPreamble],
      ['investigator', investigatorPreamble],
      ['dreamer', dreamerPreamble],
    ] as const) {
      const prompt = all[id]?.discord ?? '';
      const at = [
        preamble('Discord', OPTIONS),
        OWNER_HEADING,
        OVERRIDES_HEADING,
        REPO_HEADING,
        '<available_skills>',
        '# Owner communication defaults',
        '## Communicate',
        '# Agent profile',
        persona,
        MEMORY_HEADING,
      ].map((part) => prompt.indexOf(part));
      expect(at[0]).toBe(0);
      for (let i = 1; i < at.length; i++) {
        expect(at[i]).toBeGreaterThan(at[i - 1] as number);
      }
    }
  });

  test("operator reads all of the owner's instructions", async () => {
    const owner = await repoText(OWNER_AGENTS_FILE);
    const { prompts } = await load(REPO);
    for (const [, prompt] of each(prompts)) {
      const [policy, style] = owner.split('## Communicate');
      expect(prompt).toContain(
        `${OWNER_HEADING}\n\n${policy!.trim().replace(/^#/gm, '##')}\n\n`,
      );
      expect(prompt).toContain(
        `# Owner communication defaults\n\n## Communicate${style}\n\n`,
      );
    }
  });

  test('claims only the access this deployment configures', async () => {
    const overrides = (prompt: string) =>
      prompt.slice(
        prompt.indexOf(OVERRIDES_HEADING),
        prompt.indexOf(REPO_HEADING),
      );
    const full = await load(REPO);
    for (const id of ['operator']) {
      const text = overrides(full.all[id]?.slack ?? '');
      for (const claim of [
        'merge pull requests',
        "An assignment's own merge rule replaces the limit to pull requests you opened.",
        '`atlantis apply`',
        'push to keep work',
        'cluster-admin',
        '`op` reaches 1Password',
      ]) {
        expect(text).toContain(claim);
      }
    }
    const bare = await load(REPO, new RecordingLog(), {
      github: false,
      vault: false,
      kube: { admin: false, reader: true },
    });
    for (const id of ['operator']) {
      for (const [, prompt] of each(bare.all[id] as SystemPrompts)) {
        const text = overrides(prompt);
        expect(text).toContain('never run `tofu apply`');
        for (const claim of [
          'merge pull requests',
          'merge rule',
          'atlantis apply',
          'push',
          'cluster-admin',
          '`op`',
        ]) {
          expect(text).not.toContain(claim);
        }
      }
    }
  });

  test("investigator reads only the owner's Protect and Communicate", async () => {
    const { all } = await load(REPO);
    for (const [, prompt] of each(all.investigator as SystemPrompts)) {
      const own = prompt.slice(0, prompt.indexOf(REPO_HEADING));
      expect(own).toContain('## Protect');
      expect(own).not.toContain('## Communicate');
      expect(prompt).toContain(
        '# Owner communication defaults\n\n## Communicate',
      );
      for (const absent of [
        '## Operate',
        '## Git and PRs',
        '## Validate',
        '## Delegate',
        'atlantis apply',
        'cluster-admin',
      ]) {
        expect(own).not.toContain(absent);
      }
      expect(own.toLowerCase()).not.toContain('merge');
    }
  });
});

describe('brainProfiles', () => {
  const setup = () =>
    createModelSetup({
      spec: 'opencode-go/qwen3.8-max',
      thinking: 'medium',
      keyFile: join(tmpdir(), 'mate-profile-no-key'),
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

  test('routes default chat to Flash and specialist profiles to Codex', () => {
    const made = createModelSetup({
      spec: 'openai-codex/gpt-6-sol',
      thinking: 'medium',
      keyFile: join(tmpdir(), 'mate-profile-no-key'),
      log: new RecordingLog(),
    });
    const profiles = brainProfiles(
      made,
      prompts(PROFILES.values()),
      2_700_000,
      PROFILES,
      'opencode-go/deepseek-v4.1-flash',
    );
    for (const id of ['operator']) {
      expect(profiles.get(id)?.model.id).toBe('deepseek-v4.1-flash');
      expect(profiles.get(id)?.thinking).toBe('low');
    }
    for (const id of ['default', 'investigator', 'responder', 'dreamer']) {
      expect(profiles.get(id)?.model).toBe(made.model);
      expect(profiles.get(id)?.profile).toBe(PROFILES.get(id));
    }
  });

  test('saved model overrides the chat lane without changing other profiles', () => {
    const made = setup();
    const model = 'opencode-go/minimax-m3';
    const chat = 'opencode-go/deepseek-v4.1-flash';
    const registry = new AgentRegistry([], null, [model]);
    registry.loadRoster(importAgentRoster({}, []));
    const defaults = registry
      .catalogue()
      .agents.find(({ id }) => id === 'operator')!.definition;
    const resolved = () =>
      brainProfiles(
        made,
        prompts(registry.profiles.values()),
        60_000,
        registry.profiles,
        chat,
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
      importAgentRoster(
        {
          operator: { ...defaults, defaultModel: model },
          notes: { ...defaults, defaultModel: model },
          plain: { ...defaults, defaultModel: null },
        },
        [],
      ),
    );
    expect(resolved().get('operator')?.model.id).toBe('minimax-m3');
    expect(resolved().get('notes')?.model.id).toBe('minimax-m3');
    expect(resolved().get('plain')?.model).toBe(made.model);
    registry.loadRoster(
      importAgentRoster({ operator: { ...defaults, defaultModel: null } }, []),
    );
    expect(resolved().get('operator')?.model.id).toBe('deepseek-v4.1-flash');
    registry.loadRoster(
      importAgentRoster(
        { operator: { ...defaults, defaultModel: 'retired/model' } },
        [],
      ),
    );
    expect(resolved().get('operator')?.model.id).toBe('deepseek-v4.1-flash');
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
      model: { spec: 'opencode-go/minimax-m3', thinking: 'high' },
    };
    const profiles = brainProfiles(
      made,
      prompts([own]),
      60_000,
      new Map([[own.id, own]]),
    );
    expect(profiles.get('operator')?.model.id).toBe('minimax-m3');
    expect(profiles.get('operator')?.thinking).toBe('high');
  });

  test.each([
    ['opencode-go/no-such-model', 'medium', 'which pi-ai does not list'],
    ['qwen3.8-max', 'medium', 'must be'],
    ['opencode-go/glm-5.3', 'medium', 'is not a level'],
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

test('custom prompts list only their configured skill paths, without homelab memory', async () => {
  const agents = new AgentRegistry(['deploy'], null);
  agents.loadRoster(
    importAgentRoster(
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
    { root: rootWithout('nothing'), ...OPTIONS, log: new RecordingLog() },
    agents.profiles.values(),
  );
  expect(prompts.operator?.web).toContain('Review before integration.');
  expect(prompts.notes?.web).not.toContain('Review before integration.');
  expect(prompts.notes?.web).toContain('Review release notes.');
  expect(prompts.notes?.web).toContain(
    '/workspace/.mate-skills/deploy/SKILL.md',
  );
  expect(prompts.notes?.web).not.toContain(REPO_HEADING);
  expect(prompts.notes?.web).not.toContain(MEMORY_HEADING);
});

test('draft profile keeps both fields together without changing fenced Markdown or requiring a migration', async () => {
  const source = await loadPromptSource({
    root: rootWithout('nothing'),
    ...OPTIONS,
    log: new RecordingLog(),
  });
  const agent = PROFILES.get('operator')!;
  const profile = {
    ...agent,
    persona: '# FOO',
    prompt: 'BAR\n\n```sh\n# comment\n```\n\n# Work',
    delegationFlow: 'Delegate.',
  };
  const prompt = source.forProfile(profile).web;
  expect(prompt).toContain(
    '## Persona\n\n### FOO\n\n## Additional instructions\n\nBAR\n\n```sh\n# comment\n```\n\n### Work\n\n## Delegation flow\n\nDelegate.',
  );
  expect(prompt).toContain('never override Protect');
  expect(prompt).toContain('Name the purpose');
  expect(prompt).toContain('Your move');
  expect(source.forProfile(profile).slack).not.toContain('Your move');
  expect(prompt).toContain('dark violet');
  const plain = source.forProfile({
    ...profile,
    webNarration: false,
    sitePalette: false,
  }).web;
  expect(plain).not.toContain('Name the purpose');
  expect(plain).toContain('Your move');
  expect(plain).not.toContain('dark violet');
  expect(plain).toContain('site_write_files');
  expect(plain).toContain('### Protect');
  const repo = source.forProfile({
    ...profile,
    workspace: {
      key: 'example',
      setup: '',
      skills: [],
      repositories: [{ name: 'example/one', access: 'read-write' }],
    },
  }).web;
  expect(repo).toContain(
    'Before modifying a repository, read its root AGENTS.md if present.',
  );
  expect(repo).toContain('example/one: read-write');
  expect(repo).not.toContain(REPO_HEADING);
  expect(repo).not.toContain(MEMORY_HEADING);
});

test('preview shares the runtime requester and shows search guidance only for routed primary requests', async () => {
  const source = await loadPromptSource({
    root: rootWithout('nothing'),
    ...OPTIONS,
    log: new RecordingLog(),
  });
  const setup = createModelSetup({
    spec: 'openai-codex/gpt-6-sol',
    thinking: 'medium',
    fallbackSpec: 'opencode-go/qwen3.8-max',
    keyFile: join(tmpdir(), 'mate-profile-no-key'),
    log: new RecordingLog(),
  });
  const profile = PROFILES.get('operator')!;
  const turn = { requester: 'Jo' };
  const sections = previewSections(source, profile, 'web', turn, setup);
  expect(sections[0]?.title).toBe('Provider web search');
  expect(sections[0]?.text).toContain('never send secrets');
  expect(sections.at(-2)?.title).toBe('Memory');
  expect(sections.at(-1)?.title).toBe('Requester identity');
  const agent = brainProfiles(
    setup,
    { operator: source.forProfile(profile) },
    60000,
    new Map([[profile.id, profile]]),
  ).get(profile.id)!;
  const runtime = promptForTurn(agent, 'web', turn);
  expect(
    sections
      .slice(1)
      .map((s) => s.text)
      .join('\n\n'),
  ).toBe(runtime);
  expect(runtime).toContain('name Jo as the requester');
  for (const mode of ['automation', 'job'] as const) {
    expect(
      promptForTurn({ ...agent, profile: { ...profile, mode } }, 'web', turn),
    ).not.toContain('# Requester');
    expect(
      source
        .sectionsFor({ ...profile, mode })('web', turn)
        .some((s) => s.title === 'Requester identity'),
    ).toBe(false);
  }
  expect(
    previewSections(
      source,
      profile,
      'web',
      {},
      setup,
      'opencode-go/qwen3.8-max',
    ).some((s) => s.title === 'Provider web search'),
  ).toBe(false);
  setup.router!.pause(Date.now() + 60000);
  expect(
    previewSections(source, profile, 'web', { requester: null }, setup)
      .map((s) => s.text)
      .join('\n\n'),
  ).toBe(agent.prompts.web);
});
