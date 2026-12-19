import { resolveSprite } from '@repo/agent-sprites/recipe';
import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from 'react';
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
import { Connectors } from './connectors.tsx';
import { IdentityEditor } from './identity-editor.tsx';
import {
  codexBadge,
  formatTimestamp,
  routeSummary,
  type StatusBadge,
} from './lib/admin.ts';
import { ApiError, api } from './lib/api.ts';
import { Drafts } from './lib/drafts.ts';
import { formatBytes } from './lib/format-bytes.ts';
import { publishMateMe, useSessionSnapshot } from './lib/sessions-store.ts';
import { defaultSpaces } from './lib/spaces.ts';
import type {
  AdminOverview,
  CodexSnapshot,
  EditableAdminSettings,
  GuardrailsChange,
  GuardrailsState,
  Me,
  ModelControl,
  PrincipalLimitEntry,
  PrincipalLimitOverride,
  ProfileLimitEntry,
  ProfileLimitOverride,
  Quantiles,
  SandboxShape,
} from './lib/types.ts';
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

const INSTRUCTIONS_LIMIT = 2_000;
const VOICE_PROMPT_LIMIT = 8_000;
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
  const { me: snapshot } = useSessionSnapshot();
  const me =
    loadedMe && snapshot?.person.id === loadedMe.person.id
      ? snapshot
      : loadedMe;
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
      const forbidden = error instanceof ApiError && error.status === 403;
      setLoadError({
        forbidden,
        message: forbidden
          ? 'You are not on mate’s household list.'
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
  const privileged = metadata?.group === 'Chat administration';
  const needsOverview = adminAllowed && privileged;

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
    page === 'channels' &&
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

  const drafts = useMemo(
    () => new Drafts(me?.person.id ?? 'mate'),
    [me?.person.id],
  );

  if (!metadata || metadata.group === 'Platform administration') {
    return (
      <ErrorState
        title="Settings page not found"
        message="Choose a page from Settings."
      />
    );
  }
  const { label: title, description } = metadata;
  const denied = privileged && me !== null && !adminAllowed;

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
          canManageLimits={adminAllowed}
          onNavigate={onNavigate}
        />
      )}
      {denied ? (
        <ErrorState
          title="No access"
          message="You don’t have access to this settings page."
        />
      ) : loadError ? (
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
            {!memberView && (
              <PersonalAvatar
                me={me}
                onSaved={(next) => {
                  setMe(next);
                  publishMateMe(next);
                }}
              />
            )}
            {!memberView && me.personalProfile && (
              <IdentityEditor
                onSaved={(name) => {
                  if (!me.personalProfile) return;
                  const next = {
                    ...me,
                    personalProfile: { ...me.personalProfile, name },
                  };
                  setMe(next);
                  publishMateMe(next);
                }}
              />
            )}
            <PersonalInstructions drafts={drafts} />
          </VisitedPage>
          <VisitedPage active={page === 'memory'}>
            <ScopedMemory
              key={String(policyAllowed)}
              profiles={me.profiles.filter((id) => !me.teamTargets?.[id])}
              superAdmin={policyAllowed}
            />
          </VisitedPage>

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
                  <Connectors />
                  {overview && (
                    <>
                      <ConnectionsTab
                        canManageAgents={me.canManageAgents === true}
                        overview={overview}
                        onCodexChange={updateCodex}
                        onRefresh={loadOverview}
                      />
                      <ChannelsTab
                        overview={overview}
                        onRefresh={loadOverview}
                      />
                    </>
                  )}
                </div>
              </VisitedPage>
              <VisitedPage active={page === 'controls'}>
                <div className="space-y-4">
                  {overview && (
                    <ControlsTab
                      overview={overview}
                      onOverviewChange={setOverview}
                    />
                  )}
                  {policyAllowed && <GuardrailsEditor />}
                </div>
              </VisitedPage>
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
                        const next = {
                          ...me,
                          rexRegistry: { ...me.rexRegistry, rows },
                        };
                        setMe(next);
                        publishMateMe(next);
                      }}
                    />
                  )}
                </div>
              </VisitedPage>
              {overview && (
                <>
                  <VisitedPage active={page === 'spaces'}>
                    <SpacesTab
                      saved={overview.settings.spaces ?? defaultSpaces}
                      onSave={(next) => {
                        setOverview(next);
                        const updated = {
                          ...me,
                          spaces: next.settings.spaces ?? defaultSpaces,
                        };
                        setMe(updated);
                        publishMateMe(updated);
                      }}
                    />
                  </VisitedPage>
                  <VisitedPage active={page === 'limits'}>
                    <LimitsTab
                      owner={me.person.owner === true}
                      overview={overview}
                      onOverviewChange={(next) => {
                        setOverview(next);
                        void loadMe();
                      }}
                    />
                  </VisitedPage>
                </>
              )}
            </>
          )}
        </div>
      )}
    </section>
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
function PersonalInstructions({ drafts }: { readonly drafts: Drafts }) {
  const [saved, setSaved] = useState<string | null>(null);
  const [draft, setDraft] = useState(() => drafts.read('instructions') ?? '');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState('');
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let active = true;
    setError('');
    void api.instructions().then(
      ({ text }) => {
        if (!active) return;
        setSaved(text);
        setDraft(drafts.read('instructions') ?? text);
      },
      (err: Error) => {
        if (active) setError(err.message);
      },
    );
    return () => {
      active = false;
    };
  }, [reload, drafts]);

  async function saveInstructions() {
    setSaving(true);
    setStatus('');
    setError('');
    try {
      const { text } = await api.saveInstructions(draft);
      drafts.sent('instructions', draft);
      setSaved(text);
      setDraft(text);
      setStatus(text ? 'Instructions saved.' : 'Instructions cleared.');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card>
      <CardHeader className="flex-col gap-1">
        <CardTitle>Personal instructions</CardTitle>
        <p className="text-sm text-muted-foreground">
          Set preferences for how Crew responds in personal web chats, linked
          Discord and Slack conversations, and private voice calls. These
          instructions don’t apply to named agents, change admin policy, or
          grant tool access.
        </p>
      </CardHeader>
      <CardContent>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void saveInstructions();
          }}
          className="space-y-3"
        >
          <textarea
            aria-label="Personal instructions"
            value={draft}
            maxLength={INSTRUCTIONS_LIMIT}
            disabled={saved === null || saving}
            rows={5}
            placeholder="Lead with the outcome. Use Atlantic time. Keep spoken updates short."
            onChange={(event) => {
              drafts.write('instructions', event.target.value);
              setDraft(event.target.value);
              setStatus('');
            }}
            className="w-full rounded-sm border border-input bg-background p-3 text-sm text-foreground focus-visible:border-ring focus-visible:outline-none disabled:opacity-50"
          />
          <div className="flex items-center justify-between font-mono text-xs text-muted-foreground">
            <span role="status">
              {status || (saved === null && !error ? 'Loading…' : '')}
            </span>
            <span>
              {draft.length.toLocaleString()} /{' '}
              {INSTRUCTIONS_LIMIT.toLocaleString()}
            </span>
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {saved === null && error && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setReload((n) => n + 1)}
              >
                Retry
              </Button>
            )}
            <Button
              type="submit"
              size="sm"
              disabled={saving || saved === null || draft.trim() === saved}
            >
              {saving ? 'Saving…' : 'Save prompt'}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

function AccountDetails({
  me,
  principal,
  owner,
  canManageLimits,
  onNavigate,
}: {
  readonly me: Me | null;
  readonly principal: Principal | undefined;
  readonly owner: boolean;
  readonly canManageLimits: boolean;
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
                  <dd className="mt-0.5 font-mono text-sm">
                    {me.unlimited || me.dailyTurns === null
                      ? `${me.turnsToday} · Unlimited`
                      : me.dailyTurns !== undefined
                        ? `${me.turnsToday} / ${me.dailyTurns}`
                        : `${me.turnsToday}`}
                  </dd>
                </div>
              )}
              {me.turnsPerThread !== undefined && (
                <div>
                  <dt className="font-mono text-xs uppercase text-muted-foreground">
                    Turns per thread
                  </dt>
                  <dd className="mt-0.5 font-mono text-sm">
                    {me.unlimited || me.turnsPerThread === null
                      ? 'Unlimited'
                      : me.turnsPerThread}
                  </dd>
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
        <div className="flex flex-wrap gap-2">
          <SettingsLink path="/settings/mate" onNavigate={onNavigate}>
            Personal Chat
          </SettingsLink>
          <SettingsLink path="/settings/memory" onNavigate={onNavigate}>
            Memory
          </SettingsLink>
          {canManageLimits && (
            <SettingsLink path="/settings/limits" onNavigate={onNavigate}>
              People & Access
            </SettingsLink>
          )}
        </div>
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
    <Button asChild size="sm" variant="outline">
      <a
        href={`#${path}`}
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

type PrincipalDraft = {
  unlimited: boolean;
  dailyTurns: string;
  turnsPerThread: string | null;
  agents: string[];
  superAdmin: boolean;
};

type ProfileDraft = {
  turnsPerThread: string;
  turnsPerDay: string;
};

const LIMIT_MAX = 100_000;

function parseLimitField(
  raw: string,
  min: number,
  label: string,
): { ok: true; value: number | null } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (trimmed === '') return { ok: true, value: null };
  if (!/^\d+$/.test(trimmed)) {
    return { ok: false, error: `${label} must be a whole number or blank.` };
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < min || value > LIMIT_MAX) {
    return {
      ok: false,
      error: `${label} must be between ${min} and ${LIMIT_MAX.toLocaleString()}.`,
    };
  }
  return { ok: true, value };
}

function initialPrincipalDraft(entry: PrincipalLimitEntry): PrincipalDraft {
  return {
    unlimited: entry.superAdmin || entry.unlimited,
    dailyTurns:
      entry.override?.dailyTurns === null
        ? ''
        : String(entry.override?.dailyTurns ?? entry.defaultDailyTurns),
    turnsPerThread:
      entry.override?.turnsPerThread === null
        ? null
        : String(entry.override?.turnsPerThread ?? ''),
    agents: entry.agentGrants ?? [],
    superAdmin: entry.superAdmin,
  };
}

function defaultPrincipalDraft(
  entry: PrincipalLimitEntry,
  owner: boolean,
): PrincipalDraft {
  const saved = initialPrincipalDraft(entry);
  return {
    ...(entry.superAdmin
      ? saved
      : {
          unlimited: false,
          dailyTurns: String(entry.defaultDailyTurns),
          turnsPerThread: '',
        }),
    agents: owner ? [] : saved.agents,
    superAdmin: saved.superAdmin,
  };
}

function principalLimitsChanged(
  draft: PrincipalDraft,
  saved: PrincipalDraft,
): boolean {
  return (
    draft.unlimited !== saved.unlimited ||
    draft.dailyTurns.trim() !== saved.dailyTurns ||
    (draft.turnsPerThread?.trim() ?? null) !== saved.turnsPerThread
  );
}

function buildPrincipalMap(
  entries: readonly PrincipalLimitEntry[],
  drafts: Record<string, PrincipalDraft>,
):
  | { ok: true; value: Record<string, PrincipalLimitOverride> }
  | { ok: false; error: string } {
  const result: Record<string, PrincipalLimitOverride> = {};
  for (const entry of entries) {
    const saved = initialPrincipalDraft(entry);
    const draft = drafts[entry.id] ?? saved;
    const override: PrincipalLimitOverride = { ...entry.override };
    if (draft.superAdmin !== entry.superAdmin)
      override.superAdmin = draft.superAdmin;
    if (!entry.superAdmin) {
      if (draft.unlimited !== saved.unlimited) {
        if (draft.unlimited) override.unlimited = true;
        else delete override.unlimited;
      }
      if (draft.dailyTurns.trim() !== saved.dailyTurns) {
        const daily = parseLimitField(
          draft.dailyTurns,
          0,
          `${entry.name} daily turns`,
        );
        if (!daily.ok) return daily;
        if (daily.value === null || daily.value === entry.defaultDailyTurns)
          delete override.dailyTurns;
        else override.dailyTurns = daily.value;
      }
      if (
        draft.turnsPerThread !== null &&
        draft.turnsPerThread.trim() !== saved.turnsPerThread
      ) {
        const thread = parseLimitField(
          draft.turnsPerThread,
          1,
          `${entry.name} turns per thread`,
        );
        if (!thread.ok) return thread;
        if (thread.value === null) delete override.turnsPerThread;
        else override.turnsPerThread = thread.value;
      }
    }
    if (Object.keys(override).length > 0) {
      result[entry.id] = override;
    }
  }
  return { ok: true, value: result };
}

function initialProfileDraft(entry: ProfileLimitEntry): ProfileDraft {
  return {
    turnsPerThread:
      entry.turnsPerThread === null ? '' : String(entry.turnsPerThread),
    turnsPerDay: entry.turnsPerDay === null ? '' : String(entry.turnsPerDay),
  };
}

function defaultProfileDraft(entry: ProfileLimitEntry): ProfileDraft {
  return {
    turnsPerThread:
      entry.defaultTurnsPerThread === null
        ? ''
        : String(entry.defaultTurnsPerThread),
    turnsPerDay:
      entry.defaultTurnsPerDay === null ? '' : String(entry.defaultTurnsPerDay),
  };
}

function buildProfileMap(
  entries: readonly ProfileLimitEntry[],
  drafts: Record<string, ProfileDraft>,
):
  | { ok: true; value: Record<string, ProfileLimitOverride> }
  | { ok: false; error: string } {
  const result: Record<string, ProfileLimitOverride> = {};
  for (const entry of entries) {
    const saved = initialProfileDraft(entry);
    const draft = drafts[entry.id] ?? saved;
    const override: ProfileLimitOverride = { ...entry.override };
    if (draft.turnsPerThread.trim() !== saved.turnsPerThread) {
      const thread = parseLimitField(
        draft.turnsPerThread,
        1,
        `${entry.id} turns per thread`,
      );
      if (!thread.ok) return thread;
      if (thread.value === entry.defaultTurnsPerThread)
        delete override.turnsPerThread;
      else override.turnsPerThread = thread.value;
    }
    if (draft.turnsPerDay.trim() !== saved.turnsPerDay) {
      const day = parseLimitField(
        draft.turnsPerDay,
        0,
        `${entry.id} turns per day`,
      );
      if (!day.ok) return day;
      if (day.value === entry.defaultTurnsPerDay) delete override.turnsPerDay;
      else override.turnsPerDay = day.value;
    }
    if (Object.keys(override).length > 0) {
      result[entry.id] = override;
    }
  }
  return { ok: true, value: result };
}

function isProfileCustomized(
  entry: ProfileLimitEntry,
  draft: ProfileDraft,
): boolean {
  const base = defaultProfileDraft(entry);
  return (
    draft.turnsPerThread.trim() !== base.turnsPerThread ||
    draft.turnsPerDay.trim() !== base.turnsPerDay
  );
}

function LimitsTab({
  owner,
  overview,
  onOverviewChange,
}: {
  owner: boolean;
  readonly overview: AdminOverview;
  onOverviewChange(next: AdminOverview): void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  const savedThreadCap =
    overview.settings.maxTurnsPerThread === null ||
    overview.settings.maxTurnsPerThread === undefined
      ? ''
      : String(overview.settings.maxTurnsPerThread);
  const savedDayCap =
    overview.settings.maxTurnsPerDay === null ||
    overview.settings.maxTurnsPerDay === undefined
      ? ''
      : String(overview.settings.maxTurnsPerDay);

  const [sessionThreadDraft, setSessionThreadDraft] = useState<string | null>(
    null,
  );
  const [sessionDayDraft, setSessionDayDraft] = useState<string | null>(null);
  const [principalDrafts, setPrincipalDrafts] = useState<Record<
    string,
    Partial<PrincipalDraft>
  > | null>(null);
  const [profileDrafts, setProfileDrafts] = useState<Record<
    string,
    Partial<ProfileDraft>
  > | null>(null);

  const sessionThreadValue = sessionThreadDraft ?? savedThreadCap;
  const sessionDayValue = sessionDayDraft ?? savedDayCap;
  const principals = overview.limits?.principals ?? [];
  const profiles = overview.limits?.profiles ?? [];
  const profileName = (entry: ProfileLimitEntry) =>
    entry.personalChat ? 'Personal chat' : (entry.displayName ?? entry.id);

  const activePrincipals = useMemo(
    () =>
      Object.fromEntries(
        principals.map((entry) => {
          const saved = initialPrincipalDraft(entry);
          const draft = principalDrafts?.[entry.id];
          return [entry.id, { ...saved, ...draft }];
        }),
      ),
    [principals, principalDrafts],
  );

  const activeProfiles = useMemo(
    () =>
      Object.fromEntries(
        profiles.map((entry) => [
          entry.id,
          {
            ...initialProfileDraft(entry),
            ...profileDrafts?.[entry.id],
          },
        ]),
      ),
    [profiles, profileDrafts],
  );

  const sessionDirty =
    sessionThreadValue.trim() !== savedThreadCap ||
    sessionDayValue.trim() !== savedDayCap;

  const principalCapsDirty = principals.some((entry) => {
    const draft = activePrincipals[entry.id];
    return (
      draft !== undefined &&
      (draft.superAdmin !== entry.superAdmin ||
        (!entry.superAdmin &&
          principalLimitsChanged(draft, initialPrincipalDraft(entry))))
    );
  });
  const assignmentsChanged =
    owner &&
    principals.some(
      (entry) =>
        JSON.stringify(activePrincipals[entry.id]?.agents) !==
        JSON.stringify(entry.agentGrants ?? []),
    );
  const principalsDirty = principalCapsDirty || assignmentsChanged;

  const profilesDirty = profiles.some((entry) => {
    const draft = activeProfiles[entry.id];
    const saved = initialProfileDraft(entry);
    return (
      draft !== undefined &&
      (draft.turnsPerThread.trim() !== saved.turnsPerThread ||
        draft.turnsPerDay.trim() !== saved.turnsPerDay)
    );
  });

  async function savePatch(
    patch: EditableAdminSettings,
    label: string,
    successMessage: string,
  ) {
    setBusy(label);
    setError('');
    setMessage('');
    try {
      const next = await api.updateAdminSettings(patch);
      onOverviewChange(next);
      if (label === 'session') {
        setSessionThreadDraft(null);
        setSessionDayDraft(null);
      } else if (label === 'principals') {
        setPrincipalDrafts(null);
      } else if (label === 'profiles') {
        setProfileDrafts(null);
      }
      setMessage(successMessage);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  function submitSessionLimits() {
    const threadParsed = parseLimitField(
      sessionThreadValue,
      1,
      'Turns per thread',
    );
    if (!threadParsed.ok) {
      setError(threadParsed.error);
      return;
    }
    const dayParsed = parseLimitField(
      sessionDayValue,
      0,
      'Global daily interactive turns',
    );
    if (!dayParsed.ok) {
      setError(dayParsed.error);
      return;
    }
    void savePatch(
      {
        maxTurnsPerThread: threadParsed.value,
        maxTurnsPerDay: dayParsed.value,
      },
      'session',
      'Session limits saved.',
    );
  }

  function submitPrincipalLimits() {
    const built = principalCapsDirty
      ? buildPrincipalMap(principals, activePrincipals)
      : null;
    if (built && !built.ok) {
      setError(built.error);
      return;
    }
    const agentGrants = Object.fromEntries(
      principals.map((e) => [e.id, activePrincipals[e.id]?.agents ?? []]),
    );
    void savePatch(
      {
        ...(built ? { principalLimits: built.value } : {}),
        ...(assignmentsChanged ? { agentGrants } : {}),
      },
      'principals',
      'People & Access saved.',
    );
  }

  function submitProfileLimits() {
    const built = buildProfileMap(profiles, activeProfiles);
    if (!built.ok) {
      setError(built.error);
      return;
    }
    void savePatch(
      { profileLimits: built.value },
      'profiles',
      'Agent limits saved.',
    );
  }

  function updatePrincipal(id: string, patch: Partial<PrincipalDraft>) {
    setPrincipalDrafts((prev) => ({
      ...prev,
      [id]: { ...prev?.[id], ...patch },
    }));
  }

  function updateProfile(id: string, patch: Partial<ProfileDraft>) {
    setProfileDrafts((prev) => ({
      ...prev,
      [id]: { ...prev?.[id], ...patch },
    }));
  }

  return (
    <div className="space-y-4">
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {message && (
        <p
          role="status"
          className="text-sm text-emerald-600 dark:text-emerald-400"
        >
          {message}
        </p>
      )}

      <Card>
        <CardHeader className="flex-col gap-1">
          <CardTitle>Session defaults</CardTitle>
          <p className="text-sm text-muted-foreground">
            Default turn limits across threads and interactive sessions. Leave a
            field blank for unlimited.
          </p>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label
                htmlFor="mate-max-turns-per-thread"
                className="block font-mono text-xs uppercase text-muted-foreground"
              >
                Default turns per thread
              </label>
              <div className="flex items-center gap-2">
                <input
                  id="mate-max-turns-per-thread"
                  aria-label="Default turns per thread"
                  type="number"
                  min={1}
                  max={LIMIT_MAX}
                  placeholder="Unlimited"
                  value={sessionThreadValue}
                  disabled={busy === 'session'}
                  onChange={(event) =>
                    setSessionThreadDraft(event.target.value)
                  }
                  className="w-full rounded-sm border border-input bg-background px-3 py-1.5 font-mono text-sm text-foreground focus-visible:border-ring focus-visible:outline-none disabled:opacity-50"
                />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy !== null || sessionThreadValue === ''}
                  onClick={() => setSessionThreadDraft('')}
                >
                  Unlimited
                </Button>
              </div>
              {overview.settings.defaultMaxTurnsPerThread !== undefined && (
                <p className="font-mono text-xs text-muted-foreground">
                  Process default: {overview.settings.defaultMaxTurnsPerThread}
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="mate-max-turns-per-day"
                className="block font-mono text-xs uppercase text-muted-foreground"
              >
                Global interactive turns (24h rolling)
              </label>
              <div className="flex items-center gap-2">
                <input
                  id="mate-max-turns-per-day"
                  aria-label="Global interactive turns"
                  type="number"
                  min={0}
                  max={LIMIT_MAX}
                  placeholder="Unlimited"
                  value={sessionDayValue}
                  disabled={busy === 'session'}
                  onChange={(event) => setSessionDayDraft(event.target.value)}
                  className="w-full rounded-sm border border-input bg-background px-3 py-1.5 font-mono text-sm text-foreground focus-visible:border-ring focus-visible:outline-none disabled:opacity-50"
                />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy !== null || sessionDayValue === ''}
                  onClick={() => setSessionDayDraft('')}
                >
                  Unlimited
                </Button>
              </div>
              {overview.settings.defaultMaxTurnsPerDay !== undefined && (
                <p className="font-mono text-xs text-muted-foreground">
                  Process default: {overview.settings.defaultMaxTurnsPerDay}
                </p>
              )}
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              disabled={
                busy !== null || !overview.system.storeUp || !sessionDirty
              }
              onClick={submitSessionLimits}
            >
              {busy === 'session' ? 'Saving…' : 'Save session limits'}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy !== null || !sessionDirty}
              onClick={() => {
                setSessionThreadDraft(null);
                setSessionDayDraft(null);
              }}
            >
              Discard edits
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex-col gap-1">
          <CardTitle>People & Access</CardTitle>
          <p className="text-sm text-muted-foreground">
            Per-person allowances across web, Discord, Slack, and passkey
            sessions.
          </p>
        </CardHeader>
        <CardContent className="space-y-4">
          {principals.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No household members registered.
            </p>
          ) : (
            <div className="divide-y divide-border">
              {principals.map((entry) => {
                const draft =
                  activePrincipals[entry.id] ?? initialPrincipalDraft(entry);
                const defaults = defaultPrincipalDraft(entry, owner);
                const customized =
                  principalLimitsChanged(draft, defaults) ||
                  draft.agents.length > 0 ||
                  draft.superAdmin !== entry.superAdmin;
                return (
                  <div
                    key={entry.id}
                    className="space-y-3 py-3 first:pt-0 last:pb-0"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-medium">
                            {entry.name}
                          </span>
                          <span className="font-mono text-xs text-muted-foreground">
                            @{entry.id}
                          </span>
                          <Badge tone={entry.owner ? 'success' : 'idle'}>
                            {entry.owner
                              ? 'Owner'
                              : draft.superAdmin
                                ? 'Superadmin'
                                : entry.admin
                                  ? 'Manager'
                                  : 'User'}
                          </Badge>
                          {draft.unlimited && (
                            <Badge tone="accent">Unlimited</Badge>
                          )}
                        </div>
                        <p className="mt-0.5 font-mono text-xs text-muted-foreground">
                          {entry.logins.join(', ')} ·{' '}
                          {draft.unlimited || entry.dailyTurns === null
                            ? `${entry.turnsToday} turns today (unlimited)`
                            : `${entry.turnsToday} / ${entry.dailyTurns} turns today`}
                        </p>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={busy !== null || !customized}
                        onClick={() => updatePrincipal(entry.id, defaults)}
                      >
                        Reset
                      </Button>
                    </div>

                    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                      <fieldset className="col-span-full space-y-2 text-sm">
                        <legend>Access</legend>
                        <label>
                          <input
                            type="checkbox"
                            aria-label={`${entry.name}: superadmin`}
                            checked={draft.superAdmin}
                            disabled={!owner || entry.owner || busy !== null}
                            onChange={(e) =>
                              updatePrincipal(entry.id, {
                                superAdmin: e.target.checked,
                              })
                            }
                          />{' '}
                          Superadmin
                        </label>
                        <p>
                          {draft.superAdmin
                            ? 'All agents, management and settings. No usage limits.'
                            : 'Personal assistant' +
                              (entry.admin ? ' and management' : '') +
                              '. Select additional agents below.'}
                        </p>
                        {profiles
                          .filter(
                            (a) => a.mode === 'interactive' && !a.personalChat,
                          )
                          .map((a) => (
                            <label
                              key={a.id}
                              className="mr-4 inline-flex items-center gap-2"
                            >
                              <input
                                type="checkbox"
                                disabled={
                                  !owner || draft.superAdmin || busy !== null
                                }
                                aria-label={`${entry.name}: ${profileName(a)}`}
                                checked={
                                  draft.superAdmin ||
                                  draft.agents.includes(a.id)
                                }
                                onChange={(e) =>
                                  updatePrincipal(entry.id, {
                                    agents: e.target.checked
                                      ? [...draft.agents, a.id]
                                      : draft.agents.filter(
                                          (id) => id !== a.id,
                                        ),
                                  })
                                }
                              />
                              {profileName(a)}
                            </label>
                          ))}
                      </fieldset>
                      <label className="flex items-center gap-2 text-xs text-foreground">
                        <input
                          type="checkbox"
                          aria-label={`${entry.name} unlimited`}
                          checked={draft.unlimited}
                          disabled={busy === 'principals' || entry.superAdmin}
                          onChange={(event) =>
                            updatePrincipal(entry.id, {
                              unlimited: event.target.checked,
                            })
                          }
                          className="size-4 accent-primary"
                        />
                        Unlimited turns
                      </label>

                      <div className="space-y-1">
                        <label
                          htmlFor={`principal-${entry.id}-daily`}
                          className="block font-mono text-xs uppercase text-muted-foreground"
                        >
                          Daily turns (UTC)
                        </label>
                        <input
                          id={`principal-${entry.id}-daily`}
                          aria-label={`${entry.name} daily turns`}
                          type="number"
                          min={0}
                          max={LIMIT_MAX}
                          placeholder={
                            draft.unlimited
                              ? 'Unlimited'
                              : String(entry.defaultDailyTurns)
                          }
                          value={draft.unlimited ? '' : draft.dailyTurns}
                          disabled={busy === 'principals' || draft.unlimited}
                          onChange={(event) =>
                            updatePrincipal(entry.id, {
                              dailyTurns: event.target.value,
                            })
                          }
                          className="w-full rounded-sm border border-input bg-background px-2.5 py-1 font-mono text-xs text-foreground focus-visible:border-ring focus-visible:outline-none disabled:opacity-50"
                        />
                      </div>

                      <div className="space-y-1">
                        <label
                          htmlFor={`principal-${entry.id}-thread`}
                          className="block font-mono text-xs uppercase text-muted-foreground"
                        >
                          Turns per thread
                        </label>
                        <input
                          id={`principal-${entry.id}-thread`}
                          aria-label={`${entry.name} turns per thread`}
                          type="number"
                          min={1}
                          max={LIMIT_MAX}
                          placeholder={
                            draft.unlimited || draft.turnsPerThread === null
                              ? 'Unlimited'
                              : 'Inherit'
                          }
                          value={
                            draft.unlimited ? '' : (draft.turnsPerThread ?? '')
                          }
                          disabled={busy === 'principals' || draft.unlimited}
                          onChange={(event) =>
                            updatePrincipal(entry.id, {
                              turnsPerThread: event.target.value,
                            })
                          }
                          className="w-full rounded-sm border border-input bg-background px-2.5 py-1 font-mono text-xs text-foreground focus-visible:border-ring focus-visible:outline-none disabled:opacity-50"
                        />
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {principals.length > 0 && (
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                disabled={
                  busy !== null || !overview.system.storeUp || !principalsDirty
                }
                onClick={submitPrincipalLimits}
              >
                {busy === 'principals' ? 'Saving…' : 'Save access and limits'}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={busy !== null || !principalsDirty}
                onClick={() => setPrincipalDrafts(null)}
              >
                Discard edits
              </Button>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex-col gap-1">
          <CardTitle>Agent budgets</CardTitle>
          <p className="text-sm text-muted-foreground">
            Per-agent thread and daily budgets. Leave blank for unlimited (or
            session default when Reset), or click Reset to restore the agent
            default.
          </p>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="divide-y divide-border">
            {profiles.map((entry) => {
              const draft =
                activeProfiles[entry.id] ?? initialProfileDraft(entry);
              const customized = isProfileCustomized(entry, draft);
              return (
                <div
                  key={entry.id}
                  className="grid items-end gap-3 py-3 first:pt-0 last:pb-0 sm:grid-cols-[minmax(0,1fr)_150px_150px_auto]"
                >
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-sm font-medium">
                        {profileName(entry)}
                      </span>
                      <Badge tone="idle">{entry.mode}</Badge>
                    </div>
                    <p className="mt-0.5 font-mono text-xs text-muted-foreground">
                      Defaults:{' '}
                      {entry.defaultTurnsPerThread ?? 'session default'} /
                      thread · {entry.defaultTurnsPerDay ?? 'unlimited'} / day
                    </p>
                  </div>

                  <div className="space-y-1">
                    <label
                      htmlFor={`profile-${entry.id}-thread`}
                      className="block font-mono text-xs uppercase text-muted-foreground"
                    >
                      Turns / thread
                    </label>
                    <input
                      id={`profile-${entry.id}-thread`}
                      aria-label={`${entry.id} turns per thread`}
                      type="number"
                      min={1}
                      max={LIMIT_MAX}
                      placeholder="Unlimited"
                      value={draft.turnsPerThread}
                      disabled={busy === 'profiles'}
                      onChange={(event) =>
                        updateProfile(entry.id, {
                          turnsPerThread: event.target.value,
                        })
                      }
                      className="w-full rounded-sm border border-input bg-background px-2.5 py-1 font-mono text-xs text-foreground focus-visible:border-ring focus-visible:outline-none disabled:opacity-50"
                    />
                  </div>

                  <div className="space-y-1">
                    <label
                      htmlFor={`profile-${entry.id}-day`}
                      className="block font-mono text-xs uppercase text-muted-foreground"
                    >
                      Turns / day
                    </label>
                    <input
                      id={`profile-${entry.id}-day`}
                      aria-label={`${entry.id} turns per day`}
                      type="number"
                      min={0}
                      max={LIMIT_MAX}
                      placeholder="Unlimited"
                      value={draft.turnsPerDay}
                      disabled={busy === 'profiles'}
                      onChange={(event) =>
                        updateProfile(entry.id, {
                          turnsPerDay: event.target.value,
                        })
                      }
                      className="w-full rounded-sm border border-input bg-background px-2.5 py-1 font-mono text-xs text-foreground focus-visible:border-ring focus-visible:outline-none disabled:opacity-50"
                    />
                  </div>

                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={busy !== null || !customized}
                    onClick={() =>
                      updateProfile(entry.id, defaultProfileDraft(entry))
                    }
                  >
                    Reset
                  </Button>
                </div>
              );
            })}
          </div>

          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              disabled={
                busy !== null || !overview.system.storeUp || !profilesDirty
              }
              onClick={submitProfileLimits}
            >
              {busy === 'profiles' ? 'Saving…' : 'Save agent limits'}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy !== null || !profilesDirty}
              onClick={() => setProfileDrafts(null)}
            >
              Discard edits
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

function ConnectionsTab({
  canManageAgents,
  overview,
  onCodexChange,
  onRefresh,
}: {
  readonly overview: AdminOverview;
  canManageAgents: boolean;
  onCodexChange(codex: CodexSnapshot): void;
  onRefresh(): Promise<void>;
}) {
  const { codex, opencodeGo } = overview.providers;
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
      {canManageAgents && overview.system.githubConfigured && (
        <a
          href="#/agents"
          className="flex items-center gap-3 rounded-2xl border bg-card p-4 hover:bg-muted"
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
      <Eyebrow>Model providers</Eyebrow>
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
              className="space-y-2 rounded-sm border border-amber-500/40 bg-amber-500/10 p-3"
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

      <Card>
        <CardHeader className="items-center justify-between">
          <div>
            <CardTitle>OpenCode Go</CardTitle>
            <p className="text-sm text-muted-foreground">
              Chat, fallback, and voice provider (<code>mate-opencode</code>).
            </p>
          </div>
          <StatusPill
            badge={
              opencodeGo.readable
                ? { label: 'Ready', tone: 'ok' }
                : opencodeGo.configured
                  ? { label: 'Key unreadable', tone: 'bad' }
                  : { label: 'Unconfigured', tone: 'muted' }
            }
          />
        </CardHeader>
        {opencodeGo.models.length > 0 && (
          <CardContent>
            <p className="font-mono text-xs text-muted-foreground">
              {opencodeGo.models.join(', ')}
            </p>
          </CardContent>
        )}
      </Card>
    </div>
  );
}

function ModelSelect({
  label,
  model,
  autoLabel,
  allowOff,
  disabled,
  onChange,
}: {
  label: string;
  model: ModelControl;
  autoLabel: string;
  allowOff?: boolean;
  disabled: boolean;
  onChange(value: string | null): void;
}) {
  return (
    <label className="grid gap-1 text-sm">
      {label}
      <select
        className="w-full max-w-md rounded-sm border border-input bg-background p-2"
        disabled={disabled}
        value={model.selected ?? ''}
        onChange={(event) => onChange(event.target.value || null)}
      >
        <option value="">{autoLabel}</option>
        {allowOff && <option value="off">Off</option>}
        {model.selected &&
          model.selected !== 'off' &&
          !model.choices.includes(model.selected) && (
            <option value={model.selected} disabled>
              {model.selected} (unavailable)
            </option>
          )}
        {model.choices.map((name) => (
          <option key={name} value={name}>
            {name}
          </option>
        ))}
      </select>
      <span className="font-mono text-xs text-muted-foreground">
        {model.effective.join(' → ') ||
          (model.selected === 'off' ? 'Off' : 'No model available')}
      </span>
    </label>
  );
}

function ControlsTab({
  overview,
  onOverviewChange,
}: {
  readonly overview: AdminOverview;
  onOverviewChange(next: AdminOverview): void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [memoryDraft, setMemoryDraft] = useState<string | null>(null);
  const [previewMemory, setPreviewMemory] = useState(false);
  const [voicePromptDraft, setVoicePromptDraft] = useState<string | null>(null);

  const models = overview.modelControls;
  const disableModels = busy !== null || !overview.system.storeUp;
  const savedMemory = overview.settings.dreamMemory;
  const memory = memoryDraft ?? savedMemory;
  const savedVoicePrompt = overview.settings.voicePrompt;
  const defaultVoicePrompt = overview.settings.defaultVoicePrompt;
  const voicePrompt = voicePromptDraft ?? savedVoicePrompt;

  async function save(patch: EditableAdminSettings, label: string) {
    setBusy(label);
    setError('');
    setMessage('');
    try {
      const next = await api.updateAdminSettings(patch);
      onOverviewChange(next);
      if (label === 'memory') setMemoryDraft(null);
      if (label === 'voicePrompt') setVoicePromptDraft(null);
      setMessage(
        label === 'memory'
          ? 'Shared memory saved.'
          : label === 'voicePrompt'
            ? 'Voice persona saved.'
            : 'Settings saved.',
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
        <p
          role="status"
          className="text-sm text-emerald-600 dark:text-emerald-400"
        >
          {message}
        </p>
      )}

      <Card>
        <CardHeader className="flex-col gap-1">
          <CardTitle>Shared memory</CardTitle>
          <p className="text-sm text-muted-foreground">
            Edit the Markdown mate uses across built-in agents.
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
      <Card>
        <CardHeader className="items-center justify-between">
          <div>
            <CardTitle>Voice</CardTitle>
            {!models && (
              <p className="font-mono text-xs text-muted-foreground">
                Model: {overview.system.voiceModel}
              </p>
            )}
          </div>
          <label className="flex items-center gap-2 text-xs text-foreground">
            <input
              type="checkbox"
              aria-label="Copy Discord voice transcripts"
              checked={overview.settings.voiceTranscripts}
              disabled={busy !== null}
              onChange={(event) =>
                void save(
                  { voiceTranscripts: event.target.checked },
                  'voiceTranscripts',
                )
              }
              className="size-4 accent-primary"
            />
            Copy Discord voice transcripts
          </label>
        </CardHeader>
        <CardContent className="space-y-3">
          {models?.realtime && (
            <ModelSelect
              label="Realtime voice assistant model"
              model={models.realtime}
              autoLabel="Deployment default"
              disabled={disableModels}
              onChange={(realtimeVoiceModel) =>
                void save({ realtimeVoiceModel }, 'realtimeVoiceModel')
              }
            />
          )}
          {models && (
            <>
              <ModelSelect
                label="Turn-based voice assistant model"
                model={models.voice}
                autoLabel="Deployment default"
                disabled={disableModels}
                onChange={(voiceAssistantModel) =>
                  void save({ voiceAssistantModel }, 'voiceAssistantModel')
                }
              />
              <p className="text-xs text-muted-foreground">
                Realtime changes apply on the next connection. The turn-based
                model is used when realtime voice is not active.
              </p>
            </>
          )}
          <textarea
            aria-label="Realtime voice persona"
            rows={8}
            maxLength={VOICE_PROMPT_LIMIT}
            value={voicePrompt}
            disabled={busy === 'voicePrompt'}
            onChange={(event) => setVoicePromptDraft(event.target.value)}
            className="w-full rounded-sm border border-input bg-background p-3 text-sm text-foreground focus-visible:border-ring focus-visible:outline-none"
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={
                  busy !== null ||
                  voicePrompt.trim() === defaultVoicePrompt.trim()
                }
                onClick={() => setVoicePromptDraft(defaultVoicePrompt)}
              >
                Reset to default
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={busy !== null || voicePrompt === savedVoicePrompt}
                onClick={() => setVoicePromptDraft(null)}
              >
                Discard edits
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={
                  busy !== null ||
                  !overview.system.storeUp ||
                  voicePrompt.trim() === savedVoicePrompt.trim()
                }
                onClick={() => void save({ voicePrompt }, 'voicePrompt')}
              >
                {busy === 'voicePrompt' ? 'Saving…' : 'Save voice persona'}
              </Button>
            </div>
            <span className="font-mono text-xs text-muted-foreground">
              {voicePrompt.length.toLocaleString()} /{' '}
              {VOICE_PROMPT_LIMIT.toLocaleString()}
            </span>
          </div>
        </CardContent>
      </Card>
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
        <p role="status" className="text-sm text-success">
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
  const { web, discord, slack } = overview.channels;
  const { system } = overview;

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="items-center justify-between">
          <div>
            <CardTitle>Interfaces and channels</CardTitle>
            <p className="text-sm text-muted-foreground">
              Web UI, Discord, and Slack bridges.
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
          <div className="flex items-center justify-between py-2.5 last:pb-0">
            <div>
              <p className="text-sm font-medium">Slack</p>
              <p className="text-xs text-muted-foreground">
                {slack.configured
                  ? `${slack.allowedChannels} allowed ${slack.allowedChannels === 1 ? 'channel' : 'channels'}`
                  : 'Not configured'}
              </p>
            </div>
            <StatusPill
              badge={
                slack.connected
                  ? { label: 'Channel', tone: 'ok' }
                  : slack.configured
                    ? { label: 'Disconnected', tone: 'warn' }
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
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  const accept = useCallback((next: GuardrailsState) => {
    setState(next);
    setDraft(next.text ?? next.defaultText);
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
              {state.text === null
                ? 'Using source defaults'
                : `Custom policy · revision ${state.revision}`}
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
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                disabled={
                  busy ||
                  conflict ||
                  !draft.trim() ||
                  draft.trim() === (state.text ?? state.defaultText).trim()
                }
                onClick={() =>
                  void save({ expectedRevision: state.revision, text: draft })
                }
              >
                Save guardrails
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={busy || conflict || state.text === null}
                onClick={() =>
                  void save({ expectedRevision: state.revision, text: null })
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
