import { Users } from 'lucide-react';
import { Button } from '../../ui/button.tsx';
import { Options } from './crew-studio.tsx';
import type { AgentCatalogue, AgentDefinition } from './lib/types.ts';

export function AgentTeam({
  draft,
  agent,
  agents,
  change,
  limit,
}: {
  draft: AgentDefinition;
  limit?: number;
  agent?: AgentCatalogue['agents'][number];
  agents: AgentCatalogue['agents'];
  change: (patch: Partial<AgentDefinition>) => void;
}) {
  const selected = draft.teammates;
  const roster = new Map(agents.map((peer) => [peer.id, peer]));
  const options = new Map(agent?.peerOptions?.map((peer) => [peer.id, peer]));
  const ids = [...new Set([...options.keys(), ...(selected ?? [])])];
  const eligible = ids.filter(
    (id) => id !== agent?.id && roster.has(id) && options.get(id)?.roles.length,
  );

  return (
    <Options
      icon={Users}
      title="Other agents"
      hint={
        selected === undefined
          ? 'Any eligible'
          : selected.length
            ? `${selected.length} selected`
            : 'None'
      }
    >
      <fieldset data-setting="teammates" className="min-w-0 space-y-2 text-sm">
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={selected === undefined}
            onChange={(event) =>
              change({
                teammates: event.currentTarget.checked ? undefined : [],
              })
            }
          />
          Allow all eligible agents, including future ones
        </label>
        <p className="text-xs text-muted-foreground">
          This does not grant permissions or change built-in roles.{' '}
          {!agent
            ? 'Choose individual agents after creation.'
            : selected === undefined
              ? 'Turn this off to start with none.'
              : `Choose ${limit === undefined ? 'agents' : `up to ${limit} agents`} or leave all unchecked to disable named assignments.`}
        </p>
        {agent && selected === undefined && eligible.length > 0 && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={limit !== undefined && eligible.length > limit}
            onClick={() => change({ teammates: eligible })}
          >
            Keep only current eligible agents
          </Button>
        )}
        {agent && selected && selected.length > 0 && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => change({ teammates: [] })}
          >
            Clear selection
          </Button>
        )}
        {agent &&
          (ids.length === 0 ? (
            <p className="text-muted-foreground">No other agents available.</p>
          ) : (
            <ul className="divide-y">
              {ids.map((id) => {
                const peer = roster.get(id);
                const option = options.get(id);
                const available = eligible.includes(id);
                const checked = selected?.includes(id) ?? available;
                const name = peer?.definition.displayName || id;
                const reason = !peer
                  ? 'Missing from the roster.'
                  : id === agent.id
                    ? 'An agent cannot select itself.'
                    : option?.reason ||
                      'No eligible roles in the published profile.';

                return (
                  <li key={id}>
                    <label className="flex min-h-11 items-start gap-2 py-2">
                      <input
                        type="checkbox"
                        className="mt-0.5 size-4 shrink-0 accent-primary"
                        checked={checked}
                        disabled={
                          selected === undefined ||
                          (!checked &&
                            (!available ||
                              (limit !== undefined &&
                                selected.length >= limit)))
                        }
                        onChange={(event) => {
                          if (selected === undefined) return;
                          change({
                            teammates: event.currentTarget.checked
                              ? [...selected, id]
                              : selected.filter((member) => member !== id),
                          });
                        }}
                      />
                      <span className="min-w-0 [overflow-wrap:anywhere]">
                        <span className="font-medium">{name}</span>
                        {name !== id && (
                          <span className="text-muted-foreground"> · {id}</span>
                        )}
                        <span className="block text-muted-foreground">
                          {available
                            ? `${checked ? 'Effective roles' : 'Eligible roles if selected'}: ${option?.roles.join(', ')}`
                            : `Unavailable: ${reason}`}
                        </span>
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
          ))}
      </fieldset>
    </Options>
  );
}
