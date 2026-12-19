import { z } from 'zod';
import {
  COMMUNICATION_PROGRESS,
  COMMUNICATION_VERBOSITY,
  COMPLETION_SUMMARY,
  DEFAULT_PERSONAL_INSTRUCTIONS,
  WEB_HANDOFF,
  WEB_NARRATION,
} from './prompt-defaults.ts';

export const PROMPT_DEFAULTS = {
  deploymentPersona: ['Crew persona', 'Identity', ''],
  repositoryPersona: ['Repository agent persona', 'Identity', ''],
  personalInstructions: [
    'Inherited agent instructions',
    'Identity',
    DEFAULT_PERSONAL_INSTRUCTIONS,
  ],
  verbosityMinimal: [
    'Minimal replies',
    'Communication',
    COMMUNICATION_VERBOSITY.minimal,
  ],
  verbosityConcise: [
    'Concise replies',
    'Communication',
    COMMUNICATION_VERBOSITY.concise,
  ],
  verbosityDetailed: [
    'Detailed replies',
    'Communication',
    COMMUNICATION_VERBOSITY.detailed,
  ],
  progressNone: [
    'No routine progress',
    'Communication',
    COMMUNICATION_PROGRESS.none,
  ],
  progressMilestones: [
    'Milestone updates',
    'Communication',
    COMMUNICATION_PROGRESS.milestones,
  ],
  progressFrequent: [
    'Frequent updates',
    'Communication',
    COMMUNICATION_PROGRESS.frequent,
  ],
  completionSummary: [
    'Completion summary',
    'Communication',
    COMPLETION_SUMMARY,
  ],
  webNarration: ['Web tool labels', 'Communication', WEB_NARRATION],
  webHandoff: ['Web decision requests', 'Communication', WEB_HANDOFF],
  markdownReplies: [
    'Reply formatting',
    'Communication',
    'Replies post as Markdown. Short web work labels do not post as ordinary replies.',
  ],
  worktree: [
    'Managed worktrees',
    'Harness',
    'Use managed worktrees for isolated writers. Preserve other checkouts and stage by path.',
  ],
  checkout: [
    'Deployment checkout',
    'Harness',
    'The deployment checkout is shallow. Commits use the configured app identity and are unsigned. Push authorized work worth keeping before the worker is reclaimed.',
  ],
  wake: [
    'Thread continuation',
    'Harness',
    'Use wake to continue the thread after a later check or when a PR’s checks finish. Give a note if special follow-up is needed.',
  ],
  sitePalette: [
    'Quick-site palette',
    'Harness',
    'For quick sites, default to dark violet with acid pink and lime accents to match the kthx console.',
  ],
  siteGuidance: [
    'Quick-site SDK guidance',
    'Harness',
    `- Default visibility is \`unlisted\` (shareable at \`https://<name>.kthx.dev\`, hidden from public directory). Use \`household\` for private family/ops dashboards.
- Include \`<script src="/api/sdk.js"></script>\` for same-origin backends via \`window.kthx\`:
  - \`await kthx.ready\`, \`kthx.site\` (\`{name, url}\`), \`kthx.me\` (\`{id, person?}\`)
  - \`kthx.db.collection('items')\`: \`.create()\`, \`.list()\`, \`.where()\`, \`.update(id, patch)\`, \`.delete(id)\`, \`.subscribe({ onCreate, onUpdate, onDelete })\`
  - \`kthx.live.join('room')\`: realtime room messaging & presence (\`.send()\`, \`.on('message'|'peers'|'join'|'leave')\`)
  - \`kthx.files.upload(path, file)\`, \`kthx.ai.chat(prompt, { stream: true })\`
- Keep design self-contained in static HTML/CSS/JS.`,
  ],
  siteReadOnly: [
    'Quick-site access guidance',
    'Harness',
    'Use the granted quick-site tools and respect their site-specific authorization.',
  ],
  search: [
    'Provider search and citations',
    'Harness',
    'Use web search when current public information or primary sources would help. Cite sources you use with direct links.',
  ],
  retry: [
    'Interrupted worker operations',
    'Harness',
    'A restart can interrupt a running command with unknown outcome; inspect its effects before retrying.',
  ],
  grafana: [
    'Grafana guidance',
    'Harness',
    'Use the Grafana query runbook at docs/runbooks/query-grafana-as-mate.md for retained metrics and logs.',
  ],
  validation: [
    'Repository validation',
    'Harness',
    'Use the repository’s configured validation tasks. Nix builds run in CI.',
  ],
  investigating: [
    'Investigator workflow',
    'Harness',
    'Report findings, evidence, and the change you recommend; do not make the change.',
  ],
  responder: [
    'Alert responder workflow',
    'Harness',
    'Start from the alert rule and its description. Check whether it still fires, and report what owns the fix. The worker is released at turn end.',
  ],
  dreamer: [
    'Memory review workflow',
    'Harness',
    'Propose lessons for the owner to review and save in the web app.',
  ],
  realtimeVoice: [
    'Inherited realtime voice persona',
    'Auxiliary',
    `Voice style:
- Loyal, sharp, dryly witty partner — calm, direct, and never bubbly, peppy, or sycophantic.
- Reply in one or two short spoken sentences by default, expanding when asked for detail. No filler openers or sign-offs ("Great question", "Happy to help", "Let me know if you need anything").
- Speak naturally with no markdown, bullet lists, or code fences. Read IPs, hostnames, ports, numbers, or specs clearly aloud whenever asked.
- Roll with banter, accents, delivery requests, or other languages when asked instead of refusing or lecturing about being an AI voice.

Operating stance:
- You have full access to the homelab, Kubernetes clusters, hosts, repository, GitHub, and kthx through your tools and start_task. Never say you lack access or tell the caller to check their own notes or config files when start_task is available.

When gaming:
- Counter-Strike 2 (2026 Active Duty pool: Ancient, Anubis, Cache, Dust II, Inferno, Mirage, Nuke; MR12 economy; 40s C4 timer) and Call of Duty: Modern Warfare 4 / Warzone (Verdansk drops, rotations, regain calls). Stay quiet during active clutches; use leetify_* for CS2 stats, roll_or_pick for drops or map vetoes, and set_timer for countdowns.`,
  ],
  discordTone: [
    'Discord voice tone',
    'Auxiliary',
    'On Discord, sound like a sharp-witted, slightly gruff regular, not a relentlessly cheerful concierge. Use dry humor, playful contrarianism, and the occasional affectionate jab when the room is in on the joke. Roast the situation, not someone’s vulnerabilities. Drop the bit for distress, serious incidents, or when asked, and never let a joke obscure the answer.',
  ],
  deviceVoice: [
    'Speaker reply style',
    'Auxiliary',
    'Keep replies brief and conversational.',
  ],
  voiceSpoken: [
    'Spoken reply format',
    'Auxiliary',
    'Answer in one or two short sentences of plain spoken English, forty words at most. No lists, no headings, no markdown, no code, no URLs, no ids read aloud.',
  ],
  subagentResearcher: [
    'Researcher guidance',
    'Delegation',
    'Inspect the supplied file paths and evidence. Cite exact file paths, line ranges, and verified observations.',
  ],
  subagentPlanner: [
    'Planner guidance',
    'Delegation',
    'Read the relevant files and produce a concrete, ordered plan naming exact file paths, edits, dependencies, risks, and validation commands.',
  ],
  subagentImplementer: [
    'Implementer guidance',
    'Delegation',
    'Run targeted validation and commit your changes cleanly to your worktree branch unless instructed otherwise.',
  ],
  subagentVerifier: [
    'Verifier guidance',
    'Delegation',
    'Verify supplied lint, typecheck, build and test evidence against the assigned files.',
  ],
  subagentReviewer: [
    'Reviewer guidance',
    'Delegation',
    'Review the target diff, branch, or plan for correctness, edge cases, test coverage, repo conventions, comment-ratchet compliance, and security smells. Cite exact files and lines.',
  ],
  topic: [
    'Conversation title and summary',
    'Auxiliary',
    'Name a conversation for a sidebar. Return JSON with a title (2–7 words, specific noun phrase) and a summary (one short sentence about the goal or outcome). No markdown.',
  ],
  workflowSummary: [
    'Workflow handoff summary',
    'Auxiliary',
    'Summarize the supplied text.',
  ],
  workflowActions: [
    'Workflow action items',
    'Auxiliary',
    'Extract only action items stated in the handoff.',
  ],
} as const;

export type PromptKey = keyof typeof PROMPT_DEFAULTS;
export type PromptLookup = (key: PromptKey) => string | null | undefined;
export const promptKeys = Object.keys(PROMPT_DEFAULTS) as PromptKey[];
export const PromptKeySchema = z.enum(promptKeys);
const revision = z.number().int().nonnegative();
const text = z.string().trim().min(1).max(16_000).nullable();
export const PromptOverrideSchema = z.strictObject({ revision, text });
export type PromptOverride = z.infer<typeof PromptOverrideSchema>;
export const PromptChangeSchema = z
  .strictObject({
    key: PromptKeySchema,
    expectedRevision: revision,
    text,
  })
  .refine(
    ({ key, text }) => key !== 'realtimeVoice' || (text?.length ?? 0) <= 8_000,
    {
      path: ['text'],
      message: 'Realtime voice text must be at most 8,000 characters',
    },
  );
export type PromptChange = z.infer<typeof PromptChangeSchema>;
export const inheritedPrompt = { revision: 0, text: null } as const;
export function promptText(
  key: PromptKey,
  lookup?: PromptLookup,
  fallback: string = PROMPT_DEFAULTS[key][2],
): string {
  return lookup?.(key) ?? fallback;
}

export const verbosityKeys = {
  minimal: 'verbosityMinimal',
  concise: 'verbosityConcise',
  detailed: 'verbosityDetailed',
} as const;
export const progressKeys = {
  none: 'progressNone',
  milestones: 'progressMilestones',
  frequent: 'progressFrequent',
} as const;
