export const PROMPT_TIERS = [
  '1. Guardrails',
  '2. Environment & Harness',
  '3. Repository Map',
  '4. Skills',
  '5. Agent & Session',
] as const;

export interface PromptSection {
  tier?: number;
  title: string;
  source: 'Compiled' | 'Hardcoded' | 'Inherited' | 'Configured' | 'Dynamic';
  text: string;
}

export interface CommunicationDefaults {
  readonly webNarration?: boolean | undefined;
  readonly webHandoff?: boolean | undefined;
  readonly sitePalette?: boolean | undefined;
  readonly style?: string | undefined;
}

export interface SubagentPromptContext {
  readonly instructions: string;
  readonly workspace?: string | undefined;
}

export interface PromptFacts {
  tiers: number[];
  skills: number;
  repositoryInstructions: number;
  repositorySkills: number;
  agentMemory: boolean;
  sharedMemory: boolean;
  teamMemory?: boolean;
  customPersona: boolean;
  agentInstructions: boolean;
}

export interface PromptTurn {
  readonly observePrivateMemory?: (included: boolean) => void;
  readonly observeFacts?: (facts: PromptFacts) => void;
  readonly repository?:
    | import('./repo-source.ts').RepoSourceContext
    | undefined;
  readonly privateMemory?: string | undefined;
  readonly scopedMemory?: string | undefined;
  readonly requester?: string | null | undefined;
  readonly toolNames?: readonly string[] | undefined;
  readonly personalPersona?: string | null;
  readonly communication?: CommunicationDefaults | undefined;
  readonly subagent?: SubagentPromptContext | undefined;
}

type Block = string | false | null | undefined;
export type PromptBlocks = Partial<
  Record<(typeof PROMPT_TIERS)[number], readonly Block[]>
>;

export function compilePrompt(blocks: PromptBlocks): PromptSection[] {
  return PROMPT_TIERS.flatMap((title, position) => {
    const body = blocks[title]
      ?.map((text) => (text || '').trim())
      .filter(Boolean)
      .join('\n\n');
    return body
      ? [
          {
            title,
            tier: position + 1,
            source: 'Compiled',
            text: `# ${title}\n\n${body}`,
          },
        ]
      : [];
  });
}

export function renderPrompt(sections: readonly PromptSection[]): string {
  return sections.map(({ text }) => text).join('\n\n');
}

export function withPromptHarness(
  prompt: string | undefined,
  block: string,
): string {
  const heading = `# ${PROMPT_TIERS[1]}`;
  const text = prompt?.trim() ?? '';
  const lines = text.split('\n');
  const later = new Set(PROMPT_TIERS.slice(2).map((title) => `# ${title}`));
  const section = `${heading}\n\n${block}`;
  let fence = '';
  for (const [index, line] of lines.entries()) {
    fence = nextFence(line, fence);
    if (fence) continue;
    if (line === heading) {
      lines.splice(index + 1, 0, '', block);
      return lines.join('\n');
    }
    if (later.has(line)) {
      lines.splice(index, 0, section, '');
      return lines.join('\n');
    }
  }
  return [text, section].filter(Boolean).join('\n\n');
}

export function promptBlock(
  title: string,
  text: string | null | undefined,
): string | undefined {
  return text?.trim()
    ? `## ${title}\n\n${nestHeadings(text.trim(), 2)}`
    : undefined;
}

function nextFence(line: string, fence: string): string {
  const marker = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
  if (!marker) return fence;
  if (!fence) return marker[1]!;
  return marker[1]!.startsWith(fence) && !marker[2]!.trim() ? '' : fence;
}

function nestHeadings(text: string, depth: number): string {
  let fence = '';
  const result: string[] = [];
  for (const line of text.split('\n')) {
    fence = nextFence(line, fence);
    if (!fence) {
      const setext = /^ {0,3}(=+|-+)\s*$/.exec(line);
      const previous = result.at(-1);
      if (setext && previous?.trim() && /^ {0,3}[\w\p{L}]/u.test(previous)) {
        result[result.length - 1] =
          `${'#'.repeat((setext[1]![0] === '=' ? 1 : 2) + depth)} ${previous.trim()}`;
        continue;
      }
    }
    result.push(
      fence
        ? line
        : line.replace(
            /^( {0,3})(#{1,6})(?=\s|$)/,
            (_, space, hashes) =>
              space + '#'.repeat(Math.min(6, hashes.length + depth)),
          ),
    );
  }
  if (fence) result.push(fence);
  return result.join('\n');
}
