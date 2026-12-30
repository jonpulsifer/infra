import { useState } from 'react';
import { linkedSetting } from './lib/agent-link-status.ts';
import type { AgentCatalogue, AgentDefinition } from './lib/types.ts';

export const areas = {
  General: [
    'displayName',
    'description',
    'persona',
    'prompt',
    'sprite',
    'defaultModel',
    'communication',
    'webNarration',
    'sitePalette',
  ],
  Access: [
    'repositories',
    'setup',
    'sandboxPool',
    'githubPolicy',
    'terminalHosts',
    'radioPublishing',
    'tools',
    'skills',
    'enginePolicy',
    'siteAccess',
  ],
  Delegation: [
    'teammates',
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
  Review: ['links'],
};
export type Area = keyof typeof areas;
export const sections = Object.keys(areas) as Area[];
export function areaFor(key: string) {
  return (
    sections.find((area) =>
      (areas[area] as string[]).includes(key.split('.')[0] ?? key),
    ) ?? 'General'
  );
}
type Settings = NonNullable<AgentCatalogue['settings']>;
export function searchSettings(settings: Settings, query: string) {
  const terms = query.trim().toLowerCase().split(/\s+/);
  return Object.keys(settings).filter((key) => {
    const item = settings[key];
    if (!item || key === 'links') return false;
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
  settings = {},
  area,
  field,
  choose,
  draft,
}: {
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
      className="mb-4 grid min-w-0 gap-3 rounded-lg bg-muted/50 p-3 text-sm lg:grid-cols-2"
    >
      <div className="space-y-2">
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
      </div>
      {item ? (
        <div
          aria-live="polite"
          className="max-h-60 space-y-2 overflow-auto break-words"
        >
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
            : !Object.keys(settings).length
              ? 'Setting descriptions unavailable.'
              : 'Search for a setting to open its editor and see how it works.'}
        </p>
      )}
    </aside>
  );
}

export function PublishedPermissions({
  permissions,
}: {
  permissions?: AgentCatalogue['agents'][number]['permissions'];
}) {
  if (!permissions)
    return (
      <p className="text-sm">No published permission summary available.</p>
    );
  return (
    <section className="space-y-1 rounded-lg bg-muted/50 p-3 text-sm">
      <h3 className="font-medium">Published access</h3>
      <div className="flex flex-wrap gap-x-5 gap-y-1">
        <p>
          Your chat access: {permissions.eligible ? 'Eligible' : 'Not eligible'}
        </p>
        <p>Grant ceiling: {permissions.ceiling.join(', ') || 'None'}</p>
        {permissions.eligible && (
          <p>
            After deployment checks:{' '}
            {permissions.effective
              ? permissions.effective.join(', ') || 'None'
              : 'Unknown'}
          </p>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        Only GitHub, Vault and Kubernetes are checked. Session restrictions,
        tools, resource policies and credentials can further limit access. Draft
        edits do not apply.
      </p>
    </section>
  );
}
