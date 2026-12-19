import { Button } from '../../ui/button.tsx';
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
  agent: AgentCatalogue['agents'][number];
  agents: AgentCatalogue['agents'];
  change: (patch: Partial<AgentDefinition>) => void;
}) {
  const selected = draft.teammates;
  const roster = new Map(agents.map((peer) => [peer.id, peer]));
  const options = new Map(agent.peerOptions?.map((peer) => [peer.id, peer]));
  const ids = [...new Set([...options.keys(), ...(selected ?? [])])];
  const eligible = ids.filter(
    (id) => id !== agent.id && roster.has(id) && options.get(id)?.roles.length,
  );

  return (
    <fieldset className="min-w-0 space-y-3 rounded-md border p-3 text-sm">
      <legend className="px-1 font-medium">Named peer allowlist</legend>
      <p className="text-muted-foreground">
        Named peers are independent agents. They run in isolated sandboxes under
        the parent agent’s limits. Selecting a peer grants no permissions and
        does not affect ordinary subagent roles. Teams can narrow this list but
        cannot expand it.
      </p>
      <p aria-live="polite">
        {selected === undefined
          ? 'Any eligible peer: new agents can become available automatically.'
          : selected.length === 0
            ? 'Named peers are off. New agents are not added automatically.'
            : 'Only selected peers are allowed. New agents are not added automatically.'}
      </p>
      <div className="flex flex-wrap gap-2">
        {selected === undefined ? (
          <Button
            type="button"
            variant="outline"
            disabled={limit !== undefined && eligible.length > limit}
            onClick={() => change({ teammates: eligible })}
          >
            Keep only current eligible peers
          </Button>
        ) : (
          <Button
            type="button"
            variant="outline"
            onClick={() => change({ teammates: undefined })}
          >
            Allow any eligible peer
          </Button>
        )}
        {(selected === undefined || selected.length > 0) && (
          <Button
            type="button"
            variant="outline"
            onClick={() => change({ teammates: [] })}
          >
            Turn off named peers
          </Button>
        )}
      </div>
      <p className="text-muted-foreground">
        {limit !== undefined && `Select up to ${limit} peers. `}
        Roles shown use the published profile. Allowlist edits apply only after
        publication.
      </p>
      {ids.length === 0 ? (
        <p className="text-muted-foreground">No peer options to show.</p>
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
                          (limit !== undefined && selected.length >= limit)))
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
      )}
    </fieldset>
  );
}
