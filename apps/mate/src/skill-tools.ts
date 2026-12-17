import type {
  ToolExecutionApi,
  ToolRegistration,
} from '@earendil-works/pi-durable';
import { Type } from 'typebox';
import { decodeSkillText, validResourcePath } from './skill-files.ts';
import { compactDescription, type Skill, visibleSkills } from './skills.ts';

export const SKILL_TOOL_NAMES = [
  'skill_list',
  'skill_load',
  'skill_resource',
] as const;
const PAGE_SIZE = 24;
const name = Type.String({ minLength: 1, maxLength: 64 });
const List = Type.Object(
  { after: Type.Optional(name) },
  { additionalProperties: false },
);
const Load = Type.Object({ name }, { additionalProperties: false });
const Resource = Type.Object(
  { name, path: Type.String({ minLength: 1, maxLength: 240 }) },
  { additionalProperties: false },
);

function text(value: string) {
  return { output: [{ type: 'text' as const, text: value }] };
}

const unavailable = () => ({
  ...text('Skill or declared text resource unavailable.'),
  isError: true,
});

export type SkillToolSelection =
  | readonly Skill[]
  | ((api: ToolExecutionApi) => readonly Skill[] | Promise<readonly Skill[]>);

/** Resolve the effective selection for each execution, including child restrictions. No executor or filesystem access. */
export function skillTools(
  selected: SkillToolSelection,
  /** Optional agent-visible directories, never registry host paths. */
  sandboxDirectories?: ReadonlyMap<string, string>,
): ToolRegistration[] {
  const fixed =
    typeof selected === 'function' ? undefined : visibleSkills(selected);
  if (fixed?.length === 0) return [];
  const visibleFor = async (api: ToolExecutionApi) => {
    if (typeof selected !== 'function') return fixed ?? [];
    try {
      return visibleSkills(await selected(api));
    } catch {
      // Scope could not be resolved. Never fall back to the parent's selection.
      return [];
    }
  };
  const directories = new Map(sandboxDirectories);
  const list: ToolRegistration<typeof List> = {
    name: 'skill_list',
    description:
      'List eligible skills by name and description. Pass next as after to retrieve another page.',
    parameters: List,
    replay: 'safe',
    execute: async ({ after }, api) => {
      const visible = await visibleFor(api);
      const index =
        after === undefined
          ? -1
          : visible.findIndex((skill) => skill.name === after);
      if (after !== undefined && index === -1) return unavailable();
      const start = index + 1;
      const page = visible.slice(start, start + PAGE_SIZE);
      return text(
        JSON.stringify({
          skills: page.map(({ name, description }) => ({
            name,
            description: compactDescription(description),
          })),
          next: start + PAGE_SIZE < visible.length ? page.at(-1)?.name : null,
        }),
      );
    },
  };
  const load: ToolRegistration<typeof Load> = {
    name: 'skill_load',
    description:
      'Read an eligible skill by exact name and list its declared resources. Loading a skill does not grant permissions.',
    parameters: Load,
    replay: 'safe',
    execute: async ({ name }, api) => {
      const skill = (await visibleFor(api)).find(
        (skill) => skill.name === name,
      );
      if (!skill) return unavailable();
      return text(
        JSON.stringify({
          name,
          instructions: skill.body,
          resources: skill.resources,
          sandboxDirectory: directories.get(name),
        }),
      );
    },
  };
  const resource: ToolRegistration<typeof Resource> = {
    name: 'skill_resource',
    description:
      'Read a declared UTF-8 resource of an eligible skill by its exact relative path. Does not execute the resource.',
    parameters: Resource,
    replay: 'safe',
    execute: async ({ name, path }, api) => {
      const skill = (await visibleFor(api)).find(
        (skill) => skill.name === name,
      );
      if (
        typeof path !== 'string' ||
        !validResourcePath(path) ||
        !skill?.resources.includes(path)
      )
        return unavailable();
      const resource = skill.files.find((file) => file.path === path);
      if (!resource) return unavailable();
      try {
        const content = decodeSkillText(
          Buffer.from(resource.content, 'base64'),
        );
        if (content.includes('\0')) return unavailable();
        return text(JSON.stringify({ name, path, content }));
      } catch {
        return unavailable();
      }
    },
  };
  return [list, load, resource];
}
