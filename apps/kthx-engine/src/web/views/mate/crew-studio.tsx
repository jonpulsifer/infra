import { ChevronRight, type LucideIcon, Sparkles } from 'lucide-react';
import { type ReactNode, useId } from 'react';
import { Octopus } from '../../components/identity.tsx';
import { Button } from '../../ui/button.tsx';
import { cn } from '../../ui/utils.ts';

const inks = [
  'text-brand',
  'text-teal-600 dark:text-teal-300',
  'text-pink-600 dark:text-pink-300',
  'text-sky-600 dark:text-sky-300',
  'text-orange-600 dark:text-orange-300',
  'text-indigo-600 dark:text-indigo-300',
  'text-rose-600 dark:text-rose-300',
  'text-emerald-600 dark:text-emerald-300',
];

export function AgentMark({
  name,
  live,
  className,
}: {
  name: string;
  live?: boolean;
  className?: string;
}) {
  let hash = 0;
  for (const ch of name) hash = (31 * hash + ch.charCodeAt(0)) >>> 0;
  return (
    <span
      aria-hidden="true"
      className={cn(
        'inline-grid size-9 shrink-0 place-items-center rounded-xl bg-current/10',
        inks[hash % inks.length],
        className,
      )}
    >
      <Octopus
        className={cn(
          'size-3/5 text-current',
          live ? 'ink-swim' : 'motion-safe:group-hover:animate-wink',
        )}
      />
    </span>
  );
}

export function Options({
  icon: Icon,
  title,
  hint,
  open,
  children,
}: {
  icon: LucideIcon;
  title: string;
  hint: string;
  open?: boolean;
  children: ReactNode;
}) {
  return (
    <details open={open} className="group/options min-w-0 border-t">
      <summary className="flex cursor-pointer list-none items-center gap-2 py-3 text-sm font-medium hover:text-primary [&::-webkit-details-marker]:hidden">
        <Icon aria-hidden="true" className="size-4 shrink-0 text-primary" />
        {title}
        <span className="ml-auto text-right text-xs font-normal text-muted-foreground">
          {hint}
        </span>
        <ChevronRight
          aria-hidden="true"
          className="size-4 shrink-0 group-open/options:rotate-90 motion-safe:transition-transform"
        />
      </summary>
      <div className="min-w-0 space-y-4 pb-4">{children}</div>
    </details>
  );
}

const examples = {
  agent: [
    [
      'Reviewer',
      'Review changes for correctness and missing tests. Cite the file and line for each finding. Do not edit files.',
    ],
    [
      'Writer',
      'Explain how things work in plain language. Check each claim against the source and link to the relevant files.',
    ],
    [
      'Investigator',
      'Investigate the reported issue without changing live state. Separate observations from hypotheses and suggest the next check.',
    ],
  ],
  automation: [
    [
      'Daily brief',
      'Summarize activity in the last 24 hours across accessible repositories. Lead with blockers, then list merged changes and open reviews.',
    ],
    [
      '7-day recap',
      'Summarize the past seven days of changes in accessible repositories. Group them by project and flag anything that needs a decision.',
    ],
    [
      'Health check',
      'Check the status of accessible apps without making changes. Report any failures, the evidence, and what to check next.',
    ],
  ],
} as const;

export function PromptField({
  kind,
  value,
  onChange,
}: {
  kind: keyof typeof examples;
  value: string;
  onChange: (prompt: string) => void;
}) {
  const id = useId();
  const task = kind === 'automation';
  return (
    <div className="grid min-w-0 gap-1.5">
      <label htmlFor={id} className="text-sm font-medium">
        {task ? 'Prompt' : 'Additional instructions'}
      </label>
      <textarea
        id={id}
        className="min-w-0 resize-y rounded-lg border border-input bg-background px-3 py-2 text-sm leading-6 focus-visible:outline-primary"
        rows={task ? 7 : 5}
        required={task}
        maxLength={task ? 32_000 : 16_000}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={
          task
            ? 'What should the agent do each time? What should it report?'
            : 'How should this agent work? Give it a role, boundaries and a response style.'
        }
      />
      {!value && (
        <div className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
          <Sparkles aria-hidden="true" className="size-3.5 text-primary" />{' '}
          Start with
          {examples[kind].map(([label, prompt]) => (
            <Button
              key={label}
              type="button"
              size="xs"
              variant="secondary"
              onClick={() => onChange(prompt)}
            >
              {label}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}
