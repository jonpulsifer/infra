import { ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { reasonCovers } from '../../adapters/deploy/contract.ts';
import type { Diagnosis, DriftView } from '../../commands/views.ts';
import { Badge } from '../ui/badge.tsx';
import { Button } from '../ui/button.tsx';
import { Card, CardContent, CardHeader } from '../ui/card.tsx';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '../ui/collapsible.tsx';
import { cn } from '../ui/utils.ts';
import { LogPane, Notice } from './log-pane.tsx';
import { BlameChip } from './status.tsx';

export function DiagnosisPanel({
  diagnosis,
  previousReleaseServing,
  url,
}: {
  diagnosis: Diagnosis;
  previousReleaseServing: boolean;
  url: string;
}) {
  const [open, setOpen] = useState(false);

  return (
    <Card className="overflow-hidden border-destructive/60">
      <CardHeader className="flex flex-row flex-wrap items-center gap-2.5 bg-destructive/10 px-3.5 py-3">
        <Badge tone="destructive" className="font-mono">
          {diagnosis.reason}
        </Badge>
        <BlameChip blame={diagnosis.blame} />
        <span className="text-[12.5px] text-muted-foreground">
          {reasonCovers(diagnosis.reason)}
        </span>
      </CardHeader>

      <CardContent className="flex flex-col gap-3 px-3.5 py-3.5">
        <p className="text-sm text-foreground">{diagnosis.detail}</p>

        {previousReleaseServing ? (
          <Notice>
            The previous release is still serving <code>{url}</code>. Nothing
            went down.
          </Notice>
        ) : null}

        {diagnosis.evidence === null ? null : (
          <Collapsible open={open} onOpenChange={setOpen}>
            <CollapsibleTrigger className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold uppercase tracking-[0.05em] text-muted-foreground hover:text-foreground">
              <ChevronRight
                aria-hidden="true"
                className={cn(
                  'size-3.5 transition-transform',
                  open && 'rotate-90',
                )}
              />
              {open ? 'Hide' : 'Show'} what kthx found
            </CollapsibleTrigger>
            <CollapsibleContent className="pt-2">
              <LogPane
                lines={diagnosis.evidence.split('\n').map((text) => ({ text }))}
              />
            </CollapsibleContent>
          </Collapsible>
        )}
      </CardContent>
    </Card>
  );
}

export function DriftPanel({
  drift,
  url,
  onRedeploy,
  busy,
}: {
  drift: DriftView;
  url: string;
  onRedeploy?: () => void;
  busy?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const refused = drift.detail !== null;

  return (
    <Card className="overflow-hidden border-amber-500/40">
      <CardHeader className="flex flex-row flex-wrap items-center gap-2.5 bg-amber-500/10 px-3.5 py-3">
        <Badge tone="warning" className="font-mono">
          DRIFTED
        </Badge>
        <span className="text-[12.5px] text-muted-foreground">
          {refused
            ? 'the platform is refusing to apply this release'
            : 'what is running is not what this release asked for'}
        </span>
        <span
          className="ml-auto text-[12.5px] text-muted-foreground"
          title={drift.at}
        >
          since {drift.since}
        </span>
      </CardHeader>

      <CardContent className="flex flex-col gap-3 px-3.5 py-3.5">
        <p className="text-sm text-foreground">
          {refused ? (
            <>
              This release reached Live and the platform has stopped accepting
              it since. Every reconcile is failing, so nothing new can roll out
              here until it is resolved — the last release that applied cleanly
              is what {url ? <code>{url}</code> : 'this Component'} is still
              serving.
            </>
          ) : (
            <>
              Something other than this release is serving{' '}
              {url ? <code>{url}</code> : 'this Component'}. kthx does not
              correct drift on its own; deploying again re-converges it.
            </>
          )}
        </p>

        {drift.observedDigest === null ? null : (
          <Notice label="Serving">
            <code>{drift.observedDigest}</code>
          </Notice>
        )}

        {drift.detail === null ? null : (
          <Collapsible open={open} onOpenChange={setOpen}>
            <CollapsibleTrigger className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold uppercase tracking-[0.05em] text-muted-foreground hover:text-foreground">
              <ChevronRight
                aria-hidden="true"
                className={cn(
                  'size-3.5 transition-transform',
                  open && 'rotate-90',
                )}
              />
              {open ? 'Hide' : 'Show'} what the platform said
            </CollapsibleTrigger>
            <CollapsibleContent className="pt-2">
              <LogPane
                lines={drift.detail.split('\n').map((text) => ({ text }))}
              />
            </CollapsibleContent>
          </Collapsible>
        )}

        {onRedeploy === undefined ? null : (
          <div>
            <Button variant="outline" onClick={onRedeploy} disabled={busy}>
              {busy ? 'Deploying…' : 'Deploy again to re-converge'}
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
