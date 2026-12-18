import { useState } from 'react';
import { Button } from '../../ui/button.tsx';
import { type AgentBlockKind, agentBlockValues } from './lib/agent-blocks.ts';
import {
  blockKinds,
  changedBlockFields,
  linkedBlockPatch,
  unlinkBlock,
} from './lib/agent-links.ts';
import type { AgentCatalogue, AgentDefinition } from './lib/types.ts';

type Change = (patch: Partial<AgentDefinition>) => void;
type Source = AgentCatalogue['agents'][number];
type Pin = NonNullable<NonNullable<AgentDefinition['links']>[AgentBlockKind]>;

function LinkedBlock({
  kind,
  draft,
  pin,
  source,
  change,
}: {
  kind: AgentBlockKind;
  draft: AgentDefinition;
  pin: Pin;
  source?: Source;
  change: Change;
}) {
  const [selected, setSelected] = useState<string[]>();
  const current = agentBlockValues(kind, draft);
  const incoming = source && agentBlockValues(kind, source.definition);
  const overrides = changedBlockFields(pin.base, current);
  const updates = incoming ? changedBlockFields(pin.base, incoming) : [];
  const fields = [...new Set([...updates, ...overrides])];
  const status = !source
    ? 'Source missing'
    : updates.length
      ? 'Source changed'
      : 'Source unchanged';
  const snapshot = (values: object) =>
    new Map<string, unknown>(Object.entries(values));

  return (
    <section className="min-w-0 space-y-2 rounded-md border p-3">
      <h4 className="break-all font-medium">
        {blockKinds[kind]} · {pin.source}
      </h4>
      <p className="text-sm">{status}</p>
      <p className="text-sm text-muted-foreground">
        Local overrides: {overrides.join(', ') || 'none'}
      </p>
      {source && incoming && selected && (
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">
            Adopt selected values and pin the current source. Skipped values
            stay in this draft as local overrides where they differ from the new
            pin.
          </p>
          {fields.map((field) => (
            <div key={field} className="space-y-2 rounded-md border p-2">
              <label className="flex items-center gap-2 text-sm font-medium">
                <input
                  type="checkbox"
                  checked={selected.includes(field)}
                  onChange={(event) =>
                    setSelected(
                      event.target.checked
                        ? [...selected, field]
                        : selected.filter((key) => key !== field),
                    )
                  }
                />
                {field}
                {overrides.includes(field) ? ' (local override)' : ''}
              </label>
              <div className="grid gap-2 sm:grid-cols-3">
                {(
                  [
                    ['Pinned', pin.base],
                    ['Draft', current],
                    ['Source', incoming],
                  ] as const
                ).map(([label, values]) => (
                  <div key={label} className="min-w-0 text-sm">
                    {label}
                    <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-md bg-muted p-2 text-xs [overflow-wrap:anywhere]">
                      {JSON.stringify(snapshot(values).get(field), null, 2) ??
                        'Unset'}
                    </pre>
                  </div>
                ))}
              </div>
            </div>
          ))}
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              onClick={() => {
                change(linkedBlockPatch(draft, kind, source, selected));
                setSelected(undefined);
              }}
            >
              Apply review to draft
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                change(linkedBlockPatch(draft, kind, source));
                setSelected(undefined);
              }}
            >
              Reset block to source
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => setSelected(undefined)}
            >
              Cancel review
            </Button>
          </div>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {source && !selected && fields.length > 0 && (
          <Button
            type="button"
            variant="outline"
            onClick={() =>
              setSelected(updates.filter((field) => !overrides.includes(field)))
            }
          >
            Review linked block
          </Button>
        )}
        <Button
          type="button"
          variant="outline"
          onClick={() => change(unlinkBlock(draft, kind))}
        >
          Unlink and keep values
        </Button>
      </div>
    </section>
  );
}

export function AgentLinkedBlocks({
  agentId,
  draft,
  agents,
  change,
}: {
  agentId: string;
  draft: AgentDefinition;
  agents: AgentCatalogue['agents'];
  change: Change;
}) {
  if (!Object.keys(draft.links ?? {}).length) return null;
  return (
    <section aria-label="Linked blocks" className="space-y-2">
      <h3 className="font-medium">Linked blocks</h3>
      {(Object.keys(blockKinds) as AgentBlockKind[]).map((kind) => {
        const pin = draft.links?.[kind];
        if (!pin) return null;
        const source = agents.find(
          ({ id }) => id !== agentId && id === pin.source,
        );
        return (
          <LinkedBlock
            key={JSON.stringify([
              kind,
              pin,
              agentBlockValues(kind, draft),
              source && agentBlockValues(kind, source.definition),
            ])}
            {...{ kind, draft, pin, source, change }}
          />
        );
      })}
    </section>
  );
}
