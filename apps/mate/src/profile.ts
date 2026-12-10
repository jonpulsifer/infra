import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type {
  BrainProfile,
  ModelSetup,
  ProfileOptions,
  ProfilePrompts,
  SystemPrompts,
} from './brain-inputs.ts';
import { ConfigError } from './config.ts';
import { DISCORD_TONE } from './discord-call.ts';
import { type Log, plain } from './log.ts';
import { profileModel } from './model.ts';
import {
  effectiveGrants,
  PROFILES,
  type Profile,
  turnTimeoutMs,
} from './profiles.ts';
import { KTHX_SITE_GUIDANCE } from './site-tools.ts';
import {
  formatSkillsForSystemPrompt,
  loadSkills,
  type Skill,
} from './skills.ts';
import type { SurfaceName } from './surface.ts';

export const SKILL_DIRS = [
  'apps/mate/profile/skills',
  '.agents/skills',
] as const;
export const AGENTS_FILE = 'AGENTS.md';
export const PERSONA_FILE = 'apps/mate/profile/persona.md';
export const MEMORY_FILE = 'apps/mate/profile/memory.md';
export const MEMORY_HEADING = `# What you remember (${MEMORY_FILE})`;
export const OWNER_AGENTS_FILE = 'apps/mate/profile/owner-agents.md';
export const FALLBACK_PERSONA =
  "You are Rowbutt, the owner's coding and operations agent for this homelab.";

const SURFACES: Record<SurfaceName, string> = {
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
  const root = resolve(options.root);
  const [persona, owner, agents, memory, skills] = await Promise.all([
    readProfileFile(root, PERSONA_FILE, options.log),
    readProfileFile(root, OWNER_AGENTS_FILE, options.log),
    readProfileFile(root, AGENTS_FILE, options.log),
    options.memory ? null : loadMemorySeed(root, options.log),
    skillsIndex(root, options),
  ]);
  const prompts = (profile: Profile): SystemPrompts => {
    const rules = owner && ownerRules(owner, profile, options.log);
    const prompt = (surface: SurfaceName) => {
      const currentMemory = options.memory?.() ?? memory;
      return [
        persona ?? FALLBACK_PERSONA,
        surface === 'discord' && DISCORD_TONE,
        profile.preamble(SURFACES[surface], options),
        'For simple chat, answer in one sentence or two short lines. Skip greetings, recaps, and offers to do more unless useful. Give extra detail only when asked or needed to act safely.',
        rules &&
          `# Owner's standing instructions (global AGENTS.md)\n\n${rules}`,
        `# Overrides for this deployment\n\n${profile.overrides(effectiveGrants(profile.grants, options.configured), options.githubLogin?.() ?? null)}`,
        profile.grants.kthxSites && KTHX_SITE_GUIDANCE,
        agents && `# Repository instructions (AGENTS.md)\n\n${agents}`,
        currentMemory && `${MEMORY_HEADING}\n\n${currentMemory}`,
        skills,
      ]
        .filter(Boolean)
        .join('\n\n');
    };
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
  return Object.fromEntries(
    [...profiles].map((profile) => [profile.id, prompts(profile)]),
  );
}

export function brainProfiles(
  setup: ModelSetup,
  prompts: ProfilePrompts,
  processMs: number,
  profiles: ReadonlyMap<string, Profile> = PROFILES,
  chatModel?: string | null,
): ReadonlyMap<string, BrainProfile> {
  const process = { model: setup.model, thinking: setup.thinking };
  const chat = chatModel
    ? profileModel(setup, 'MATE_CHAT_MODEL', chatModel, 'low')
    : null;
  return new Map(
    [...profiles.values()].map((profile) => {
      const own = prompts[profile.id];
      if (!own) {
        throw new ConfigError(`profile ${profile.id} has no system prompt`);
      }
      const usesChat = profile.id === 'operator' || profile.id === 'default';
      const model = chat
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

function ownerRules(
  text: string,
  { id, ownerSections }: Profile,
  log: Log,
): string {
  if (!ownerSections) return text;
  const [head = '', ...sections] = text.split(/^(?=## )/m);
  const name = (section: string) =>
    (section.split('\n', 1)[0] ?? '').slice(3).trim();
  const found = new Set(sections.map(name));
  for (const section of ownerSections) {
    if (!found.has(section)) {
      log.warn('owner instructions section missing', { profile: id, section });
    }
  }
  return [head, ...sections.filter((s) => ownerSections.includes(name(s)))]
    .join('')
    .trim();
}

async function skillsIndex(
  root: string,
  { workspace, log }: ProfileOptions,
): Promise<string> {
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
    const filePath = inWorkspace(skill.filePath, root, workspace);
    const earlier = byName.get(skill.name);
    if (earlier) {
      log.warn('duplicate skill name', {
        name: skill.name,
        kept: filePath,
        dropped: earlier.filePath,
      });
    }
    byName.set(skill.name, { ...skill, filePath });
  }
  return formatSkillsForSystemPrompt([...byName.values()]);
}

function inWorkspace(path: string, root: string, workspace: string): string {
  return path.startsWith(`${root}/`)
    ? `${workspace}${path.slice(root.length)}`
    : path;
}
