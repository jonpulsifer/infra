import { ArrowDown, ArrowRight, Globe } from 'lucide-react';
import { Card, Eyebrow } from '../ui/card.tsx';

interface FlowStep {
  readonly label: string;
  readonly value: string;
  readonly href?: string;
}

export function ReleaseFlow({
  steps,
  ingress,
}: {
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
      <Eyebrow>Release flow</Eyebrow>
      <ol className="flex min-w-0 flex-col gap-2 @lg:flex-row">
        {steps.map(({ label, value, href }, index) => (
          <li
            key={label}
            className="flex min-w-0 flex-1 flex-col items-start gap-2 @lg:flex-row @lg:items-center"
          >
            {index > 0 ? (
              <>
                <ArrowDown
                  aria-hidden="true"
                  className="ml-3 size-4 shrink-0 text-muted-foreground @lg:hidden"
                />
                <ArrowRight
                  aria-hidden="true"
                  className="hidden size-4 shrink-0 text-muted-foreground @lg:block"
                />
              </>
            ) : null}
            <div className="w-full min-w-0 self-stretch rounded-lg border bg-background p-2 [overflow-wrap:anywhere]">
              <Eyebrow>{label}</Eyebrow>
              {href ? (
                <a
                  href={href}
                  className="text-sm font-medium underline underline-offset-2"
                >
                  {value}
                </a>
              ) : (
                <p className="text-sm font-medium">{value}</p>
              )}
            </div>
          </li>
        ))}
      </ol>
      {ingress ? (
        <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 border-t pt-3 [overflow-wrap:anywhere]">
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
