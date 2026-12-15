import { Boxes } from 'lucide-react';
import { useState } from 'react';
import { useChoices } from '../../components/permission-picker.tsx';
import { Button } from '../../ui/button.tsx';
import { Input } from '../../ui/input.tsx';
import { Options } from './crew-studio.tsx';
import { api, type Connector } from './lib/api.ts';

const groups = [
  { prefix: 'weather_', title: 'Weather', servers: ['weather'] },
  { prefix: 'kthx_', title: 'kthx & Crew', servers: ['kthx', 'crew'] },
  { prefix: 'elevenlabs_', title: 'ElevenLabs', servers: ['elevenlabs'] },
];

export const isMcp = (name: string) =>
  groups.some(({ prefix }) => name.startsWith(prefix));

export function McpGrants({
  defaults,
  value,
  disabled,
  privatePrefixes,
  onChange,
}: {
  privatePrefixes: string[];
  defaults: string[];
  value: string[] | null;
  disabled: boolean;
  onChange(tools: string[]): void;
}) {
  const { data, error } = useChoices(api.connectors);
  const selected = value ?? defaults;
  const eligible = groups.filter(
    ({ prefix }) =>
      defaults.some((name) => name.startsWith(prefix)) ||
      (privatePrefixes.includes(prefix) &&
        (data?.canGrantPrivateMcp ||
          selected.some((name) => name.startsWith(prefix)))),
  );
  const active = eligible.filter(({ prefix }) =>
    selected.some((name) => name.startsWith(prefix)),
  );
  if (!eligible.length) return null;
  return (
    <Options
      icon={Boxes}
      title="MCP tools"
      hint={`${active.length} of ${eligible.length} groups on`}
    >
      <p className="text-xs text-muted-foreground">
        Individual selections exclude future tools. Only tools within this
        agent’s permissions are available.
      </p>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          Could not load MCP tools. Reopen the agent to retry.
        </p>
      )}
      {eligible.map((group) => (
        <Group
          key={group.prefix}
          group={group}
          privateOnly={privatePrefixes.includes(group.prefix)}
          disabled={
            disabled ||
            (privatePrefixes.includes(group.prefix) &&
              !data?.canGrantPrivateMcp)
          }
          servers={data?.servers ?? []}
          defaults={defaults}
          selected={selected}
          onChange={onChange}
        />
      ))}
    </Options>
  );
}

function Group({
  group: { prefix, title, servers: ids },
  privateOnly,
  servers,
  disabled,
  defaults,
  selected,
  onChange,
}: {
  privateOnly: boolean;
  group: (typeof groups)[number];
  servers: Connector[];
  disabled: boolean;
  defaults: string[];
  selected: string[];
  onChange(tools: string[]): void;
}) {
  const [query, setQuery] = useState('');
  const wildcard = `${prefix}*`;
  const all = selected.includes(wildcard);
  const owns = (name: string) => name.startsWith(prefix);
  const sources = ids
    .filter((id) => !privateOnly || id !== 'crew')
    .map((id) => servers.find((server) => server.name === id));
  const online = sources.every((source) => source?.online);
  const names = sources.flatMap((source) => {
    if (!source?.online) return [];
    const approved =
      source.name === 'elevenlabs'
        ? source.tools.filter((tool) => source.enabled?.includes(tool))
        : source.tools;
    return approved.filter(
      (name) =>
        owns(name) &&
        (privateOnly
          ? !name.startsWith('kthx_crew')
          : defaults.includes(wildcard) || defaults.includes(name)),
    );
  });
  const chosen = all ? names : selected.filter(owns);
  const visible = [...new Set([...names, ...chosen])].filter((name) =>
    name.toLowerCase().includes(query.trim().toLowerCase()),
  );
  function set(next: string[]) {
    onChange([...selected.filter((name) => !owns(name)), ...next]);
  }
  return (
    <fieldset
      disabled={disabled}
      className="min-w-0 space-y-2 rounded-xl border p-3"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium">
          {privateOnly && prefix === 'kthx_' ? 'kthx' : title}
        </span>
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
            None
          </Button>
          {!privateOnly && (
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={!online || !names.length}
              onClick={() => set(names)}
            >
              All current
            </Button>
          )}
          {defaults.includes(wildcard) && (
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
      {prefix === 'elevenlabs_' && (
        <p className="text-xs text-muted-foreground">
          Private owner chats only. Enable tools in{' '}
          <a className="underline" href="#/settings/connections">
            Connections
          </a>{' '}
          first.
        </p>
      )}
      {prefix === 'kthx_' && (
        <p className="text-xs text-muted-foreground">
          Engine role and app limits still apply.{' '}
          {privateOnly
            ? 'Private owner chats only.'
            : 'Crew management requires an operator admin.'}
        </p>
      )}
      {!online && (
        <p className="text-xs text-muted-foreground">
          Tool list unavailable or incomplete. Saved selections are preserved.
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
