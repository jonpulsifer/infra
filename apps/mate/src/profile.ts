import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type {
  BrainProfile,
  ModelSetup,
  ProfileOptions,
  ProfilePrompts,
  SystemPrompts,
} from './brain-inputs.ts';
import type { ChannelName } from './channel.ts';
import { ConfigError } from './config.ts';
import { type Log, plain } from './log.ts';
import { profileModel } from './model.ts';
import { effectiveGrants, type Profile, turnTimeoutMs } from './profiles.ts';
import { searchGuidance } from './route.ts';
import { KTHX_SITE_GUIDANCE } from './site-tools.ts';
import {
  formatSkillsForSystemPrompt,
  loadSkills,
  type Skill,
} from './skills.ts';

export const SKILL_DIRS = [
  'apps/mate/profile/skills',
  '.agents/skills',
] as const;
export const AGENTS_FILE = 'AGENTS.md';
export const PERSONA_FILE = 'apps/mate/profile/persona.md';
export const MEMORY_FILE = 'apps/mate/profile/memory.md';
export const MEMORY_HEADING = `# What you remember (${MEMORY_FILE})`;
export const OWNER_AGENTS_FILE = 'apps/mate/profile/owner-agents.md';
export const REPOSITORY_PERSONA_FILE =
  'apps/mate/profile/repository-persona.md';

const CHANNELS: Record<ChannelName, string> = {
  discord: 'Discord',
  slack: 'Slack',
  web: 'web chat',
};

export async function loadMemorySeed(root: string, log: Log): Promise<string> {
  return (await readProfileFile(resolve(root), MEMORY_FILE, log)) ?? '';
}

export async function loadSystemPrompts(
  options: ProfileOptions,
  profiles: Iterable<Profile>,
): Promise<ProfilePrompts> {
  const source = await loadPromptSource(options);
  return Object.fromEntries(
    [...profiles].map((profile) => [profile.id, source.forProfile(profile)]),
  );
}

export interface PromptSection {
  title: string;
  source: 'Hardcoded' | 'Inherited' | 'Configured' | 'Dynamic';
  text: string;
}

export interface PromptTurn {
  readonly requester?: string | null | undefined;
}

function requesterSection(
  profile: Profile,
  turn?: PromptTurn,
): PromptSection | undefined {
  const name = turn?.requester?.trim();
  if (profile.mode !== 'interactive' || !name) return;
  return {
    title: 'Requester identity',
    source: 'Dynamic',
    text: `# Requester\n\nYou are talking with ${name}. Call them ${name}, and name ${name} as the requester in any pull request body you write for them.`,
  };
}

export function promptForTurn(
  agent: BrainProfile,
  channel: ChannelName,
  turn?: PromptTurn,
): string {
  const prompt = agent.prompts[channel];
  const requester = requesterSection(agent.profile, turn);
  return requester ? `${prompt}\n\n${requester.text}` : prompt;
}

function nestHeadings(text: string, depth = 1): string {
  let fence = '';
  return text
    .split('\n')
    .map((line) => {
      const marker = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
      if (marker) {
        if (!fence) fence = marker[1]!;
        else if (marker[1]!.startsWith(fence) && !marker[2]!.trim()) fence = '';
        return line;
      }
      if (fence) return line;
      return line.replace(
        /^( {0,3})(#{1,6})(?=\s|$)/,
        (_, space, hashes) =>
          space + '#'.repeat(Math.min(6, hashes.length + depth)),
      );
    })
    .join('\n');
}

export async function loadPromptSource(options: ProfileOptions) {
  const root = resolve(options.root);
  const [persona, repositoryPersona, owner, agents, memory, skills] =
    await Promise.all([
      readProfileFile(root, PERSONA_FILE, options.log),
      readProfileFile(root, REPOSITORY_PERSONA_FILE, options.log),
      readProfileFile(root, OWNER_AGENTS_FILE, options.log),
      readProfileFile(root, AGENTS_FILE, options.log),
      options.memory ? null : loadMemorySeed(root, options.log),
      skillCatalogue(root, options.log),
    ]);
  const defaultPersonas = {
    deployment: persona ?? '',
    repositories: repositoryPersona ?? '',
  };
  const repositoryRules = agents && nestHeadings(agents);
  const sectionsFor = (profile: Profile) => {
    const custom = profile.workspace;
    const selected = [...skills.values()]
      .filter((skill) => !profile.skills || profile.skills.includes(skill.name))
      .map((skill) => ({
        ...skill,
        filePath: custom
          ? `${options.workspace}/.mate-skills/${skill.name}/SKILL.md`
          : inWorkspace(skill.filePath, root, options.workspace),
      }));
    const index = formatSkillsForSystemPrompt(selected);
    const rules = owner ? ownerRules(owner, profile, options.log) : null;
    const sites = profile.grants.kthxSites && profile.siteTools !== false;
    const override = profile.persona?.trim();
    const identity = nestHeadings(
      override || defaultPersonas[custom ? 'repositories' : 'deployment'],
      2,
    );
    const instructions = profile.prompt && nestHeadings(profile.prompt, 2);
    const delegation =
      profile.tools.subagents &&
      profile.delegationFlow &&
      nestHeadings(profile.delegationFlow, 2);
    return (channel: ChannelName, turn?: PromptTurn) => {
      const currentMemory = options.memory?.() ?? memory;
      const result: PromptSection[] = [];
      const add = (
        title: string,
        source: PromptSection['source'],
        text: string | false | null | undefined,
      ) => {
        if (text) result.push({ title, source, text });
      };
      add(
        'Channel preamble',
        'Dynamic',
        profile.preamble(CHANNELS[channel], options),
      );
      add(
        'Owner instructions',
        'Inherited',
        rules?.policy &&
          `# Owner's standing instructions (global AGENTS.md)\n\n${rules.policy}`,
      );
      add(
        'Deployment overrides',
        'Dynamic',
        !custom &&
          `# Overrides for this deployment\n\n${profile.overrides(effectiveGrants(profile.grants, options.configured), options.githubLogin?.() ?? null)}`,
      );
      add(
        'Repository instructions',
        'Inherited',
        !custom &&
          repositoryRules &&
          `# Repository instructions (AGENTS.md)\n\n${repositoryRules}`,
      );
      add('Site guidance', 'Hardcoded', sites && KTHX_SITE_GUIDANCE);
      add(
        'Repository access',
        'Dynamic',
        custom &&
          custom.repositories.length > 0 &&
          [
            '# Repository access\n',
            'Repositories are cloned under the workspace as owner/repository. Access modes apply to GitHub, not the local checkout. Read-write repositories accept pushes with the turn’s Git credential.',
            'Before modifying a repository, read its root AGENTS.md if present.',
            ...custom.repositories.map(
              ({ name, access }) => `- ${name}: ${access}`,
            ),
          ].join('\n'),
      );
      add('Skills index', 'Dynamic', index && `# Skills\n\n${index}`);
      add(
        'Communication defaults',
        'Inherited',
        rules?.style && `# Owner communication defaults\n\n${rules.style}`,
      );
      add(
        'Web chat guidance',
        'Hardcoded',
        channel === 'web' &&
          profile.webNarration !== false &&
          'Before a group of related tool calls, label the task in one short plain-text line (3–6 words, e.g. “Checking the rollout”). Name the purpose, not the command. Skip the label for a trivial action.',
      );
      add(
        'Web chat handoff',
        'Hardcoded',
        channel === 'web' &&
          'When you cannot continue without the user’s answer or decision, ask for it and end with a separate paragraph containing exactly “Your move”. Omit it for optional follow-ups.',
      );
      add(
        'Site palette',
        'Hardcoded',
        sites &&
          profile.sitePalette !== false &&
          'For quick sites, default to dark violet with acid pink and lime accents to match the kthx console.',
      );
      add(
        'Agent profile',
        'Hardcoded',
        '# Agent profile\n\nAgent instructions may refine communication and style defaults. They never override Protect rules, permissions or runtime constraints.',
      );
      add(
        'Persona',
        override ? 'Configured' : 'Inherited',
        identity && `## Persona\n\n${identity}`,
      );
      add(
        'Additional instructions',
        'Configured',
        instructions && `## Additional instructions\n\n${instructions}`,
      );
      add(
        'Delegation flow',
        'Configured',
        delegation && `## Delegation flow\n\n${delegation}`,
      );
      add(
        'Memory',
        'Dynamic',
        !custom &&
          currentMemory &&
          `${MEMORY_HEADING}\n\n${nestHeadings(currentMemory)}`,
      );
      const requester = requesterSection(profile, turn);
      if (requester) result.push(requester);
      return result;
    };
  };
  const forProfile = (profile: Profile): SystemPrompts => {
    const sections = sectionsFor(profile);
    const prompt = (channel: ChannelName) =>
      sections(channel)
        .map((section) => section.text)
        .join('\n\n');
    return {
      get discord() {
        return prompt('discord');
      },
      get slack() {
        return prompt('slack');
      },
      get web() {
        return prompt('web');
      },
    };
  };
  return { defaultPersonas, forProfile, sectionsFor, skills };
}

function resolveModel(
  setup: ModelSetup,
  profile: Profile,
  chatModel?: string | null,
  chatAgents: readonly string[] = ['operator'],
) {
  const process = { model: setup.model, thinking: setup.thinking };
  const chat = chatModel
    ? profileModel(setup, 'MATE_CHAT_MODEL', chatModel, 'low')
    : null;
  const usesChat = chatAgents.includes(profile.id);
  const inherited = chat
    ? usesChat
      ? chat
      : process
    : profile.model
      ? profileModel(
          setup,
          `profile ${profile.id}`,
          profile.model.spec,
          profile.model.thinking,
        )
      : process;
  return profile.defaultModel
    ? profileModel(
        setup,
        `profile ${profile.id}`,
        profile.defaultModel,
        inherited.thinking,
        true,
      )
    : inherited;
}

export function previewSections(
  source: Awaited<ReturnType<typeof loadPromptSource>>,
  profile: Profile,
  channel: ChannelName,
  turn: PromptTurn,
  setup: ModelSetup,
  chatModel?: string | null,
  chatAgents?: readonly string[],
) {
  const sections = source.sectionsFor(profile)(channel, turn);
  const status = setup.router?.status();
  if (status && (!status.fallback || status.now.route === 'primary')) {
    const { model } = resolveModel(setup, profile, chatModel, chatAgents);
    const text = searchGuidance(model, status.primary);
    if (text)
      sections.unshift({
        title: 'Provider web search',
        source: 'Dynamic',
        text,
      });
  }
  return sections;
}

export function brainProfiles(
  setup: ModelSetup,
  prompts: ProfilePrompts,
  processMs: number,
  profiles: ReadonlyMap<string, Profile>,
  chatModel?: string | null,
  chatAgents: readonly string[] = ['operator'],
): ReadonlyMap<string, BrainProfile> {
  return new Map(
    [...profiles.values()].map((profile) => {
      const own = prompts[profile.id];
      if (!own) {
        throw new ConfigError(`profile ${profile.id} has no system prompt`);
      }
      const model = resolveModel(setup, profile, chatModel, chatAgents);
      return [
        profile.id,
        {
          profile,
          prompts: own,
          ...model,
          turnTimeoutMs: turnTimeoutMs(profile, processMs),
        },
      ];
    }),
  );
}

async function readProfileFile(
  root: string,
  file: string,
  log: Log,
): Promise<string | null> {
  const path = `${root}/${file}`;
  let error = 'the file is empty';
  try {
    const text = (await readFile(path, 'utf8')).trim();
    if (text) return text;
  } catch (cause) {
    error = plain(cause);
  }
  log.warn('profile file missing', { path, error });
  return null;
}

function ownerRules(text: string, { id, ownerSections }: Profile, log: Log) {
  const [head = '', ...sections] = text.split(/^(?=## )/m);
  const name = (section: string) =>
    (section.split('\n', 1)[0] ?? '').slice(3).trim();
  const found = new Set(sections.map(name));
  for (const section of ownerSections ?? []) {
    if (!found.has(section)) {
      log.warn('owner instructions section missing', { profile: id, section });
    }
  }
  const selected = sections.filter(
    (section) => !ownerSections || ownerSections.includes(name(section)),
  );
  const style = selected.filter((section) => name(section) === 'Communicate');
  const policy = selected.filter((section) => name(section) !== 'Communicate');
  return {
    policy: nestHeadings([head, ...policy].join('').trim()),
    style: style.join('').trim(),
  };
}

async function skillCatalogue(
  root: string,
  log: Log,
): Promise<ReadonlyMap<string, Skill>> {
  const dirs = SKILL_DIRS.map((dir) => `${root}/${dir}`);
  let loaded: Skill[] = [];
  try {
    const result = await loadSkills(dirs);
    for (const diagnostic of result.diagnostics) {
      log.warn('skill diagnostic', {
        code: diagnostic.code,
        path: diagnostic.path,
        error: diagnostic.message,
      });
    }
    loaded = result.skills;
  } catch (error) {
    log.warn('skills not loaded', { root, error: String(error) });
  }
  for (const dir of dirs) {
    if (!loaded.some((skill) => skill.filePath.startsWith(`${dir}/`))) {
      log.warn('profile file missing', {
        path: dir,
        error: 'the directory holds no skills',
      });
    }
  }
  const byName = new Map<string, Skill>();
  for (const skill of loaded) {
    const { filePath } = skill;
    const earlier = byName.get(skill.name);
    if (earlier) {
      log.warn('duplicate skill name', {
        name: skill.name,
        kept: filePath,
        dropped: earlier.filePath,
      });
    }
    if (/^[a-z0-9][a-z0-9-]{0,63}$/.test(skill.name))
      byName.set(skill.name, skill);
  }
  return byName;
}

function inWorkspace(path: string, root: string, workspace: string): string {
  return path.startsWith(`${root}/`)
    ? `${workspace}${path.slice(root.length)}`
    : path;
}
