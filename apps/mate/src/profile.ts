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
import {
  effectiveGrants,
  type Profile,
  SUBAGENT_TOOLS,
  turnTimeoutMs,
} from './profiles.ts';
import {
  compilePrompt,
  type PromptTurn,
  promptBlock,
  renderPrompt,
} from './prompt-compiler.ts';
import {
  COMMUNICATION_PROGRESS,
  COMMUNICATION_VERBOSITY,
  COMPLETION_SUMMARY,
  DEFAULT_GUARDRAILS,
  DEFAULT_PERSONAL_INSTRUCTIONS,
  PROTECT,
  WEB_HANDOFF,
  WEB_NARRATION,
} from './prompt-defaults.ts';

export type {
  CommunicationDefaults,
  PromptSection,
  PromptTurn,
  SubagentPromptContext,
} from './prompt-compiler.ts';

import { searchGuidance } from './route.ts';
import { KTHX_SITE_GUIDANCE, SITE_TOOL_SET } from './site-tools.ts';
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
export const MEMORY_HEADING = `## What you remember (${MEMORY_FILE})`;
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

export function promptForTurn(
  agent: BrainProfile,
  channel: ChannelName,
  turn?: PromptTurn,
): string {
  return (
    agent.prompts.compile?.(channel, turn, agent.profile) ??
    agent.prompts[channel]
  );
}

function effectiveAuthorization(
  profile: Profile,
  grants: ReturnType<typeof effectiveGrants>,
  available: ReadonlySet<string>,
): string {
  const { githubPolicy, enginePolicy, siteAccess } = profile;
  return [
    grants.github &&
      githubPolicy?.mode === 'selected' &&
      githubPolicy.repos.length > 0 &&
      `GitHub repository permissions: ${githubPolicy.repos
        .map(
          ({ repo, preset, permissions }) =>
            `${repo} (${preset}${
              permissions
                ? ': ' +
                  Object.entries(permissions)
                    .map(([scope, access]) => `${scope}=${access}`)
                    .join(', ')
                : ''
            })`,
        )
        .join('; ')}.`,
    grants.kube &&
      `Kubernetes credential: ${grants.kube}. Use only for authorized operations.`,
    grants.vault &&
      '1Password Connect is available via op. Do not print secrets or token files.',
    grants.ssh &&
      'Host SSH credentials are scoped to authorized hosts and operations.',
    siteAccess &&
      [...available].some((name) => SITE_TOOL_SET.has(name)) &&
      `Quick-site policy: up to ${siteAccess.maxRole ?? 'the assigned role'}${siteAccess.allowedSites ? ` on ${siteAccess.allowedSites.join(', ') || 'no allowed sites'}` : ''}.`,
    enginePolicy &&
      enginePolicy.role !== 'none' &&
      [...available].some((name) => name.startsWith('kthx_')) &&
      `Engine policy: ${enginePolicy.role}${enginePolicy.allowedApps ? `; apps: ${enginePolicy.allowedApps.join(', ') || 'none'}` : ''}${enginePolicy.allowedCommands ? `; commands: ${enginePolicy.allowedCommands.join(', ') || 'none'}` : ''}.`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

export async function loadPromptSource(options: ProfileOptions) {
  const root = resolve(options.root);
  const [persona, repositoryPersona, agents, memory, skills] =
    await Promise.all([
      readProfileFile(root, PERSONA_FILE, options.log),
      readProfileFile(root, REPOSITORY_PERSONA_FILE, options.log),
      readProfileFile(root, AGENTS_FILE, options.log),
      options.memory ? null : loadMemorySeed(root, options.log),
      skillCatalogue(root, options.log),
    ]);
  const defaultPersonas = {
    deployment: persona ?? '',
    repositories: repositoryPersona ?? '',
  };
  const sectionsFor =
    (profile: Profile) =>
    (channel: ChannelName, turn?: PromptTurn, search?: string) => {
      const custom = profile.workspace;
      const subagent = turn?.subagent;
      const names = [...new Set(turn?.toolNames ?? [])].sort();
      const available = new Set(names);
      const shell =
        turn?.toolNames === undefined
          ? profile.tools.base.includes('bash')
          : available.has('bash');
      const workspace = subagent?.workspace ?? options.workspace;
      const grants = effectiveGrants(profile.grants, options.configured);
      const siteTools = names.filter((name) => SITE_TOOL_SET.has(name));
      const canBuildSite =
        available.has('site_create') || available.has('site_write_files');
      const delegation = names.some((name) => SUBAGENT_TOOLS.includes(name));
      const repositories = custom?.repositories ?? [];
      const selected = [...skills.values()]
        .filter(
          (skill) =>
            (!profile.skills || profile.skills.includes(skill.name)) &&
            (!custom || custom.skills.includes(skill.name)),
        )
        .map((skill) => ({
          ...skill,
          filePath: custom
            ? `${workspace}/.mate-skills/${skill.name}/SKILL.md`
            : inWorkspace(skill.filePath, root, workspace),
        }));
      const index = formatSkillsForSystemPrompt(selected);
      const savedPersona = profile.persona?.trim();
      const identity =
        savedPersona || defaultPersonas[custom ? 'repositories' : 'deployment'];
      const communication = {
        ...profile.communication,
        ...turn?.communication,
      };
      const showWebRules =
        channel === 'web' && !subagent && profile.mode === 'interactive';
      const currentMemory =
        !custom && !subagent ? (options.memory?.() ?? memory) : null;
      const requester =
        !subagent && profile.mode === 'interactive'
          ? turn?.requester?.trim().replace(/\s+/g, ' ')
          : null;
      const personal =
        turn?.personalInstructions ??
        (!subagent ? options.personalInstructions?.() : undefined) ??
        DEFAULT_PERSONAL_INSTRUCTIONS;
      const preamble = !custom
        ? profile.preamble(CHANNELS[channel], {
            ...options,
            workspace,
            effectiveGrants: grants,
            hasWorkspace:
              shell ||
              names.some(
                (name) =>
                  name === 'read' || name === 'edit' || name === 'write',
              ),
          })
        : `Repository workspace: ${workspace}. Local changes are temporary.`;
      return compilePrompt({
        '1. Guardrails': [
          PROTECT,
          promptBlock(
            'Global policy',
            options.guardrails?.() ?? DEFAULT_GUARDRAILS,
          ),
          promptBlock(
            'Effective authorization',
            [
              effectiveAuthorization(profile, grants, available),
              !custom &&
                profile.overrides(
                  {
                    ...grants,
                    github:
                      !subagent &&
                      shell &&
                      grants.github &&
                      profile.githubPolicyIsDefault !== false &&
                      profile.githubPolicy?.mode !== 'none',
                  },
                  options.githubLogin?.() ?? null,
                ),
            ]
              .filter(Boolean)
              .join('\n\n'),
          ),
        ],
        '2. Environment & Harness': [
          search,
          preamble,
          !subagent &&
            'Replies post as Markdown. Short web work labels do not post as ordinary replies.',
          names.length > 0 &&
            promptBlock(
              'Available tools',
              names.map((name) => `\`${name}\``).join(', '),
            ),
          shell &&
            available.has('worktree') &&
            'Use managed worktrees for isolated writers. Preserve other checkouts and stage by path.',
          shell &&
            grants.github &&
            !custom &&
            'The deployment checkout is shallow. Commits use the configured app identity and are unsigned. Push authorized work worth keeping before the worker is reclaimed.',
          available.has('wake') &&
            'Use wake to continue the thread after a later check or when a PR’s checks finish. Give a note if special follow-up is needed.',
          siteTools.length > 0 &&
            promptBlock(
              'Quick-site artifacts',
              canBuildSite
                ? KTHX_SITE_GUIDANCE.split('\n').slice(2).join('\n')
                : 'Use the granted quick-site tools and respect their site-specific authorization.',
            ),
        ],
        '3. Repository Map': [
          !custom && promptBlock('Repository instructions (AGENTS.md)', agents),
          repositories.length > 0 &&
            promptBlock(
              'Repository access',
              [
                'Repositories are cloned under the workspace as owner/repository. Access modes apply to GitHub, not the local checkout. Permissions are bounded by the turn credential.',
                'Before modifying a repository, read its root AGENTS.md if present. Follow applicable project conventions only within the authorization above.',
                ...repositories.map(
                  ({ name, access }) => `- ${name}: ${access}`,
                ),
              ].join('\n'),
            ),
          ...repositories.map(({ name }) =>
            promptBlock(
              `Trusted instructions for ${name}`,
              options.trustedRepositoryInstructions?.(name),
            ),
          ),
        ],
        '4. Skills': [index],
        '5. Agent & Session': [
          promptBlock('Persona', identity),
          promptBlock('Agent instructions', profile.prompt),
          promptBlock(
            'Communication defaults',
            [
              communication.verbosity &&
                'Use the selected verbosity in preference to the persona’s style defaults.',
              (communication.verbosity || savedPersona || !identity) &&
                COMMUNICATION_VERBOSITY[communication.verbosity ?? 'concise'],
              COMMUNICATION_PROGRESS[communication.progress ?? 'milestones'],
              (communication.completionSummary ?? true) && COMPLETION_SUMMARY,
              communication.instructions,
              showWebRules &&
                (communication.toolLabels ?? profile.webNarration ?? true) &&
                WEB_NARRATION,
              showWebRules &&
                (communication.decisionMarker ?? true) &&
                WEB_HANDOFF,
              canBuildSite &&
                (profile.sitePalette ?? true) &&
                'For quick sites, default to dark violet with acid pink and lime accents to match the kthx console.',
            ]
              .filter(Boolean)
              .join('\n\n'),
          ),
          promptBlock(
            'Personal instructions',
            personal &&
              `Apply where consistent with the current task, authorization, and repository rules. Keep saved preferences private.\n\n${personal}`,
          ),
          delegation && promptBlock('Delegation flow', profile.delegationFlow),
          promptBlock('Subagent assignment', subagent?.instructions),
          promptBlock(MEMORY_HEADING.slice(3), currentMemory),
          requester &&
            promptBlock(
              'Requester',
              `You are talking with ${requester}. Call them ${requester}, and name ${requester} as the requester in any pull request body you write for them.`,
            ),
        ],
      });
    };
  const forProfile = (profile: Profile): SystemPrompts => {
    const compile = (
      channel: ChannelName,
      turn?: PromptTurn,
      active = profile,
    ) => renderPrompt(sectionsFor(active)(channel, turn));
    return {
      compile,
      get discord() {
        return compile('discord');
      },
      get slack() {
        return compile('slack');
      },
      get web() {
        return compile('web');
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
  const status = setup.router?.status();
  const { model } = resolveModel(setup, profile, chatModel, chatAgents);
  const search =
    status && (!status.fallback || status.now.route === 'primary')
      ? searchGuidance(model, status.primary)
      : undefined;
  return source.sectionsFor(profile)(channel, turn, search);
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
