import { defaultSprite } from '@repo/agent-sprites/recipe';
import {
  CalendarPlus,
  Check,
  FolderGit2,
  Globe,
  Network,
  Plus,
  ShieldCheck,
  Wrench,
} from 'lucide-react';
import { type ReactNode, useEffect, useId, useMemo, useState } from 'react';
import {
  resources,
  ScopePicker,
  useChoices,
} from '../../components/permission-picker.tsx';
import { SettingSelect } from '../../components/setting-select.tsx';
import { OptionSelector } from '../../ui/ai-elements/model-selector.tsx';
import { Badge } from '../../ui/badge.tsx';
import { Button } from '../../ui/button.tsx';
import { Card, CardContent, CardHeader, CardTitle } from '../../ui/card.tsx';
import { CopyButton } from '../../ui/copy.tsx';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '../../ui/dialog.tsx';
import { EmptyState } from '../../ui/empty-state.tsx';
import { ErrorState } from '../../ui/error-state.tsx';
import { Input } from '../../ui/input.tsx';
import { PageHeader } from '../../ui/page.tsx';
import { AgentEvals } from './agent-evals.tsx';
import {
  type Area,
  areaFor,
  changedFields,
  Inspector,
  sections,
} from './agent-inspector.tsx';
import { AgentLibrary } from './agent-library.tsx';
import { AgentMark } from './agent-mark.tsx';
import { AgentPlayground } from './agent-playground.tsx';
import { AgentTeam } from './agent-team.tsx';
import { AgentVersionsPanel } from './agent-versions.tsx';
import { Options, PromptField } from './crew-studio.tsx';
import { IdentityEditor } from './identity-editor.tsx';
import { linksForReview } from './lib/agent-link-status.ts';
import { blockImpacts } from './lib/agent-links.ts';
import { api } from './lib/api.ts';
import { modelDisplayName } from './lib/models.ts';
import type {
  AgentCatalogue,
  AgentDefinition,
  AgentRemoval,
  AgentVersions,
  CommunicationPreferences,
  SiteGrantRole,
  SubagentRole,
  SubagentSettings,
} from './lib/types.ts';
import { McpGrants, mcpPrefix } from './mcp-grants.tsx';
import { engineRoles } from './permission-options.tsx';
import {
  RepositoryGrants,
  workspaceGrants,
  workspacePatch,
} from './repository-grants.tsx';
import { SpritePicker } from './sprite-picker.tsx';
import { VoiceEditor } from './voice-editor.tsx';

function avatar(entry: AgentCatalogue['agents'][number]) {
  return (
    entry.definition.sprite ??
    defaultSprite(entry.id, entry.definition.displayName, !!entry.requiredFor)
  );
}

const NEW: AgentDefinition = {
  prompt: '',
  tools: null,
  skills: null,
  repositories: [],
  setup: '',
};
const inputClass =
  'w-full min-w-0 rounded-lg border border-input bg-background px-2.5 py-1.5 text-[13px]';

const rosterDescription =
  'Personal chat is your own assistant. Named agents have separate permissions. Editing an agent does not grant you access to run it.';

type BuilderActions = {
  onSchedule?: ((agent: string) => void) | undefined;
  onDirtyChange?: (dirty: boolean) => void;
};

export function useUnsavedBuilderDraft(
  dirty: boolean,
  onDirtyChange: BuilderActions['onDirtyChange'],
) {
  useEffect(() => {
    if (!dirty) return;
    onDirtyChange?.(true);
    function protect(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener('beforeunload', protect);
    return () => {
      window.removeEventListener('beforeunload', protect);
      onDirtyChange?.(false);
    };
  }, [dirty, onDirtyChange]);
}

const VOICE = ':voice';
const DEFAULT = ':default';
export function AgentsTab({
  voiceAccount,
  showVoice = false,
  showDefault = false,
  onSchedule,
  onDirtyChange,
  openSubagents = false,
  initialAgent = null,
}: BuilderActions & {
  voiceAccount?: import('./lib/types.ts').Me;
  showVoice?: boolean;
  showDefault?: boolean;
  openSubagents?: boolean;
  initialAgent?: string | null;
}) {
  const [saved, setSaved] = useState(false);
  const [rawCatalogue, setCatalogue] = useState<AgentCatalogue | null>(null);
  const [selected, setSelected] = useState<string | null | undefined>(
    initialAgent ?? undefined,
  );
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    void api.agents().then(
      (value) => {
        if (!active) return;
        setCatalogue(value);
        setError('');
      },
      (error: Error) => {
        if (active) setError(error.message);
      },
    );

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
  if (!rawCatalogue)
    return <p className="text-sm text-muted-foreground">Loading agents…</p>;
  const catalogue = {
    ...rawCatalogue,
    agents: rawCatalogue.agents.filter((agent) => !agent.personalChat),
  };
  if (
    !showVoice &&
    !showDefault &&
    !catalogue.agents.length &&
    selected === undefined
  )
    return (
      <>
        <PageHeader
          eyebrow="Crew"
          title="Agents"
          description={rosterDescription}
        />
        <EmptyState
          title="No agents yet"
          action={
            <Button onClick={() => setSelected(null)}>
              <Plus aria-hidden="true" />
              New agent
            </Button>
          }
        >
          New chat uses your personal settings, admin policy, and the tools
          you’re authorized to use. Create an agent when you need a named
          specialist with its own instructions and access.
        </EmptyState>
      </>
    );
  function onSelect(id: string | null) {
    setSelected(id);
    setSaved(false);
  }
  if (
    showDefault &&
    (selected === DEFAULT ||
      (selected === undefined && !(openSubagents && catalogue.agents.length)))
  )
    return (
      <IdentityEditor
        templateLayout={(content, busy, dirty) => (
          <Roster
            catalogue={catalogue}
            showDefault
            showVoice={showVoice}
            activeId={DEFAULT}
            busy={busy}
            dirty={dirty}
            onDirtyChange={onDirtyChange}
            onSelect={onSelect}
          >
            <Card className="min-w-0 xl:col-span-2">
              <CardHeader>
                <CardTitle>Default</CardTitle>
              </CardHeader>
              <CardContent>{content}</CardContent>
            </Card>
          </Roster>
        )}
      />
    );
  if (
    showVoice &&
    (selected === VOICE || (selected === undefined && !catalogue.agents.length))
  )
    return (
      <VoiceEditor
        account={voiceAccount}
        layout={(content, busy, dirty) => (
          <Roster
            catalogue={catalogue}
            showDefault={showDefault}
            showVoice
            activeId={VOICE}
            busy={busy}
            dirty={dirty}
            onDirtyChange={onDirtyChange}
            onSelect={onSelect}
          >
            {content}
          </Roster>
        )}
      />
    );
  const activeId = selected === undefined ? catalogue.agents[0]?.id : selected;
  const agent = catalogue.agents.find(({ id }) => id === activeId);
  if (activeId != null && !agent)
    return (
      <div role="alert">
        <p>Agent “{activeId}” is unavailable.</p>
        <Button variant="outline" onClick={() => setSelected(undefined)}>
          Back to agents
        </Button>
      </div>
    );
  return (
    <AgentEditor
      openSubagents={
        openSubagents && activeId === (initialAgent ?? catalogue.agents[0]?.id)
      }
      key={activeId ?? ''}
      catalogue={catalogue}
      agent={agent}
      saved={saved}
      onSchedule={onSchedule}
      showDefault={showDefault}
      showVoice={showVoice}
      onDirtyChange={onDirtyChange}
      onSelect={onSelect}
      onDelete={(next) => {
        setSaved(false);
        setCatalogue((current) => ({
          ...next,
          playground: current?.playground,
        }));
        setSelected(undefined);
      }}
      onSave={(id, next) => {
        setSaved(true);
        setCatalogue((current) => ({
          ...next,
          playground: current?.playground,
        }));
        setSelected(id);
      }}
    />
  );
}

function AgentRemovalDialog({
  id,
  onClose,
  onDelete,
}: {
  id: string;
  onClose(): void;
  onDelete(next: AgentCatalogue): void;
}) {
  const [impact, setImpact] = useState<AgentRemoval | null>(null);
  const [recipients, setRecipients] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function check(action: () => Promise<AgentRemoval>) {
    setBusy(true);
    setError('');
    try {
      setImpact(await action());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    void check(() => api.agentRemoval(id));
  }, [id]);
  async function remove() {
    setBusy(true);
    setError('');
    try {
      onDelete(await api.deleteAgent(id));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Delete {id}?</DialogTitle>
          <DialogDescription>
            Reassign any sites this agent owns first. Its ID cannot be reused,
            and existing chat history is kept.
          </DialogDescription>
        </DialogHeader>
        {!impact && busy && <p role="status">Checking ownership…</p>}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {impact?.blockers.map((blocker) => (
          <p key={blocker} className="text-sm">
            {blocker}
          </p>
        ))}
        {impact?.sites.map((site) => (
          <div key={site} className="flex items-end gap-2">
            <label className="grid min-w-0 flex-1 gap-1 text-sm">
              Reassign {site} to
              <select
                disabled={busy}
                className={inputClass}
                value={recipients[site] ?? ''}
                onChange={(event) =>
                  setRecipients({ ...recipients, [site]: event.target.value })
                }
              >
                <option value="">Choose new owner…</option>
                {impact.recipients.map(({ login, label }) => (
                  <option key={login} value={login}>
                    {label} ({login})
                  </option>
                ))}
              </select>
            </label>
            <Button
              type="button"
              disabled={busy || !recipients[site]}
              onClick={() =>
                void check(() =>
                  api.reassignAgentSite(id, site, recipients[site] ?? ''),
                )
              }
            >
              Reassign
            </Button>
          </div>
        ))}
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            type="button"
            variant="ghost"
            disabled={busy}
            onClick={onClose}
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => void check(() => api.agentRemoval(id))}
          >
            Refresh check
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={
              busy ||
              !impact ||
              impact.sites.length > 0 ||
              impact.blockers.length > 0
            }
            onClick={() => void remove()}
          >
            Delete agent
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Roster({
  catalogue,
  activeId,
  showDefault,
  showVoice,
  busy,
  dirty,
  onSelect,
  children,
  onDirtyChange,
}: Pick<BuilderActions, 'onDirtyChange'> & {
  catalogue: AgentCatalogue;
  activeId: string | null;
  showDefault: boolean;
  showVoice: boolean;
  busy: boolean;
  dirty: boolean;
  onSelect: (id: string | null) => void;
  children: ReactNode;
}) {
  function select(next: string | null) {
    if (next === activeId) return;
    if (dirty && !window.confirm('Discard unsaved agent changes?')) return;
    onSelect(next);
  }
  useUnsavedBuilderDraft(dirty, onDirtyChange);
  const pendingLinks = useMemo(
    () => linksForReview(catalogue.agents),
    [catalogue.agents],
  );
  const entries = catalogue.agents.map((entry) => ({
    value: entry.id,
    label: entry.definition.displayName ?? entry.id,
    sprite: avatar(entry),
    meta:
      (entry.workspace === 'deployment' || entry.builtIn
        ? 'Deployment workspace'
        : 'Repository workspace') +
      ' · ' +
      entry.mode,
  }));
  if (showVoice)
    entries.unshift({
      value: VOICE,
      label: 'Voice',
      sprite: defaultSprite('voice', 'Voice', true),
      meta: 'Built-in calls',
    });
  if (showDefault)
    entries.unshift({
      value: DEFAULT,
      label: 'Default',
      sprite: defaultSprite('default', 'Default', true),
      meta: 'Built-in template',
    });
  return (
    <>
      <PageHeader
        eyebrow="Crew"
        title="Agents"
        description={rosterDescription}
        actions={
          activeId !== null && (
            <Button disabled={busy} onClick={() => select(null)}>
              <Plus aria-hidden="true" />
              New agent
            </Button>
          )
        }
      />
      <div className="grid items-start gap-4 md:grid-cols-[11rem_minmax(0,1fr)] xl:grid-cols-[11rem_minmax(0,1fr)_17rem]">
        {entries.length > 0 && (
          <OptionSelector
            fullWidth
            label="Switch agent"
            placeholder="Switch agent…"
            className="md:hidden"
            disabled={busy}
            value={activeId ?? ''}
            options={entries.map((entry) => ({
              ...entry,
              meta: pendingLinks.has(entry.value)
                ? 'Review linked blocks'
                : entry.meta,
              icon: <AgentMark sprite={entry.sprite} className="size-6" />,
            }))}
            onValueChange={select}
          />
        )}
        <div
          className="hidden min-w-0 flex-col gap-1 p-1 md:flex"
          aria-label="Agent roster"
          role="group"
        >
          {entries.map((entry) => (
            <button
              key={entry.value}
              type="button"
              disabled={busy}
              aria-pressed={entry.value === activeId}
              onClick={() => select(entry.value)}
              className="group flex shrink-0 items-center gap-2.5 rounded-xl border border-transparent px-2 py-2 text-left hover:bg-muted aria-pressed:border-brand/25 aria-pressed:bg-brand/10"
            >
              <AgentMark sprite={entry.sprite} />
              <span className="min-w-0">
                <span className="block truncate text-sm font-medium">
                  {entry.label}
                </span>
                <span className="block text-xs text-muted-foreground">
                  {entry.meta}
                  {pendingLinks.has(entry.value) && (
                    <span className="block text-primary">Review links</span>
                  )}
                </span>
              </span>
            </button>
          ))}
        </div>
        {children}
      </div>
    </>
  );
}

function AgentEditor({
  showDefault,
  showVoice,
  openSubagents,
  catalogue,
  agent,
  onSave,
  onDelete,
  onSchedule,
  onDirtyChange,
  saved,
  onSelect,
}: BuilderActions & {
  showDefault: boolean;
  showVoice: boolean;
  openSubagents: boolean;
  saved: boolean;
  onSelect: (id: string | null) => void;
  readonly catalogue: AgentCatalogue;
  readonly agent?: AgentCatalogue['agents'][number];
  readonly onSave: (id: string, next: AgentCatalogue) => void;
  readonly onDelete: (next: AgentCatalogue) => void;
}) {
  const [id, setId] = useState(agent?.id ?? '');
  const [area, setArea] = useState<Area>(
    openSubagents ? 'Delegation' : 'Identity',
  );
  const [field, setField] = useState('');
  const settings = catalogue.settings;
  function inspect(key: string) {
    setField(key);
    setArea(areaFor(key));
    requestAnimationFrame(() => {
      const section = document.getElementById(`${agentId}-editor`);
      const target = Array.from(
        section?.querySelectorAll<HTMLElement>('[data-setting]') ?? [],
      ).find((el) => el.dataset.setting === key);
      if (target) {
        for (
          let p: HTMLElement | null = target;
          p && p !== section;
          p = p.parentElement
        ) {
          if (p.tagName === 'DETAILS') p.setAttribute('open', '');
        }
        const input = target.matches('input,select,textarea')
          ? target
          : target.querySelector<HTMLElement>('input,select,textarea');
        input?.focus();
      } else section?.scrollIntoView({ block: 'nearest' });
    });
  }
  const [preview, setPreview] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const agentId = useId();
  const [draft, setDraft] = useState(agent?.definition ?? NEW);
  const [versions, setVersions] = useState<AgentVersions>();
  const [historyError, setHistoryError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [label, setLabel] = useState('');
  const [snapshot, setSnapshot] = useState<AgentDefinition>();
  const versioning = catalogue.versioning === true;
  const pendingLinks = useMemo(
    () => linksForReview(catalogue.agents),
    [catalogue.agents],
  );
  useEffect(() => {
    if (!versioning || !agent) return;
    let active = true;
    setVersions(undefined);
    setHistoryError('');
    void api
      .agentVersions(agent.id)
      .then((result) => {
        if (!active) return;
        if (changedFields(agent.definition, result.live).length) {
          setHistoryError(
            'Live settings changed. Reload the page before publishing.',
          );
          return;
        }
        setVersions(result);
      })
      .catch(() => {
        if (active) setHistoryError('Cannot load version history.');
      });
    return () => {
      active = false;
    };
  }, [versioning, agent, refresh]);
  const { data, error: loadError } = useChoices(resources);
  const engineRole =
    draft.enginePolicy?.role ?? agent?.inheritedEngineRole ?? 'viewer';
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const dirty =
    id !== (agent?.id ?? '') || draft !== (agent?.definition ?? NEW);
  const offered = agent?.tools ?? catalogue.customTools;
  const siteTools = offered.includes('site_*');
  const previewOnly =
    !siteTools && previewTools.every((name) => offered.includes(name));
  const previewTool = (name: string) =>
    previewOnly && previewTools.includes(name);
  const tools = offered.filter((name) => !previewTool(name));
  const selected = draft.tools ?? tools;
  const siteHint = siteTools
    ? `${draft.siteAccess?.maxRole ?? 'admin'} ceiling`
    : 'No site access';
  const privatePrefixes =
    (agent ? agent.privateMcpPrefixes : catalogue.customPrivateMcpPrefixes) ??
    [];
  const patterns =
    (agent ? agent.mcpPatterns : catalogue.customMcpPatterns) ?? [];
  const prefixes = new Set([...patterns.map(mcpPrefix), ...privatePrefixes]);
  const isMcp = (name: string) => prefixes.has(mcpPrefix(name));
  const hasMcp = prefixes.size > 0;
  const localTools = tools.filter((name) => !isMcp(name));
  const localSelected = selected.filter(
    (name) => !isMcp(name) && !previewTool(name),
  );
  const identityPreview =
    agent?.identityEmail ??
    (id
      ? `${id.replace(/-+$/, '').replace(/-agent$/, '')}-agent@kthx.dev`
      : '');
  const deploymentWorkspace =
    agent?.workspace === 'deployment' || agent?.builtIn === true;
  const defaultPersona =
    catalogue.defaultPersonas?.[
      deploymentWorkspace ? 'deployment' : 'repositories'
    ] ?? '';
  const skills = draft.skills ?? (deploymentWorkspace ? catalogue.skills : []);
  const assigned = workspaceGrants(draft);
  function change(patch: Partial<AgentDefinition>) {
    setDraft((current) => ({ ...current, ...patch }));
    setError('');
  }
  const inherit = draft.persona == null;
  const instructions = [draft.persona, draft.prompt]
    .filter(Boolean)
    .join('\n\n');
  const persona = draft.persona?.trim() || undefined;
  const instructionError =
    !inherit && !persona
      ? 'Enter instructions or inherit the default persona.'
      : (draft.persona?.length ?? 0) > 16_000 || draft.prompt.length > 16_000
        ? 'Shorten instructions to 16,000 characters before saving.'
        : '';
  function editInstructions(text: string, useDefault = inherit) {
    change(
      useDefault
        ? { persona: undefined, prompt: text }
        : { persona: text, prompt: '' },
    );
  }
  const impacts =
    agent && dirty && catalogue.linksRevision
      ? blockImpacts(id, { ...draft, persona }, catalogue.agents)
      : [];
  const impactSummary = impacts
    .map((item) => `${item.id} · ${item.kind} (${item.fields.join(', ')})`)
    .join('\n');
  async function save(asDraft = false) {
    if (busy || (versioning && agent && !versions)) return;
    if (instructionError) {
      setError(instructionError);
      return;
    }
    if (
      versioning &&
      agent &&
      !asDraft &&
      !window.confirm(
        impactSummary
          ? `Publish this agent? These links will have changes available for review. No other agent will be updated.\n\n${impactSummary}`
          : 'Publish this definition to the live agent?',
      )
    )
      return;
    if (!agent && catalogue.agents.some((other) => other.id === id)) {
      setError('An agent with that ID already exists.');
      return;
    }
    setError('');
    setBusy(true);
    try {
      const specialists: AgentDefinition['specialists'] = {};
      for (const [key, item] of Object.entries(draft.specialists ?? {})) {
        const description = item.description.trim();
        if (!description) {
          setError(`Describe when to use ${key} in Subagents.`);
          return;
        }
        specialists[key] = {
          ...item,
          disabled: item.disabled || undefined,
          description,
        };
      }
      const definition = {
        ...draft,
        persona,
        specialists: draft.specialists ? specialists : undefined,
      };
      const next = versioning
        ? await api.recordVersion(
            id,
            !agent ? 'create' : asDraft ? 'draft' : 'publish',
            definition,
            versions?.revision,
            label.trim() || undefined,
            catalogue.linksRevision,
          )
        : await api.saveAgent(id, definition);
      if (versioning) {
        setVersions(undefined);
        setLabel('');
        setRefresh((n) => n + 1);
        setSnapshot(asDraft ? draft : undefined);
      }
      if (asDraft) {
        setArea('Versions');
        return;
      }
      setDraft(
        next.agents.find((entry) => entry.id === id)?.definition ?? draft,
      );
      onSave(id, next);
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      {deleting && agent && (
        <AgentRemovalDialog
          id={agent.id}
          onClose={() => setDeleting(false)}
          onDelete={onDelete}
        />
      )}
      <Roster
        catalogue={catalogue}
        activeId={agent?.id ?? null}
        showDefault={showDefault}
        showVoice={showVoice}
        busy={busy}
        dirty={dirty && draft !== snapshot}
        onDirtyChange={onDirtyChange}
        onSelect={onSelect}
      >
        <Card className="min-w-0 gap-0 pt-0 pb-0">
          <CardHeader className="group flex-wrap items-center rounded-t-xl border-b bg-linear-to-r from-brand/10 to-transparent py-4">
            <SpritePicker
              automatic={defaultSprite(
                id,
                draft.displayName,
                !!agent?.requiredFor,
              )}
              value={draft.sprite}
              disabled={busy}
              onChange={(sprite) => change({ sprite })}
            />
            <div className="min-w-0 flex-1">
              <CardTitle className="break-all">
                {agent
                  ? (agent.definition.displayName ?? agent.id)
                  : 'New agent'}
              </CardTitle>
              {identityPreview && (
                <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <span title={identityPreview} className="truncate font-mono">
                    {identityPreview}
                  </span>
                  <CopyButton value={identityPreview} label="agent identity" />
                </div>
              )}
            </div>
            {agent && !agent.requiredFor && (
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => setDeleting(true)}
              >
                Delete agent…
              </Button>
            )}
            {agent?.requiredFor && (
              <Badge variant="outline" title={agent.requiredFor}>
                Required by Crew
              </Badge>
            )}
            {agent && onSchedule && (
              <Button
                variant="outline"
                disabled={busy || dirty}
                onClick={() => onSchedule(agent.id)}
              >
                <CalendarPlus aria-hidden="true" />
                <span className="max-sm:sr-only">Schedule</span>
              </Button>
            )}
          </CardHeader>
          <CardContent className="pt-4">
            <nav
              aria-label="Agent sections"
              className="mb-4 flex flex-wrap gap-1 border-b pb-3"
            >
              {sections
                .filter((name) =>
                  name === 'Team'
                    ? settings?.teammates !== undefined
                    : name === 'Playground'
                      ? catalogue.playground !== undefined
                      : name !== 'Versions' || (versioning && agent),
                )
                .map((name) => (
                  <button
                    key={name}
                    type="button"
                    aria-current={area === name ? 'page' : undefined}
                    className="rounded-md px-2.5 py-1.5 text-sm font-medium hover:bg-muted aria-[current=page]:bg-brand/15 aria-[current=page]:text-primary"
                    onClick={() => {
                      setArea(name);
                      setField('');
                    }}
                  >
                    {name === 'Team' ? 'Peer allowlist' : name}
                  </button>
                ))}
            </nav>
            {pendingLinks.has(id) && area !== 'Library' && (
              <Button
                type="button"
                variant="outline"
                className="mb-3"
                onClick={() => setArea('Library')}
              >
                Review source changes in Library
              </Button>
            )}
            {impacts.length > 0 && (
              <section
                aria-label="Publication impact"
                className="mb-4 space-y-2 rounded-lg border bg-muted p-3 text-sm"
              >
                <h3 className="font-medium">
                  Linked agents · {new Set(impacts.map((item) => item.id)).size}
                </h3>
                <p>
                  Publishing makes these fields available for review. Each agent
                  keeps its current values until you publish its own update.
                </p>
                <ul className="max-h-40 overflow-auto text-xs">
                  {impacts.map((item) => (
                    <li
                      key={`${item.id}:${item.kind}`}
                      className="py-1 break-words"
                    >
                      <strong>{item.id}</strong> · {item.kind} ·{' '}
                      {item.fields.join(', ')}
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {versioning && agent && (
              <div className="mb-4 space-y-2 text-sm">
                {historyError ? (
                  <p role="alert" className="text-destructive">
                    {historyError}{' '}
                    <Button
                      variant="outline"
                      onClick={() => setRefresh((n) => n + 1)}
                    >
                      Retry
                    </Button>
                  </p>
                ) : !versions ? (
                  <p role="status">Loading version history…</p>
                ) : area === 'Versions' ? (
                  <AgentVersionsPanel
                    versions={versions}
                    draft={draft}
                    disabled={busy}
                    restore={(definition) => {
                      setDraft(definition);
                      setSnapshot(undefined);
                      setError('');
                      setArea('Source');
                    }}
                  />
                ) : null}
                {area === 'Versions' && (
                  <label className="grid gap-1">
                    Version label
                    <input
                      value={label}
                      disabled={busy}
                      maxLength={80}
                      placeholder="Optional · visible to agent managers"
                      className="rounded-md border bg-background p-2"
                      onChange={(e) => setLabel(e.target.value)}
                    />
                  </label>
                )}
              </div>
            )}
            {area === 'Source' && (
              <div className="mb-4 space-y-3">
                <h3 className="text-sm font-medium">
                  Draft definition · read only
                </h3>
                <p className="text-xs text-muted-foreground">
                  Stored settings only. Runtime policies and inherited
                  instructions are applied separately.
                </p>
                {agent && dirty && (
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <span className="flex-1 break-words">
                      Changed:{' '}
                      {changedFields(agent.definition, draft).join(', ') ||
                        'No field differences'}
                    </span>
                    <Button
                      variant="outline"
                      disabled={busy}
                      onClick={() => {
                        if (
                          agent &&
                          window.confirm('Discard all draft changes?')
                        ) {
                          setDraft(agent.definition);
                          setError('');
                        }
                      }}
                    >
                      Discard changes
                    </Button>
                  </div>
                )}
                <pre className="max-h-96 overflow-auto rounded-lg bg-muted p-3 text-xs">
                  {JSON.stringify(draft, null, 2)}
                </pre>
              </div>
            )}
            {area === 'Team' && !agent && !busy && (
              <label>
                <input
                  type="checkbox"
                  checked={draft.teammates === undefined}
                  onChange={(event) =>
                    change({
                      teammates: event.currentTarget.checked ? undefined : [],
                    })
                  }
                />{' '}
                Allow any eligible peer at creation. Leave unchecked to disable
                named peers. Select individual peers once the agent exists.
              </label>
            )}
            {area === 'Team' && agent && !busy && (
              <AgentTeam
                draft={draft}
                agent={agent}
                agents={catalogue.agents}
                change={change}
                limit={settings?.teammates?.max}
              />
            )}
            {area === 'Library' && !busy && (
              <AgentLibrary
                agentId={
                  versioning && catalogue.linksRevision ? agent?.id : undefined
                }
                draft={draft}
                change={change}
                agents={catalogue.agents}
              />
            )}
            <div hidden={area !== 'Evals'}>
              <AgentEvals id={id} draft={draft} live={agent?.definition} />
            </div>
            {catalogue.playground && (
              <div hidden={area !== 'Playground'}>
                <AgentPlayground
                  onApply={(prompt) => {
                    if (!busy) {
                      change({ prompt });
                      setArea('Identity');
                      setField('prompt');
                    }
                  }}
                  id={id}
                  draft={draft}
                  limits={catalogue.playground}
                />
              </div>
            )}
            <form
              id={`${agentId}-editor`}
              onFocusCapture={(event) => {
                const key = event.target
                  .closest('[data-setting]')
                  ?.getAttribute('data-setting');
                if (key) setField(key);
              }}
              onInvalidCapture={(event) => {
                const parent = (event.target as HTMLElement).closest(
                  '[data-area]',
                );
                if (parent) {
                  const name = parent.getAttribute('data-area') as Area;
                  setArea(name);
                  const input = event.target as HTMLElement;
                  requestAnimationFrame(() => {
                    input.closest('details')?.setAttribute('open', '');
                    input.focus();
                  });
                }
              }}
              onSubmit={(event) => {
                event.preventDefault();
                void save();
              }}
            >
              <fieldset disabled={busy} className="min-w-0 space-y-4">
                <div
                  data-area="Identity"
                  hidden={area !== 'Identity'}
                  className="space-y-4"
                >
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
                        title="Start with a lowercase letter. Use lowercase letters, digits and hyphens."
                        onChange={(event) => {
                          setId(event.target.value);
                          setError('');
                        }}
                        placeholder="docs-reviewer"
                      />
                    </label>
                  )}
                  <label
                    data-setting="displayName"
                    htmlFor={`${agentId}-name`}
                    className="block space-y-1 text-sm font-medium"
                  >
                    <span>Display name</span>
                    <Input
                      id={`${agentId}-name`}
                      value={draft.displayName ?? ''}
                      maxLength={60}
                      placeholder={id || 'Optional'}
                      onChange={(event) =>
                        change({ displayName: event.target.value || null })
                      }
                    />
                  </label>
                  {!agent?.requiredFor && (
                    <label
                      data-setting="description"
                      htmlFor={`${agentId}-description`}
                      className="block space-y-1 text-sm font-medium"
                    >
                      <span>Picker description</span>
                      <Input
                        id={`${agentId}-description`}
                        value={draft.description ?? ''}
                        maxLength={160}
                        placeholder="What should people ask this agent to do?"
                        onChange={(event) =>
                          change({
                            description: event.target.value.trim()
                              ? event.target.value
                              : null,
                          })
                        }
                      />
                    </label>
                  )}
                  <div data-setting="prompt">
                    <PromptField
                      kind="agent"
                      value={instructions}
                      onChange={(text) => editInstructions(text)}
                    />
                  </div>
                  <div data-setting="persona" className="grid gap-2">
                    <label className="flex items-center gap-2 text-sm font-medium">
                      <input
                        type="checkbox"
                        checked={inherit}
                        onChange={(event) =>
                          editInstructions(instructions, event.target.checked)
                        }
                      />
                      Inherit default persona
                    </label>
                    <p className="text-xs text-muted-foreground">
                      {inherit
                        ? 'Your instructions follow the default persona.'
                        : 'Your instructions replace the default persona.'}
                    </p>
                    {defaultPersona && (
                      <details className="text-xs text-muted-foreground">
                        <summary>View default persona</summary>
                        <p className="whitespace-pre-wrap">{defaultPersona}</p>
                      </details>
                    )}
                    {instructionError && <p role="alert">{instructionError}</p>}
                  </div>
                </div>
                <div
                  data-area="Communication"
                  hidden={area !== 'Communication'}
                  className="space-y-4"
                >
                  <CommunicationFields
                    settings={settings}
                    value={draft.communication}
                    legacyToolLabels={draft.webNarration}
                    onChange={(communication, field) =>
                      change({
                        communication,
                        ...(field === 'toolLabels'
                          ? { webNarration: undefined }
                          : {}),
                      })
                    }
                  />
                  {siteTools && (
                    <label className="flex items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        data-setting="sitePalette"
                        checked={draft.sitePalette !== false}
                        onChange={(event) =>
                          change({
                            sitePalette: event.target.checked
                              ? undefined
                              : false,
                          })
                        }
                      />
                      Use the kthx palette for sites
                    </label>
                  )}
                </div>
                <div
                  data-area="Source"
                  hidden={area !== 'Source'}
                  className="space-y-4"
                >
                  <Button
                    type="button"
                    variant="outline"
                    disabled={!id || busy || !!instructionError}
                    onClick={() => setPreview(true)}
                  >
                    Preview effective system prompt
                  </Button>
                  {preview && (
                    <PromptPreview
                      id={id}
                      draft={{ ...draft, persona }}
                      interactive={!agent || agent.mode === 'interactive'}
                      close={() => setPreview(false)}
                    />
                  )}
                </div>
                <div
                  data-area="Intelligence"
                  hidden={area !== 'Intelligence'}
                  className="space-y-4"
                >
                  {catalogue.models && (
                    <label className="block space-y-1 text-sm font-medium">
                      <span>Default model</span>
                      <select
                        className={inputClass}
                        data-setting="defaultModel"
                        value={draft.defaultModel ?? ''}
                        onChange={(event) =>
                          change({ defaultModel: event.target.value || null })
                        }
                      >
                        <option value="">Use deployment default</option>
                        {draft.defaultModel &&
                          !catalogue.models.includes(draft.defaultModel) && (
                            <option value={draft.defaultModel} disabled>
                              {modelDisplayName(draft.defaultModel)}{' '}
                              (unavailable)
                            </option>
                          )}
                        {catalogue.models.map((model) => (
                          <option key={model} value={model}>
                            {modelDisplayName(model)}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                </div>
                <div>
                  <div
                    data-area="Workspace"
                    hidden={area !== 'Workspace'}
                    className="space-y-4"
                  >
                    <Options
                      open
                      icon={FolderGit2}
                      title="Workspace"
                      hint={
                        deploymentWorkspace
                          ? 'Managed'
                          : `${assigned.length} ${assigned.length === 1 ? 'repo' : 'repos'}${draft.setup ? ' · Setup script' : ''}`
                      }
                    >
                      <Workspace
                        deploymentWorkspace={deploymentWorkspace}
                        inheritedGithubPolicy={agent?.inheritedGithubPolicy}
                        catalogue={catalogue}
                        draft={draft}
                        busy={busy}
                        change={change}
                      />
                    </Options>
                  </div>
                  <div
                    data-area="Capabilities"
                    hidden={area !== 'Capabilities'}
                    className="space-y-4"
                  >
                    <Options
                      open
                      icon={ShieldCheck}
                      title="Permissions"
                      hint={
                        previewOnly
                          ? 'No live site writes'
                          : `Engine: ${engineRole} · Sites: ${siteHint}`
                      }
                    >
                      {previewOnly ? (
                        <SitePreviews
                          tools={selected}
                          sites={data?.sites ?? []}
                          source={draft.siteAccess?.allowedSites?.[0]}
                          busy={busy}
                          change={change}
                          error={loadError || data?.error}
                        />
                      ) : (
                        <fieldset className="grid min-w-0 items-start gap-3 sm:grid-cols-2">
                          <legend className="mb-2 text-sm font-medium">
                            Control-plane & site permissions
                          </legend>
                          <SettingSelect
                            label="Engine role"
                            value={engineRole}
                            options={engineRoles}
                            disabled={busy}
                            onChange={(role) =>
                              change({
                                enginePolicy: { ...draft.enginePolicy, role },
                              })
                            }
                          />
                          <ScopePicker
                            label="apps"
                            options={data?.apps ?? []}
                            value={draft.enginePolicy?.allowedApps ?? null}
                            disabled={busy}
                            onChange={(allowedApps) =>
                              change({
                                enginePolicy: {
                                  ...draft.enginePolicy,
                                  role: engineRole,
                                  allowedApps,
                                },
                              })
                            }
                          />
                          <SettingSelect<SiteGrantRole>
                            label="Site role ceiling"
                            value={
                              siteTools
                                ? (draft.siteAccess?.maxRole ?? 'admin')
                                : null
                            }
                            disabled={busy || !siteTools}
                            options={[
                              {
                                value: 'viewer',
                                title: 'Viewer',
                                icon: <Globe />,
                              },
                              {
                                value: 'editor',
                                title: 'Editor',
                                icon: <Globe />,
                              },
                              {
                                value: 'admin',
                                title: 'Admin · owned or granted',
                                icon: <ShieldCheck />,
                              },
                            ]}
                            onChange={(maxRole) =>
                              change({
                                siteAccess: { ...draft.siteAccess, maxRole },
                              })
                            }
                          />
                          <ScopePicker
                            label="sites"
                            allowNone
                            options={data?.sites ?? []}
                            value={
                              siteTools
                                ? (draft.siteAccess?.allowedSites ?? null)
                                : []
                            }
                            disabled={busy || !siteTools}
                            onChange={(allowedSites) =>
                              change({
                                siteAccess: {
                                  ...draft.siteAccess,
                                  allowedSites,
                                },
                              })
                            }
                          />
                          <p className="text-xs text-muted-foreground">
                            {!siteTools
                              ? 'Site tools are not available to this agent.'
                              : loadError ||
                                data?.error ||
                                (!data
                                  ? 'Loading choices…'
                                  : 'Site limits only narrow access. Grant access on the site itself.')}
                          </p>
                        </fieldset>
                      )}
                    </Options>
                    {hasMcp && (
                      <McpGrants
                        defaults={tools}
                        patterns={patterns}
                        privatePrefixes={privatePrefixes}
                        value={draft.tools}
                        disabled={busy}
                        onChange={(tools) => change({ tools })}
                      />
                    )}
                    <Options
                      open
                      icon={Wrench}
                      title="Tools & skills"
                      hint={`${localSelected.length} tools · ${skills.length} skills`}
                    >
                      <Picker
                        name="Tools"
                        options={localTools}
                        value={draft.tools === null ? null : localSelected}
                        defaults={localTools}
                        onChange={(next) => {
                          const other = selected.filter(
                            (name) => isMcp(name) || previewTool(name),
                          );
                          change({
                            tools:
                              next === null && !hasMcp && !previewOnly
                                ? null
                                : [...(next ?? localTools), ...other],
                          });
                        }}
                        resetOnly={hasMcp || previewOnly}
                      />
                      <Picker
                        name="Skills"
                        options={catalogue.skills}
                        value={draft.skills}
                        defaults={deploymentWorkspace ? catalogue.skills : []}
                        onChange={(skills) => change({ skills })}
                      />
                    </Options>
                  </div>
                  <div
                    data-area="Delegation"
                    hidden={area !== 'Delegation'}
                    className="space-y-4"
                  >
                    <SubagentOptions
                      open={area === 'Delegation'}
                      settings={settings}
                      access={
                        (draft.tools ?? tools).includes('subagent_*')
                          ? (agent?.subagentAccess ?? 'full')
                          : false
                      }
                      models={catalogue.models ?? []}
                      specs={catalogue.subagentRoles}
                      flow={draft.delegationFlow}
                      onFlowChange={(delegationFlow) =>
                        change({ delegationFlow })
                      }
                      draft={draft}
                      change={change}
                    />
                  </div>
                </div>
                <div className="sticky bottom-0 -mx-4 flex flex-wrap items-center justify-end gap-3 rounded-b-xl border-t bg-card px-4 py-3">
                  {error ? (
                    <p
                      role="alert"
                      className="mr-auto text-sm text-destructive"
                    >
                      {error}
                    </p>
                  ) : dirty ? (
                    <Badge tone="idle" className="mr-auto">
                      {snapshot === draft
                        ? 'Draft saved · not live'
                        : 'Unsaved changes'}
                    </Badge>
                  ) : (
                    saved && (
                      <p
                        role="status"
                        className="mr-auto flex items-center gap-1 text-sm text-status-live"
                      >
                        <Check aria-hidden="true" className="size-4" />
                        Agent saved.
                      </p>
                    )
                  )}
                  {versioning && agent && (
                    <Button
                      type="button"
                      variant="outline"
                      disabled={!versions || !dirty || snapshot === draft}
                      onClick={() => void save(true)}
                    >
                      Save draft
                    </Button>
                  )}
                  <Button
                    type="submit"
                    disabled={!!(versioning && agent && (!versions || !dirty))}
                  >
                    {busy
                      ? 'Saving…'
                      : agent
                        ? versioning
                          ? 'Publish'
                          : 'Save agent'
                        : 'Create agent'}
                  </Button>
                </div>
              </fieldset>
            </form>
          </CardContent>
        </Card>
        <Inspector
          permissions={agent?.permissions}
          area={area}
          field={field}
          choose={inspect}
          draft={draft}
          settings={settings}
        />
      </Roster>
    </>
  );
}

function Workspace({
  deploymentWorkspace,
  inheritedGithubPolicy,
  catalogue,
  draft,
  busy,
  change,
}: {
  deploymentWorkspace: boolean;
  inheritedGithubPolicy?: AgentDefinition['githubPolicy'];
  catalogue: AgentCatalogue;
  draft: AgentDefinition;
  busy: boolean;
  change: (patch: Partial<AgentDefinition>) => void;
}) {
  return (
    <>
      <fieldset className="min-w-0 space-y-2">
        <legend className="text-sm font-medium">Repositories</legend>
        {deploymentWorkspace ? (
          <>
            <p className="text-sm text-muted-foreground">
              GitHub access does not change the template checkout or setup
              script. Maintain allows workflow and check writes.
            </p>
            {inheritedGithubPolicy ? (
              <>
                {draft.githubPolicy ? (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy}
                    onClick={() => change({ githubPolicy: undefined })}
                  >
                    Restore inherited access
                  </Button>
                ) : (
                  <p className="text-sm">
                    Access is inherited. Editing a grant saves the full
                    selection for this agent.
                  </p>
                )}
                <RepositoryGrants
                  fallback={catalogue.repositories}
                  value={
                    draft.githubPolicy?.mode === 'none'
                      ? []
                      : (draft.githubPolicy ?? inheritedGithubPolicy).repos
                  }
                  busy={busy}
                  onChange={(repos) =>
                    change({
                      githubPolicy: {
                        mode: repos.length ? 'selected' : 'none',
                        repos,
                      },
                    })
                  }
                />
              </>
            ) : (
              <p className="text-sm">
                GitHub grants are unavailable for this template.
              </p>
            )}
          </>
        ) : (
          <>
            <p className="text-sm text-muted-foreground">
              Installed GitHub repositories clone into
              /workspace/owner/repository. Read means no upstream writes; local
              files remain editable. Workspace edits replace the worker on its
              next use.
            </p>
            <RepositoryGrants
              limit={12}
              fallback={catalogue.repositories}
              value={workspaceGrants(draft)}
              busy={busy}
              onChange={(repos) => change(workspacePatch(draft, repos))}
            />
          </>
        )}
      </fieldset>
      {!deploymentWorkspace && (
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
    </>
  );
}

const previewTools = ['site_read_files', 'site_create', 'site_write_files'];

function SitePreviews({
  tools,
  sites,
  source,
  busy,
  change,
  error,
}: {
  tools: string[];
  sites: string[];
  source: string | undefined;
  busy: boolean;
  change: (patch: Partial<AgentDefinition>) => void;
  error: string | undefined;
}) {
  const current = tools.includes('site_read_files') ? (source ?? '') : '';
  const mode = !tools.includes('site_create')
    ? 'off'
    : tools.includes('site_write_files')
      ? 'edit'
      : 'create';
  const radio = tools.includes('radio_folly');
  return (
    <fieldset className="grid min-w-0 gap-3 sm:grid-cols-2">
      <legend className="mb-2 text-sm font-medium">Site access</legend>
      <div className="grid gap-1.5 text-xs font-medium">
        Read-only source
        <OptionSelector
          label="Read-only source"
          fullWidth
          searchable
          disabled={busy || radio}
          value={current}
          options={[
            { value: '', label: 'No source' },
            ...[...new Set([...sites, current])]
              .filter(Boolean)
              .sort()
              .map((value) => ({ value, label: value })),
          ]}
          onValueChange={(site) =>
            change({
              tools: [
                ...tools.filter((name) => name !== 'site_read_files'),
                ...(site ? ['site_read_files'] : []),
              ],
              siteAccess: site
                ? { allowedSites: [site], maxRole: 'viewer' }
                : undefined,
            })
          }
        />
      </div>
      <div className="grid gap-1.5 text-xs font-medium">
        Private previews
        <OptionSelector
          fullWidth
          label="Private previews"
          value={mode}
          disabled={busy || radio}
          options={[
            { value: 'off', label: 'Off' },
            { value: 'create', label: 'Create only' },
            { value: 'edit', label: 'Create and edit' },
          ]}
          onValueChange={(value) =>
            change({
              tools: [
                ...tools.filter(
                  (name) =>
                    name !== 'site_create' && name !== 'site_write_files',
                ),
                ...(value === 'off' ? [] : ['site_create']),
                ...(value === 'edit' ? ['site_write_files'] : []),
              ],
            })
          }
        />
      </div>
      <p className="text-xs text-muted-foreground sm:col-span-2">
        {radio
          ? 'The dedicated radio tool cannot be combined with site previews.'
          : 'Only in the owner’s private chat. Edits apply to the latest preview in that session, never the live site.'}{' '}
        {error}
      </p>
    </fieldset>
  );
}

function Picker({
  name,
  options,
  value,
  defaults,
  resetOnly = false,
  onChange,
}: {
  readonly resetOnly?: boolean;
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
      {resetOnly ? (
        <Button
          type="button"
          variant="outline"
          size="xs"
          onClick={() => onChange(null)}
        >
          Reset local tools
        </Button>
      ) : (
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
      )}
      <div className="flex flex-wrap gap-x-4 gap-y-2">
        {options.map((option) => (
          <label className="flex items-center gap-2 text-sm" key={option}>
            <input
              type="checkbox"
              checked={selected.includes(option)}
              disabled={!resetOnly && value === null}
              onChange={(event) =>
                onChange(
                  event.target.checked
                    ? [...selected, option]
                    : selected.filter((name) => name !== option),
                )
              }
            />
            <span className="break-all font-mono text-xs">{option}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

const fallbackRoles = [
  'researcher',
  'planner',
  'implementer',
  'reviewer',
  'verifier',
] as const satisfies readonly SubagentRole[];
const fallbackLevels = [
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
] as const;

const labels = {
  parent: 'Parent model',
  fast: 'Fast',
  'cross-family': 'Cross-family',
};
const routeHelp = {
  parent: 'Uses the same model as the conversation that starts this subagent.',
  fast: 'Prefers a fast model. If none is available, uses the parent model.',
  'cross-family':
    'Tries a different model family from the parent. If none is available, uses the parent model.',
};
const fallbackRoutes = ['parent', 'fast', 'cross-family'] as const;

function SubagentOptions({
  settings,
  open,
  access,
  specs,
  flow,
  onFlowChange,
  models,
  draft: {
    subagentDefaults: defaults = {},
    disabledSubagentRoles: disabled = [],
    specialists = {},
  },
  change,
}: {
  settings: AgentCatalogue['settings'];
  open: boolean;
  models: string[];
  access: false | 'readonly' | 'full';
  specs: AgentCatalogue['subagentRoles'];
  flow: string | undefined;
  onFlowChange(value: string | undefined): void;
  draft: AgentDefinition;
  change(patch: Partial<AgentDefinition>): void;
}) {
  const prefix = useId();
  const count = Object.keys(defaults).length;
  const roles = specs?.length
    ? [...new Set([...specs.map((spec) => spec.id), ...fallbackRoles])]
    : fallbackRoles;
  const routes =
    settings?.routing?.options?.map(
      (o) => o.value as NonNullable<SubagentSettings['routing']>,
    ) ?? fallbackRoutes;
  const levels =
    settings?.thinking?.options?.map(
      (o) => o.value as NonNullable<SubagentSettings['thinking']>,
    ) ?? fallbackLevels;
  const routeInfo = (value: string) =>
    settings?.routing?.options?.find((o) => o.value === value);
  const [id, setId] = useState('');
  const entries = Object.entries(specialists);
  const available = (role: SubagentRole) =>
    access === 'full' ||
    (access === 'readonly' &&
      specs?.some((spec) => spec.id === role && spec.readOnly));
  const enabled =
    roles.filter((role) => available(role) && !disabled.includes(role)).length +
    entries.filter(([, item]) => available(item.baseRole) && !item.disabled)
      .length;
  const invalid = !/^[a-z][a-z0-9-]{0,30}$/.test(id)
    ? 'Start with a lowercase letter. Use up to 31 lowercase letters, digits or hyphens.'
    : roles.some((role) => role === id) || id in specialists
      ? 'This ID is reserved or already in use.'
      : '';
  function update(
    role: SubagentRole,
    key: string | undefined,
    patch: SubagentSettings & {
      baseRole?: SubagentRole;
      description?: string;
      disabled?: boolean;
    },
  ) {
    const next = { ...defaults };
    const settings = { ...(key ? specialists[key] : defaults[role]), ...patch };
    if (!settings.instructions) delete settings.instructions;
    if (!settings.routing) delete settings.routing;
    if (!settings.model) delete settings.model;
    if (!settings.thinking) delete settings.thinking;
    if (settings.maxTurns === undefined) delete settings.maxTurns;
    if (key && specialists[key]) {
      change({
        specialists: {
          ...specialists,
          [key]: {
            baseRole: role,
            description: specialists[key].description,
            ...settings,
          },
        },
      });
      return;
    }
    if (Object.keys(settings).length) next[role] = settings;
    else delete next[role];
    change({ subagentDefaults: Object.keys(next).length ? next : undefined });
  }
  function row(role: SubagentRole, key?: string) {
    const spec = specs?.find((entry) => entry.id === role);
    const { model, routing, instructions, thinking, maxTurns } =
      (key ? specialists[key] : defaults[role]) ?? {};
    const tier = spec?.modelTier;
    const auto = tier === 'coding' || tier === 'strong' ? 'parent' : tier;
    const autoLabel = auto
      ? `Auto · ${routeInfo(auto)?.label ?? labels[auto]}`
      : 'Auto';
    const selectedRoute = routing ?? auto;
    const name = key ?? role.charAt(0).toUpperCase() + role.slice(1);
    return (
      <div key={name} className="flex items-start gap-3 py-3">
        <input
          type="checkbox"
          className="mt-1 size-4 cursor-pointer accent-primary"
          aria-label={`Enable ${name}`}
          checked={key ? !specialists[key]?.disabled : !disabled.includes(role)}
          onChange={(event) => {
            if (key)
              return update(role, key, {
                disabled: event.target.checked ? undefined : true,
              });
            const next = event.target.checked
              ? disabled.filter((item) => item !== role)
              : [...disabled, role];
            change({ disabledSubagentRoles: next.length ? next : undefined });
          }}
        />
        <details open={!!key} className="min-w-0 flex-1">
          <summary className="cursor-pointer font-medium">
            <span className="inline-flex w-[calc(100%-1.5rem)] flex-wrap items-center gap-2 align-middle">
              <span className="break-all text-sm">{name}</span>
              {!available(role) && <Badge variant="outline">Unavailable</Badge>}
              {spec?.readOnly && <Badge variant="outline">Read-only</Badge>}
              <span className="ml-auto break-all text-muted-foreground">
                {model
                  ? `Fixed · ${modelDisplayName(model)}`
                  : routing
                    ? labels[routing]
                    : autoLabel}
              </span>
              {key ? (
                <Badge variant="secondary">{role}</Badge>
              ) : (
                defaults[role] && <Badge variant="secondary">Custom</Badge>
              )}
            </span>
          </summary>
          <div className="mt-3 space-y-3">
            {key && (
              <>
                <div className="flex items-end gap-2">
                  <label className="grid flex-1 gap-1">
                    Base role
                    <select
                      className={inputClass}
                      aria-label={`${name} base role`}
                      value={role}
                      onChange={(event) =>
                        update(role, key, {
                          baseRole: event.target.value as SubagentRole,
                        })
                      }
                    >
                      {roles.map((base) => (
                        <option key={base}>{base}</option>
                      ))}
                    </select>
                  </label>
                  <Button
                    type="button"
                    variant="outline"
                    aria-label={`Delete ${name}`}
                    onClick={() => {
                      if (
                        !window.confirm(
                          `Delete specialist ${name} and its settings?`,
                        )
                      )
                        return;
                      const next = { ...specialists };
                      delete next[key];
                      change({
                        specialists: Object.keys(next).length
                          ? next
                          : undefined,
                      });
                    }}
                  >
                    Delete
                  </Button>
                </div>
                <label
                  htmlFor={`${prefix}:description:${name}`}
                  className="grid gap-1"
                >
                  When to use this specialist
                  <Input
                    id={`${prefix}:description:${name}`}
                    required
                    maxLength={200}
                    aria-label={`${name} description`}
                    placeholder="Check source citations before publishing."
                    value={specialists[key]?.description}
                    onChange={(event) =>
                      update(role, key, { description: event.target.value })
                    }
                  />
                </label>
              </>
            )}
            {spec && (
              <>
                <p className="leading-relaxed text-muted-foreground">
                  Defaults: {spec.defaultMaxTurns} turns ·{' '}
                  {spec.defaultIsolation}
                </p>
                <div className="rounded-lg border bg-background p-3">
                  <h4 className="font-medium">Built-in prompt</h4>
                  <p className="mt-1 whitespace-pre-wrap break-words leading-relaxed text-muted-foreground">
                    {spec.instructions}
                  </p>
                </div>
              </>
            )}
            <label className="grid gap-1">
              Additional instructions
              <textarea
                data-setting="instructions"
                aria-label={`${name} additional instructions`}
                className={inputClass}
                rows={3}
                maxLength={4000}
                placeholder="Add to the built-in prompt…"
                value={instructions ?? ''}
                onChange={(event) =>
                  update(role, key, { instructions: event.target.value })
                }
              />
            </label>
            <div className="grid grid-cols-2 items-end gap-2 @lg:grid-cols-[minmax(0,1fr)_7rem_6rem]">
              <label className="col-span-2 grid min-w-0 gap-1 @lg:col-span-1">
                Model routing
                <select
                  data-setting="routing"
                  aria-label={`${name} model`}
                  className={inputClass}
                  value={routing ? `route:${routing}` : (model ?? '')}
                  onChange={(event) => {
                    const value = event.target.value;
                    const route = routes.find(
                      (item) => `route:${item}` === value,
                    );
                    update(role, key, {
                      routing: route,
                      model: route ? undefined : value,
                    });
                  }}
                >
                  <option value="">{autoLabel}</option>
                  {routes.map((id) => (
                    <option key={id} value={`route:${id}`}>
                      {routeInfo(id)?.label ?? labels[id]}
                    </option>
                  ))}
                  <optgroup label="Fixed model">
                    {model && !models.includes(model) && (
                      <option disabled value={model}>
                        {modelDisplayName(model)} (unavailable)
                      </option>
                    )}
                    {models.map((id) => (
                      <option key={id} value={id}>
                        {modelDisplayName(id)}
                      </option>
                    ))}
                  </optgroup>
                </select>
                <span className="text-muted-foreground" aria-live="polite">
                  {model
                    ? 'Uses the fixed model when available. Otherwise follows Auto.'
                    : selectedRoute
                      ? (routeInfo(selectedRoute)?.description ??
                        routeHelp[selectedRoute])
                      : 'Uses the built-in role’s routing.'}
                </span>
              </label>
              <label className="grid min-w-0 gap-1">
                Thinking
                <select
                  data-setting="thinking"
                  aria-label={`${name} thinking`}
                  className={inputClass}
                  value={thinking ?? ''}
                  onChange={(event) =>
                    update(role, key, {
                      thinking: levels.find(
                        (level) => level === event.target.value,
                      ),
                    })
                  }
                >
                  <option value="">Auto</option>
                  {levels.map((level) => (
                    <option key={level} value={level}>
                      {settings?.thinking?.options?.find(
                        (o) => o.value === level,
                      )?.label ?? level}
                    </option>
                  ))}
                </select>
              </label>
              <label
                data-setting="maxTurns"
                htmlFor={`${prefix}-${name}`}
                className="grid min-w-0 gap-1"
              >
                Max turns
                <Input
                  id={`${prefix}-${name}`}
                  aria-label={`${name} max turns`}
                  type="number"
                  min={settings?.maxTurns?.min ?? 1}
                  max={settings?.maxTurns?.max ?? 80}
                  step={1}
                  placeholder={spec ? String(spec.defaultMaxTurns) : 'Auto'}
                  value={maxTurns ?? ''}
                  onChange={(event) =>
                    update(role, key, {
                      maxTurns:
                        event.target.value === ''
                          ? undefined
                          : Number(event.target.value),
                    })
                  }
                />
              </label>
            </div>
          </div>
        </details>
      </div>
    );
  }
  return (
    <Options
      icon={Network}
      title="Subagents"
      hint={`${enabled} enabled`}
      open={open}
    >
      <div className="space-y-4 text-xs">
        <label className="grid gap-1.5">
          <span className="font-medium">Coordinator flow guidance</span>
          {!access && (
            <span>
              Delegation is off. This agent needs the subagent_* tool group to
              launch roles.
            </span>
          )}
          {access === 'readonly' && (
            <span>This agent can only launch read-only roles.</span>
          )}
          <span className="leading-relaxed text-muted-foreground">
            Suggest when to delegate and in what order. The coordinator can
            adapt this guidance to the task.
          </span>
          <textarea
            className={inputClass}
            rows={3}
            maxLength={4000}
            data-setting="delegationFlow"
            aria-label="Coordinator flow guidance"
            value={flow ?? ''}
            onChange={(event) => onFlowChange(event.target.value || undefined)}
            placeholder="Ask a planner to outline complex changes, then have a reviewer check the implementation."
          />
        </label>
        <div className="flex flex-wrap items-center gap-2">
          <p className="min-w-48 flex-1 leading-relaxed text-muted-foreground">
            An explicit model at launch wins or fails if unavailable. Otherwise,
            a named agent’s default replaces any fixed model. If neither is set
            or the chosen default is unavailable, the role’s route applies.
            Uncheck any or all roles to turn them off without losing settings.
            Reset clears only built-in overrides, not checkboxes, specialists or
            flow guidance.
          </p>
          <Button
            type="button"
            variant="outline"
            disabled={!count}
            onClick={() => change({ subagentDefaults: undefined })}
          >
            Reset to Auto
          </Button>
        </div>
        <div className="@container divide-y">
          {roles.map((role) => row(role))}
        </div>
        <div className="space-y-2 border-t pt-4">
          <h4 className="font-medium">Specialists · {entries.length}/12</h4>
          <p className="leading-relaxed text-muted-foreground">
            Specialists inherit the base role’s permissions and prompt, even if
            it’s off. They don’t inherit your overrides. Read-only specialists
            can read files and use permitted recall, but cannot run shell
            commands.
          </p>
          <div className="divide-y">
            {entries.map(([key, item]) => row(item.baseRole, key))}
          </div>
          {entries.length < 12 && (
            <>
              <div className="flex gap-2">
                <Input
                  aria-label="Specialist ID"
                  placeholder="Specialist ID, e.g. fact-checker"
                  value={id}
                  onChange={(event) => setId(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') event.preventDefault();
                  }}
                />
                <Button
                  type="button"
                  variant="outline"
                  disabled={!!invalid}
                  onClick={() => {
                    change({
                      specialists: {
                        ...specialists,
                        [id]: { baseRole: 'researcher', description: '' },
                      },
                    });
                    setId('');
                  }}
                >
                  <Plus />
                  Add specialist
                </Button>
              </div>
              {id && invalid && (
                <p role="alert" className="text-destructive">
                  {invalid}
                </p>
              )}
            </>
          )}
        </div>
      </div>
    </Options>
  );
}

function PromptPreview({
  interactive,
  id,
  draft,
  close,
}: {
  id: string;
  draft: AgentDefinition;
  close: () => void;
  interactive: boolean;
}) {
  const [background, setBackground] = useState(!interactive);
  const [channel, setChannel] = useState('web');
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>Effective system prompt</DialogTitle>
          <DialogDescription>
            Draft for {id} with the agent’s default model and current route. A
            chat model override or failover can change provider guidance.
            Nothing is saved or run.
          </DialogDescription>
        </DialogHeader>
        <label className="grid gap-1 text-sm">
          Channel
          <select
            className={inputClass}
            value={channel}
            onChange={(event) => setChannel(event.target.value)}
          >
            <option value="web">Web chat</option>
            <option value="discord">Discord</option>
          </select>
        </label>
        {interactive && (
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={background}
              onChange={(event) => setBackground(event.target.checked)}
            />
            Background turn (omit requester)
          </label>
        )}
        <PromptSections
          key={channel + background}
          id={id}
          draft={draft}
          channel={channel}
          background={background}
        />
      </DialogContent>
    </Dialog>
  );
}
function PromptSections({
  background,
  id,
  draft,
  channel,
}: {
  id: string;
  draft: AgentDefinition;
  channel: string;
  background: boolean;
}) {
  const [sections, setSections] = useState<Awaited<
    ReturnType<typeof api.previewAgent>
  > | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    void api
      .previewAgent(id, draft, channel, background ? null : undefined)
      .then(
        (value) => {
          if (active) setSections(value);
        },
        (err: Error) => {
          if (active) setError(err.message);
        },
      );
    return () => {
      active = false;
    };
  }, [id, draft, channel, background]);
  if (error) return <p role="alert">{error}</p>;
  if (!sections) return <p role="status">Loading prompt…</p>;
  const tiers = [1, 2, 3, 4, 5].map((tier) => ({
    tier,
    sections: sections.filter((section) => section.tier === tier),
  }));
  return (
    <div className="min-w-0 divide-y text-sm">
      <div className="flex items-center justify-between pb-2">
        {sections.length} sections
        <CopyButton
          label="system prompt"
          value={sections.map((section) => section.text).join('\n\n')}
        />
      </div>
      {tiers
        .filter((group) => group.sections.length)
        .map((group) => (
          <section
            key={group.tier}
            aria-label={`Tier ${group.tier}`}
            className="py-2"
          >
            <h3 className="text-xs font-semibold text-muted-foreground">
              Tier {group.tier}
            </h3>
            {group.sections.map(({ title, source, text }) => (
              <details key={title} className="py-2">
                <summary className="cursor-pointer font-medium">
                  <span className="float-right text-xs text-muted-foreground">
                    {source}
                  </span>
                  {title}
                </summary>
                <pre className="mt-2 whitespace-pre-wrap rounded-md bg-muted p-3 text-xs leading-relaxed [overflow-wrap:anywhere]">
                  {text}
                </pre>
              </details>
            ))}
          </section>
        ))}
    </div>
  );
}

function CommunicationFields({
  settings,
  value = {},
  legacyToolLabels,
  onChange,
}: {
  settings: AgentCatalogue['settings'];
  value?: CommunicationPreferences;
  legacyToolLabels?: boolean;
  onChange: (
    next: CommunicationPreferences | undefined,
    field: keyof CommunicationPreferences,
  ) => void;
}) {
  function set<K extends keyof CommunicationPreferences>(
    key: K,
    field: CommunicationPreferences[K],
  ) {
    const next = { ...value };
    if (field === undefined) delete next[key];
    else next[key] = field;
    onChange(Object.keys(next).length ? next : undefined, key);
  }
  const choices = [
    ['verbosity', 'Verbosity', ['minimal', 'concise', 'detailed']],
    ['progress', 'Progress updates', ['none', 'milestones', 'frequent']],
  ] as const;
  const effectiveSwitches = {
    ...value,
    toolLabels: value.toolLabels ?? legacyToolLabels,
  };
  const switches = [
    ['toolLabels', 'Label tool use in web chat'],
    ['decisionMarker', 'Decision marker'],
    ['completionSummary', 'Completion summary'],
  ] as const;
  return (
    <fieldset className="space-y-3 rounded-md border p-3">
      <legend className="px-1 text-sm font-medium">Communication</legend>
      <p className="text-xs text-muted-foreground">
        Guides responses without changing the agent’s permissions.
      </p>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {choices.map(([key, label, options]) => (
          <label
            data-setting={`communication.${key}`}
            key={key}
            className="grid gap-1 text-sm"
          >
            {label}
            <select
              className={inputClass}
              value={value[key] ?? ''}
              onChange={(event) =>
                set(
                  key,
                  (event.target.value ||
                    undefined) as CommunicationPreferences[typeof key],
                )
              }
            >
              <option value="">Default</option>
              {(
                settings?.[`communication.${key}`]?.options ??
                options.map((value) => ({ value, label: value }))
              ).map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
        ))}
        {switches.map(([key, label]) => (
          <label
            data-setting={`communication.${key}`}
            key={key}
            className="grid gap-1 text-sm"
          >
            {label}
            <select
              className={inputClass}
              value={
                effectiveSwitches[key] === undefined
                  ? ''
                  : String(effectiveSwitches[key])
              }
              onChange={(event) =>
                set(
                  key,
                  event.target.value === ''
                    ? undefined
                    : event.target.value === 'true',
                )
              }
            >
              <option value="">Default</option>
              <option value="true">Include</option>
              <option value="false">Omit</option>
            </select>
          </label>
        ))}
      </div>
      <label className="grid gap-1 text-sm">
        Additional communication preferences
        <textarea
          className={inputClass}
          rows={3}
          maxLength={4000}
          data-setting="communication.instructions"
          value={value.instructions ?? ''}
          onChange={(event) =>
            set('instructions', event.target.value || undefined)
          }
        />
      </label>
    </fieldset>
  );
}
