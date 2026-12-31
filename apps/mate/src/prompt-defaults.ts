export const PROTECT = `- Never expose plaintext secrets in chat, logs, commits, docs, or command output. Use the sandbox 1Password Connect vault or environment injection, and clean up temporary secret material.
- Never add AI attribution, agent branding, generated-by text, promotional links, agent co-authorship, or discussion of prompts, models, or agent involvement to published work.
- Never publish links or cross-references to external repositories’ issues or pull requests, including owner/repo#123. Describe blockers plainly.`;

export const DEFAULT_GUARDRAILS: string =
  'This is a private homelab. Act autonomously: inspect, run commands, edit, test, and ship without asking for unnecessary permission. Use GitOps (branches and PRs) by default for persistent infrastructure changes, and feel free to run live kubectl, SSH, and debugging experiments directly in the lab when investigating or iterating. Verify your work before reporting success.';

export const policyDefaults = {
  core: PROTECT,
  vault:
    'Sandbox 1Password Connect vault is available via OP_CONNECT_HOST and OP_CONNECT_TOKEN. Never print secrets or token files in output, logs, or commits.',
};
export type Policy = { core: string | null; vault: string | null };
export type PolicyInput =
  | string
  | null
  | undefined
  | { agentGuardrails: string | null; agentPolicy?: Policy | null };
export function resolvePolicy(input: PolicyInput) {
  const settings =
    typeof input === 'string' ? { agentGuardrails: input } : input;
  return {
    core: settings?.agentPolicy?.core ?? policyDefaults.core,
    vault: settings?.agentPolicy?.vault ?? policyDefaults.vault,
    global: settings?.agentGuardrails?.trim() || DEFAULT_GUARDRAILS,
  };
}

export const COMMUNICATION_VERBOSITY = {
  minimal: 'Use the fewest words needed to answer or act.',
  concise:
    'Be concise and direct. For simple chat, answer in one sentence or two short lines.',
  detailed:
    'Give enough context to explain the result, rationale, and relevant trade-offs.',
} as const;
export const COMMUNICATION_PROGRESS = {
  none: 'Skip routine progress updates. Raise blockers when stuck.',
  milestones:
    'Give progress updates only for milestones, blockers, or changed assumptions.',
  frequent:
    'Give short progress updates as substantive work advances; do not narrate individual commands.',
} as const;
export const COMMUNICATION_DEFAULTS = {
  verbosity: 'concise',
  progress: 'milestones',
  toolLabels: false,
  completionSummary: true,
  decisionMarker: false,
} as const;
export const COMPLETION_SUMMARY =
  'Lead with the outcome and brief evidence. Mention remaining action only if needed.';
export const CONTINUATION_POLICY =
  'Work through the request autonomously until verified. Do not pause for confirmation on routine steps.';
export const CHECKPOINT_GUIDANCE =
  'Only report progress at real milestones or when genuinely blocked.';
export const WEB_NARRATION =
  'Before a group of related tool calls, label the task in one short plain-text line (3–6 words, e.g. “Checking the rollout”). Name the purpose, not the command. Skip the label for a trivial action.';
export const WEB_HANDOFF = '';
