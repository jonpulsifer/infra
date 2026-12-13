import {
  ArrowRight,
  Box,
  ChevronRight,
  GitBranch,
  Globe,
  Hammer,
  Rocket,
  ShieldCheck,
} from 'lucide-react';
import type { ReactNode } from 'react';
import type { BuildEvidence, BuildListItem } from '../../commands/views.ts';
import { BUILD_ADAPTER } from '../client/build-adapters.ts';
import { Button } from '../ui/button.tsx';
import { Card, Eyebrow } from '../ui/card.tsx';
import { CopyButton } from '../ui/copy.tsx';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from '../ui/dialog.tsx';
import { Logo } from '../ui/logo.tsx';

const icons: Record<string, ReactNode> = {
  Source: <GitBranch />,
  Build: <Hammer />,
  'Build / import': <Hammer />,
  Artifact: <Box />,
  Deploy: <Rocket />,
};

export function BuilderIcon({ runner }: { readonly runner?: string | null }) {
  const adapter = Object.entries(BUILD_ADAPTER).find(
    ([key, item]) => key === runner || item.label === runner,
  )?.[1];
  return adapter ? (
    <Logo name={adapter.logo} className="size-4" />
  ) : (
    <Hammer aria-hidden="true" className="size-4" />
  );
}

export function BuildProof({
  id,
  runner,
  commit,
  artifactDigest,
  evidence,
}: { readonly id: number; readonly evidence: BuildEvidence } & Pick<
  BuildListItem,
  'runner' | 'commit' | 'artifactDigest'
>) {
  const fields = [
    ['Revision', evidence.supplied ? null : commit],
    ['Source digest', evidence.sourceDigest],
    ['Artifact digest', artifactDigest],
  ] as const;
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button
          size="xs"
          variant="ghost"
          aria-label={`Inspect provenance for build #${id}`}
          className={
            artifactDigest && evidence.signed
              ? 'text-status-live'
              : 'text-muted-foreground'
          }
        >
          {artifactDigest ? (
            evidence.signed ? (
              <>
                <ShieldCheck aria-hidden="true" />
                Signed
              </>
            ) : (
              'Unsigned'
            )
          ) : (
            'Build details'
          )}
          {artifactDigest &&
            evidence.provenanceLevel !== null &&
            ` · SLSA L${evidence.provenanceLevel}`}
          <ChevronRight aria-hidden="true" />
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <div className="min-w-0">
          <DialogTitle>Build #{id}</DialogTitle>
          <DialogDescription>
            {evidence.supplied
              ? 'Uploaded output · no builder ran'
              : (runner ?? 'No runner recorded')}
          </DialogDescription>
        </div>
        <dl className="min-w-0 space-y-3">
          {fields.map(([label, value]) =>
            value ? (
              <div key={label}>
                <dt className="text-xs text-muted-foreground">{label}</dt>
                <dd className="flex items-center gap-3">
                  <code className="min-w-0 flex-1 break-all text-xs">
                    {value}
                  </code>
                  <CopyButton value={value} label={label} />
                </dd>
              </div>
            ) : null,
          )}
          <div className="flex items-center justify-between border-t pt-3 text-sm">
            <dt>Signature</dt>
            <dd>
              {!artifactDigest
                ? 'No artifact'
                : evidence.signed
                  ? 'Signed'
                  : 'Unsigned'}
            </dd>
          </div>
          <div className="flex items-center justify-between text-sm">
            <dt>Verified build level</dt>
            <dd>
              {evidence.provenanceLevel === null
                ? 'Not recorded'
                : `SLSA L${evidence.provenanceLevel}`}
            </dd>
          </div>
        </dl>
        <Button asChild>
          <a href={`#/builds/${id}`}>
            Open build <ArrowRight aria-hidden="true" />
          </a>
        </Button>
      </DialogContent>
    </Dialog>
  );
}

interface FlowStep {
  readonly icon?: ReactNode;
  readonly copy?: string;
  readonly label: string;
  readonly value: string;
  readonly href?: string;
}

export function ReleaseFlow({
  steps,
  heading,
  ingress,
}: {
  readonly heading?: ReactNode;
  readonly steps: readonly FlowStep[];
  readonly ingress?: {
    readonly addresses: readonly { label: string; href?: string }[];
    readonly detail: string;
  };
}) {
  return (
    <Card
      className="@container gap-2 px-4"
      role="region"
      aria-label="Release flow"
    >
      {heading ?? <Eyebrow>Release flow</Eyebrow>}
      <ol className="grid min-w-0 grid-cols-2 gap-2 @2xl:flex">
        {steps.map(({ label, value, icon, href, copy }, index) => {
          const content = (
            <>
              <span
                aria-hidden="true"
                className="hidden shrink-0 text-brand @xs:inline-flex [&>svg]:size-4"
              >
                {icon ?? icons[label]}
              </span>
              <span className="min-w-0">
                <span
                  className="block truncate text-[13px] font-medium"
                  title={value}
                >
                  {value}
                </span>
                <span className="block text-xs text-muted-foreground">
                  {label}
                </span>
              </span>
            </>
          );
          return (
            <li key={label} className="flex min-w-0 flex-1 items-center gap-2">
              {index > 0 && (
                <ArrowRight
                  aria-hidden="true"
                  className="hidden size-3.5 shrink-0 text-muted-foreground @2xl:block"
                />
              )}
              {href ? (
                <a
                  className="flex min-w-0 flex-1 items-center gap-2 rounded-lg border bg-background px-2.5 py-2 hover:border-brand/60 hover:text-brand"
                  href={href}
                >
                  {content}
                </a>
              ) : (
                <div className="flex min-w-0 flex-1 items-center gap-2 rounded-lg border bg-background px-2.5 py-2">
                  {content}
                  {copy && (
                    <CopyButton
                      value={copy}
                      label={label}
                      className="ml-auto shrink-0"
                    />
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ol>
      {ingress ? (
        <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 pt-1 [overflow-wrap:anywhere]">
          <Eyebrow className="inline-flex items-center gap-2">
            <Globe aria-hidden="true" className="size-3.5" /> Ingress
          </Eyebrow>
          <span className="text-xs text-muted-foreground">
            {ingress.detail}
          </span>
          {ingress.addresses.length > 0 ? (
            <ul className="flex min-w-0 flex-wrap gap-x-3 gap-y-1 font-mono text-xs">
              {ingress.addresses.map(({ label, href }) => (
                <li key={label} className="min-w-0">
                  {href ? (
                    <a href={href} className="underline underline-offset-2">
                      {label}
                    </a>
                  ) : (
                    label
                  )}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </Card>
  );
}
