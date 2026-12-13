import { type FormEvent, useState } from 'react';
import {
  repositories,
  resources,
  ScopePicker,
  useChoices,
} from '../../components/permission-picker.tsx';
import { SettingSelect } from '../../components/setting-select.tsx';
import { OptionSelector } from '../../ui/ai-elements/model-selector.tsx';
import { Badge } from '../../ui/badge.tsx';
import { Button } from '../../ui/button.tsx';
import { Card, CardContent } from '../../ui/card.tsx';
import { ErrorState } from '../../ui/error-state.tsx';
import { Input } from '../../ui/input.tsx';
import { api } from './lib/api.ts';
import { WEEKDAYS } from './lib/automations.ts';
import { groupModels, modelName } from './lib/models.ts';
import type {
  AutomationCatalogue,
  AutomationInput,
  GithubPreset,
  ScheduledAutomation,
} from './lib/types.ts';
import { engineRoles, githubPresets } from './permission-options.tsx';

const FIELD = 'grid gap-1.5 text-sm font-medium';
const CONTROL =
  'rounded-lg border border-input bg-background px-2.5 py-1.5 font-normal focus-visible:outline focus-visible:outline-primary';

export function AutomationEditor({
  catalogue,
  id,
  onNavigate,
}: {
  readonly catalogue: AutomationCatalogue;
  readonly id?: string;
  readonly onNavigate: (path: string) => void;
}) {
  const saved = catalogue.automations.find(
    (automation) => automation.id === id,
  );
  if (id && !saved)
    return (
      <ErrorState
        title="Automation not found"
        message="You can only edit automations you own."
      />
    );
  return (
    <ScheduleForm
      saved={saved}
      profiles={catalogue.profiles}
      models={catalogue.models}
      onNavigate={onNavigate}
    />
  );
}

function ScheduleForm({
  saved,
  profiles,
  models,
  onNavigate,
}: {
  readonly saved?: ScheduledAutomation;
  readonly profiles: readonly string[];
  readonly models?: readonly string[] | undefined;
  readonly onNavigate: (path: string) => void;
}) {
  const [title, setTitle] = useState(saved?.title ?? '');
  const [slug, setSlug] = useState(saved?.slug ?? '');
  const [prompt, setPrompt] = useState(saved?.prompt ?? '');
  const [profile, setProfile] = useState(saved?.profile ?? '');
  const [model, setModel] = useState(saved?.model ?? '');
  const [time, setTime] = useState(saved?.schedule.time ?? '09:00');
  const [timezone, setTimezone] = useState(
    saved?.schedule.timezone ??
      Intl.DateTimeFormat().resolvedOptions().timeZone ??
      'UTC',
  );
  const [weekday, setWeekday] = useState<number | null>(
    saved?.schedule.weekday ?? null,
  );
  const [enabled, setEnabled] = useState(saved?.enabled ?? true);
  const [engineRole, setEngineRole] = useState<
    '' | 'none' | 'viewer' | 'deployer' | 'admin'
  >(saved?.enginePolicy?.role ?? '');
  const [siteAccess, setSiteAccess] = useState(saved?.siteAccess);
  const [apps, setApps] = useState(saved?.enginePolicy?.allowedApps);
  const { data: catalog, error: catalogError } = useChoices(resources);
  const [githubPolicy, setGithubPolicy] = useState(saved?.githubPolicy);
  const { data: choices, error: repoError } = useChoices(repositories);
  const repos = githubPolicy?.repos ?? [];
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const derivedSlug =
    slug.trim() ||
    title
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) ||
    'task';
  const identityPreview =
    saved?.identityEmail ?? `automation-${derivedSlug}-agent@kthx.dev`;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!profiles.includes(profile)) {
      setError('Choose an agent.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      if (
        githubPolicy?.mode === 'selected' &&
        repos.some(({ repo }) => !repo.trim())
      )
        throw new Error('Enter a repository or remove the empty row.');
      const input: AutomationInput = {
        title,
        ...(slug.trim() ? { slug: slug.trim().toLowerCase() } : {}),
        prompt,
        profile,
        ...(models ? { model: model || null } : {}),
        enabled,
        schedule: { time, timezone, weekday },
        ...(githubPolicy ? { githubPolicy } : {}),
        ...(siteAccess ? { siteAccess } : {}),
        ...(engineRole
          ? {
              enginePolicy: {
                ...saved?.enginePolicy,
                ...(apps !== undefined ? { allowedApps: apps } : {}),
                role: engineRole,
              },
            }
          : {}),
      };
      await api.saveAutomation(input, saved?.id);
      onNavigate('/mate/automations');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardContent>
        <form onSubmit={(event) => void submit(event)}>
          <fieldset disabled={busy} className="min-w-0 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-muted/30 px-3 py-2 text-xs">
              <span className="text-muted-foreground">Principal identity</span>
              <Badge
                tone="idle"
                className="h-auto max-w-full whitespace-normal break-all font-mono text-xs normal-case"
              >
                {identityPreview}
              </Badge>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className={FIELD} htmlFor="automation-name">
                Name
                <Input
                  id="automation-name"
                  autoComplete="off"
                  required
                  maxLength={60}
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                  placeholder="Weekly project summary"
                />
              </label>
              <label className={FIELD} htmlFor="automation-slug">
                Slug (optional)
                <Input
                  id="automation-slug"
                  autoComplete="off"
                  pattern="[a-z][a-z0-9\-]{0,47}"
                  maxLength={48}
                  value={slug}
                  onChange={(event) => setSlug(event.target.value)}
                  placeholder={derivedSlug}
                />
              </label>
            </div>
            <label className={FIELD}>
              Prompt
              <textarea
                className={CONTROL}
                required
                rows={7}
                maxLength={32_000}
                value={prompt}
                onChange={(event) => setPrompt(event.target.value)}
                placeholder="What should Crew do each time?"
              />
            </label>
            <div className={FIELD}>
              Agent
              <OptionSelector
                fullWidth
                label="Agent"
                placeholder="Choose an agent…"
                value={profiles.includes(profile) ? profile : ''}
                options={profiles.map((value) => ({ value, label: value }))}
                disabled={busy}
                onValueChange={setProfile}
              />
            </div>
            {models && (
              <label className={FIELD} htmlFor="automation-model">
                Model
                <select
                  id="automation-model"
                  className={CONTROL}
                  value={model}
                  onChange={(event) => setModel(event.target.value)}
                >
                  <option value="">Use agent default</option>
                  {model && !models.includes(model) && (
                    <option value={model} disabled>
                      {modelName(model)} (unavailable)
                    </option>
                  )}
                  {groupModels(models).map(({ label, provider, models }) => (
                    <optgroup key={provider} label={label}>
                      {models.map((item) => (
                        <option key={item} value={item}>
                          {modelName(item)}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              </label>
            )}
            <fieldset className="grid gap-3 sm:grid-cols-3">
              <legend className="mb-2 text-sm font-semibold">Schedule</legend>
              <label className={FIELD}>
                Repeat
                <select
                  className={CONTROL}
                  value={weekday ?? 'daily'}
                  onChange={(event) =>
                    setWeekday(
                      event.target.value === 'daily'
                        ? null
                        : Number(event.target.value),
                    )
                  }
                >
                  <option value="daily">Daily</option>
                  {WEEKDAYS.map((day, index) => (
                    <option key={day} value={index}>
                      Every {day}
                    </option>
                  ))}
                </select>
              </label>
              <label className={FIELD} htmlFor="automation-time">
                Time
                <Input
                  id="automation-time"
                  type="time"
                  required
                  value={time}
                  onChange={(event) => setTime(event.target.value)}
                />
              </label>
              <label className={FIELD} htmlFor="automation-zone">
                Time zone
                <Input
                  id="automation-zone"
                  required
                  maxLength={100}
                  value={timezone}
                  onChange={(event) => setTimezone(event.target.value)}
                  placeholder="America/Halifax"
                />
              </label>
            </fieldset>
            <fieldset className="min-w-0 space-y-2">
              <legend className="mb-2 text-sm font-semibold">
                Permission narrowing (optional)
              </legend>
              <div className="grid min-w-0 gap-3 sm:grid-cols-2">
                <SettingSelect
                  label="GitHub repositories"
                  value={githubPolicy?.mode ?? 'inherit'}
                  disabled={busy}
                  options={
                    [
                      { value: 'inherit', title: 'Inherit from agent' },
                      { value: 'none', title: 'No access' },
                      { value: 'selected', title: 'Selected repositories' },
                    ] as const
                  }
                  onChange={(mode) =>
                    setGithubPolicy(
                      mode === 'inherit'
                        ? undefined
                        : {
                            mode,
                            repos:
                              mode === 'selected'
                                ? [{ repo: '', preset: 'read' }]
                                : [],
                          },
                    )
                  }
                />
                <SettingSelect
                  label="Engine role"
                  value={engineRole}
                  disabled={busy}
                  options={[
                    { value: '' as const, title: 'Inherit from agent' },
                    ...engineRoles,
                  ]}
                  onChange={setEngineRole}
                />
                <SettingSelect
                  label="Site role ceiling"
                  disabled={busy}
                  value={siteAccess?.maxRole ?? ''}
                  options={
                    [
                      { value: '', title: 'Inherit from agent' },
                      { value: 'viewer', title: 'Viewer' },
                      { value: 'editor', title: 'Editor' },
                      { value: 'admin', title: 'Admin' },
                    ] as const
                  }
                  onChange={(role) =>
                    setSiteAccess(
                      role
                        ? { ...siteAccess, maxRole: role }
                        : siteAccess?.allowedSites
                          ? { allowedSites: siteAccess.allowedSites }
                          : undefined,
                    )
                  }
                />
                <ScopePicker
                  label="sites"
                  options={catalog?.sites ?? []}
                  value={siteAccess?.allowedSites ?? null}
                  allowNone
                  disabled={busy}
                  onChange={(allowedSites) =>
                    setSiteAccess({ ...siteAccess, allowedSites })
                  }
                />
                {engineRole && engineRole !== 'none' && (
                  <ScopePicker
                    label="apps"
                    options={catalog?.apps ?? []}
                    value={apps ?? null}
                    disabled={busy}
                    onChange={setApps}
                  />
                )}
                <p className="text-xs text-muted-foreground">
                  {catalogError ||
                    catalog?.error ||
                    (!catalog
                      ? 'Loading choices…'
                      : 'These limits cannot grant access. Add this automation in the site’s Access grants.')}
                </p>
              </div>
              {githubPolicy?.mode === 'selected' && (
                <>
                  {repos.map((entry, index) => (
                    <div
                      key={index}
                      className="flex min-w-0 flex-wrap items-end gap-2"
                    >
                      <div className="grid min-w-0 flex-1 basis-44 gap-1 text-xs font-medium">
                        GitHub repository
                        <OptionSelector
                          fullWidth
                          searchable
                          label="GitHub repository"
                          placeholder={
                            repoError ||
                            (!choices ? 'Loading…' : 'Choose repository…')
                          }
                          value={entry.repo}
                          options={[
                            ...(entry.repo &&
                            !choices?.some((c) => c.value === entry.repo)
                              ? [{ value: entry.repo, label: entry.repo }]
                              : []),
                            ...(choices ?? []).filter(
                              (c) =>
                                !repos.some(
                                  (r) => r !== entry && r.repo === c.value,
                                ),
                            ),
                          ]}
                          disabled={busy}
                          onValueChange={(repo) =>
                            setGithubPolicy({
                              ...githubPolicy,
                              repos: repos.map((r) =>
                                r === entry ? { ...r, repo } : r,
                              ),
                            })
                          }
                        />
                      </div>
                      <SettingSelect<GithubPreset>
                        label="GitHub preset"
                        value={entry.preset}
                        options={githubPresets()}
                        disabled={busy}
                        onChange={(preset) =>
                          setGithubPolicy({
                            ...githubPolicy,
                            repos: repos.map((r) =>
                              r === entry ? { repo: r.repo, preset } : r,
                            ),
                          })
                        }
                      />
                      <Button
                        variant="ghost"
                        type="button"
                        size="sm"
                        aria-label={`Remove repository ${entry.repo || index + 1}`}
                        onClick={() =>
                          setGithubPolicy(
                            repos.length === 1
                              ? { mode: 'none', repos: [] }
                              : {
                                  ...githubPolicy,
                                  repos: repos.filter((r) => r !== entry),
                                },
                          )
                        }
                      >
                        Remove
                      </Button>
                    </div>
                  ))}
                  <Button
                    variant="outline"
                    type="button"
                    size="sm"
                    onClick={() =>
                      setGithubPolicy({
                        ...githubPolicy,
                        repos: [...repos, { repo: '', preset: 'read' }],
                      })
                    }
                  >
                    Add repository
                  </Button>
                </>
              )}
            </fieldset>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={enabled}
                onChange={(event) => setEnabled(event.target.checked)}
                className="size-4 accent-primary"
              />
              Enabled
            </label>
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
            <div className="flex items-center gap-2">
              <Button type="submit">
                {busy
                  ? 'Saving…'
                  : saved
                    ? 'Save changes'
                    : 'Create automation'}
              </Button>
              <Button
                type="button"
                variant="ghost"
                onClick={() => onNavigate('/mate/automations')}
              >
                Cancel
              </Button>
            </div>
          </fieldset>
        </form>
      </CardContent>
    </Card>
  );
}
