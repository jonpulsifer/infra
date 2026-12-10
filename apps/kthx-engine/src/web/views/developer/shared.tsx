import type { ReactNode } from 'react';
import type { DeveloperSurfaces } from '../../../commands/developer/surfaces.ts';
import { useRead } from '../../poll.ts';
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockCopyButton,
  CodeBlockFilename,
  CodeBlockHeader,
  CodeBlockTitle,
} from '../../ui/ai-elements/code-block.tsx';
import { Eyebrow } from '../../ui/card.tsx';
import { EmptyState } from '../../ui/empty-state.tsx';
import { DetailSkeleton, ScreenFailure } from '../screen.tsx';

export function Snippet({
  label,
  text,
}: {
  readonly label: string;
  readonly text: string;
}) {
  return (
    <CodeBlock code={text}>
      <CodeBlockHeader>
        <CodeBlockTitle>
          <CodeBlockFilename>{label}</CodeBlockFilename>
        </CodeBlockTitle>
        <CodeBlockActions>
          <CodeBlockCopyButton />
        </CodeBlockActions>
      </CodeBlockHeader>
    </CodeBlock>
  );
}

export function Section({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-3">
      <Eyebrow>{title}</Eyebrow>
      {children}
    </section>
  );
}

export function Prose({ children }: { readonly children: ReactNode }) {
  return (
    <p className="max-w-3xl text-body leading-6 text-muted-foreground [&_code]:font-mono [&_code]:text-foreground">
      {children}
    </p>
  );
}

export function NoKthx({ what }: { readonly what: string }) {
  return (
    <EmptyState title="This installation names no kthx">{what}</EmptyState>
  );
}

export function SurfacesScreen({
  title,
  children,
}: {
  readonly title: string;
  readonly children: (surfaces: DeveloperSurfaces) => ReactNode;
}) {
  const read = useRead([['getDeveloperSurfaces', {}]] as const, null);
  if (read.type === 'loading') return <DetailSkeleton />;
  if (read.type === 'error') {
    return (
      <ScreenFailure
        title={`Failed to load the ${title} page`}
        message={read.failure.message}
        width="reading"
        onRetry={read.reload}
      />
    );
  }
  return children(read.value[0]);
}
