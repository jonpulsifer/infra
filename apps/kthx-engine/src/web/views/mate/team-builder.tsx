import { Eye, Plus, Save, Users } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Badge } from '../../ui/badge.tsx';
import { Button } from '../../ui/button.tsx';
import { Card, CardContent, CardHeader, CardTitle } from '../../ui/card.tsx';
import { CopyButton } from '../../ui/copy.tsx';
import { ErrorState } from '../../ui/error-state.tsx';
import { PageHeader } from '../../ui/page.tsx';
import { Tabs } from '../../ui/tabs.tsx';
import { useUnsavedBuilderDraft } from './agents.tsx';
import { ApiError, api } from './lib/api.ts';
import type {
  AgentCatalogue,
  TeamCatalogue,
  TeamDefinition,
  TeamRecord,
  TeamVersion,
} from './lib/types.ts';
import { TeamFields } from './team-fields.tsx';
import { TeamMemoryReview } from './team-memory.tsx';
import {
  sameTeam,
  TeamHistory,
  TeamPreview,
  TeamSnapshot,
} from './team-versions.tsx';

const empty: TeamDefinition = {
  id: '',
  name: '',
  description: '',
  coordinator: '',
  members: [],
  delegationFlow: '',
};
function latest(team?: TeamRecord) {
  return team?.history[0]?.definition ?? team?.live ?? empty;
}

type Props = { onDirtyChange?: (dirty: boolean) => void };
type Catalogue = TeamCatalogue & Pick<AgentCatalogue, 'agents'>;

export function TeamBuilder({ onDirtyChange }: Props) {
  const [catalogue, setCatalogue] = useState<Catalogue>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [initial, setInitial] = useState<string>();
  useEffect(() => {
    let active = true;
    void Promise.all([api.teams(), api.agents()]).then(
      ([teams, roster]) => {
        if (active)
          setCatalogue({
            ...teams,
            agents: roster.agents.filter(
              (agent) => !agent.personalChat && agent.mode === 'interactive',
            ),
          });
      },
      (cause: Error) => {
        if (active) setError(cause.message);
      },
    );
    return () => {
      active = false;
    };
  }, [attempt]);
  function reload(id?: string) {
    setInitial(id);
    setCatalogue(undefined);
    setError('');
    setAttempt(attempt + 1);
  }
  if (error)
    return (
      <ErrorState
        title="Could not load Teams"
        message={error}
        onRetry={() => reload(initial)}
      />
    );
  if (!catalogue) return <p role="status">Loading Teams…</p>;
  return (
    <TeamEditor
      catalogue={catalogue}
      initial={initial}
      reload={reload}
      onDirtyChange={onDirtyChange}
    />
  );
}

function TeamEditor({
  catalogue,
  initial,
  reload,
  onDirtyChange,
}: Props & {
  catalogue: Catalogue;
  initial?: string;
  reload(id: string): void;
}) {
  const [teams, setTeams] = useState(catalogue.teams);
  const [selected, setSelected] = useState(initial ?? teams[0]?.id);
  const team = teams.find((item) => item.id === selected);
  const heading = useRef<HTMLHeadingElement>(null);
  const previewHeading = useRef<HTMLHeadingElement>(null);
  const [draft, setDraft] = useState(latest(team));
  const [section, setSection] = useState('edit');
  const [preview, setPreview] = useState<string[]>();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [stale, setStale] = useState(false);
  const dirty = !sameTeam(draft, latest(team));
  const head = team?.history[0];
  const published = team?.history.find(
    (version) => version.kind === 'published',
  );
  const memory = team?.live && catalogue.canReviewMemory;
  const idError =
    draft.id && !/^[a-z][a-z0-9-]{0,30}$/.test(draft.id)
      ? 'Start with a lowercase letter and use only lowercase letters, digits or hyphens.'
      : !team && teams.some((item) => item.id === draft.id)
        ? 'That Team ID already exists.'
        : '';
  const roster = new Set(catalogue.agents.map(({ id }) => id));
  const unavailable = draft.members.some(
    (member) => !roster.has(member) || member === draft.coordinator,
  );
  const valid =
    !!draft.id &&
    !idError &&
    !!draft.name.trim() &&
    roster.has(draft.coordinator) &&
    !unavailable;
  useUnsavedBuilderDraft(dirty, onDirtyChange);
  useEffect(() => {
    if (preview) previewHeading.current?.focus();
  }, [preview]);

  function change(patch: Partial<TeamDefinition>) {
    if (busy) return;
    setDraft({ ...draft, ...patch, id: team?.id ?? patch.id ?? draft.id });
    setPreview(undefined);
    if (!stale || (!team && patch.id !== undefined)) {
      setStale(false);
      setError('');
    }
    setStatus('');
  }
  function select(next?: TeamRecord) {
    if (
      busy ||
      next === team ||
      (dirty && !window.confirm('Discard unsaved Team changes?'))
    )
      return;
    setSelected(next?.id);
    requestAnimationFrame(() => heading.current?.focus());
    setDraft(latest(next));
    setSection('edit');
    setPreview(undefined);
    setError('');
    setStatus('');
    setStale(false);
  }
  function restore(version: TeamVersion) {
    if (
      dirty &&
      !window.confirm('Replace unsaved Team changes with this revision?')
    )
      return;
    change(version.definition);
    setSection('edit');
    requestAnimationFrame(() => heading.current?.focus());
    setStatus(
      `Revision ${version.revision} restored to an unsaved draft. Nothing has been published.`,
    );
  }
  async function submit(kind: TeamVersion['kind'] | 'preview') {
    if (busy || stale || !valid || (kind === 'published' && !preview)) return;
    setBusy(true);
    setError('');
    setStatus('');
    try {
      if (kind === 'preview') {
        setPreview(undefined);
        const result = await api.previewTeam(draft);
        if ('error' in result) throw new Error(result.error);
        setPreview(result.warnings);
        setStatus(
          result.warnings.length
            ? 'Preview ready. Review warnings before publishing.'
            : 'Preview ready. No warnings.',
        );
        return;
      }
      const { team: saved } = await api.saveTeam(
        draft,
        team?.revision ?? 0,
        kind,
      );
      setTeams(
        team
          ? teams.map((item) => (item.id === saved.id ? saved : item))
          : [...teams, saved],
      );
      setSelected(saved.id);
      setDraft(latest(saved));
      setPreview(undefined);
      setStatus(
        kind === 'draft'
          ? 'Draft saved. Nothing has been published.'
          : `Team published at revision ${saved.revision}.`,
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      setStale(cause instanceof ApiError && cause.status === 409);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader
        eyebrow="Crew"
        title="Team Builder"
        description="Choose a coordinator and named agents. Save drafts here, then preview and publish when the Team is ready for chat."
        actions={
          team && (
            <Button disabled={busy} onClick={() => select()}>
              <Plus aria-hidden="true" />
              New team
            </Button>
          )
        }
      />
      <div className="grid max-w-6xl items-start gap-4 text-sm [overflow-wrap:anywhere] md:grid-cols-[13rem_minmax(0,1fr)]">
        {teams.length > 0 && (
          <>
            <select
              aria-label="Switch team"
              className="h-10 min-w-0 rounded-lg border bg-background px-2 md:hidden"
              disabled={busy}
              value={team?.id ?? ''}
              onChange={(event) => {
                const id = event.currentTarget.value;
                select(teams.find((item) => item.id === id));
              }}
            >
              {!team && <option value="">New team</option>}
              {teams.map((item) => (
                <option key={item.id} value={item.id}>
                  {latest(item).name} · {item.id}
                </option>
              ))}
            </select>
            <nav
              aria-label="Teams"
              className="hidden min-w-0 space-y-1 md:block"
            >
              {teams.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  disabled={busy}
                  aria-current={team === item ? 'page' : undefined}
                  onClick={() => select(item)}
                  className="flex w-full items-start gap-2 rounded-xl border border-transparent p-3 text-left hover:bg-muted aria-[current=page]:border-brand/25 aria-[current=page]:bg-brand/10"
                >
                  <Users
                    aria-hidden="true"
                    className="mt-0.5 size-4 shrink-0 text-primary"
                  />
                  <span className="min-w-0">
                    <span className="block font-medium">
                      {latest(item).name}
                    </span>
                    <span className="block text-xs text-muted-foreground">
                      {item.id} ·{' '}
                      {item.history[0]?.kind === 'draft'
                        ? 'Draft'
                        : 'Published'}
                    </span>
                  </span>
                </button>
              ))}
            </nav>
          </>
        )}
        <Card
          className={`min-w-0 gap-4 pt-0 pb-4 ${teams.length ? '' : 'md:col-span-2 max-w-4xl'}`}
        >
          <CardHeader className="flex-wrap items-center rounded-t-xl border-b bg-linear-to-r from-brand/10 to-transparent py-4">
            <Users aria-hidden="true" className="size-6 text-primary" />
            <div className="min-w-0 flex-1 basis-44">
              <CardTitle ref={heading} tabIndex={-1}>
                {team ? latest(team).name : 'New team'}
              </CardTitle>
              {team?.live && (
                <div className="flex items-center gap-1 text-xs text-muted-foreground">
                  <code>+team:{team.id}</code>
                  <CopyButton
                    label="Team chat tag"
                    value={`+team:${team.id}`}
                  />
                </div>
              )}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {team?.live ? (
                <Badge tone="success">
                  Published{published && ` · r${published.revision}`}
                </Badge>
              ) : (
                <Badge tone="idle">Not published</Badge>
              )}
              {head?.kind === 'draft' && (
                <Badge tone="accent">Saved draft · r{head.revision}</Badge>
              )}
              {dirty && <Badge tone="warning">Unsaved</Badge>}
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            {team && (
              <Tabs
                label="Team sections"
                current={section}
                onSelect={(next) => {
                  if (!busy) setSection(next);
                }}
                items={[
                  { id: 'edit', label: 'Configuration' },
                  {
                    id: 'history',
                    label: 'History',
                    count: team.history.length,
                  },
                  ...(memory ? [{ id: 'memory', label: 'Memory review' }] : []),
                ]}
              />
            )}
            {section === 'edit' && (
              <>
                {team?.live && (
                  <details key={team.id} className="rounded-lg border px-3">
                    <summary className="cursor-pointer rounded py-2 font-medium">
                      Published version · {team.live.name}
                    </summary>
                    <TeamSnapshot definition={team.live} />
                  </details>
                )}
                <fieldset disabled={busy} className="min-w-0 space-y-4">
                  <legend className="sr-only">Team draft</legend>
                  <TeamFields
                    draft={draft}
                    agents={catalogue.agents}
                    existing={!!team}
                    idError={idError}
                    change={change}
                  />
                </fieldset>
                {!valid && (
                  <p className="text-xs text-muted-foreground">
                    {unavailable
                      ? 'Remove missing agents or the coordinator from the member list before saving.'
                      : 'Enter a Team name, a valid ID and an available coordinator to continue.'}
                  </p>
                )}
                <div className="flex flex-wrap items-center gap-2 border-t pt-4">
                  <Button
                    variant="outline"
                    disabled={busy || stale || !valid || !dirty}
                    onClick={() => void submit('draft')}
                  >
                    <Save aria-hidden="true" />
                    Save draft
                  </Button>
                  <Button
                    disabled={busy || stale || !valid}
                    onClick={() => void submit('preview')}
                  >
                    <Eye aria-hidden="true" />
                    Preview changes
                  </Button>
                  {dirty && !stale && (
                    <Button
                      variant="ghost"
                      disabled={busy}
                      onClick={() => {
                        if (window.confirm('Discard unsaved Team changes?')) {
                          change(latest(team));
                          heading.current?.focus();
                        }
                      }}
                    >
                      Discard changes
                    </Button>
                  )}
                </div>
                <p role="status" className="text-muted-foreground empty:hidden">
                  {busy ? 'Working…' : status}
                </p>
                {error && (
                  <div role="alert" className="space-y-2">
                    <p className="text-destructive">{error}</p>
                    {stale && (
                      <>
                        <p>
                          The Team changed. Reload the latest revision before
                          saving again.
                        </p>
                        <Button
                          variant="outline"
                          onClick={() => {
                            if (
                              !dirty ||
                              window.confirm(
                                'Discard unsaved changes and reload Teams?',
                              )
                            )
                              reload(draft.id);
                          }}
                        >
                          Reload teams
                        </Button>
                      </>
                    )}
                  </div>
                )}
                {preview && (
                  <TeamPreview
                    heading={previewHeading}
                    draft={draft}
                    live={team?.live ?? null}
                    warnings={preview}
                    disabled={busy || stale}
                    publish={() => void submit('published')}
                  />
                )}
              </>
            )}
            {section === 'history' && team && (
              <TeamHistory team={team} draft={draft} restore={restore} />
            )}
            {section === 'memory' && team && memory && (
              <TeamMemoryReview key={team.id} teamId={team.id} />
            )}
          </CardContent>
        </Card>
      </div>
    </>
  );
}
