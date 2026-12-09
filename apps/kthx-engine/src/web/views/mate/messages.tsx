import {
  ChevronDown,
  ChevronRight,
  ExternalLink,
  PanelRightOpen,
} from 'lucide-react';
import { Children, isValidElement, type ReactNode, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Badge, Dot } from '../../ui/badge.tsx';
import { Button } from '../../ui/button.tsx';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '../../ui/collapsible.tsx';
import { CopyButton } from '../../ui/copy.tsx';
import { cn } from '../../ui/utils.ts';
import { lifecycleSection, turnActivity } from './lib/activity.ts';
import type { LiveTurn, ThreadView } from './lib/events.ts';
import { messageReferences } from './lib/references.ts';
import type { Artifact, Message, Outcome, ToolCall } from './lib/types.ts';

function codeTextFrom(children: ReactNode): {
  readonly language: string;
  readonly code: string;
} {
  for (const child of Children.toArray(children)) {
    if (!isValidElement<{ className?: string; children?: ReactNode }>(child)) {
      continue;
    }
    const cls = child.props.className ?? '';
    const match = /language-([^\s]+)/.exec(cls);
    const raw = Children.toArray(child.props.children)
      .map((item) => (typeof item === 'string' ? item : ''))
      .join('');
    return {
      language: match?.[1] ?? 'text',
      code: raw.replace(/\n$/, ''),
    };
  }
  return { language: 'text', code: '' };
}

function CodeBlock({ children }: { readonly children?: ReactNode }) {
  const { language, code } = codeTextFrom(children);
  return (
    <div className="my-3 overflow-hidden rounded-sm border border-border bg-terminal text-terminal-ink">
      <div className="flex items-center justify-between border-b border-border/60 px-3 py-1.5 font-mono text-caption text-terminal-dim">
        <span>{language}</span>
        <CopyButton value={code} label={`${language} snippet`} />
      </div>
      <pre className="overflow-x-auto p-3 font-mono text-xs leading-relaxed">
        {children}
      </pre>
    </div>
  );
}

function MarkdownBody({ text }: { readonly text: string }) {
  return (
    <div className="prose-kthx min-w-0 break-words text-base leading-7 text-foreground [&_a]:text-primary [&_a]:underline [&_a]:underline-offset-2 [&_blockquote]:border-l-2 [&_blockquote]:border-border [&_blockquote]:pl-3 [&_blockquote]:text-muted-foreground [&_code]:rounded-sm [&_code]:bg-secondary [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[0.85em] [&_h1]:mt-4 [&_h1]:mb-2 [&_h1]:text-lg [&_h1]:font-semibold [&_h2]:mt-4 [&_h2]:mb-1.5 [&_h2]:text-base [&_h2]:font-semibold [&_h3]:mt-3 [&_h3]:mb-1 [&_h3]:text-sm [&_h3]:font-semibold [&_li]:my-0.5 [&_ol]:my-2 [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:my-2 [&_p:first-child]:mt-0 [&_p:last-child]:mb-0 [&_pre_code]:bg-transparent [&_pre_code]:p-0 [&_table]:my-3 [&_table]:w-full [&_table]:border-collapse [&_table]:text-xs [&_td]:border [&_td]:border-border [&_td]:px-2 [&_td]:py-1 [&_th]:border [&_th]:border-border [&_th]:bg-secondary/60 [&_th]:px-2 [&_th]:py-1 [&_th]:text-left [&_ul]:my-2 [&_ul]:list-disc [&_ul]:pl-5">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        skipHtml
        components={{
          img: ({ alt }) => <span>{alt}</span>,
          pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
          a: ({ href, children }) => (
            <a href={href} target="_blank" rel="noopener noreferrer">
              {children}
            </a>
          ),
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}

function ActivitySection({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
}) {
  return (
    <section
      aria-label={title}
      className="mb-2 rounded-sm border border-border bg-secondary/40 px-3 py-2"
    >
      <h3 className="text-sm font-semibold text-foreground">{title}</h3>
      {children}
    </section>
  );
}

function CallStatus({
  calls,
  live,
}: {
  readonly calls: readonly ToolCall[];
  readonly live: boolean;
}) {
  const errors = calls.filter((call) => call.state === 'error').length;
  const running = calls.filter((call) => call.state === 'in_progress').length;
  return (
    <>
      {errors > 0 && (
        <Badge tone="destructive">
          {errors} {errors === 1 ? 'error' : 'errors'}
        </Badge>
      )}
      {running > 0 && (
        <Badge tone="warning">
          {running} {live ? 'running' : 'unfinished'}
        </Badge>
      )}
    </>
  );
}

function ToolActivity({
  tools,
  live,
}: {
  readonly tools: readonly ToolCall[];
  readonly live: boolean;
}) {
  const { infrastructure, wakes, phases } = turnActivity(tools);
  return (
    <>
      {(
        [
          ['Infrastructure', infrastructure],
          ['Wake timer', wakes],
        ] as const
      ).map(
        ([title, calls]) =>
          calls.length > 0 && (
            <ActivitySection key={title} title={title}>
              {calls.map((call) => (
                <div
                  key={call.id}
                  className="flex flex-wrap items-center gap-2 break-words text-caption text-muted-foreground"
                >
                  <span>
                    {title === 'Wake timer' ? 'Follow-up request' : call.title}
                  </span>
                  <CallStatus calls={[call]} live={live} />
                </div>
              ))}
            </ActivitySection>
          ),
      )}
      {phases.length > 0 && (
        <ActivitySection title="Steps">
          <ol className={cn('mt-1', live && 'border-l border-primary/40 pl-3')}>
            {phases.map(({ label, calls }, index) => (
              <li
                key={calls[0]?.id}
                className="border-t border-border/60 py-1.5"
              >
                <details>
                  <summary className="cursor-pointer text-sm text-foreground">
                    {live && <>{index + 1}. </>}
                    {label}
                    <span className="mx-2 text-caption text-muted-foreground">
                      {calls.length} {calls.length === 1 ? 'call' : 'calls'}
                    </span>
                    <CallStatus calls={calls} live={live} />
                    {live &&
                      calls.every((call) => call.state === 'complete') && (
                        <Badge tone="success">Done</Badge>
                      )}
                  </summary>
                  <ul className="space-y-1 pl-4 pt-1 font-mono text-xs text-muted-foreground">
                    {calls.map((call) => (
                      <li
                        key={call.id}
                        className="flex flex-wrap items-baseline gap-x-2"
                      >
                        <span className="min-w-0 break-all">{call.title}</span>
                        <CallStatus calls={[call]} live={live} />
                      </li>
                    ))}
                  </ul>
                </details>
              </li>
            ))}
          </ol>
        </ActivitySection>
      )}
    </>
  );
}

function StepSummary({ steps }: { readonly steps: readonly string[] }) {
  const models = steps.filter((s) => s.startsWith('Model: '));
  const detail = steps.filter((s) => !s.startsWith('Model: '));
  const [open, setOpen] = useState(false);

  if (models.length === 0 && detail.length === 0) return null;

  return (
    <div className="mt-2 flex flex-col gap-1 font-mono text-caption text-muted-foreground">
      {models.length > 0 && (
        <p>{models.join(' → ').replaceAll(' → Model: ', ' → ')}</p>
      )}
      {detail.length === 1 && <p>{detail[0]}</p>}
      {detail.length > 1 && (
        <Collapsible open={open} onOpenChange={setOpen}>
          <CollapsibleTrigger asChild>
            <button
              type="button"
              className="inline-flex items-center gap-1 text-left hover:text-foreground"
            >
              {open ? (
                <ChevronDown aria-hidden="true" className="size-3" />
              ) : (
                <ChevronRight aria-hidden="true" className="size-3" />
              )}
              <span>{detail.at(-1)}</span>
              <span className="text-subtle">({detail.length} steps)</span>
            </button>
          </CollapsibleTrigger>
          <CollapsibleContent className="mt-1 pl-4">
            <ol className="flex list-decimal flex-col gap-0.5 pl-4">
              {detail.slice(0, -1).map((step, index) => (
                <li key={index}>{step}</li>
              ))}
            </ol>
          </CollapsibleContent>
        </Collapsible>
      )}
    </div>
  );
}

function ReferenceChips({
  text,
  artifacts,
  onOpenArtifact,
}: {
  readonly text: string;
  readonly artifacts?: readonly Artifact[];
  readonly onOpenArtifact?: (site: string) => void;
}) {
  const refs = messageReferences(text);
  if (refs.length === 0) return null;
  const kthxRefs = refs.filter((ref) => ref.provider === 'kthx');
  const otherRefs = refs.filter((ref) => ref.provider !== 'kthx');
  return (
    <div className="mt-2 space-y-2">
      {kthxRefs.map((ref) => {
        const bound = artifacts?.find((a) => a.site === ref.label);
        return (
          <div
            key={ref.href}
            className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-accent-line bg-accent-soft/60 px-3 py-2"
          >
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="truncate text-xs font-semibold text-foreground">
                  {bound?.title || ref.label}
                </span>
                {bound && <Badge tone="idle">v{bound.version}</Badge>}
                {bound && (
                  <Badge
                    tone={
                      bound.visibility === 'public'
                        ? 'success'
                        : bound.visibility === 'unlisted'
                          ? 'accent'
                          : 'idle'
                    }
                  >
                    {bound.visibility}
                  </Badge>
                )}
              </div>
              <p className="truncate font-mono text-[11px] text-muted-foreground">
                {bound?.url ?? ref.href}
              </p>
            </div>
            <div className="flex items-center gap-1.5">
              {onOpenArtifact && (
                <Button
                  type="button"
                  size="sm"
                  variant="default"
                  onClick={() => onOpenArtifact(ref.label)}
                  className="h-7 px-2 text-xs"
                >
                  <PanelRightOpen aria-hidden="true" className="size-3.5" />
                  Open in Workbench
                </Button>
              )}
              <a
                href={bound?.url ?? ref.href}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex h-7 items-center gap-1 rounded-sm border border-border bg-background px-2 font-mono text-[11px] text-foreground hover:border-primary"
              >
                <ExternalLink aria-hidden="true" className="size-3" />
              </a>
            </div>
          </div>
        );
      })}
      {otherRefs.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {otherRefs.map((ref) => (
            <a
              key={ref.href}
              href={ref.href}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-sm border border-border bg-secondary/70 px-2 py-0.5 font-mono text-caption text-foreground hover:border-primary"
            >
              <span className="text-muted-foreground">{ref.provider}</span>
              <span>{ref.label}</span>
              <ExternalLink aria-hidden="true" className="size-3" />
            </a>
          ))}
        </div>
      )}
    </div>
  );
}

function OutcomeBadge({ outcome }: { readonly outcome: Outcome | null }) {
  if (outcome === 'stopped') {
    return (
      <div className="mt-2">
        <Badge tone="warning">Stopped</Badge>
      </div>
    );
  }
  if (outcome === 'failed') {
    return (
      <div className="mt-2">
        <Badge tone="destructive">This turn failed</Badge>
      </div>
    );
  }
  return null;
}

function UserBubble({
  message,
  threadId,
  showAuthor = false,
}: {
  readonly message: Message;
  readonly threadId: string | null;
  readonly showAuthor?: boolean;
}) {
  const speaker = message.authorName || message.author;
  const isNote = message.kind === 'note';
  return (
    <article className="flex justify-end">
      <div
        className={cn(
          'max-w-[82%] rounded-2xl border px-4 py-3 text-base text-foreground',
          isNote
            ? 'border-border bg-secondary/70'
            : 'border-accent-line bg-accent-soft',
        )}
      >
        {(showAuthor || isNote || message.authorName) && speaker && (
          <div className="mb-1 flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
            <span className="font-semibold text-foreground">{speaker}</span>
            {isNote && <Badge tone="idle">Note</Badge>}
          </div>
        )}
        {message.imageName && (
          <div className="mb-1.5">
            {threadId && (
              <img
                src={`/api/mate/threads/${encodeURIComponent(threadId)}/images/${encodeURIComponent(message.id)}`}
                alt={message.imageName}
                loading="lazy"
                className="mb-1 max-h-72 max-w-full rounded-sm object-contain"
              />
            )}
            <Badge tone="accent">{message.imageName}</Badge>
          </div>
        )}
        {message.text && (
          <p className="whitespace-pre-wrap break-words leading-6">
            {message.text}
          </p>
        )}
        <ReferenceChips text={message.text} />
      </div>
    </article>
  );
}

function AssistantTurn({
  tools,
  text,
  steps,
  status,
  outcome,
  artifacts,
  onOpenArtifact,
}: {
  readonly tools: readonly ToolCall[];
  readonly text: string;
  readonly steps: readonly string[];
  readonly status: string | null;
  readonly outcome: Outcome | null;
  readonly artifacts?: readonly Artifact[];
  readonly onOpenArtifact?: (site: string) => void;
}) {
  return (
    <article className="min-w-0 max-w-3xl">
      <ToolActivity tools={tools} live={status !== null} />
      {text ? (
        <MarkdownBody text={text} />
      ) : status ? null : (
        <p className="font-mono text-caption text-muted-foreground">
          Thinking…
        </p>
      )}
      {text && (
        <ReferenceChips
          text={text}
          artifacts={artifacts}
          onOpenArtifact={onOpenArtifact}
        />
      )}
      {status && (
        <p
          aria-live="polite"
          className="mt-1.5 flex items-center gap-2 font-mono text-caption text-muted-foreground"
        >
          <Dot pulse className="text-warning" />
          <span>{status}</span>
        </p>
      )}
      <StepSummary steps={steps} />
      <OutcomeBadge outcome={outcome} />
    </article>
  );
}

function NoticeRow({ message }: { readonly message: Message }) {
  const section = lifecycleSection(message.text);
  if (section)
    return (
      <ActivitySection title={section}>
        <p className="whitespace-pre-wrap break-words text-caption text-muted-foreground">
          {message.text}
        </p>
      </ActivitySection>
    );
  return (
    <div
      role="note"
      className="mx-auto max-w-xl rounded-sm border border-border bg-secondary/50 px-3 py-1.5 text-center font-mono text-caption text-muted-foreground"
    >
      {message.text}
    </div>
  );
}

export function MessageList({
  view,
  threadId,
  emptyLabel,
  artifacts,
  onOpenArtifact,
  shared = false,
}: {
  readonly view: ThreadView;
  readonly threadId: string | null;
  readonly emptyLabel: string;
  readonly artifacts?: readonly Artifact[];
  readonly onOpenArtifact?: (site: string) => void;
  readonly shared?: boolean;
}) {
  const { messages, turn, awaiting, notice } = view;

  if (messages.length === 0 && !turn && !awaiting) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center px-6 py-12 text-center">
        <h2 className="text-4xl font-semibold sm:text-5xl tracking-tight text-foreground">
          {emptyLabel}
        </h2>
        <p className="mt-4 max-w-md text-base text-muted-foreground">
          Start with a question, a rough idea, or something you want to make.
        </p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      {messages.map((message) => {
        if (message.role === 'user') {
          return (
            <UserBubble
              key={message.id}
              message={message}
              threadId={threadId}
              showAuthor={shared}
            />
          );
        }
        if (message.role === 'notice') {
          return <NoticeRow key={message.id} message={message} />;
        }
        return (
          <AssistantTurn
            key={message.id}
            tools={message.tools}
            text={message.text}
            steps={message.steps}
            status={null}
            outcome={message.outcome}
            artifacts={artifacts}
            onOpenArtifact={onOpenArtifact}
          />
        );
      })}
      {turn && (
        <AssistantTurn
          tools={turn.tools}
          text={turn.text}
          steps={turn.steps}
          status={turn.status ?? 'Working…'}
          outcome={null}
          artifacts={artifacts}
          onOpenArtifact={onOpenArtifact}
        />
      )}
      {!turn && awaiting && (
        <div className="flex items-center gap-2 font-mono text-caption text-muted-foreground">
          <Dot pulse className="text-warning" />
          <span>Waiting for mate…</span>
        </div>
      )}
      {notice && (
        <div
          role="status"
          className="rounded-sm border border-warning/40 bg-warning-soft px-3 py-1.5 font-mono text-caption text-warning"
        >
          {notice}
        </div>
      )}
    </div>
  );
}

export type { LiveTurn };
