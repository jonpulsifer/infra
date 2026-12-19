import { useId } from 'react';
import { Input } from '../../ui/input.tsx';
import { Textarea } from '../../ui/textarea.tsx';
import { AgentMark } from './agent-mark.tsx';
import type { AgentCatalogue, TeamDefinition } from './lib/types.ts';

type Agent = AgentCatalogue['agents'][number];

function peerConstraint(
  coordinator: Agent,
  id: string,
  option: NonNullable<Agent['peerOptions']>[number] | undefined,
) {
  if (coordinator.id === id) return 'The coordinator cannot also be a member.';
  const allowed = coordinator.definition.teammates;
  if (allowed && !allowed.includes(id))
    return 'Outside the coordinator’s peer allowlist.';
  if (coordinator.subagentAccess === false)
    return 'The coordinator cannot delegate.';
  if (coordinator.peerOptions && !option?.roles.length)
    return option?.reason || 'No eligible roles for this coordinator.';
  return null;
}

export function TeamFields({
  draft,
  agents,
  existing,
  idError,
  change,
}: {
  draft: TeamDefinition;
  agents: Agent[];
  existing: boolean;
  idError: string;
  change(patch: Partial<TeamDefinition>): void;
}) {
  const field = useId();
  const roster = new Map(agents.map((agent) => [agent.id, agent]));
  const lead = roster.get(draft.coordinator);
  const options = new Map(
    lead?.peerOptions?.map((option) => [option.id, option]),
  );
  const selected = new Set(draft.members);
  const peers = new Set([...roster.keys(), ...selected]);
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2">
        <label htmlFor={`${field}-name`} className="grid content-start gap-1.5">
          Team name
          <Input
            id={`${field}-name`}
            required
            name="name"
            value={draft.name}
            placeholder="Release crew"
            onChange={(event) => change({ name: event.currentTarget.value })}
          />
        </label>
        <div className="grid content-start gap-1.5">
          <label htmlFor={`${field}-id`}>Team ID</label>
          <Input
            id={`${field}-id`}
            name="id"
            className="font-mono"
            required
            readOnly={existing}
            maxLength={31}
            value={draft.id}
            autoCapitalize="none"
            spellCheck={false}
            placeholder="release-crew"
            aria-invalid={!!idError}
            aria-describedby={`${field}-id-hint`}
            onChange={(event) => change({ id: event.currentTarget.value })}
          />
          <span
            id={`${field}-id-hint`}
            aria-live="polite"
            className={
              idError
                ? 'text-xs text-destructive'
                : 'text-xs text-muted-foreground'
            }
          >
            {idError ||
              (existing
                ? 'Permanent across names and coordinators.'
                : 'Permanent after saving. Start with a letter; use up to 31 lowercase letters, digits or hyphens.')}
          </span>
        </div>
      </div>
      <label htmlFor={`${field}-description`} className="grid gap-1.5">
        Description
        <Textarea
          id={`${field}-description`}
          name="description"
          value={draft.description}
          placeholder="When should someone choose this Team?"
          onChange={(event) =>
            change({ description: event.currentTarget.value })
          }
        />
      </label>
      <div className="grid gap-1.5">
        <label htmlFor={`${field}-coordinator`}>Coordinator</label>
        <select
          id={`${field}-coordinator`}
          aria-describedby={`${field}-coordinator-hint`}
          name="coordinator"
          required
          className="h-9 w-full min-w-0 rounded-lg border border-input bg-background px-2 focus-visible:ring-2 focus-visible:ring-ring"
          value={draft.coordinator}
          onChange={(event) =>
            change({ coordinator: event.currentTarget.value })
          }
        >
          <option value="" disabled>
            Choose a named agent…
          </option>
          {!lead && draft.coordinator && (
            <option disabled value={draft.coordinator}>
              {draft.coordinator} · unavailable
            </option>
          )}
          {agents.map(({ id, definition }) => (
            <option key={id} value={id} disabled={selected.has(id)}>
              {definition.displayName
                ? `${definition.displayName} · ${id}`
                : id}
              {selected.has(id) ? ' (remove from members first)' : ''}
            </option>
          ))}
        </select>
        <span
          id={`${field}-coordinator-hint`}
          className="text-xs text-muted-foreground"
        >
          The coordinator receives Team memory and thread history, assigns work
          and delivers the answer.
        </span>
      </div>
      {!agents.length && (
        <p role="status">
          Create a named interactive agent in Agent Builder first.
        </p>
      )}
      <fieldset className="min-w-0 space-y-2 rounded-xl border px-3 pb-2">
        <legend className="px-1 font-medium">
          Members · {selected.size} selected
        </legend>
        <p className="text-xs leading-5 text-muted-foreground">
          Only selected agents can receive named assignments. Membership grants
          no permissions and cannot expand the coordinator’s peer allowlist.
          Ordinary subagent roles stay separate. New agents never join
          automatically.
        </p>
        {!lead && (
          <p className="pb-1 text-sm">
            Choose an available coordinator to see eligible roles.
          </p>
        )}
        {lead && peers.size === 1 && (
          <p className="pb-1 text-sm">No other named interactive agents yet.</p>
        )}
        <ul className="grid gap-x-4 lg:grid-cols-2">
          {[...peers].map((id) => {
            const checked = selected.has(id);
            if (!checked && (!lead || id === lead.id)) return null;
            const agent = roster.get(id);
            const option = options.get(id);
            const reason = !agent
              ? 'No longer a named interactive agent.'
              : !lead
                ? 'Choose a coordinator.'
                : peerConstraint(lead, id, option);
            return (
              <li key={id} className="min-w-0 border-t">
                <label className="flex min-h-12 items-center gap-2 py-2">
                  <input
                    name="members"
                    type="checkbox"
                    value={id}
                    className="size-4 shrink-0 accent-primary"
                    checked={checked}
                    disabled={!checked && !!reason}
                    onChange={() =>
                      change({
                        members: checked
                          ? draft.members.filter((member) => member !== id)
                          : [...draft.members, id],
                      })
                    }
                  />
                  {agent && (
                    <AgentMark
                      still
                      name={agent.id}
                      sprite={agent.definition.sprite}
                      className="size-7"
                    />
                  )}
                  <span className="min-w-0">
                    <span className="font-medium">
                      {agent?.definition.displayName || id}
                    </span>
                    {agent?.definition.displayName && (
                      <span className="text-muted-foreground"> · {id}</span>
                    )}
                    <span className="block text-xs text-muted-foreground">
                      {reason
                        ? `Unavailable: ${reason}`
                        : option
                          ? `Eligible roles: ${option.roles.join(', ')}`
                          : 'Check eligibility in preview.'}
                    </span>
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      </fieldset>
      <label htmlFor={`${field}-flow`} className="grid gap-1.5">
        Delegation instructions
        <Textarea
          id={`${field}-flow`}
          name="delegationFlow"
          className="min-h-28"
          value={draft.delegationFlow}
          placeholder="Who should handle each assignment? Describe handoffs and what the coordinator should verify."
          onChange={(event) =>
            change({ delegationFlow: event.currentTarget.value })
          }
        />
      </label>
    </>
  );
}
