import { ChevronDown, Square } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../../ui/button.tsx';
import type { AssignmentActions, ChatControls } from './lib/chat-controls.ts';
import { needsAttention } from './lib/mission.ts';
import type { SubagentSummary } from './lib/types.ts';

export function AssignmentButtons({
  worker,
  actions,
  held = false,
}: {
  worker: SubagentSummary;
  actions: AssignmentActions;
  held?: boolean;
}) {
  if (worker.status !== 'running') return null;
  const state = actions.stopState(worker);
  return (
    <>
      {state && (
        <span role="status" className="text-xs">
          {state}
        </span>
      )}
      {!held && actions.canSteer(worker) && (
        <Button
          type="button"
          size="xs"
          variant="outline"
          title={`Steer ${worker.title}`}
          onClick={() => actions.steer(worker)}
        >
          Steer
        </Button>
      )}
      {actions.canStop(worker) && (
        <Button
          type="button"
          size="xs"
          variant="destructive"
          disabled={!actions.canDrive}
          title={`Stop ${worker.title}. This does not reverse side effects.`}
          onClick={() => actions.stop(worker)}
        >
          <Square aria-hidden="true" className="size-3" />
          Stop
        </Button>
      )}
    </>
  );
}

export function AssignmentProgress({ controls }: { controls: ChatControls }) {
  const [expanded, setExpanded] = useState(false);
  const { assignments } = controls;
  if (!assignments.length) return null;
  const running = assignments.filter((item) => item.status === 'running');
  const attention = assignments.filter(needsAttention).length;
  const stopped = assignments.filter(
    (item) => item.status === 'aborted',
  ).length;
  return (
    <section
      aria-label="Assignment progress"
      className="mb-1 max-h-[25dvh] overflow-y-auto rounded-lg border bg-card px-2 py-1 text-xs"
    >
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          className="flex min-w-0 items-center gap-1 py-1 font-medium"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          <ChevronDown
            className={expanded ? 'size-3 rotate-180' : 'size-3'}
            aria-hidden="true"
          />
          {assignments.length}{' '}
          {assignments.length === 1 ? 'assignment' : 'assignments'} ·{' '}
          {running.length} running
          {stopped > 0 && ` · ${stopped} stopped`}
          {attention > 0 && ` · ${attention} for review`}
        </button>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          onClick={() => controls.inspect()}
        >
          Inspect
        </Button>
      </div>
      {(expanded ? assignments : running).map((item) => (
        <div
          key={item.id}
          role="group"
          aria-label={`${item.title} (${item.id})`}
          className="flex min-w-0 items-center gap-1 border-t py-1"
        >
          <button
            type="button"
            className="min-w-0 flex-1 truncate text-left hover:underline"
            title={`Inspect ${item.title} (${item.id})`}
            onClick={() => controls.inspect(item.id)}
          >
            {item.agent || item.role} · {item.title}
            {expanded && (
              <span className="block truncate text-muted-foreground">
                {item.id}
                {item.run !== undefined && ` · Run #${item.run}`} · {item.turns}{' '}
                turns · {item.toolCount} tools
                {item.pendingReview?.length
                  ? ` · ${item.pendingReview.length} unsent`
                  : ''}
              </span>
            )}
            {expanded && item.lastIntervention && (
              <span className="block truncate text-muted-foreground">
                Last intervention: {item.lastIntervention}
              </span>
            )}
          </button>
          <span className="max-w-1/3 truncate text-muted-foreground">
            {item.status === 'running'
              ? item.toolGate?.held
                ? 'Tools held'
                : (item.currentTool ??
                  (expanded && !controls.stopState(item) ? 'Running' : null))
              : item.status === 'aborted'
                ? 'Stopped'
                : item.status}
          </span>
          <AssignmentButtons worker={item} actions={controls} />
        </div>
      ))}
    </section>
  );
}
