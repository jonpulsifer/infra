import { Boxes } from 'lucide-react';
import { useState } from 'react';
import { useChoices } from '../../components/permission-picker.tsx';
import { Button } from '../../ui/button.tsx';
import { Input } from '../../ui/input.tsx';
import { Options } from './crew-studio.tsx';
import { api, type Connector } from './lib/api.ts';

import { inheritedTools, publishTool } from './lib/tool-selection.ts';

export function mcpPrefix(name: string) {
  return name.slice(0, name.indexOf('_') + 1);
}

export function McpGrants({
  defaults,
  patterns,
  value,
  disabled,
  privatePrefixes,
  onChange,
}: {
  patterns: string[];
  privatePrefixes: string[];
  defaults: string[];
  value: string[] | null;
  disabled: boolean;
  onChange(tools: string[]): void;
}) {
  const { data, error } = useChoices(api.connectors);
  const selected = value ?? defaults;
  const connectorSelection = inheritedTools(selected);
  const eligible = [
    ...new Set([
      ...patterns.map(mcpPrefix),
      ...privatePrefixes.filter(
        (prefix) =>
          data?.canGrantPrivateMcp ||
          connectorSelection.some((name) => name.startsWith(prefix)),
      ),
    ]),
  ];
  const active = eligible.filter((prefix) =>
    connectorSelection.some((name) => name.startsWith(prefix)),
  );
  if (!eligible.length) return null;
  return (
    <Options
      icon={Boxes}
      title="MCP tools"
      hint={`${active.length} of ${eligible.length} groups on`}
    >
      <p className="text-xs text-muted-foreground">
        <strong>Select all tools</strong> includes every tool available now,
        even when you filter the list. It excludes future tools.
      </p>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          Could not load MCP tools. Reopen the agent to retry.
        </p>
      )}
      {eligible.map((prefix) => (
        <Group
          key={prefix}
          prefix={prefix}
          privateOnly={privatePrefixes.includes(prefix)}
          disabled={
            disabled ||
            (privatePrefixes.includes(prefix) && !data?.canGrantPrivateMcp)
          }
          servers={data?.servers ?? []}
          patterns={patterns}
          selected={selected}
          onChange={onChange}
        />
      ))}
    </Options>
  );
}

function Group({
  prefix,
  privateOnly,
  servers,
  disabled,
  patterns,
  selected,
  onChange,
}: {
  privateOnly: boolean;
  prefix: string;
  servers: Connector[];
  disabled: boolean;
  patterns: string[];
  selected: string[];
  onChange(tools: string[]): void;
}) {
  const [query, setQuery] = useState('');
  const wildcard = `${prefix}*`;
  const all = selected.includes(wildcard);
  const owns = (name: string) =>
    name !== publishTool && name.startsWith(prefix);
  const id = prefix.slice(0, -1);
  const sources = servers.filter(
    (s) =>
      (s.prefix ?? `${s.name}_`) === prefix && (!privateOnly || s.name === id),
  );
  const title = sources.map((s) => s.label ?? s.name).join(' & ') || id;
  const online =
    sources.some((s) => s.name === id) && sources.every((s) => s.online);
  const names = sources.flatMap((source) => {
    if (!source.online)
      return privateOnly
        ? []
        : (source.localTools ?? []).filter(
            (name) =>
              owns(name) &&
              (patterns.includes(wildcard) || patterns.includes(name)),
          );
    const approved =
      source.connected !== undefined
        ? source.tools.filter((tool) => source.enabled?.includes(tool))
        : source.tools;
    return approved.filter(
      (name) =>
        owns(name) &&
        (privateOnly
          ? !source.localTools?.includes(name)
          : patterns.includes(wildcard) || patterns.includes(name)),
    );
  });
  const helpers = sources
    .flatMap((s) => s.flowHelpers ?? [])
    .filter((name) => names.includes(name));
  const chosen = all ? names : selected.filter(owns);
  const visible = [...new Set([...names, ...chosen])].filter((name) =>
    name.toLowerCase().includes(query.trim().toLowerCase()),
  );
  function set(next: string[]) {
    onChange([...selected.filter((name) => !owns(name)), ...next]);
  }
  return (
    <fieldset
      aria-label={`${title} tools`}
      disabled={disabled}
      className="min-w-0 space-y-2 rounded-xl border p-3"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium">{title}</span>
        <span className="text-xs text-muted-foreground">
          {all ? `${names.length} available` : `${chosen.length} selected`}
        </span>
        <div className="ml-auto flex flex-wrap gap-1">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={!chosen.length && !all}
            onClick={() => set([])}
          >
            Clear all
          </Button>
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={!online || !names.length}
            onClick={() => set(names)}
          >
            Select all tools
          </Button>
          {!!helpers.length && (
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={helpers.every((name) => chosen.includes(name))}
              onClick={() => set([...new Set([...chosen, ...helpers])])}
            >
              Add Flow helpers ({helpers.length})
            </Button>
          )}
          {patterns.includes(wildcard) && (
            <Button
              type="button"
              variant={all ? 'secondary' : 'outline'}
              aria-pressed={all}
              size="xs"
              onClick={() => set([wildcard])}
            >
              All including future
            </Button>
          )}
        </div>
      </div>
      {privateOnly && (
        <p className="text-xs text-muted-foreground">
          Private owner chats only.
        </p>
      )}
      {sources.some((s) => s.connected !== undefined) && (
        <p className="text-xs text-muted-foreground">
          The owner must enable these tools in Voice &amp; channels first.
        </p>
      )}
      {sources.map(
        (s) =>
          s.grantHint && (
            <p key={s.name} className="text-xs text-muted-foreground">
              {s.grantHint}
            </p>
          ),
      )}
      {!online && (
        <p className="text-xs text-muted-foreground">
          {sources.some((s) => s.disconnected)
            ? 'Disconnected. Reconnect in Connections to use these tools.'
            : 'Tool list unavailable or incomplete.'}{' '}
          Saved selections are preserved.
        </p>
      )}
      {names.length + chosen.length > 0 && (
        <>
          <Input
            type="search"
            aria-label={`Search ${title} tools`}
            placeholder="Search tools"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <div className="max-h-56 overflow-y-auto">
            {!visible.length && (
              <p className="text-xs text-muted-foreground">
                No matching tools.
              </p>
            )}
            {visible.map((name) => {
              const checked = chosen.includes(name);
              const available = names.includes(name);
              return (
                <label
                  key={name}
                  className="flex items-center gap-2 rounded-md p-1.5 hover:bg-muted"
                >
                  <input
                    type="checkbox"
                    className="accent-primary"
                    checked={checked}
                    disabled={all && !online}
                    onChange={() =>
                      set(
                        checked
                          ? chosen.filter((n) => n !== name)
                          : [...chosen, name],
                      )
                    }
                  />
                  <span className="min-w-0 break-all font-mono text-xs">
                    {name}
                  </span>
                  {!available && (
                    <span className="ml-auto text-xs text-muted-foreground">
                      Unavailable
                    </span>
                  )}
                </label>
              );
            })}
          </div>
        </>
      )}
    </fieldset>
  );
}
