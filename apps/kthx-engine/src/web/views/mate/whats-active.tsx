import { profileLabel } from './default-agent.tsx';
import { snapshotDetails, type ThreadView } from './lib/events.ts';
import type { Me, Thread } from './lib/types.ts';

export function WhatsActive({
  thread,
  me,
  view,
}: {
  thread?: Thread;
  me: Me;
  view: ThreadView;
}) {
  const id = thread?.profile;
  const team = id && me.teamTargets?.[id];
  const kind = !id
    ? 'Unknown'
    : team
      ? 'Team'
      : me.personalProfile?.id === id
        ? 'Personal chat'
        : me.profiles.includes(id)
          ? 'Named agent'
          : 'Unknown';
  const access = thread?.archived
    ? 'Read only · archived'
    : thread?.role === 'viewer'
      ? 'Read only · viewer'
      : !thread ||
          thread.canReply === undefined ||
          thread.canStop === undefined ||
          thread.canDrive === undefined
        ? 'Unknown'
        : [
            thread.canReply && 'Reply',
            thread.canReply && thread.canDrive && 'Steer',
            thread.canStop && 'Stop',
          ]
            .filter(Boolean)
            .join(' · ') || 'Read only';
  const turn =
    view.turn ??
    [...view.messages]
      .reverse()
      .find((m) => m.role === 'assistant' && !m.imageName);
  const facts = turn?.tools.find((t) => t.id === 'context')?.context?.inspector;
  const details =
    facts &&
    thread?.visibility === 'private' &&
    thread.ownerId === me.person.id &&
    thread.role === 'owner' &&
    !thread.memberCount
      ? snapshotDetails.get(facts)
      : undefined;
  const sources =
    facts &&
    [
      facts.agentMemory && 'Agent',
      facts.sharedMemory && 'Shared',
      facts.teamMemory && 'Team',
    ]
      .filter(Boolean)
      .join(', ');
  return (
    <details className="border-b bg-background/50 px-3 text-xs [overflow-wrap:anywhere]">
      <summary className="cursor-pointer py-3 font-semibold">
        What’s active
      </summary>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 pb-2 [&>dt]:text-muted-foreground">
        <dt>Chat</dt>
        <dd>
          {kind}
          {id && profileLabel(me, id) !== kind && ` · ${profileLabel(me, id)}`}
          {team && ` · Coordinator: ${team.coordinator}`}
        </dd>
        <dt>Your access</dt>
        <dd>{access}</dd>
        {thread?.source && thread.canStop && thread.canReply === false && (
          <>
            <dt>Limit</dt>
            <dd>
              Crew can’t post to {thread.source} from here. Replies and steering
              are unavailable.
            </dd>
          </>
        )}
        <dt className="col-span-2 pt-1">
          {view.stale
            ? 'Last known turn'
            : view.turn
              ? 'Current turn'
              : 'Last reply'}{' '}
          · model snapshot
        </dt>
        <dt>Memory</dt>
        <dd>
          {!facts
            ? 'Unknown'
            : sources ||
              (team && facts.teamMemory === undefined
                ? 'Team note unknown'
                : 'None reported')}
        </dd>
        <dt>Tools</dt>
        <dd>
          {facts
            ? `${facts.tools} offered · Shell ${facts.shell ? 'yes' : 'no'} · Delegation ${facts.delegation ? 'yes' : 'no'}`
            : 'Unknown'}
        </dd>
      </dl>
      <details className="pb-2">
        <summary className="cursor-pointer py-2">
          Private memory &amp; base tool exclusions
        </summary>
        <p>Private memory: {details?.memory ?? 'unknown'}</p>
        {!details ? (
          'Exclusions: unknown'
        ) : details.outsideBaseList.length ? (
          <ul>
            {details.outsideBaseList.map((name) => (
              <li key={name}>{name} · Not on the profile’s base tool list</li>
            ))}
          </ul>
        ) : (
          'No base list exclusions'
        )}
      </details>
      <p className="pb-3 text-muted-foreground">
        {facts
          ? 'Offered tools still require permissions.'
          : 'No model snapshot for this turn. Current settings don’t tell us what the model received.'}
      </p>
    </details>
  );
}
