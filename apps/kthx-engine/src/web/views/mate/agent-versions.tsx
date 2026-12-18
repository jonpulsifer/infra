import { changedFields } from './agent-inspector.tsx';
import type { AgentDefinition, AgentVersions } from './lib/types.ts';

function displayValue(value: AgentDefinition[keyof AgentDefinition]) {
  if (value === undefined) return 'Not set';
  if (typeof value === 'string') return value === '' ? '""' : value;
  return JSON.stringify(value, null, 2);
}

export function AgentVersionsPanel({
  versions,
  draft,
  restore,
  disabled,
}: {
  versions: AgentVersions;
  draft: AgentDefinition;
  restore: (definition: AgentDefinition) => void;
  disabled: boolean;
}) {
  const history = [...versions.history]
    .sort((a, b) => b.revision - a.revision)
    .slice(0, 20);

  return (
    <section
      aria-label="Version history"
      className="min-w-0 space-y-3 rounded-xl border bg-card p-4 text-sm"
    >
      <h3 className="font-medium">Version history</h3>
      <p className="text-muted-foreground">
        The 20 newest versions are shared with this agent’s managers.
      </p>
      {history.length === 0 ? (
        <p>No versions yet.</p>
      ) : (
        <ol className="divide-y">
          {history.map((version) => {
            const fields = changedFields(draft, version.definition);
            const time = new Date(version.at);
            return (
              <li
                key={version.revision}
                className="space-y-2 py-3 [overflow-wrap:anywhere]"
              >
                <h4 className="font-medium">{version.label}</h4>
                <p className="text-xs text-muted-foreground">
                  {version.kind === 'published' ? 'Published' : 'Draft'} ·
                  Revision {version.revision} · {version.actor} ·{' '}
                  <time dateTime={time.toISOString()}>
                    {time.toLocaleString()}
                  </time>
                </p>
                {fields.length ? (
                  <details className="rounded-lg border px-3">
                    <summary className="cursor-pointer rounded py-2 font-medium focus-visible:outline focus-visible:outline-2">
                      Compare with current draft ({fields.length}{' '}
                      {fields.length === 1 ? 'field' : 'fields'} changed)
                    </summary>
                    <dl className="divide-y">
                      {fields.map((name) => {
                        const key = name as keyof AgentDefinition;
                        return (
                          <div key={name} className="space-y-2 py-3">
                            <dt className="font-mono font-medium">{key}</dt>
                            <dd className="grid gap-2 sm:grid-cols-2">
                              {(
                                [
                                  ['Current draft', draft[key]],
                                  ['This version', version.definition[key]],
                                ] as const
                              ).map(([label, value]) => (
                                <div
                                  key={label}
                                  className="min-w-0 rounded-md bg-muted p-2"
                                >
                                  <p className="text-xs font-medium">{label}</p>
                                  <pre className="whitespace-pre-wrap text-xs">
                                    {displayValue(value)}
                                  </pre>
                                </div>
                              ))}
                            </dd>
                          </div>
                        );
                      })}
                    </dl>
                  </details>
                ) : (
                  <p className="text-muted-foreground">
                    Matches the current draft.
                  </p>
                )}
                <button
                  type="button"
                  aria-label={`Restore revision ${version.revision} to draft`}
                  className="rounded-md border px-3 py-2 font-medium hover:bg-muted focus-visible:outline focus-visible:outline-2 disabled:opacity-50"
                  disabled={disabled || fields.length === 0}
                  onClick={() => {
                    if (
                      !disabled &&
                      fields.length &&
                      window.confirm(
                        `Restore revision ${version.revision} to draft? This replaces the current draft, including unsaved changes. It does not publish or change the live agent.`,
                      )
                    ) {
                      restore(version.definition);
                    }
                  }}
                >
                  Restore to draft
                </button>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
