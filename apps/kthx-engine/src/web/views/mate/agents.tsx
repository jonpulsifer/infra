import { useEffect, useId, useState } from 'react';
import { Badge } from '../../ui/badge.tsx';
import { Button } from '../../ui/button.tsx';
import { Card, CardContent, CardHeader, CardTitle } from '../../ui/card.tsx';
import { CopyButton } from '../../ui/copy.tsx';
import { ErrorState } from '../../ui/error-state.tsx';
import { Input } from '../../ui/input.tsx';
import { api } from './lib/api.ts';
import { modelName } from './lib/models.ts';
import type {
  AgentCatalogue,
  AgentDefinition,
  DiscoveredRepository,
  GithubPreset,
  SiteGrantRole,
} from './lib/types.ts';

const PRESET_TO_REPO_ACCESS: Record<GithubPreset, 'read' | 'read-write'> = {
  read: 'read',
  triage: 'read-write',
  contribute: 'read-write',
  maintain: 'read-write',
  custom: 'read-write',
};

const NEW: AgentDefinition = {
  prompt: '',
  tools: null,
  skills: null,
  repositories: [],
  setup: '',
};
const inputClass =
  'w-full rounded-md border border-border bg-background px-3 py-2 text-sm';

export function AgentsTab() {
  const [catalogue, setCatalogue] = useState<AgentCatalogue | null>(null);
  const [discovered, setDiscovered] = useState<DiscoveredRepository[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    void api.agents().then(
      (value) => {
        if (!active) return;
        setCatalogue(value);
        setSelected(value.agents[0]?.id ?? null);
        setError('');
      },
      (error: Error) => {
        if (active) setError(error.message);
      },
    );
    void api
      .githubRepositories()
      .then((res) => {
        if (active) setDiscovered(res.repositories);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [retry]);
  if (error)
    return (
      <ErrorState
        title="Could not load agents"
        message={error}
        onRetry={() => setRetry(retry + 1)}
      />
    );
  if (!catalogue)
    return <p className="text-sm text-muted-foreground">Loading agents…</p>;
  const agent = catalogue.agents.find(({ id }) => id === selected);
  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <label className="space-y-1 text-sm font-medium">
          <span className="block">Agent</span>
          <select
            className={inputClass}
            value={selected ?? ''}
            onChange={(event) => setSelected(event.target.value || null)}
          >
            <option value="">New agent</option>
            {catalogue.agents.map(({ id, mode }) => (
              <option value={id} key={id}>
                {id} · {mode}
              </option>
            ))}
          </select>
        </label>
        {selected && (
          <Button variant="outline" onClick={() => setSelected(null)}>
            New agent
          </Button>
        )}
      </div>
      <AgentEditor
        key={selected ?? ''}
        catalogue={catalogue}
        discovered={discovered}
        agent={agent}
        onSave={(id, next) => {
          setCatalogue(next);
          setSelected(id);
        }}
      />
    </section>
  );
}

function AgentEditor({
  catalogue,
  discovered,
  agent,
  onSave,
}: {
  readonly catalogue: AgentCatalogue;
  readonly discovered: readonly DiscoveredRepository[];
  readonly agent?: AgentCatalogue['agents'][number];
  readonly onSave: (id: string, next: AgentCatalogue) => void;
}) {
  const [id, setId] = useState(agent?.id ?? '');
  const agentId = useId();
  const [draft, setDraft] = useState(agent?.definition ?? NEW);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const tools = agent?.tools ?? catalogue.customTools;
  const identityPreview =
    agent?.identityEmail ??
    (id.trim() ? `${id.trim()}-agent@kthx.dev` : 'agent-agent@kthx.dev');
  const policyRepos = draft.githubPolicy?.repos ?? [];
  const repositories = [
    ...new Set([
      ...catalogue.repositories,
      ...discovered.map((repo) => repo.fullName),
      ...draft.repositories.map((repo) => repo.name),
      ...policyRepos.map((repo) => repo.repo),
    ]),
  ];
  function change(patch: Partial<AgentDefinition>) {
    setDraft((current) => ({ ...current, ...patch }));
    setSaved(false);
  }
  async function save() {
    if (!agent && catalogue.agents.some((other) => other.id === id)) {
      setError('An agent with that ID already exists.');
      return;
    }
    setError('');
    setSaved(false);
    setBusy(true);
    try {
      const next = await api.saveAgent(id, draft);
      setDraft(
        next.agents.find((entry) => entry.id === id)?.definition ?? draft,
      );
      setSaved(true);
      onSave(id, next);
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle>{agent ? agent.id : 'New agent'}</CardTitle>
          <span className="inline-flex items-center gap-1.5">
            <Badge tone="idle" className="font-mono text-xs normal-case">
              {identityPreview}
            </Badge>
            <CopyButton value={identityPreview} label="agent identity" />
          </span>
        </div>
      </CardHeader>
      <CardContent>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <fieldset disabled={busy} className="space-y-5">
            {!agent && (
              <label
                htmlFor={agentId}
                className="block space-y-1 text-sm font-medium"
              >
                <span>Agent ID</span>
                <Input
                  id={agentId}
                  required
                  value={id}
                  pattern="[a-z][a-z0-9\-]{0,30}"
                  maxLength={31}
                  onChange={(event) => setId(event.target.value)}
                  placeholder="docs-reviewer"
                />
              </label>
            )}
            <label className="block space-y-1 text-sm font-medium">
              <span>Prompt</span>
              <textarea
                className={inputClass}
                rows={5}
                maxLength={16000}
                value={draft.prompt}
                onChange={(event) => change({ prompt: event.target.value })}
                placeholder="Extra instructions for this agent"
              />
            </label>
            {catalogue.models && (
              <label className="block space-y-1 text-sm font-medium">
                <span>Default model</span>
                <select
                  className={inputClass}
                  value={draft.defaultModel ?? ''}
                  onChange={(event) =>
                    change({ defaultModel: event.target.value || null })
                  }
                >
                  <option value="">Use deployment default</option>
                  {draft.defaultModel &&
                    !catalogue.models.includes(draft.defaultModel) && (
                      <option value={draft.defaultModel} disabled>
                        {modelName(draft.defaultModel)} (unavailable)
                      </option>
                    )}
                  {catalogue.models.map((model) => (
                    <option key={model} value={model}>
                      {modelName(model)}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">Repositories</legend>
              {agent?.builtIn ? (
                <p className="text-sm text-muted-foreground">
                  The deployment manages this built-in workspace. Create a
                  custom agent to select repositories and a setup script.
                </p>
              ) : (
                <>
                  <p className="text-sm text-muted-foreground">
                    Installed GitHub repositories clone into
                    /workspace/owner/repository. Read means no upstream writes;
                    local files remain editable. Workspace edits replace the
                    worker on its next use.
                  </p>
                  {!repositories.length && (
                    <p className="text-sm text-muted-foreground">
                      Crew has no repositories configured.
                    </p>
                  )}
                  {repositories.map((name) => {
                    const policyEntry = policyRepos.find(
                      (repo) => repo.repo === name,
                    );
                    const legacyEntry = draft.repositories.find(
                      (repo) => repo.name === name,
                    );
                    const value =
                      policyEntry?.preset ??
                      (legacyEntry?.access === 'read-write'
                        ? 'contribute'
                        : legacyEntry?.access === 'read'
                          ? 'read'
                          : '');
                    const assignable =
                      catalogue.repositories.includes(name) ||
                      discovered.some((repo) => repo.fullName === name);
                    return (
                      <label
                        className="flex flex-wrap items-center justify-between gap-2 text-sm"
                        key={name}
                      >
                        <span className="font-mono">{name}</span>
                        <select
                          aria-label={`GitHub access for ${name}`}
                          className={`${inputClass} w-auto`}
                          value={value}
                          onChange={(event) => {
                            const nextPreset = event.target.value as
                              | ''
                              | GithubPreset;
                            const nextPolicyRepos = [
                              ...policyRepos.filter(
                                (repo) => repo.repo !== name,
                              ),
                              ...(nextPreset
                                ? [{ repo: name, preset: nextPreset }]
                                : []),
                            ];
                            const nextLegacyRepos = [
                              ...draft.repositories.filter(
                                (repo) => repo.name !== name,
                              ),
                              ...(nextPreset
                                ? [
                                    {
                                      name,
                                      access: PRESET_TO_REPO_ACCESS[nextPreset],
                                    },
                                  ]
                                : []),
                            ];
                            change({
                              repositories: nextLegacyRepos,
                              githubPolicy:
                                nextPolicyRepos.length > 0
                                  ? { mode: 'selected', repos: nextPolicyRepos }
                                  : { mode: 'none', repos: [] },
                            });
                          }}
                        >
                          <option value="">No access</option>
                          <option value="read" disabled={!assignable}>
                            Read (code & PRs)
                          </option>
                          <option value="triage" disabled={!assignable}>
                            Triage (issues & PRs write)
                          </option>
                          <option value="contribute" disabled={!assignable}>
                            Contribute (branches & PRs)
                          </option>
                          <option value="maintain" disabled={!assignable}>
                            Maintain (workflows & checks write)
                          </option>
                        </select>
                      </label>
                    );
                  })}
                </>
              )}
            </fieldset>
            <fieldset className="grid gap-3 sm:grid-cols-2">
              <legend className="text-sm font-medium">
                Control-plane & site permissions
              </legend>
              <label className="block space-y-1 text-sm font-medium">
                <span>Engine role</span>
                <select
                  aria-label="Engine role"
                  className={inputClass}
                  value={draft.enginePolicy?.role ?? 'none'}
                  onChange={(event) =>
                    change({
                      enginePolicy: {
                        ...draft.enginePolicy,
                        role: event.target.value as
                          | 'none'
                          | 'viewer'
                          | 'deployer'
                          | 'admin',
                      },
                    })
                  }
                >
                  <option value="none">No engine access</option>
                  <option value="viewer">Viewer (read apps & status)</option>
                  <option value="deployer">
                    Deployer (deploy & configure)
                  </option>
                  <option value="admin">Admin</option>
                </select>
              </label>
              <label
                htmlFor={`${agentId}-apps`}
                className="block space-y-1 text-sm font-medium"
              >
                <span>Allowed apps (optional, comma-separated)</span>
                <Input
                  id={`${agentId}-apps`}
                  value={(draft.enginePolicy?.allowedApps ?? []).join(', ')}
                  placeholder="All apps"
                  onChange={(event) => {
                    const appsList = event.target.value
                      .split(',')
                      .map((s) => s.trim())
                      .filter(Boolean);
                    change({
                      enginePolicy: {
                        role: draft.enginePolicy?.role ?? 'none',
                        ...draft.enginePolicy,
                        allowedApps: appsList.length > 0 ? appsList : null,
                      },
                    });
                  }}
                />
              </label>
              <label className="block space-y-1 text-sm font-medium">
                <span>Site role ceiling</span>
                <select
                  aria-label="Site role ceiling"
                  className={inputClass}
                  value={draft.siteAccess?.maxRole ?? 'admin'}
                  onChange={(event) =>
                    change({
                      siteAccess: {
                        ...draft.siteAccess,
                        maxRole: event.target.value as SiteGrantRole,
                      },
                    })
                  }
                >
                  <option value="viewer">viewer</option>
                  <option value="editor">editor</option>
                  <option value="admin">admin (full on owned/granted)</option>
                </select>
              </label>
              <label
                htmlFor={`${agentId}-sites`}
                className="block space-y-1 text-sm font-medium"
              >
                <span>Allowed sites (optional, comma-separated)</span>
                <Input
                  id={`${agentId}-sites`}
                  value={(draft.siteAccess?.allowedSites ?? []).join(', ')}
                  placeholder="All owned & granted sites"
                  onChange={(event) => {
                    const sitesList = event.target.value
                      .split(',')
                      .map((s) => s.trim())
                      .filter(Boolean);
                    change({
                      siteAccess: {
                        ...draft.siteAccess,
                        allowedSites: sitesList.length > 0 ? sitesList : null,
                      },
                    });
                  }}
                />
              </label>
            </fieldset>
            <Picker
              name="Tools"
              options={tools}
              value={draft.tools}
              defaults={tools}
              onChange={(tools) => change({ tools })}
            />
            <Picker
              name="Skills"
              options={catalogue.skills}
              value={draft.skills}
              defaults={agent?.builtIn ? catalogue.skills : []}
              onChange={(skills) => change({ skills })}
            />
            {!agent?.builtIn && (
              <label className="block space-y-1 text-sm font-medium">
                <span>Setup script</span>
                <span className="block text-muted-foreground font-normal">
                  Bash runs once per worker after checkout, with the agent’s
                  repository credentials. Use trusted code and keep secrets out.
                </span>
                <textarea
                  className={`${inputClass} font-mono`}
                  rows={5}
                  maxLength={16000}
                  value={draft.setup}
                  onChange={(event) => change({ setup: event.target.value })}
                />
              </label>
            )}
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
            {saved && (
              <p role="status" className="text-sm text-muted-foreground">
                Agent saved.
              </p>
            )}
            <Button type="submit">{busy ? 'Saving…' : 'Save agent'}</Button>
          </fieldset>
        </form>
      </CardContent>
    </Card>
  );
}

function Picker({
  name,
  options,
  value,
  defaults,
  onChange,
}: {
  readonly name: string;
  readonly options: readonly string[];
  readonly value: readonly string[] | null;
  readonly defaults: readonly string[];
  readonly onChange: (next: string[] | null) => void;
}) {
  const selected = value ?? defaults;
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium">{name}</legend>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={value === null}
          onChange={(event) =>
            onChange(event.target.checked ? null : [...selected])
          }
        />
        Use defaults
      </label>
      <div className="flex flex-wrap gap-x-4 gap-y-2">
        {options.map((option) => (
          <label className="flex items-center gap-2 text-sm" key={option}>
            <input
              type="checkbox"
              checked={selected.includes(option)}
              disabled={value === null}
              onChange={(event) =>
                onChange(
                  event.target.checked
                    ? [...selected, option]
                    : selected.filter((name) => name !== option),
                )
              }
            />
            <span className="font-mono">{option}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
