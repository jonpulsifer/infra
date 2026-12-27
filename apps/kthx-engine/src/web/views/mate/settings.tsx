import { resolveSprite } from '@repo/agent-sprites/recipe';
import { type ReactNode, useCallback, useEffect, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import type { Principal } from '../../../commands/types.ts';
import { Octopus } from '../../components/identity.tsx';
import { memberView } from '../../impersonation.ts';
import { isSettingsOwner } from '../../role.ts';
import { settingsRoute } from '../../settings-path.ts';
import { Badge, Dot } from '../../ui/badge.tsx';
import { Button } from '../../ui/button.tsx';
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Eyebrow,
} from '../../ui/card.tsx';
import { ErrorState } from '../../ui/error-state.tsx';
import { Logo } from '../../ui/logo.tsx';
import { parseGfm } from '../../ui/parse-gfm.ts';
import { MemberPicker } from '../auth/impersonation.tsx';
import { useSettingsDraft } from '../settings/drafts.tsx';
import { Connectors } from './connectors.tsx';
import { IdentityEditor } from './identity-editor.tsx';
import {
  codexBadge,
  formatTimestamp,
  routeSummary,
  type StatusBadge,
} from './lib/admin.ts';
import { ApiError, api } from './lib/api.ts';
import { formatBytes } from './lib/format-bytes.ts';
import {
  patchMateSettings,
  publishMateMe,
  useSessionSnapshot,
} from './lib/sessions-store.ts';
import { defaultSpaces } from './lib/spaces.ts';
import type {
  AdminOverview,
  CodexSnapshot,
  EditableAdminSettings,
  GuardrailsChange,
  GuardrailsState,
  Me,
  Quantiles,
  SandboxShape,
} from './lib/types.ts';
import { ModelSelect } from './model-select.tsx';
import { PeopleAccess } from './people-access.tsx';
import { PersonalGithub } from './personal-github.tsx';
import { ProviderHealth } from './provider-health.tsx';
import { RexHostsTab } from './rex-hosts.tsx';
import { ScopedMemory } from './scoped-memory.tsx';
import { SpritePicker } from './sprite-picker.tsx';

function VisitedPage({
  active,
  children,
}: {
  active: boolean;
  children: ReactNode;
}) {
  const [visited, setVisited] = useState(active);
  if (active && !visited) setVisited(true);
  return active || visited ? <div hidden={!active}>{children}</div> : null;
}

const POLL_MS = 2_000;
const PAUSE_CHOICES = [
  { label: '15m', minutes: 15 },
  { label: '1h', minutes: 60 },
  { label: '4h', minutes: 240 },
  { label: '24h', minutes: 1440 },
] as const;

function StatusPill({ badge }: { readonly badge: StatusBadge }) {
  const tone =
    badge.tone === 'ok'
      ? 'success'
      : badge.tone === 'warn'
        ? 'warning'
        : badge.tone === 'bad'
          ? 'destructive'
          : 'idle';
  return (
    <Badge tone={tone}>
      <Dot />
      {badge.label}
    </Badge>
  );
}

export function MateSettingsPanel({
  principal,
  path = '/settings/mate',
  onNavigate,
}: {
  readonly principal?: Principal;
  readonly path?: string;
  readonly onNavigate: (path: string) => void;
}) {
  const [loadedMe, setMe] = useState<Me | null>(null);
  const { me: snapshot, web } = useSessionSnapshot();
  const invalidSession =
    web === 'refused' ||
    (loadedMe && snapshot && snapshot.person.id !== loadedMe.person.id);
  const me = invalidSession || !loadedMe ? null : (snapshot ?? loadedMe);
  const [loadError, setLoadError] = useState<{
    forbidden: boolean;
    message: string;
  } | null>(null);
  const route = settingsRoute(path.split('?')[0] ?? '');
  const metadata = route?.page;
  const page = metadata?.id;
  const result = route?.focus;
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [adminError, setAdminError] = useState('');
  const [adminLoading, setAdminLoading] = useState(false);

  const loadMe = useCallback(async () => {
    try {
      const data = await api.me();
      publishMateMe(data);
      setMe(data);
      setLoadError(null);
    } catch (error) {
      const forbidden =
        error instanceof ApiError && [401, 403].includes(error.status);
      if (forbidden) {
        setMe(null);
        setOverview(null);
      }
      setLoadError({
        forbidden,
        message: forbidden
          ? 'This account does not have Crew access.'
          : error instanceof Error
            ? error.message
            : String(error),
      });
    }
  }, []);

  useEffect(() => {
    void loadMe();
  }, [loadMe]);

  const owner =
    principal === undefined
      ? me?.person.owner === true
      : isSettingsOwner(principal);
  const adminAllowed = me?.person.admin === true;
  const policyAllowed = adminAllowed && me?.person.superAdmin === true;
  const accessAllowed = adminAllowed && !memberView;
  const privileged =
    metadata?.group === 'Crew administration' ||
    metadata?.group === 'Infrastructure';
  const needsOverview =
    adminAllowed && privileged && page !== 'people' && page !== 'policies';
  const [assistantDirty, setAssistantDirty] = useState(false);
  const [memoryDirty, setMemoryDirty] = useState(false);
  const [sharedDirty, setSharedDirty] = useState(false);
  const [peopleDirty, setPeopleDirty] = useState(false);
  useSettingsDraft('mate', assistantDirty);
  useSettingsDraft('memory', memoryDirty);
  useSettingsDraft('knowledge', sharedDirty);
  useSettingsDraft('people', peopleDirty);

  const loadOverview = useCallback(async () => {
    if (!adminAllowed) return;
    setAdminLoading(true);
    setAdminError('');
    try {
      setOverview(await api.adminOverview());
    } catch (error) {
      setAdminError(error instanceof Error ? error.message : String(error));
    } finally {
      setAdminLoading(false);
    }
  }, [adminAllowed]);

  useEffect(() => {
    if (needsOverview && !overview && !adminLoading && !adminError) {
      void loadOverview();
    }
  }, [needsOverview, overview, adminLoading, adminError, loadOverview]);

  const pollLogin =
    needsOverview &&
    page === 'models' &&
    !!overview?.providers.codex.pendingLogin;
  useEffect(() => {
    if (!pollLogin) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const next = await api.adminOverview();
        if (!active) return;
        setOverview(next);
        if (!next.providers.codex.pendingLogin) {
          void loadMe();
          return;
        }
      } catch {}
      if (active) timer = setTimeout(() => void poll(), POLL_MS);
    }
    timer = setTimeout(() => void poll(), POLL_MS);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [pollLogin, loadMe]);

  const updateCodex = useCallback(
    (codex: CodexSnapshot) => {
      setOverview((prev) =>
        prev ? { ...prev, providers: { ...prev.providers, codex } } : prev,
      );
      void loadMe();
    },
    [loadMe],
  );

  if (!metadata || metadata.group === 'kthx platform') {
    return (
      <ErrorState
        title="Settings page not found"
        message="Choose a page from Settings."
      />
    );
  }
  const { label: title, description } = metadata;
  const denied =
    privileged &&
    me !== null &&
    (!adminAllowed ||
      (page === 'people' && !accessAllowed) ||
      (page === 'policies' && !policyAllowed));

  return (
    <section className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-2xl font-semibold tracking-tight">{title}</h2>
          <p className="mt-1 text-sm text-muted-foreground">{description}</p>
        </div>
        {page === 'mate' && me && !loadError && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => onNavigate('/mate')}
          >
            Open Chat
          </Button>
        )}
      </div>

      {page === 'account' && (
        <AccountDetails
          me={me}
          principal={principal}
          owner={owner}
          canManagePeople={accessAllowed}
          onNavigate={onNavigate}
        />
      )}
      {loadError && me && (
        <ErrorState
          title="Could not refresh settings"
          message={loadError.message}
          onRetry={() => void loadMe()}
        />
      )}
      {denied || invalidSession ? (
        <ErrorState
          title="No access"
          message="You don’t have access to this settings page."
        />
      ) : loadError && !me ? (
        <ErrorState
          title={
            page === 'account'
              ? 'Chat usage unavailable'
              : loadError.forbidden
                ? 'No access'
                : 'Settings unavailable'
          }
          message={loadError.message}
          onRetry={() => void loadMe()}
        />
      ) : me === null ? (
        <p role="status" className="text-sm text-muted-foreground">
          Loading settings…
        </p>
      ) : (
        <div key={me.person.id} className="space-y-4">
          <VisitedPage active={page === 'mate'}>
            {memberView ? (
              <p>Personal settings are private in member view.</p>
            ) : (
              <div className="space-y-4">
                {me.personalProfile ? (
                  <IdentityEditor
                    onDirtyChange={setAssistantDirty}
                    onSaved={(name) => {
                      if (me.personalProfile)
                        patchMateSettings(me, {
                          personalProfile: { ...me.personalProfile, name },
                        });
                    }}
                  />
                ) : (
                  <p>
                    Your account uses a shared agent. Its instructions are
                    managed in Agents.
                  </p>
                )}
                {!!me.models?.length && <PersonalModel me={me} />}
                <SettingsLink path="/settings/memory" onNavigate={onNavigate}>
                  Privacy & memory
                </SettingsLink>
              </div>
            )}
          </VisitedPage>
          <VisitedPage active={page === 'appearance'}>
            {!memberView && (
              <PersonalAvatar
                me={me}
                onSaved={(next) =>
                  patchMateSettings(me, { defaultSprite: next.defaultSprite })
                }
              />
            )}
          </VisitedPage>
          <VisitedPage active={page === 'memory'}>
            {memberView ? (
              <p>Private memory is unavailable in member view.</p>
            ) : (
              <ScopedMemory superAdmin={false} onDirtyChange={setMemoryDirty} />
            )}
          </VisitedPage>
          {accessAllowed && (
            <VisitedPage active={page === 'people'}>
              <PeopleAccess onSaved={loadMe} onDirtyChange={setPeopleDirty} />
              {owner &&
                principal?.installationOwner &&
                me.person.owner &&
                me.person.superAdmin && (
                  <details className="mt-5 space-y-4 rounded-lg border p-4">
                    <summary className="cursor-pointer text-sm font-medium">
                      Test member access
                    </summary>
                    <MemberPicker />
                  </details>
                )}
            </VisitedPage>
          )}
          {adminAllowed && (
            <>
              {needsOverview && adminError && (
                <ErrorState
                  title="Could not load Crew settings"
                  message={adminError}
                  onRetry={() => void loadOverview()}
                />
              )}
              {needsOverview && !overview && !adminError && (
                <p role="status" className="text-sm text-muted-foreground">
                  Loading Crew settings…
                </p>
              )}
              <VisitedPage active={page === 'channels'}>
                <div className="space-y-4">
                  {result === 'failed' && (
                    <ErrorState
                      title="ElevenLabs sign-in failed"
                      message="Authorization failed or expired. Try connecting again."
                    />
                  )}
                  <SettingsLink
                    path="/agents?agent=:voice"
                    onNavigate={onNavigate}
                  >
                    Edit voice settings
                  </SettingsLink>
                  {overview && (
                    <ChannelsTab overview={overview} onRefresh={loadOverview} />
                  )}
                  <Connectors />
                  {overview &&
                    me.canManageAgents &&
                    overview.system.githubConfigured && (
                      <a
                        href="/agents"
                        className="flex items-center gap-3 rounded-lg border bg-card p-4 hover:bg-muted"
                      >
                        <Logo name="github" />
                        <div>
                          <div className="text-sm font-medium">GitHub App</div>
                          <p className="text-xs text-muted-foreground">
                            Choose repositories and permissions per agent
                          </p>
                        </div>
                      </a>
                    )}
                  {me.canManagePersonalGithub && <PersonalGithub />}
                </div>
              </VisitedPage>
              <VisitedPage active={page === 'models'}>
                {overview && (
                  <div className="space-y-4">
                    <ConnectionsTab
                      overview={overview}
                      onCodexChange={updateCodex}
                      onRefresh={loadOverview}
                    />
                    <ControlsTab
                      overview={overview}
                      onOverviewChange={setOverview}
                    />
                  </div>
                )}
              </VisitedPage>
              <VisitedPage active={page === 'knowledge'}>
                <div className="space-y-4">
                  {overview && (
                    <ControlsTab
                      shared
                      overview={overview}
                      onOverviewChange={setOverview}
                    />
                  )}
                  <ScopedMemory
                    key={String(policyAllowed)}
                    sharedOnly
                    onDirtyChange={setSharedDirty}
                    profiles={me.profiles.filter((id) => !me.teamTargets?.[id])}
                    canManageTeams={me.canManageAgents === true}
                    canManageShared
                    superAdmin={policyAllowed}
                  />
                </div>
              </VisitedPage>
              {policyAllowed && (
                <VisitedPage active={page === 'policies'}>
                  <div className="space-y-4">
                    <SettingsLink
                      path="/agents?agent=:default"
                      onNavigate={onNavigate}
                    >
                      New assistant template
                    </SettingsLink>
                    <GuardrailsEditor />
                  </div>
                </VisitedPage>
              )}
              <VisitedPage active={page === 'workers'}>
                <div className="space-y-6">
                  {overview && (
                    <SandboxesTab
                      overview={overview}
                      onOverviewChange={setOverview}
                    />
                  )}
                  {me.rexRegistry && (
                    <RexHostsTab
                      registry={me.rexRegistry}
                      onSave={(rows) => {
                        if (!me.rexRegistry) return;
                        patchMateSettings(me, {
                          rexRegistry: { ...me.rexRegistry, rows },
                        });
                      }}
                    />
                  )}
                </div>
              </VisitedPage>
              {overview && (
                <VisitedPage active={page === 'spaces'}>
                  <SpacesTab
                    saved={overview.settings.spaces ?? defaultSpaces}
                    onSave={(next) => {
                      setOverview(next);
                      patchMateSettings(me, {
                        spaces: next.settings.spaces ?? defaultSpaces,
                      });
                    }}
                  />
                </VisitedPage>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}

function PersonalModel({ me }: { me: Me }) {
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState('');
  const fallback =
    me.profileModels?.[me.personalProfile?.id ?? me.person.profile] ??
    me.models?.[0];
  const effective = me.defaultModel ?? fallback;
  return (
    <Card>
      <CardContent className="space-y-2">
        <ModelSelect
          label="Default chat model"
          autoLabel="Use agent default"
          disabled={saving}
          model={{
            selected: me.defaultModel ?? null,
            choices: me.models ?? [],
            effective: effective ? [effective] : [],
          }}
          onChange={async (model) => {
            setSaving(true);
            setStatus('Saving…');
            try {
              patchMateSettings(me, await api.setDefaultModel(model));
              setStatus('Default model saved.');
            } catch {
              setStatus('The default model was not saved. Try again.');
            } finally {
              setSaving(false);
            }
          }}
        />
        <p className="text-xs text-muted-foreground">
          Applies to new chats. You can override it for one conversation.
        </p>
        <p role="status" className="text-sm">
          {status}
        </p>
      </CardContent>
    </Card>
  );
}

function PersonalAvatar({
  me,
  onSaved,
}: {
  me: Me;
  onSaved: (me: Me) => void;
}) {
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState('');
  return (
    <Card className="mb-4">
      <CardContent className="flex items-center gap-4">
        <SpritePicker
          personal
          automatic="inky"
          value={me.defaultSprite ?? undefined}
          disabled={saving}
          onChange={async (sprite) => {
            setSaving(true);
            setStatus('Saving…');
            try {
              const saved = await api.setDefaultSprite(
                sprite ? resolveSprite(sprite) : null,
              );
              onSaved({ ...me, ...saved });
              setStatus('Avatar saved.');
            } catch (error) {
              setStatus(
                error instanceof Error
                  ? error.message
                  : 'Could not save avatar.',
              );
            } finally {
              setSaving(false);
            }
          }}
        />
        <div>
          <h3 className="font-semibold">Default avatar</h3>
          <p className="text-sm text-muted-foreground">
            Choose who appears instead of Inky in your chats.
          </p>
          <p role="status" className="text-sm">
            {status}
          </p>
        </div>
      </CardContent>
    </Card>
  );
}
function AccountDetails({
  me,
  principal,
  owner,
  canManagePeople,
  onNavigate,
}: {
  readonly me: Me | null;
  readonly principal: Principal | undefined;
  readonly owner: boolean;
  readonly canManagePeople: boolean;
  readonly onNavigate: (path: string) => void;
}) {
  const signIn = principal?.personId
    ? 'Tailscale'
    : principal?.installationOwner
      ? 'Passkey'
      : principal
        ? 'Console'
        : 'Tailscale or passkey';

  return (
    <Card>
      <CardHeader className="items-center justify-between gap-2">
        <div className="min-w-0 wrap-anywhere">
          <CardTitle>
            {principal?.displayName ?? me?.person.name ?? 'Account'}
          </CardTitle>
          {principal?.personLogin && (
            <p className="text-sm text-muted-foreground">
              {principal.personLogin}
            </p>
          )}
        </div>
        <Badge tone={owner ? 'success' : 'idle'}>
          {owner ? 'Owner' : 'User'}
        </Badge>
      </CardHeader>
      <CardContent className="space-y-4">
        <dl className="grid gap-4 wrap-anywhere sm:grid-cols-2 xl:grid-cols-3">
          <div>
            <dt className="font-mono text-xs uppercase text-muted-foreground">
              Sign-in
            </dt>
            <dd className="mt-0.5 text-sm font-medium">{signIn}</dd>
          </div>
          {me && (
            <>
              {' '}
              <div>
                <dt className="font-mono text-xs uppercase text-muted-foreground">
                  Chat access
                </dt>
                <dd className="mt-0.5 font-mono text-sm">
                  {me.person.superAdmin
                    ? 'All agents'
                    : me.profiles
                        .map((id) =>
                          id === me.personalProfile?.id
                            ? 'Personal assistant'
                            : (me.profileNames?.[id] ?? id),
                        )
                        .join(', ')}
                </dd>
              </div>
              {me.turnsToday !== undefined && (
                <div>
                  <dt className="font-mono text-xs uppercase text-muted-foreground">
                    Turns today (UTC)
                  </dt>
                  <dd className="mt-0.5 font-mono text-sm">{me.turnsToday}</dd>
                </div>
              )}
              <div>
                <dt className="font-mono text-xs uppercase text-muted-foreground">
                  Browser voice
                </dt>
                <dd className="mt-0.5 text-sm">
                  {me.person.voice ? 'Available' : 'Off'}
                </dd>
              </div>
            </>
          )}
        </dl>
        <nav
          aria-label="Related settings"
          className="flex flex-wrap gap-2 max-sm:flex-col max-sm:gap-0 max-sm:divide-y max-sm:overflow-hidden max-sm:rounded-lg max-sm:border"
        >
          <SettingsLink path="/settings/mate" onNavigate={onNavigate}>
            My assistant
          </SettingsLink>
          <SettingsLink path="/settings/appearance" onNavigate={onNavigate}>
            Appearance
          </SettingsLink>
          <SettingsLink path="/settings/memory" onNavigate={onNavigate}>
            Privacy & memory
          </SettingsLink>
          {canManagePeople && (
            <SettingsLink path="/settings/people" onNavigate={onNavigate}>
              People & Access
            </SettingsLink>
          )}
        </nav>
      </CardContent>
    </Card>
  );
}

function SettingsLink({
  path,
  onNavigate,
  children,
}: {
  path: string;
  onNavigate: (path: string) => void;
  children: ReactNode;
}) {
  return (
    <Button
      asChild
      size="sm"
      variant="outline"
      className="max-sm:h-11 max-sm:justify-start max-sm:rounded-none max-sm:border-0 max-sm:shadow-none max-sm:focus-visible:ring-inset"
    >
      <a
        href={path}
        onClick={(event) => {
          if (
            event.button !== 0 ||
            event.metaKey ||
            event.ctrlKey ||
            event.shiftKey ||
            event.altKey
          )
            return;
          event.preventDefault();
          onNavigate(path);
        }}
      >
        {children}
      </a>
    </Button>
  );
}

function ConnectionsTab({
  overview,
  onCodexChange,
  onRefresh,
}: {
  readonly overview: AdminOverview;
  onCodexChange(codex: CodexSnapshot): void;
  onRefresh(): Promise<void>;
}) {
  const { codex } = overview.providers;
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState('');
  const [copied, setCopied] = useState(false);
  const [confirmLogout, setConfirmLogout] = useState(false);

  async function runAction(name: string, fn: () => Promise<CodexSnapshot>) {
    setBusy(name);
    setActionError('');
    try {
      const next = await fn();
      onCodexChange(next);
      if (name === 'logout') setConfirmLogout(false);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  async function copyCode(code: string) {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setActionError('Could not copy to clipboard.');
    }
  }

  const badge = codexBadge(codex);
  const pending = codex.pendingLogin;
  const connected = codex.signIn.state === 'good';

  return (
    <div className="space-y-4">
      <Eyebrow>Model providers</Eyebrow>
      {overview.providers.health && (
        <ProviderHealth health={overview.providers.health} />
      )}
      {actionError && (
        <ErrorState
          title="Action failed"
          message={actionError}
          secondary={
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setActionError('')}
            >
              Dismiss
            </Button>
          }
        />
      )}

      <Card>
        <CardHeader className="items-center justify-between">
          <div>
            <CardTitle>OpenAI Codex (ChatGPT)</CardTitle>
            <p className="text-sm text-muted-foreground">
              Primary subscription sign-in for mate’s coding agent.
            </p>
          </div>
          <StatusPill badge={badge} />
        </CardHeader>
        <CardContent className="space-y-4">
          <dl className="grid gap-4 sm:grid-cols-2">
            <div>
              <dt className="font-mono text-xs uppercase text-muted-foreground">
                Model
              </dt>
              <dd className="mt-0.5 font-mono text-sm">{codex.model}</dd>
            </div>
            <div>
              <dt className="font-mono text-xs uppercase text-muted-foreground">
                Sign-in status
              </dt>
              <dd className="mt-0.5 text-sm">
                {codex.signIn.state === 'good' &&
                  (codex.signIn.expired
                    ? `Expired ${formatTimestamp(codex.signIn.expiresAt)}`
                    : `Token valid until ${formatTimestamp(codex.signIn.expiresAt)}`)}
                {codex.signIn.state === 'none' && 'Not signed in'}
                {codex.signIn.state === 'unknown' && 'Checking database…'}
                {codex.signIn.state === 'refused' &&
                  `Refused (${codex.signIn.by}) at ${formatTimestamp(codex.signIn.at)}`}
              </dd>
            </div>
            {codex.proof && (
              <div>
                <dt className="font-mono text-xs uppercase text-muted-foreground">
                  Last connection test
                </dt>
                <dd className="mt-0.5 text-sm">
                  {codex.proof.ok
                    ? `Passed in ${((codex.proof.ms ?? 0) / 1000).toFixed(1)} s (${formatTimestamp(codex.proof.at)})`
                    : `Failed: ${codex.proof.why ?? 'unknown error'} (${formatTimestamp(codex.proof.at)})`}
                </dd>
              </div>
            )}
          </dl>

          {pending && (
            <div
              role="status"
              className="space-y-2 rounded-sm border border-status-building/40 bg-status-building/10 p-3"
            >
              <p className="text-sm font-medium text-foreground">
                {pending.state === 'proving'
                  ? 'Authorized — verifying connection with a test request…'
                  : 'Complete sign-in in your browser'}
              </p>
              {pending.verificationUri && pending.userCode ? (
                <>
                  <div className="flex flex-wrap items-center gap-2">
                    <code className="rounded-sm bg-muted px-2.5 py-1 font-mono text-sm text-foreground">
                      {pending.userCode}
                    </code>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => void copyCode(pending.userCode ?? '')}
                    >
                      {copied ? 'Copied' : 'Copy code'}
                    </Button>
                    <Button asChild size="sm">
                      <a
                        href={pending.verificationUri}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        Open OpenAI sign-in ↗
                      </a>
                    </Button>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Expires {formatTimestamp(pending.expiresAt)}.
                  </p>
                </>
              ) : (
                <p className="text-xs text-muted-foreground">
                  Requesting device code from OpenAI…
                </p>
              )}
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy !== null}
                onClick={() => void runAction('cancel', api.cancelCodexLogin)}
              >
                Cancel sign-in
              </Button>
            </div>
          )}

          {codex.lastError && !pending && (
            <p role="alert" className="text-sm text-destructive">
              {codex.lastError.message} ({formatTimestamp(codex.lastError.at)})
            </p>
          )}

          {codex.enabled && !pending && (
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                variant={connected ? 'outline' : 'default'}
                disabled={busy !== null}
                onClick={() => void runAction('login', api.startCodexLogin)}
              >
                {busy === 'login'
                  ? 'Starting…'
                  : connected
                    ? 'Reconnect Codex'
                    : 'Connect Codex'}
              </Button>
              {connected && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy !== null}
                  onClick={() => void runAction('test', api.testCodex)}
                >
                  {busy === 'test' ? 'Testing…' : 'Test connection'}
                </Button>
              )}
              {connected && !confirmLogout && (
                <Button
                  type="button"
                  size="sm"
                  variant="destructive"
                  disabled={busy !== null}
                  onClick={() => setConfirmLogout(true)}
                >
                  Disconnect
                </Button>
              )}
              {connected && confirmLogout && (
                <>
                  <Button
                    type="button"
                    size="sm"
                    variant="destructive"
                    disabled={busy !== null}
                    onClick={() => void runAction('logout', api.logoutCodex)}
                  >
                    {busy === 'logout'
                      ? 'Disconnecting…'
                      : 'Confirm disconnect'}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={busy !== null}
                    onClick={() => setConfirmLogout(false)}
                  >
                    Cancel
                  </Button>
                </>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      {codex.route && (
        <Card>
          <CardHeader className="items-center justify-between">
            <div>
              <CardTitle>Model routing</CardTitle>
              <p className="text-sm text-muted-foreground">
                {routeSummary(codex)}
              </p>
            </div>
            <StatusPill
              badge={
                codex.route.now.route === 'primary'
                  ? { label: 'Primary', tone: 'ok' }
                  : {
                      label:
                        codex.route.now.reason === 'paused'
                          ? 'Paused'
                          : 'Fallback',
                      tone: 'warn',
                    }
              }
            />
          </CardHeader>
          <CardContent className="space-y-4">
            <dl className="grid gap-4 sm:grid-cols-3">
              <div>
                <dt className="font-mono text-xs uppercase text-muted-foreground">
                  Primary
                </dt>
                <dd className="mt-0.5 font-mono text-sm">
                  {codex.route.primary} ({codex.route.thinking})
                </dd>
              </div>
              <div>
                <dt className="font-mono text-xs uppercase text-muted-foreground">
                  Fallback
                </dt>
                <dd className="mt-0.5 font-mono text-sm">
                  {codex.route.fallback
                    ? `${codex.route.fallback.model} (${codex.route.fallback.thinking})`
                    : 'None'}
                </dd>
              </div>
              <div>
                <dt className="font-mono text-xs uppercase text-muted-foreground">
                  Requests since boot
                </dt>
                <dd className="mt-0.5 font-mono text-sm">
                  {codex.route.requests.primary} primary ·{' '}
                  {codex.route.requests.fallback} fallback
                </dd>
              </div>
            </dl>
            {codex.route.fallback && (
              <div className="flex flex-wrap gap-2">
                {codex.route.now.route === 'fallback' && (
                  <Button
                    type="button"
                    size="sm"
                    disabled={busy !== null}
                    onClick={() => void runAction('resume', api.resumeRouting)}
                  >
                    {busy === 'resume' ? 'Resuming…' : 'Resume ChatGPT'}
                  </Button>
                )}
                {PAUSE_CHOICES.map((choice) => (
                  <Button
                    key={choice.minutes}
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={busy !== null}
                    onClick={() =>
                      void runAction(`pause-${choice.minutes}`, () =>
                        api.pauseRouting(choice.minutes),
                      )
                    }
                  >
                    Pause {choice.label}
                  </Button>
                ))}
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={busy !== null}
                  onClick={() => void onRefresh()}
                >
                  Refresh
                </Button>
              </div>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function ControlsTab({
  overview,
  onOverviewChange,
  shared = false,
}: {
  shared?: boolean;
  readonly overview: AdminOverview;
  onOverviewChange(next: AdminOverview): void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [memoryDraft, setMemoryDraft] = useState<string | null>(null);
  const [previewMemory, setPreviewMemory] = useState(false);

  const models = shared ? undefined : overview.modelControls;
  const disableModels = busy !== null || !overview.system.storeUp;
  const savedMemory = overview.settings.dreamMemory;
  const memory = memoryDraft ?? savedMemory;
  useSettingsDraft('knowledge', memory !== savedMemory);

  async function save(patch: EditableAdminSettings, label: string) {
    setBusy(label);
    setError('');
    setMessage('');
    try {
      const next = await api.updateAdminSettings(patch);
      onOverviewChange(next);
      if (label === 'memory') setMemoryDraft(null);
      setMessage(
        label === 'memory' ? 'Shared memory saved.' : 'Settings saved.',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-4">
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {message && (
        <p role="status" className="text-sm text-status-live">
          {message}
        </p>
      )}

      {shared && (
        <Card>
          <CardHeader className="flex-col gap-1">
            <CardTitle>Shared memory</CardTitle>
            <p className="text-sm text-muted-foreground">
              Built-in agents can draw on this Markdown when answering anyone.
            </p>
          </CardHeader>
          <CardContent className="space-y-3">
            {previewMemory ? (
              <div
                role="region"
                aria-label="Shared memory preview"
                className="rounded-sm border border-border bg-secondary/30 p-3 text-sm"
              >
                <ReactMarkdown
                  remarkPlugins={[parseGfm]}
                  skipHtml
                  disallowedElements={['img']}
                >
                  {memory}
                </ReactMarkdown>
              </div>
            ) : (
              <textarea
                aria-label="Shared memory"
                rows={10}
                maxLength={16_000}
                spellCheck={false}
                value={memory}
                disabled={busy === 'memory'}
                onChange={(event) => setMemoryDraft(event.target.value)}
                className="w-full rounded-sm border border-input bg-background p-3 font-mono text-xs text-foreground focus-visible:border-ring focus-visible:outline-none"
              />
            )}
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setPreviewMemory(!previewMemory)}
              >
                {previewMemory ? 'Edit Markdown' : 'Preview Markdown'}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={busy !== null || memory === savedMemory}
                onClick={() => setMemoryDraft(null)}
              >
                Discard edits
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={
                  busy !== null ||
                  !overview.system.storeUp ||
                  memory.trim() === savedMemory
                }
                onClick={() => void save({ dreamMemory: memory }, 'memory')}
              >
                {busy === 'memory' ? 'Saving…' : 'Save shared memory'}
              </Button>
            </div>
          </CardContent>
        </Card>
      )}
      {models?.fallback && (
        <Card>
          <CardHeader>
            <CardTitle>Primary model fallback</CardTitle>
          </CardHeader>
          <CardContent>
            <ModelSelect
              label="When the primary model is unavailable"
              model={models.fallback}
              autoLabel="Deployment default"
              disabled={disableModels}
              onChange={(fallbackModel) =>
                void save({ fallbackModel }, 'fallbackModel')
              }
            />
          </CardContent>
        </Card>
      )}
      {models && (
        <Card>
          <CardHeader>
            <CardTitle>Session titles</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            <ModelSelect
              label="Title and summary model"
              model={models.titles}
              autoLabel="Auto"
              allowOff
              disabled={disableModels}
              onChange={(titleModel) => void save({ titleModel }, 'titleModel')}
            />
            <p className="text-xs text-muted-foreground">
              Uses up to four cleaned user excerpts. Off stops new titles and
              summaries without removing saved ones.
            </p>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function capLabel(cap: number | null): string {
  return cap === null ? 'no cap' : String(cap);
}

const INPUT_CLASS =
  'w-full rounded-sm border border-input bg-background px-2 py-1.5 font-mono text-xs text-foreground focus-visible:border-ring focus-visible:outline-none';

const MIB = 1024 ** 2;
const GIB = 1024 ** 3;

function fmtSeconds(ms: number | null): string {
  return ms === null ? '—' : `${(ms / 1000).toFixed(1)} s`;
}

function fmtCpu(seconds: number | null): string {
  return seconds === null ? '—' : `${seconds.toFixed(1)} s`;
}

function fmtBytes(bytes: number | null): string {
  if (bytes === null) return '—';
  return bytes >= GIB
    ? `${(bytes / GIB).toFixed(2)} GiB`
    : `${(bytes / MIB).toFixed(1)} MiB`;
}

function shapeEqual(a: SandboxShape, b: SandboxShape): boolean {
  return (
    a.runtime === b.runtime &&
    a.cpuRequest === b.cpuRequest &&
    a.cpuLimit === b.cpuLimit &&
    a.memoryRequest === b.memoryRequest &&
    a.memoryLimit === b.memoryLimit &&
    a.scratchLimit === b.scratchLimit
  );
}

function parseCap(text: string): number | null | undefined {
  const trimmed = text.trim();
  if (trimmed === '') return null;
  const value = Number(trimmed);
  return Number.isInteger(value) && value >= 1 ? value : undefined;
}

function SandboxesTab({
  overview,
  onOverviewChange,
}: {
  readonly overview: AdminOverview;
  onOverviewChange(next: AdminOverview): void;
}) {
  const { settings, sandboxes } = overview;
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [shapeDraft, setShapeDraft] = useState<SandboxShape | null>(null);
  const [poolDraft, setPoolDraft] = useState<string | null | undefined>(
    undefined,
  );
  const [turnCapDraft, setTurnCapDraft] = useState<string | null>(null);
  const [sandboxCapDraft, setSandboxCapDraft] = useState<string | null>(null);

  const shape = shapeDraft ?? settings.sandboxShape;
  const pools = sandboxes.pools ?? [];
  const primaryPool =
    pools.find((pool) => pool.primary)?.name ?? pools[0]?.name ?? '';
  const savedPool = settings.sandboxPool ?? primaryPool;
  const selectedPool =
    poolDraft === undefined ? savedPool : (poolDraft ?? primaryPool);
  const poolDirty = poolDraft !== undefined && selectedPool !== savedPool;
  const turnCapText = turnCapDraft ?? String(settings.turnCap ?? '');
  const sandboxCapText = sandboxCapDraft ?? String(settings.sandboxCap ?? '');
  const turnCap = parseCap(turnCapText);
  const sandboxCap = parseCap(sandboxCapText);
  const capsValid = turnCap !== undefined && sandboxCap !== undefined;
  const capsDirty = turnCapDraft !== null || sandboxCapDraft !== null;
  const shapeDirty = !shapeEqual(shape, settings.sandboxShape);
  useSettingsDraft('workers', poolDirty || capsDirty || shapeDirty);
  const runtimes = sandboxes.runtimes.includes(shape.runtime)
    ? sandboxes.runtimes
    : [shape.runtime, ...sandboxes.runtimes];

  async function save(patch: EditableAdminSettings, label: string) {
    setBusy(label);
    setError('');
    setMessage('');
    try {
      const next = await api.updateAdminSettings(patch);
      onOverviewChange(next);
      if (label === 'shape') setShapeDraft(null);
      if (label === 'pool') setPoolDraft(undefined);
      if (label === 'caps') {
        setTurnCapDraft(null);
        setSandboxCapDraft(null);
      }
      setMessage(
        label === 'shape'
          ? 'Worker shape saved.'
          : label === 'pool'
            ? 'Sandbox pool saved.'
            : 'Caps saved.',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  function setField(patch: Partial<SandboxShape>) {
    setShapeDraft({ ...shape, ...patch });
  }

  function field(
    label: string,
    value: string | null,
    onChange: (next: string) => void,
    placeholder?: string,
  ) {
    return (
      <label className="block text-xs text-muted-foreground">
        {label}
        <input
          type="text"
          value={value ?? ''}
          placeholder={placeholder}
          spellCheck={false}
          disabled={busy !== null}
          onChange={(event) => onChange(event.target.value)}
          className={`mt-1 ${INPUT_CLASS}`}
        />
      </label>
    );
  }

  const nullable = (v: string): string | null => (v.trim() === '' ? null : v);

  return (
    <div className="space-y-4">
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {message && (
        <p role="status" className="text-sm text-status-live">
          {message}
        </p>
      )}

      {pools.length > 0 && (
        <Card>
          <CardHeader className="flex-col gap-1">
            <CardTitle>Sandbox pools</CardTitle>
            <p className="text-sm text-muted-foreground">
              Choose which cluster handles new sandbox leases when an agent does
              not override its pool. Existing sessions stay on their current
              pool until released.
            </p>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex flex-wrap items-end gap-3">
              <label className="block min-w-48 text-xs text-muted-foreground">
                Default pool
                <select
                  aria-label="Default sandbox pool"
                  value={selectedPool}
                  disabled={busy !== null}
                  onChange={(event) => setPoolDraft(event.target.value)}
                  className={`mt-1 ${INPUT_CLASS}`}
                >
                  {pools.map((pool) => (
                    <option key={pool.name} value={pool.name}>
                      {pool.name}
                      {pool.primary ? ' (primary)' : ''}
                    </option>
                  ))}
                </select>
              </label>
              <Button
                type="button"
                size="sm"
                disabled={busy !== null || !poolDirty}
                onClick={() =>
                  void save(
                    {
                      sandboxPool:
                        selectedPool === primaryPool ? null : selectedPool,
                    },
                    'pool',
                  )
                }
              >
                {busy === 'pool' ? 'Saving…' : 'Save pool'}
              </Button>
            </div>
            <table className="w-full text-left font-mono text-xs">
              <thead className="text-muted-foreground">
                <tr>
                  <th className="py-1 font-normal">Pool</th>
                  <th className="py-1 font-normal">Egress cap</th>
                  <th className="py-1 text-right font-normal">Spares</th>
                  <th className="py-1 font-normal">Runtimes</th>
                  <th className="py-1 font-normal">Checkout mirror</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {pools.map((pool) => (
                  <tr key={pool.name}>
                    <td className="py-1">
                      {pool.name}
                      {pool.primary ? ' · primary' : ''}
                    </td>
                    <td className="py-1">
                      {pool.egressBandwidth ?? 'Uncapped'}
                    </td>
                    <td className="py-1 text-right">{pool.spares}</td>
                    <td className="py-1">{pool.runtimes.join(', ')}</td>
                    <td className="py-1 break-all">
                      {pool.mirror ?? 'GitHub directly'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader className="flex-col gap-1">
          <CardTitle>Worker shape</CardTitle>
          <p className="text-sm text-muted-foreground">
            Saving updates the warm pool. Workers assigned to sessions keep
            their current shape.
          </p>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <label className="block text-xs text-muted-foreground">
              Runtime
              <select
                value={shape.runtime}
                disabled={busy !== null}
                onChange={(event) => setField({ runtime: event.target.value })}
                className={`mt-1 ${INPUT_CLASS}`}
              >
                {runtimes.map((runtime) => (
                  <option key={runtime} value={runtime}>
                    {runtime}
                  </option>
                ))}
              </select>
            </label>
            {field('CPU request', shape.cpuRequest, (v) =>
              setField({ cpuRequest: v }),
            )}
            {field(
              'CPU limit (blank = none)',
              shape.cpuLimit,
              (v) => setField({ cpuLimit: nullable(v) }),
              'none',
            )}
            {field('Memory request', shape.memoryRequest, (v) =>
              setField({ memoryRequest: v }),
            )}
            {field('Memory limit', shape.memoryLimit, (v) =>
              setField({ memoryLimit: v }),
            )}
            {field(
              'Scratch limit (blank = none)',
              shape.scratchLimit,
              (v) => setField({ scratchLimit: nullable(v) }),
              'none',
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy !== null}
              onClick={() => setShapeDraft({ ...settings.defaultSandboxShape })}
            >
              Reset to default
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={busy !== null || !shapeDirty}
              onClick={() => void save({ sandboxShape: shape }, 'shape')}
            >
              {busy === 'shape' ? 'Saving…' : 'Save shape'}
            </Button>
          </div>
          <dl className="grid gap-4 sm:grid-cols-2">
            <div>
              <dt className="font-mono text-caption uppercase text-muted-foreground">
                Checkout mirror
              </dt>
              <dd className="mt-0.5 break-all font-mono text-xs">
                {sandboxes.mirror ?? 'GitHub directly'}
              </dd>
            </div>
            <div>
              <dt className="font-mono text-caption uppercase text-muted-foreground">
                Warm workers
              </dt>
              <dd className="mt-0.5 font-mono text-sm">{sandboxes.spares}</dd>
            </div>
          </dl>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex-col gap-1">
          <CardTitle>Caps</CardTitle>
          <p className="text-sm text-muted-foreground">
            Leave blank for no cap.
          </p>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-xs text-muted-foreground">
              Concurrent turns
              <input
                type="number"
                min={1}
                step={1}
                value={turnCapText}
                placeholder="no cap"
                disabled={busy !== null}
                onChange={(event) => setTurnCapDraft(event.target.value)}
                className={`mt-1 ${INPUT_CLASS}`}
              />
            </label>
            <label className="block text-xs text-muted-foreground">
              Concurrent workers
              <input
                type="number"
                min={1}
                step={1}
                value={sandboxCapText}
                placeholder="no cap"
                disabled={busy !== null}
                onChange={(event) => setSandboxCapDraft(event.target.value)}
                className={`mt-1 ${INPUT_CLASS}`}
              />
            </label>
          </div>
          <Button
            type="button"
            size="sm"
            disabled={busy !== null || !capsDirty || !capsValid}
            onClick={() =>
              void save(
                {
                  turnCap: turnCap ?? null,
                  sandboxCap: sandboxCap ?? null,
                },
                'caps',
              )
            }
          >
            {busy === 'caps' ? 'Saving…' : 'Save caps'}
          </Button>
        </CardContent>
      </Card>

      <TurnMeterCard meter={sandboxes.meter} />

      {sandboxes.snapshots && (
        <Card>
          <CardHeader className="flex-col gap-1">
            <CardTitle>Snapshots & persistence</CardTitle>
            <p className="text-sm text-muted-foreground">
              Suspended workspaces stay on local disks. Archives and checkpoints
              are stored separately.
            </p>
          </CardHeader>
          <CardContent>
            <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <div>
                <dt className="font-mono text-caption uppercase text-muted-foreground">
                  PVC storage class
                </dt>
                <dd className="mt-0.5 font-mono text-xs">
                  {sandboxes.snapshots.storageClass ?? 'emptyDir (ephemeral)'}
                </dd>
              </div>
              <div>
                <dt className="font-mono text-caption uppercase text-muted-foreground">
                  PVC sizes
                </dt>
                <dd className="mt-0.5 font-mono text-xs">
                  {sandboxes.snapshots.homeSize} home ·{' '}
                  {sandboxes.snapshots.workspaceSize} workspace
                </dd>
              </div>
              <div>
                <dt className="font-mono text-caption uppercase text-muted-foreground">
                  Snapshot storage bucket
                </dt>
                <dd className="mt-0.5 font-mono text-xs">
                  {sandboxes.snapshots.s3Configured
                    ? (sandboxes.snapshots.s3Bucket ?? 'configured')
                    : 'disabled'}
                </dd>
              </div>
              <div>
                <dt className="font-mono text-caption uppercase text-muted-foreground">
                  Max suspend
                </dt>
                <dd className="mt-0.5 font-mono text-xs">
                  {sandboxes.snapshots.maxSuspendMinutes} min
                </dd>
              </div>
              <div>
                <dt className="font-mono text-caption uppercase text-muted-foreground">
                  Retention
                </dt>
                <dd className="mt-0.5 font-mono text-xs">
                  {sandboxes.snapshots.retentionDays} days ·{' '}
                  {sandboxes.snapshots.maxSnapshotsPerThread}/thread
                </dd>
              </div>
              <div>
                <dt className="font-mono text-caption uppercase text-muted-foreground">
                  Stored archives
                </dt>
                <dd className="mt-0.5 font-mono text-xs">
                  {sandboxes.snapshots.count} ·{' '}
                  {formatBytes(sandboxes.snapshots.totalBytes)}
                </dd>
              </div>
            </dl>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function tally(counts: Record<string, number>): string {
  const entries = Object.entries(counts);
  return entries.length
    ? entries.map(([key, count]) => `${key} ${count}`).join(' · ')
    : 'None';
}

function TurnMeterCard({
  meter,
}: {
  readonly meter: AdminOverview['sandboxes']['meter'];
}) {
  const rows: [string, Quantiles, (n: number | null) => string][] = meter
    ? [
        ['Duration', meter.durationMs, fmtSeconds],
        ['First token', meter.firstTokenMs, fmtSeconds],
        ['Mint', meter.mintMs, fmtSeconds],
        ['Worker CPU', meter.cpuSeconds, fmtCpu],
        ['Peak memory', meter.memoryPeakBytes, fmtBytes],
        ['IO written', meter.ioWriteBytes, fmtBytes],
        ['Network received', meter.netRxBytes, fmtBytes],
        ...(meter.netTxBytes
          ? [
              ['Network sent', meter.netTxBytes, fmtBytes] as [
                string,
                Quantiles,
                (n: number | null) => string,
              ],
            ]
          : []),
      ]
    : [];
  return (
    <Card>
      <CardHeader className="flex-col gap-1">
        <CardTitle>
          Turn meter{meter ? ` (last ${meter.days} days)` : ''}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {!meter || meter.turns === 0 ? (
          <p className="text-sm text-muted-foreground">No turns metered yet</p>
        ) : (
          <>
            <dl className="grid gap-4 sm:grid-cols-2">
              <div>
                <dt className="font-mono text-caption uppercase text-muted-foreground">
                  Turns
                </dt>
                <dd className="mt-0.5 font-mono text-sm">{meter.turns}</dd>
              </div>
              <div>
                <dt className="font-mono text-caption uppercase text-muted-foreground">
                  Cache hit ratio
                </dt>
                <dd className="mt-0.5 font-mono text-sm">
                  {meter.cacheHitRatio === null
                    ? '—'
                    : `${(meter.cacheHitRatio * 100).toFixed(0)}%`}
                </dd>
              </div>
            </dl>
            <table className="w-full text-left font-mono text-xs">
              <thead className="text-muted-foreground">
                <tr>
                  <th className="py-1 font-normal">Metric</th>
                  <th className="py-1 text-right font-normal">p50</th>
                  <th className="py-1 text-right font-normal">p90</th>
                  <th className="py-1 text-right font-normal">max</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {rows.map(([label, q, fmt]) => (
                  <tr key={label}>
                    <td className="py-1">{label}</td>
                    <td className="py-1 text-right">{fmt(q.p50)}</td>
                    <td className="py-1 text-right">{fmt(q.p90)}</td>
                    <td className="py-1 text-right">{fmt(q.max)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <dl className="grid gap-4 sm:grid-cols-2">
              <div>
                <dt className="font-mono text-caption uppercase text-muted-foreground">
                  Sources
                </dt>
                <dd className="mt-0.5 font-mono text-xs">
                  {tally(meter.sources)}
                </dd>
              </div>
              <div>
                <dt className="font-mono text-caption uppercase text-muted-foreground">
                  Shapes
                </dt>
                <dd className="mt-0.5 font-mono text-xs">
                  {tally(meter.shapes)}
                </dd>
              </div>
            </dl>
          </>
        )}
      </CardContent>
    </Card>
  );
}

function SpacesTab({
  saved,
  onSave,
}: {
  saved: string[];
  onSave: (next: AdminOverview) => void;
}) {
  const [draft, setDraft] = useState(saved.join(', '));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const ids = draft.split(',').map((s) => s.trim().replace(/^#/, ''));
  const valid =
    ids.length <= 32 &&
    new Set(ids).size === ids.length &&
    ids.every((id) => id !== 'private' && /^[a-z][a-z0-9-]{0,30}$/.test(id));
  const removed = saved.filter((id) => !ids.includes(id));
  useSettingsDraft('spaces', ids.join(',') !== saved.join(','));
  async function save() {
    setBusy(true);
    setError('');
    try {
      onSave(await api.updateAdminSettings({ spaces: ids }));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card>
      <CardHeader className="items-center gap-3">
        <Octopus className="size-10 text-primary" />
        <div>
          <CardTitle>Spaces</CardTitle>
          <p className="text-sm text-muted-foreground">
            New chats start in Private. Everyone in the household can read chats
            in a shared space.
          </p>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap gap-2">
          <Badge>Private · default</Badge>
          {(valid ? ids : saved).map((id) => (
            <Badge key={id} tone="accent">
              #{id}
            </Badge>
          ))}
        </div>
        <label className="block text-sm font-medium">
          Shared spaces in picker order
          <input
            className="mt-2 block w-full rounded-md border border-border bg-background px-3 py-2 font-mono"
            value={draft}
            disabled={busy}
            onChange={(e) => setDraft(e.target.value)}
          />
        </label>
        <p className="text-xs text-muted-foreground">
          Separate 1–32 unique names with commas. Start with a lowercase letter
          and use up to 31 lowercase letters, digits or hyphens. Private is
          reserved.
        </p>
        {!valid && <p role="alert">Check the space names before saving.</p>}
        {valid && removed.length > 0 && (
          <p>
            Removing {removed.map((id) => `#${id}`).join(', ')} from the pickers
            won’t move or hide existing chats. Links to removed spaces open in
            Private.
          </p>
        )}
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        <Button
          disabled={!valid || busy || ids.join(',') === saved.join(',')}
          onClick={() => void save()}
        >
          {busy ? 'Saving…' : 'Save spaces'}
        </Button>
      </CardContent>
    </Card>
  );
}

function ChannelsTab({
  overview,
  onRefresh,
}: {
  readonly overview: AdminOverview;
  onRefresh(): Promise<void>;
}) {
  const { web, discord } = overview.channels;
  const { system } = overview;

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="items-center justify-between">
          <div>
            <CardTitle>Interfaces and channels</CardTitle>
            <p className="text-sm text-muted-foreground">
              Web UI and Discord bridges.
            </p>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => void onRefresh()}
          >
            Refresh
          </Button>
        </CardHeader>
        <CardContent className="divide-y divide-border">
          <div className="flex items-center justify-between py-2.5 first:pt-0">
            <div>
              <p className="text-sm font-medium">Web UI</p>
              <p className="text-xs text-muted-foreground">
                {web.peopleCount} registered{' '}
                {web.peopleCount === 1 ? 'person' : 'people'} · Browser voice{' '}
                {web.voiceEnabled ? 'on' : 'off'}
              </p>
            </div>
            <StatusPill badge={{ label: 'Primary', tone: 'ok' }} />
          </div>
          <div className="flex items-center justify-between py-2.5">
            <div>
              <p className="text-sm font-medium">Discord</p>
              <p className="text-xs text-muted-foreground">
                {discord.allowedChannels} allowed{' '}
                {discord.allowedChannels === 1 ? 'channel' : 'channels'} · Voice{' '}
                {discord.inCall
                  ? 'in call'
                  : discord.voiceBridgeConnected
                    ? 'connected'
                    : 'offline'}
              </p>
            </div>
            <StatusPill
              badge={
                discord.configured
                  ? { label: 'Channel', tone: 'ok' }
                  : { label: 'Off', tone: 'muted' }
              }
            />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="items-center justify-between">
          <div>
            <CardTitle>System</CardTitle>
            <p className="text-sm text-muted-foreground">
              Runtime configuration and limits.
            </p>
          </div>
          <StatusPill
            badge={
              system.storeUp
                ? { label: 'Database up', tone: 'ok' }
                : { label: 'Database down', tone: 'bad' }
            }
          />
        </CardHeader>
        <CardContent>
          <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <dt className="font-mono text-xs uppercase text-muted-foreground">
                Concurrency
              </dt>
              <dd className="mt-0.5 font-mono text-sm">
                {capLabel(overview.settings.turnCap)} turns ·{' '}
                {capLabel(overview.settings.sandboxCap)} workers
              </dd>
            </div>
            <div>
              <dt className="font-mono text-xs uppercase text-muted-foreground">
                Turn timeout
              </dt>
              <dd className="mt-0.5 font-mono text-sm">
                {system.turnMinutes} minutes
              </dd>
            </div>
          </dl>
        </CardContent>
      </Card>
    </div>
  );
}

function GuardrailsEditor() {
  const [state, setState] = useState<GuardrailsState | null>(null);
  const [draft, setDraft] = useState('');
  const [fields, setFields] = useState({ core: '', vault: '' });
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  const accept = useCallback((next: GuardrailsState) => {
    setState(next);
    setDraft(next.text ?? next.defaultText);
    setFields({
      core: next.policy?.core ?? next.policyDefaults?.core ?? '',
      vault: next.policy?.vault ?? next.policyDefaults?.vault ?? '',
    });
    setConflict(false);
  }, []);
  const reload = useCallback(async () => {
    setBusy(true);
    setError('');
    try {
      accept(await api.guardrails());
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }, [accept]);
  useEffect(() => {
    void reload();
  }, [reload]);

  async function save(change: GuardrailsChange) {
    setBusy(true);
    setError('');
    try {
      accept(await api.changeGuardrails(change));
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) setConflict(true);
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }
  const defaults = state?.policyDefaults;
  const text = draft.trim() === state?.defaultText ? null : draft.trim();
  const policy = defaults
    ? {
        core: fields.core.trim() === defaults.core ? null : fields.core.trim(),
        vault:
          fields.vault.trim() === defaults.vault ? null : fields.vault.trim(),
      }
    : undefined;
  const changed =
    text !== state?.text ||
    (policy?.core ?? null) !== (state?.policy?.core ?? null) ||
    (policy?.vault ?? null) !== (state?.policy?.vault ?? null);
  useSettingsDraft('policies', !!state && changed);
  const custom = state?.text != null || state?.policy != null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Global agent guardrails</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-sm text-muted-foreground">
          Standing prompt guidance for agents. Editing this text does not grant
          tools or runtime access.
        </p>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {(!state || conflict) && (
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => void reload()}
          >
            {conflict
              ? 'Reload and discard draft'
              : busy
                ? 'Loading…'
                : 'Retry'}
          </Button>
        )}
        {state && (
          <>
            <label className="grid gap-1 text-sm">
              Global policy ·{' '}
              {custom ? `revision ${state.revision}` : 'Using source defaults'}
              <textarea
                className="w-full rounded-md border bg-background p-2"
                rows={8}
                maxLength={16000}
                disabled={busy}
                placeholder="Enter replacement guardrails"
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
              />
            </label>
            {defaults &&
              (['core', 'vault'] as const).map((key) => (
                <label key={key} className="grid gap-1 text-sm">
                  {key === 'core'
                    ? 'Core guidance · all agents'
                    : '1Password guidance · vault grant only'}
                  <textarea
                    className="w-full rounded-md border bg-background p-2"
                    rows={key === 'core' ? 10 : 6}
                    maxLength={16000}
                    disabled={busy}
                    value={fields[key]}
                    onChange={(event) =>
                      setFields({ ...fields, [key]: event.target.value })
                    }
                  />
                </label>
              ))}
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                disabled={
                  busy ||
                  conflict ||
                  !draft.trim() ||
                  !changed ||
                  policy?.core === '' ||
                  policy?.vault === ''
                }
                onClick={() =>
                  void save({
                    expectedRevision: state.revision,
                    text,
                    ...(policy
                      ? { policy: policy.core || policy.vault ? policy : null }
                      : {}),
                  })
                }
              >
                Save guardrails
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={busy || conflict || !custom}
                onClick={() =>
                  void save({
                    expectedRevision: state.revision,
                    text: null,
                    ...(defaults ? { policy: null } : {}),
                  })
                }
              >
                Restore source defaults
              </Button>
            </div>
            {state.history.length > 0 && (
              <details>
                <summary className="cursor-pointer text-sm font-medium">
                  Revision history
                </summary>
                <ul className="mt-2 space-y-2">
                  {state.history.map((entry) => (
                    <li
                      key={entry.revision}
                      className="space-y-2 rounded-md border p-2 text-sm"
                    >
                      <p>
                        Revision {entry.revision} · {entry.actor} ·{' '}
                        {new Date(entry.at).toLocaleString()}
                        {entry.rollbackTo !== undefined &&
                          ` · rolled back to revision ${entry.rollbackTo}`}
                      </p>
                      <details>
                        <summary>View policy</summary>
                        <p className="whitespace-pre-wrap break-words">
                          {entry.text ?? 'Source defaults'}
                          {entry.policy?.core &&
                            `\n\nCore guidance\n${entry.policy.core}`}
                          {entry.policy?.vault &&
                            `\n\n1Password guidance\n${entry.policy.vault}`}
                        </p>
                      </details>
                      {entry.revision !== state.revision && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={busy || conflict}
                          onClick={() =>
                            void save({
                              expectedRevision: state.revision,
                              rollbackTo: entry.revision,
                            })
                          }
                        >
                          Roll back to revision {entry.revision}
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
