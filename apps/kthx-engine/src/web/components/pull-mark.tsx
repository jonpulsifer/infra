import {
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
} from 'lucide-react';
export function PullMark({ state }: { state?: string }) {
  const Icon =
    state === 'merged'
      ? GitMerge
      : state === 'closed'
        ? GitPullRequestClosed
        : state === 'draft'
          ? GitPullRequestDraft
          : GitPullRequest;
  return (
    <span
      className={
        state === 'merged'
          ? 'text-purple-500'
          : state === 'open'
            ? 'text-green-500'
            : state === 'closed'
              ? 'text-red-500'
              : 'text-muted-foreground'
      }
    >
      <Icon aria-hidden="true" className="inline size-3.5" />
      <span className="sr-only">{state ?? 'Linked'} pull request</span>
    </span>
  );
}
