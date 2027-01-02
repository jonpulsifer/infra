import { afterEach, expect, test } from 'bun:test';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { prepareAgentWorkspace } from '../src/agent-workspace.ts';
import type { SandboxdClient } from '../src/sandboxd-client.ts';
import { skillTools } from '../src/skill-tools.ts';
import {
  formatSkillsForSystemPrompt,
  loadSkills,
  selectSkills,
  selectSkillsForProfile,
} from '../src/skills.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function tree(files: Record<string, string | Buffer>): string {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'mate-skills-'));
  dirs.push(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

const doc = (name: string, extra = '') =>
  `---\nname: ${name}\ndescription: >-\n  Does <it>,\n  safely & locally.\n${extra}---\n\nSteps for ${name}.\n`;

test('registry validates metadata, sorts names globally and excludes every conflict', async () => {
  const root = tree({
    'b/SKILL.md': doc('b'),
    'a/SKILL.md': doc('a'),
    'a/inner/SKILL.md': doc('inner'),
    'group/c/SKILL.md': doc('c'),
    'group/a/SKILL.md': doc('a'),
    'mismatch/SKILL.md': doc('other'),
    'malformed/SKILL.md': '---\nname: [oops\n---\n',
    'bad-requires/SKILL.md': doc('bad-requires', 'requires: [bash, bash]\n'),
    '.hidden/d/SKILL.md': doc('d'),
    'node_modules/e/SKILL.md': doc('e'),
  });
  const other = tree({ 'aa/SKILL.md': doc('aa') });
  const { skills, diagnostics } = await loadSkills([
    other,
    root,
    join(root, 'absent'),
  ]);
  expect(skills.map(({ name }) => name)).toEqual(['aa', 'b', 'c']);
  expect(diagnostics.map(({ code }) => code).sort()).toEqual([
    'duplicate_name',
    'duplicate_name',
    'invalid_metadata',
    'invalid_metadata',
    'parse_failed',
  ]);
  expect(await loadSkills([root, other])).toEqual({ skills, diagnostics });
});

test('rejects traversal, invalid and duplicate resources, missing files and symlinks', async () => {
  const root = tree({
    'real/SKILL.md': doc('real'),
    'outside.txt': 'secret',
    'link-file/README': '',
    'linked-resource/SKILL.md': doc(
      'linked-resource',
      'resources: [notes/readme]\n',
    ),
    'linked-resource/notes-placeholder': '',
    'traverse/SKILL.md': doc('traverse', 'resources: [../outside.txt]\n'),
    'absolute/SKILL.md': doc('absolute', 'resources: [/etc/passwd]\n'),
    'duplicate/SKILL.md': doc('duplicate', 'resources: [x, x]\n'),
    'missing/SKILL.md': doc('missing', 'resources: [nope]\n'),
  });
  symlinkSync(join(root, 'real'), join(root, 'alias'));
  symlinkSync(join(root, 'real/SKILL.md'), join(root, 'link-file/SKILL.md'));
  symlinkSync(root, join(root, 'linked-resource/notes'));
  const { skills, diagnostics } = await loadSkills([root, join(root, 'alias')]);
  expect(skills.map(({ name }) => name)).toEqual(['real']);
  expect(
    diagnostics.filter(({ code }) => code === 'invalid_resources'),
  ).toHaveLength(5);
  expect(diagnostics.some(({ code }) => code === 'read_failed')).toBe(true);
  expect(diagnostics.some(({ code }) => code === 'file_info_failed')).toBe(
    true,
  );
});

test('third-party skills need an exact, explicitly trusted pin and explicit selection', async () => {
  const root = tree({
    'external/SKILL.md': doc(
      'external',
      'requires: [read]\nresources: [notes]\n',
    ),
    'external/notes': 'reviewed',
  });
  const directory = join(root, 'external');
  const reviewed = (await loadSkills([root])).skills[0]!;
  const pin = {
    directory,
    name: 'external',
    trusted: true,
    digest: reviewed.digest,
  } as const;
  const { skills, diagnostics } = await loadSkills([], { thirdParty: [pin] });
  expect(diagnostics).toEqual([]);
  expect(skills[0]?.source).toBe('third-party');
  expect(
    selectSkills(skills, { names: null, capabilities: new Set(['read']) }),
  ).toEqual([]);
  expect(
    selectSkills(skills, { names: ['external'], capabilities: new Set() }),
  ).toEqual([]);
  expect(
    selectSkills(skills, {
      names: ['external'],
      capabilities: new Set(['read']),
    }),
  ).toEqual(skills);
  writeFileSync(join(directory, 'notes'), 'changed after review');
  const changed = await loadSkills([], { thirdParty: [pin] });
  expect(changed.skills).toEqual([]);
  expect(changed.diagnostics[0]?.code).toBe('untrusted_source');
});

test('native tools enforce effective selection, hidden skills and exact declared text paths without reading files', async () => {
  const root = tree({
    'eligible/SKILL.md': doc(
      'eligible',
      'requires: [read]\nresources: [binary, notes/guide.md]\n',
    ),
    'eligible/notes/guide.md': 'original',
    'eligible/binary': Buffer.from([0, 255]),
    'eligible/secret.txt': 'not declared',
    'hidden/SKILL.md': doc('hidden', 'disable-model-invocation: true\n'),
    'no-access/SKILL.md': doc('no-access', 'requires: [write]\n'),
    'not-selected/SKILL.md': doc('not-selected'),
  });
  const { skills } = await loadSkills([root], {
    bundledRequirements: new Map([['eligible', ['sandbox']]]),
  });
  expect(
    selectSkills(skills, {
      names: ['eligible'],
      capabilities: new Set(['read']),
    }),
  ).toEqual([]);
  const selected = selectSkills(skills, {
    names: ['eligible', 'hidden', 'no-access'],
    capabilities: new Set(['sandbox', 'read']),
  });
  expect(selected.map(({ name }) => name)).toEqual(['eligible', 'hidden']);
  rmSync(root, { recursive: true });
  const tools = skillTools(selected);
  expect(tools.map(({ name, replay }) => [name, replay])).toEqual([
    ['skill_list', 'safe'],
    ['skill_load', 'safe'],
    ['skill_resource', 'safe'],
  ]);
  const call = async (tool: number, args: Record<string, string>) => {
    const run = tools[tool]!.execute;
    return await run(
      args,
      {} as Parameters<typeof run>[1],
      {} as Parameters<typeof run>[2],
    );
  };
  expect(await call(0, {})).toEqual({
    output: [
      {
        type: 'text',
        text: JSON.stringify({
          skills: [
            { name: 'eligible', description: 'Does <it>, safely & locally.' },
          ],
          next: null,
        }),
      },
    ],
  });
  expect(JSON.stringify(await call(1, { name: 'eligible' }))).toContain(
    'Steps for eligible.',
  );
  expect(
    JSON.stringify(await call(2, { name: 'eligible', path: 'notes/guide.md' })),
  ).toContain('original');
  for (const name of ['hidden', 'no-access', 'not-selected', '../eligible'])
    expect((await call(1, { name })).isError).toBe(true);
  for (const path of [
    'secret.txt',
    'SKILL.md',
    'binary',
    '/etc/passwd',
    'notes/../secret.txt',
    'notes\\guide.md',
    'notes/%2e%2e/secret.txt',
  ])
    expect((await call(2, { name: 'eligible', path })).isError).toBe(true);
  const prompt = formatSkillsForSystemPrompt(selected);
  expect(prompt).toContain(
    '<skill name="eligible">Does &lt;it&gt;, safely &amp; locally.</skill>',
  );
  for (const absent of [root, 'Steps for', 'notes/guide', 'hidden'])
    expect(prompt).not.toContain(absent);
});

test('legacy resources are sandbox-only and materialized from the checked snapshot with mode intact', async () => {
  const root = tree({
    'legacy/SKILL.md': doc('legacy'),
    'legacy/scripts/check.sh': 'script',
    'legacy/.secret': 'ignored',
  });
  chmodSync(join(root, 'legacy/scripts/check.sh'), 0o755);
  const { skills } = await loadSkills([root]);
  const skill = skills[0]!;
  expect(skill.resources).toEqual([]);
  rmSync(root, { recursive: true });
  const writes: { path: string; content: Buffer; opts: unknown }[] = [];
  const client = {
    async exists() {
      return false;
    },
    async writeFile(path: string, content: string | Uint8Array, opts: unknown) {
      writes.push({ path, content: Buffer.from(content), opts });
    },
  } as unknown as SandboxdClient;
  await prepareAgentWorkspace(
    client,
    { key: 'workspace', repositories: [], setup: '', skills: ['legacy'] },
    [skill],
    new AbortController().signal,
  );
  expect(writes).toHaveLength(3);
  expect(writes[0]).toMatchObject({
    path: '/workspace/.mate-skills/legacy/SKILL.md',
    opts: { mode: '0600' },
  });
  expect(writes[1]).toEqual({
    path: '/workspace/.mate-skills/legacy/scripts/check.sh',
    content: Buffer.from('script'),
    opts: { mode: '0700' },
  });
  expect(writes[2]?.path).toBe('/workspace/.mate-workspace-workspace');
});

test('index is bounded and list cursor pages through all eligible entries in name order', async () => {
  const names = Array.from(
    { length: 26 },
    (_, i) => `s${String(i).padStart(2, '0')}`,
  );
  const root = tree(
    Object.fromEntries(names.map((name) => [`${name}/SKILL.md`, doc(name)])),
  );
  const { skills } = await loadSkills([root]);
  const index = formatSkillsForSystemPrompt(skills);
  expect(index.match(/<skill name=/g) ?? []).toHaveLength(24);
  expect(index).toContain('skill_list');
  const execute = skillTools(skills)[0]!.execute;
  const call = async (args: Record<string, string>) => {
    const result = await execute(
      args,
      {} as Parameters<typeof execute>[1],
      {} as Parameters<typeof execute>[2],
    );
    const output = result.output?.[0];
    if (output?.type !== 'text') throw new Error('expected a text result');
    return JSON.parse(output.text) as {
      skills: { name: string }[];
      next: string | null;
    };
  };
  expect((await call({})).next).toBe('s23');
  const last = await call({ after: 's23' });
  expect(last.skills.map(({ name }) => name)).toEqual(['s24', 's25']);
  expect(last.next).toBeNull();
});

test('profile selection uses exact runtime tools and configured grants for shipped skills', async () => {
  const { skills, diagnostics } = await loadSkills([
    new URL('../../../.agents/skills', import.meta.url).pathname,
  ]);
  expect(diagnostics).toEqual([]);
  const grants = {
    github: false,
    ssh: false,
    talos: false,
    kthxSites: false,
    switchboard: false,
    vault: false,
    kube: 'reader',
  } as const;
  const profile = {
    skills: [
      'fleet-reliability',
      'onboard-repo',
      'publish-on-kthx',
      'unifi-network',
      'switchboard',
    ],
    grants,
  };
  const names = (tools: string[]) =>
    selectSkillsForProfile(skills, profile, tools).map(({ name }) => name);
  const sites = ['site_create', 'site_write_files'];
  expect(
    names([
      'bash',
      'site_*',
      'grant:github',
      'grant:vault',
      'grant:switchboard',
    ]),
  ).toEqual(['fleet-reliability']);
  expect(names(['bash', ...sites])).toEqual([
    'fleet-reliability',
    'publish-on-kthx',
  ]);
  expect(names(sites)).toEqual(['publish-on-kthx']);
  expect(names(['site_create'])).toEqual([]);
  const selected = selectSkillsForProfile(
    skills,
    {
      ...profile,
      grants: { ...grants, kube: null, vault: true, switchboard: true },
    },
    ['bash'],
  );
  expect(selected.map(({ name }) => name)).toEqual([
    'switchboard',
    'unifi-network',
  ]);
  expect(selected[0]?.resources).toEqual(['request.sh']);
  expect(selected[1]?.resources).toEqual([
    'check-vault.sh',
    'net-health.sh',
    'site/index.html',
    'unifi.sh',
  ]);
  expect(
    selectSkillsForProfile(
      skills,
      { skills: ['onboard-repo'], grants: { ...grants, github: true } },
      ['bash'],
    ).map(({ name }) => name),
  ).toEqual(['onboard-repo']);
  expect(
    selectSkillsForProfile(
      skills,
      { ...profile, grants: { ...grants, kube: 'admin' } },
      ['bash'],
    )[0]?.resources,
  ).toContain('audit.sh');
});

test('async native selection is resolved for every tool call, with no parent fallback', async () => {
  const root = tree({
    'parent/SKILL.md': doc('parent', 'resources: [notes]\n'),
    'parent/notes': 'parent only',
  });
  const { skills } = await loadSkills([root]);
  const seen: number[] = [];
  const tools = skillTools(async ({ conversationId }) => {
    seen.push(Number(conversationId));
    return Number(conversationId) === 1 ? skills : [];
  });
  const call = async (
    index: number,
    conversationId: string,
    args: Record<string, string>,
  ) => {
    const run = tools[index]!.execute;
    return await run(
      args,
      { conversationId: conversationId === 'parent' ? 1 : 2 } as Parameters<
        typeof run
      >[1],
      {} as Parameters<typeof run>[2],
    );
  };
  expect((await call(1, 'parent', { name: 'parent' })).isError).toBeUndefined();
  expect((await call(1, 'child', { name: 'parent' })).isError).toBe(true);
  expect(
    (await call(2, 'child', { name: 'parent', path: 'notes' })).isError,
  ).toBe(true);
  expect(JSON.stringify(await call(0, 'child', {}))).not.toContain('parent');
  expect(
    JSON.stringify(await call(2, 'parent', { name: 'parent', path: 'notes' })),
  ).toContain('parent only');
  expect(seen).toEqual([1, 2, 2, 2, 1]);
});
