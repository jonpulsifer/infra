import { History } from 'lucide-react';
import type { Ref } from 'react';
import { Badge } from '../../ui/badge.tsx';
import { Button } from '../../ui/button.tsx';
import { Timestamp } from '../../ui/timestamp.tsx';
import type { TeamDefinition, TeamRecord, TeamVersion } from './lib/types.ts';

const fields = [
  ['name', 'Name'],
  ['description', 'Description'],
  ['coordinator', 'Coordinator'],
  ['members', 'Members'],
  ['delegationFlow', 'Delegation instructions'],
] as const;

function display(value: string | string[]) {
  return (Array.isArray(value) ? value.join(', ') : value) || 'None';
}

export function sameTeam(a: TeamDefinition, b: TeamDefinition) {
  return (
    a.id === b.id &&
    fields.every(([key]) => JSON.stringify(a[key]) === JSON.stringify(b[key]))
  );
}

export function TeamSnapshot({
  definition,
  live,
}: {
  definition: TeamDefinition;
  live?: TeamDefinition | null;
}) {
  return (
    <dl className="divide-y">
      {fields.map(([key, label]) => {
        if (
          live &&
          JSON.stringify(definition[key]) === JSON.stringify(live[key])
        )
          return null;
        return (
          <div key={key} className="space-y-1 py-2">
            <dt className="text-xs font-medium text-muted-foreground">
              {label}
            </dt>
            <dd className={live ? 'grid gap-2 sm:grid-cols-2' : ''}>
              {live && (
                <div className="min-w-0 rounded-md bg-muted p-2">
                  <span className="block text-xs font-medium text-muted-foreground">
                    Published
                  </span>
                  <span className="whitespace-pre-wrap">
                    {display(live[key])}
                  </span>
                </div>
              )}
              <div className={live ? 'min-w-0 rounded-md bg-brand/10 p-2' : ''}>
                {live && (
                  <span className="block text-xs font-medium text-primary">
                    Draft
                  </span>
                )}
                <span className="whitespace-pre-wrap">
                  {display(definition[key])}
                </span>
              </div>
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

export function TeamPreview({
  heading,
  draft,
  live,
  warnings,
  publish,
  disabled,
}: {
  heading: Ref<HTMLHeadingElement>;
  draft: TeamDefinition;
  live: TeamDefinition | null;
  warnings: string[];
  publish(): void;
  disabled: boolean;
}) {
  const unchanged = live && sameTeam(live, draft);
  const removed =
    live?.members.filter((id) => !draft.members.includes(id)) ?? [];
  return (
    <section
      aria-label="Publication preview"
      className="space-y-3 rounded-xl border border-brand/30 p-4"
    >
      <h3 ref={heading} tabIndex={-1} className="font-medium">
        {live ? 'Changes from the published Team' : 'First publication'}
      </h3>
      {unchanged ? (
        <p>No changes to publish.</p>
      ) : (
        <TeamSnapshot definition={draft} live={live} />
      )}
      {live && live.coordinator !== draft.coordinator && (
        <p>
          The new coordinator starts on the next turn. Current work finishes
          under the original coordinator. Earlier messages keep their
          attribution.
        </p>
      )}
      {removed.length > 0 && (
        <p>
          Removing {removed.join(', ')} immediately blocks new assignments,
          follow-ups, retries and tool calls through this Team. Calls in
          progress may finish.
        </p>
      )}
      {warnings.length > 0 && (
        <div className="space-y-1 rounded-lg border border-status-building/40 bg-status-building/10 p-3">
          <h4 className="font-medium">Preview warnings</h4>
          <ul className="list-disc pl-4">
            {warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        </div>
      )}
      {!unchanged && (
        <Button disabled={disabled} onClick={publish}>
          Publish team
        </Button>
      )}
    </section>
  );
}

export function TeamHistory({
  team,
  draft,
  restore,
}: {
  team: TeamRecord;
  draft: TeamDefinition;
  restore(version: TeamVersion): void;
}) {
  return (
    <section aria-label="Configuration history" className="space-y-3">
      <h3 className="font-medium">Configuration history</h3>
      <p className="text-muted-foreground">
        Restore a version into the editor without publishing it. Team memory and
        agent permissions never roll back.
      </p>
      <ol className="divide-y">
        {team.history.map((version) => (
          <li key={version.revision} className="space-y-2 py-3">
            <div className="flex flex-wrap items-center gap-2">
              <h4 className="font-medium">Revision {version.revision}</h4>
              {version.kind === 'published' ? (
                <Badge tone="success">Published</Badge>
              ) : (
                <Badge tone="idle">Draft</Badge>
              )}
              <span className="text-xs text-muted-foreground">
                {version.actor} ·{' '}
                <Timestamp localTitle at={new Date(version.at).toISOString()} />
              </span>
            </div>
            <details>
              <summary className="cursor-pointer rounded py-1">
                {version.definition.name} · {version.definition.coordinator}
              </summary>
              <TeamSnapshot definition={version.definition} />
            </details>
            {sameTeam(draft, version.definition) ? (
              <p className="text-xs text-muted-foreground">
                Matches the editor.
              </p>
            ) : (
              <Button
                size="sm"
                variant="outline"
                aria-label={`Restore revision ${version.revision} to draft`}
                onClick={() => restore(version)}
              >
                <History aria-hidden="true" />
                Restore to draft
              </Button>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
