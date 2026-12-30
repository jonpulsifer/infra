import { ChevronRight, type LucideIcon, Sparkles } from 'lucide-react';
import { type ReactNode, useId } from 'react';
import { Button } from '../../ui/button.tsx';

export function Options({
  icon: Icon,
  title,
  hint,
  settings,
  open,
  children,
}: {
  icon: LucideIcon;
  title: string;
  hint: string;
  settings?: string;
  open?: boolean;
  children: ReactNode;
}) {
  return (
    <details open={open} className="group/options min-w-0 border-t">
      <summary
        data-settings={settings}
        className="flex cursor-pointer list-none items-center gap-2 py-3 text-sm font-medium hover:text-primary [&::-webkit-details-marker]:hidden"
      >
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
        {task ? 'Prompt' : 'Instructions'}
      </label>
      {!task && (
        <p className="text-xs text-muted-foreground">
          These instructions apply to this agent, not to personal chat.
        </p>
      )}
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
