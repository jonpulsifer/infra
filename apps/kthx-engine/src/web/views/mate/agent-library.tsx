import { useId, useState } from 'react';
import { Button } from '../../ui/button.tsx';
import { Input } from '../../ui/input.tsx';
import {
  type AgentBlock,
  type AgentBlockKind,
  agentBlockPatch,
  agentBlockValues,
  makeAgentBlock,
  readAgentBlock,
} from './lib/agent-blocks.ts';
import type { AgentCatalogue, AgentDefinition } from './lib/types.ts';

const labels = {
  instructions: 'Instructions',
  'model-delegation': 'Model and delegation',
  communication: 'Communication',
} satisfies Record<AgentBlockKind, string>;

export function AgentLibrary({
  draft,
  change,
  agents,
}: {
  draft: AgentDefinition;
  change(patch: Partial<AgentDefinition>): void;
  agents: AgentCatalogue['agents'];
}) {
  const nameId = useId();
  const [kind, setKind] = useState<AgentBlockKind>('instructions');
  const [sourceId, setSourceId] = useState('');
  const [name, setName] = useState('');
  const [json, setJson] = useState('');
  const [selection, setSelection] = useState<{
    block: AgentBlock;
    sourceId?: string;
  }>();
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const source = agents.find((agent) => agent.id === sourceId);
  const selectionAvailable =
    !selection?.sourceId ||
    agents.some((agent) => agent.id === selection.sourceId);

  function resetPreview() {
    setSelection(undefined);
    setError('');
    setStatus('');
  }

  function action(run: () => void) {
    resetPreview();
    try {
      run();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : 'Could not read the block.',
      );
    }
  }

  function download() {
    const block = makeAgentBlock(kind, name, draft);
    const file = new Blob([`${JSON.stringify(block, null, 2)}\n`], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(file);
    try {
      const link = document.createElement('a');
      link.href = url;
      link.download = `agent-block-${kind}.json`;
      link.click();
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 0);
    }
  }

  return (
    <section
      aria-label="Configuration block library"
      className="min-w-0 space-y-4"
    >
      <p className="text-sm text-muted-foreground">
        Blocks are one-time copies, not linked. Applying a block edits only this
        draft. Use Save in the agent editor to keep the changes.
      </p>
      <div className="grid gap-3 rounded-md border p-3">
        <label className="grid gap-1 text-sm">
          Block type
          <select
            className="rounded-md border bg-background p-2"
            value={kind}
            onChange={(event) => {
              const next = Object.keys(labels).find(
                (key) => key === event.target.value,
              ) as AgentBlockKind | undefined;
              if (next) setKind(next);
              resetPreview();
            }}
          >
            {Object.entries(labels).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="grid gap-1 text-sm">
          Roster agent
          <select
            className="rounded-md border bg-background p-2"
            value={source?.id ?? ''}
            onChange={(event) => {
              setSourceId(event.target.value);
              resetPreview();
            }}
          >
            <option value="">Choose an agent</option>
            {agents.map((agent) => (
              <option key={agent.id} value={agent.id}>
                {agent.definition.displayName
                  ? `${agent.definition.displayName} (${agent.id})`
                  : agent.id}
              </option>
            ))}
          </select>
        </label>
        <Button
          type="button"
          variant="outline"
          disabled={!source}
          onClick={() =>
            action(() => {
              if (source)
                setSelection({
                  block: makeAgentBlock(kind, labels[kind], source.definition),
                  sourceId: source.id,
                });
            })
          }
        >
          Preview roster copy
        </Button>
        <label className="grid gap-1 text-sm" htmlFor={nameId}>
          Export block name
          <Input
            id={nameId}
            value={name}
            maxLength={80}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <Button
          type="button"
          variant="outline"
          disabled={!name.trim()}
          onClick={() => action(download)}
        >
          Download draft block JSON
        </Button>
      </div>
      <div className="grid gap-3 rounded-md border p-3">
        <label className="grid gap-1 text-sm">
          Import block JSON
          <textarea
            className="rounded-md border bg-background p-2 font-mono"
            rows={5}
            value={json}
            onChange={(event) => {
              setJson(event.target.value);
              resetPreview();
            }}
          />
        </label>
        <Button
          type="button"
          variant="outline"
          disabled={!json.trim()}
          onClick={() =>
            action(() => {
              setSelection({ block: readAgentBlock(json) });
            })
          }
        >
          Preview JSON import
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {status && (
        <p role="status" className="text-sm">
          {status}
        </p>
      )}
      {selection && !selectionAvailable && (
        <p role="alert" className="text-sm">
          The source agent is no longer available.
        </p>
      )}
      {selection && selectionAvailable && (
        <section
          aria-label="Block preview"
          className="space-y-3 rounded-md border p-3"
        >
          <h3 className="break-all font-medium">
            {selection.block.name} · {labels[selection.block.kind]}
          </h3>
          <p className="text-sm text-muted-foreground">
            This replaces the whole block. Missing values reset to defaults;
            other settings are unchanged.
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            {(
              [
                ['Before', agentBlockValues(selection.block.kind, draft)],
                ['After', selection.block.values],
              ] as const
            ).map(([title, values]) => (
              <div key={title} className="min-w-0">
                <h4 className="text-sm font-medium">{title}</h4>
                <pre className="max-h-72 overflow-auto whitespace-pre-wrap rounded-md bg-muted p-2 text-xs [overflow-wrap:anywhere]">
                  {JSON.stringify(values, null, 2)}
                </pre>
              </div>
            ))}
          </div>
          <Button
            type="button"
            onClick={() => {
              change(agentBlockPatch(selection.block));
              resetPreview();
              setStatus('Block copied to draft.');
            }}
          >
            Apply to draft
          </Button>
        </section>
      )}
    </section>
  );
}
