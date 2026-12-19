import { useState } from 'react';
import { linkedSetting } from './lib/agent-link-status.ts';
import type { AgentCatalogue, AgentDefinition } from './lib/types.ts';

export const areas = {
  Identity: ['displayName', 'persona', 'prompt', 'sprite'],
  Intelligence: ['defaultModel'],
  Communication: ['communication', 'webNarration', 'sitePalette'],
  Workspace: ['repositories', 'setup', 'sandboxPool', 'githubPolicy'],
  Capabilities: ['tools', 'skills', 'enginePolicy', 'siteAccess'],
  Team: ['teammates'],
  Delegation: [
    'delegationFlow',
    'routing',
    'model',
    'thinking',
    'maxTurns',
    'instructions',
    'subagentDefaults',
    'disabledSubagentRoles',
    'specialists',
  ],
  Library: ['links'],
  Evals: [],
  Playground: [],
  Source: [],
  Versions: [],
};
export type Area = keyof typeof areas;
export const sections = Object.keys(areas) as Area[];
export function areaFor(key: string) {
  return (
    sections.find((area) =>
      (areas[area] as string[]).includes(key.split('.')[0] ?? key),
    ) ?? 'Identity'
  );
}
type Settings = NonNullable<AgentCatalogue['settings']>;
export function searchSettings(settings: Settings, query: string) {
  const terms = query.trim().toLowerCase().split(/\s+/);
  return Object.keys(settings).filter((key) => {
    const item = settings[key];
    if (!item) return false;
    const text = [
      key,
      item.label,
      item.description,
      areaFor(key),
      ...(item.options?.flatMap((o) => [o.label, o.value, o.description]) ??
        []),
    ]
      .join(' ')
      .toLowerCase();
    return terms.every((term) => text.includes(term));
  });
}
export function changedFields(live: AgentDefinition, draft: AgentDefinition) {
  return [...new Set([...Object.keys(live), ...Object.keys(draft)])].filter(
    (k) =>
      JSON.stringify(live[k as keyof AgentDefinition]) !==
      JSON.stringify(draft[k as keyof AgentDefinition]),
  );
}
export function Inspector({
  permissions,
  settings = {},
  area,
  field,
  choose,
  draft,
}: {
  permissions?: AgentCatalogue['agents'][number]['permissions'];
  settings: Settings | undefined;
  area: Area;
  field: string;
  choose: (key: string) => void;
  draft: AgentDefinition;
}) {
  const [query, setQuery] = useState('');
  const matches = searchSettings(settings, query).filter(
    (key) => query.trim() || areaFor(key) === area,
  );
  const key = matches.includes(field) ? field : (matches[0] ?? '');
  const origin = linkedSetting(key, draft);
  const item = settings[key];
  const value = key?.startsWith('communication.')
    ? draft.communication?.[
        key.slice(14) as keyof NonNullable<AgentDefinition['communication']>
      ]
    : draft[key as keyof AgentDefinition];
  return (
    <aside
      aria-label="Setting inspector"
      className="md:col-start-2 xl:col-start-3 min-w-0 space-y-3 rounded-xl border bg-card p-4 text-sm xl:sticky xl:top-4 xl:max-h-[80vh] xl:overflow-auto"
    >
      <h3 className="font-medium">Inspector</h3>
      <section className="space-y-1 text-xs">
        <h4 className="font-medium">Effective permissions · published agent</h4>
        {permissions ? (
          <>
            <p>Grant ceiling: {permissions.ceiling.join(', ') || 'None'}</p>
            <p>
              Your chat access:{' '}
              {permissions.eligible ? 'Eligible' : 'Not eligible'}
            </p>
            {permissions.eligible && (
              <p>
                After deployment checks:{' '}
                {permissions.effective
                  ? permissions.effective.join(', ') || 'None'
                  : 'Unknown'}
              </p>
            )}
            <p className="text-muted-foreground">
              Only GitHub, Vault and Kubernetes are checked for configuration.
              Session restrictions, tools, resource policies and credentials can
              limit actual use. Draft edits do not apply.
            </p>
          </>
        ) : (
          <p>No published permission summary available.</p>
        )}
      </section>
      <input
        type="search"
        aria-label="Search agent settings"
        placeholder="Search all settings…"
        className="w-full rounded-lg border bg-background px-3 py-2"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') setQuery('');
          if (e.key === 'Enter' && matches[0]) {
            choose(matches[0]);
            setQuery('');
          }
        }}
      />
      <div className="flex max-h-48 flex-wrap gap-1 overflow-auto">
        {matches.map((k) => (
          <button
            type="button"
            key={k}
            aria-pressed={k === key}
            className="rounded-md px-2 py-1 text-left text-xs hover:bg-muted aria-pressed:bg-brand/15 aria-pressed:text-primary"
            onClick={() => {
              choose(k);
              setQuery('');
            }}
          >
            {settings[k]?.label}
          </button>
        ))}
      </div>
      {item ? (
        <div aria-live="polite" className="space-y-3 break-words">
          <h4 className="font-semibold">{item.label}</h4>
          {origin && (
            <p className="text-xs text-primary">
              {origin.overridden ? 'Local override' : 'Pinned block'} ·{' '}
              {origin.source}
            </p>
          )}
          <p className="leading-relaxed text-muted-foreground">
            {item.description}
            {item.min != null && item.max != null
              ? ` Range: ${item.min}–${item.max}.`
              : null}
          </p>
          {value != null &&
          (typeof value === 'boolean' ||
            typeof value === 'number' ||
            key === 'defaultModel' ||
            (key.startsWith('communication.') &&
              key !== 'communication.instructions')) ? (
            <p>Agent setting · {String(value)}</p>
          ) : value == null && item.defaultValue != null ? (
            <p>Default · {item.defaultValue}</p>
          ) : null}
          {item.options?.map((option) => (
            <div key={option.value} className="border-t pt-2">
              <p className="font-medium">
                {option.label}
                {value != null && String(value) === option.value
                  ? ' · Selected'
                  : ''}
              </p>
              <p className="text-xs leading-relaxed text-muted-foreground">
                {option.description}
              </p>
            </div>
          ))}
        </div>
      ) : (
        <p className="text-muted-foreground">
          {query.trim()
            ? 'No matching settings.'
            : area === 'Playground'
              ? 'Playground tests the current draft without changing agent settings.'
              : !Object.keys(settings).length
                ? 'Setting descriptions unavailable.'
                : 'Search for a setting to open its editor and see how it works.'}
        </p>
      )}
    </aside>
  );
}
