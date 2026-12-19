import type { Context, Tool } from '@earendil-works/pi-ai';
import type { McpStatus } from './brain-inputs.ts';
import { type Decisions, rememberInspector } from './private-inspector.ts';
import { SUBAGENT_RUN_TOOL, SUBAGENT_SPAWN_TOOL } from './profiles.ts';
import type { PromptFacts } from './prompt-compiler.ts';
export type PromptObservation = {
  decisions?: Decisions;
  prompt: string;
  facts: PromptFacts;
};
export type ContextInspector = PromptFacts & {
  tools: number;
  shell: boolean;
  delegation: boolean;
};

export function inputSizes(
  context: Context,
  servers: McpStatus[],
  preferences: string | null,
) {
  return inspectInput(context, servers, preferences).sizes;
}

export function inspectInput(
  context: Context,
  servers: McpStatus[],
  preferences: string | null,
  observation?: PromptObservation,
) {
  const owners = new Map(
    servers.flatMap((s) => s.tools.map((name) => [name, s.name] as const)),
  );
  const tools = new Map<string, Tool>(context.tools?.map((t) => [t.name, t]));
  const sections = new Map<string, string | null>();
  let prompt = (context.systemPrompt?.length ?? 0) + (preferences?.length ?? 0);
  let session = 0;
  for (const m of context.messages) {
    if (m.role === 'system') {
      prompt +=
        typeof m.content === 'string'
          ? m.content.length
          : m.content.reduce((sum, b) => sum + b.text.length, 0);
      for (const [key, value] of Object.entries(m.sections ?? {}))
        sections.set(key, value);
      for (const t of m.toolsRemoved ?? []) tools.delete(t.name);
      for (const t of m.toolsAdded ?? []) tools.set(t.name, t);
    } else if (typeof m.content === 'string') session += m.content.length;
    else
      for (const b of m.content) {
        if (b.type === 'text') session += b.text.length;
        else if (b.type === 'thinking') session += b.thinking.length;
        else if (b.type === 'toolCall')
          session += b.name.length + JSON.stringify(b.arguments).length;
      }
  }
  for (const value of sections.values()) prompt += value?.length ?? 0;
  const sizes = new Map([
    ['Prompt', prompt],
    ['Session incl. tool results', session],
    ['Other tools', 0],
  ]);
  for (const { name, description, parameters } of tools.values()) {
    const owner = owners.get(name);
    const key = owner ? `MCP · ${owner}` : 'Other tools';
    sizes.set(
      key,
      (sizes.get(key) ?? 0) +
        JSON.stringify({ name, description, parameters }).length,
    );
  }
  const inspector: ContextInspector | undefined =
    observation && sections.get('mate') === observation.prompt
      ? {
          ...observation.facts,
          tools: tools.size,
          shell: tools.has('bash'),
          delegation:
            tools.has(SUBAGENT_RUN_TOOL) || tools.has(SUBAGENT_SPAWN_TOOL),
        }
      : undefined;
  if (inspector && observation?.decisions) {
    rememberInspector(inspector, {
      ...observation.decisions,
      excluded: observation.decisions.excluded.filter(
        (name) => !tools.has(name),
      ),
    });
  }
  return {
    inspector,
    sizes: [...sizes]
      .sort((a, b) => b[1] - a[1])
      .map(([label, n]) => ({ label, tokens: Math.ceil(n / 4) })),
  };
}
