import { useCallback, useEffect, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  codexBadge,
  formatTimestamp,
  routeSummary,
  type StatusBadge,
} from '../lib/admin.ts';
import { api } from '../lib/api.ts';
import type { Drafts } from '../lib/drafts.ts';
import type { SettingsTab } from '../lib/navigation.ts';
import type {
  AdminOverview,
  CodexSnapshot,
  EditableAdminSettings,
  Me,
} from '../lib/types.ts';
import './settings.css';

const INSTRUCTIONS_LIMIT = 2_000;
const VOICE_PROMPT_LIMIT = 8_000;
const POLL_MS = 2_000;
const PAUSE_CHOICES = [
  { label: '15m', minutes: 15 },
  { label: '1h', minutes: 60 },
  { label: '4h', minutes: 240 },
  { label: '24h', minutes: 1440 },
] as const;

type Props = {
  me: Me;
  tab: SettingsTab;
  onTab: (tab: SettingsTab) => void;
  drafts: Drafts;
  appearance: string;
  onAppearance: (next: string) => void;
  onRefreshMe: () => Promise<void>;
  onOpenThread?: (threadId: string) => void;
  onClose: () => void;
};

function Pill({ badge }: { badge: StatusBadge }) {
  return (
    <span className={`status-pill tone-${badge.tone}`}>
      <span className="status-dot" aria-hidden="true" />
      {badge.label}
    </span>
  );
}

export function Settings({
  me,
  tab: requestedTab,
  onTab,
  drafts,
  appearance,
  onAppearance,
  onRefreshMe,
  onOpenThread,
  onClose,
}: Props) {
  const isAdmin = me.person.admin === true;
  const tab = isAdmin ? requestedTab : 'general';
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [adminError, setAdminError] = useState('');
  const [adminLoading, setAdminLoading] = useState(false);

  const loadOverview = useCallback(async () => {
    if (!isAdmin) return;
    setAdminLoading(true);
    try {
      const next = await api.adminOverview();
      setOverview(next);
      setAdminError('');
    } catch (error) {
      setAdminError(error instanceof Error ? error.message : String(error));
    } finally {
      setAdminLoading(false);
    }
  }, [isAdmin]);

  useEffect(() => {
    if (isAdmin && tab !== 'general') {
      void loadOverview();
    }
  }, [isAdmin, tab, loadOverview]);

  const pendingLogin = overview?.providers.codex.pendingLogin !== null;
  useEffect(() => {
    if (!isAdmin || !overview || !pendingLogin) return;
    const timer = window.setInterval(() => {
      void api.adminOverview().then(
        (next) => {
          setOverview(next);
          if (!next.providers.codex.pendingLogin) {
            void onRefreshMe();
          }
        },
        () => {},
      );
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [isAdmin, overview, pendingLogin, onRefreshMe]);

  const updateCodex = useCallback(
    (codex: CodexSnapshot) => {
      setOverview((prev) =>
        prev ? { ...prev, providers: { ...prev.providers, codex } } : prev,
      );
      void onRefreshMe();
    },
    [onRefreshMe],
  );

  const tabs: { id: SettingsTab; label: string }[] = [
    { id: 'general', label: 'General' },
    ...(isAdmin
      ? [
          { id: 'connections' as const, label: 'Connections' },
          { id: 'controls' as const, label: 'Controls' },
          { id: 'channels' as const, label: 'Channels' },
        ]
      : []),
  ];

  return (
    <section className="settings-view" aria-label="Settings">
      <div className="settings-shell">
        <div className="settings-head">
          <div>
            <h2 className="settings-title">Settings</h2>
            <p className="settings-subtitle">
              {isAdmin
                ? 'Manage your preferences, model connections, and mate administration.'
                : 'Manage your appearance and personal response preferences.'}
            </p>
          </div>
          <button type="button" className="new-chat" onClick={onClose}>
            Back to chat
          </button>
        </div>

        <div
          className="settings-tabs"
          role="tablist"
          aria-label="Settings tabs"
        >
          {tabs.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              className="settings-tab"
              onClick={() => onTab(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>

        {tab === 'general' && (
          <GeneralTab
            me={me}
            drafts={drafts}
            appearance={appearance}
            onAppearance={onAppearance}
          />
        )}

        {tab !== 'general' && isAdmin && (
          <div className="settings-body">
            {adminError && (
              <div className="settings-alert" role="alert">
                <span>{adminError}</span>
                <button
                  type="button"
                  className="new-chat"
                  onClick={() => void loadOverview()}
                >
                  Retry
                </button>
              </div>
            )}
            {!overview && adminLoading && (
              <p className="muted">Loading admin status…</p>
            )}
            {overview && tab === 'connections' && (
              <ConnectionsTab
                overview={overview}
                onCodexChange={updateCodex}
                onRefresh={loadOverview}
              />
            )}
            {overview && tab === 'controls' && (
              <ControlsTab
                overview={overview}
                onOverviewChange={setOverview}
                onOpenThread={onOpenThread}
              />
            )}
            {overview && tab === 'channels' && (
              <ChannelsTab overview={overview} onRefresh={loadOverview} />
            )}
          </div>
        )}
      </div>
    </section>
  );
}

function GeneralTab({
  me,
  drafts,
  appearance,
  onAppearance,
}: {
  me: Me;
  drafts: Drafts;
  appearance: string;
  onAppearance: (next: string) => void;
}) {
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
    <div className="settings-body">
      <div className="settings-card">
        <div className="card-head">
          <div>
            <h3>Appearance</h3>
            <p className="muted">Choose how mate looks in this browser.</p>
          </div>
          <select
            className="settings-select"
            aria-label="Appearance"
            value={appearance}
            onChange={(event) => onAppearance(event.target.value)}
          >
            <option value="system">System</option>
            <option value="light">Daylight</option>
            <option value="dark">Nightfall</option>
          </select>
        </div>
      </div>

      <div className="settings-card">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void saveInstructions();
          }}
        >
          <div className="card-head">
            <div>
              <h3>Personal instructions</h3>
              <p className="muted">
                Applied across web chats, linked Discord and Slack channels, and
                private voice calls.
              </p>
            </div>
          </div>
          <textarea
            className="settings-textarea"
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
          />
          <div className="settings-meta">
            <span role="status">
              {status || (saved === null && !error ? 'Loading…' : '')}
            </span>
            <span>
              {draft.length.toLocaleString()} /{' '}
              {INSTRUCTIONS_LIMIT.toLocaleString()}
            </span>
          </div>
          {error && (
            <p className="settings-error" role="alert">
              {error}
            </p>
          )}
          <div className="card-actions">
            {saved === null && error && (
              <button
                type="button"
                className="new-chat"
                onClick={() => setReload((n) => n + 1)}
              >
                Retry
              </button>
            )}
            <button
              type="submit"
              className="btn-primary"
              disabled={saving || saved === null || draft.trim() === saved}
            >
              {saving ? 'Saving…' : 'Save instructions'}
            </button>
          </div>
        </form>
      </div>

      <div className="settings-card">
        <div className="card-head">
          <div>
            <h3>Account</h3>
            <p className="muted">Authenticated via Tailscale.</p>
          </div>
          {me.person.admin && <Pill badge={{ label: 'Admin', tone: 'ok' }} />}
        </div>
        <dl className="kv-grid">
          <div>
            <dt>Person</dt>
            <dd>{me.person.name}</dd>
          </div>
          <div>
            <dt>Profile ceiling</dt>
            <dd>{me.person.profile}</dd>
          </div>
          {me.dailyTurns !== undefined && me.turnsToday !== undefined && (
            <div>
              <dt>Turns today (UTC)</dt>
              <dd>
                {me.turnsToday} / {me.dailyTurns}
              </dd>
            </div>
          )}
          <div>
            <dt>Browser voice</dt>
            <dd>{me.person.voice ? 'Available' : 'Off'}</dd>
          </div>
        </dl>
      </div>
    </div>
  );
}

function ConnectionsTab({
  overview,
  onCodexChange,
  onRefresh,
}: {
  overview: AdminOverview;
  onCodexChange: (codex: CodexSnapshot) => void;
  onRefresh: () => Promise<void>;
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
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setActionError('Could not copy to clipboard.');
    }
  }

  const badge = codexBadge(codex);
  const pending = codex.pendingLogin;
  const connected = codex.signIn.state === 'good';
  const paused =
    codex.route?.now.route === 'fallback' &&
    codex.route.now.reason === 'paused';

  return (
    <>
      {actionError && (
        <div className="settings-alert" role="alert">
          <span>{actionError}</span>
          <button
            type="button"
            className="flash-close"
            aria-label="Dismiss"
            onClick={() => setActionError('')}
          >
            ×
          </button>
        </div>
      )}

      <div className="settings-card">
        <div className="card-head">
          <div>
            <h3>OpenAI Codex (ChatGPT)</h3>
            <p className="muted">
              Primary subscription sign-in for mate&apos;s coding agent.
            </p>
          </div>
          <Pill badge={badge} />
        </div>

        <dl className="kv-grid">
          <div>
            <dt>Model</dt>
            <dd>
              <code>{codex.model}</code>
            </dd>
          </div>
          <div>
            <dt>Sign-in status</dt>
            <dd>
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
              <dt>Last connection test</dt>
              <dd>
                {codex.proof.ok
                  ? `Passed in ${((codex.proof.ms ?? 0) / 1000).toFixed(1)} s (${formatTimestamp(codex.proof.at)})`
                  : `Failed: ${codex.proof.why ?? 'unknown error'} (${formatTimestamp(codex.proof.at)})`}
              </dd>
            </div>
          )}
        </dl>

        {pending && (
          <div className="device-code-box" role="status">
            <p className="device-code-title">
              {pending.state === 'proving'
                ? 'Authorized — verifying connection with a test request…'
                : 'Complete sign-in in your browser'}
            </p>
            {pending.verificationUri && pending.userCode ? (
              <>
                <div className="device-code-row">
                  <code className="device-code-value">{pending.userCode}</code>
                  <button
                    type="button"
                    className="new-chat"
                    onClick={() => void copyCode(pending.userCode ?? '')}
                  >
                    {copied ? 'Copied' : 'Copy code'}
                  </button>
                  <a
                    className="btn-primary"
                    href={pending.verificationUri}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Open OpenAI sign-in ↗
                  </a>
                </div>
                <p className="muted device-code-hint">
                  Sign in with your ChatGPT account and enter the code above.
                  Expires {formatTimestamp(pending.expiresAt)}.
                </p>
              </>
            ) : (
              <p className="muted">Requesting device code from OpenAI…</p>
            )}
            <div className="card-actions">
              <button
                type="button"
                className="new-chat"
                disabled={busy !== null}
                onClick={() => void runAction('cancel', api.cancelCodexLogin)}
              >
                Cancel sign-in
              </button>
            </div>
          </div>
        )}

        {codex.lastError && !pending && (
          <p className="settings-error" role="alert">
            {codex.lastError.message} ({formatTimestamp(codex.lastError.at)})
          </p>
        )}

        {codex.enabled && !pending && (
          <div className="card-actions">
            <button
              type="button"
              className={connected ? 'new-chat' : 'btn-primary'}
              disabled={busy !== null}
              onClick={() => void runAction('login', api.startCodexLogin)}
            >
              {busy === 'login'
                ? 'Starting…'
                : connected
                  ? 'Reconnect Codex'
                  : 'Connect Codex'}
            </button>
            {connected && (
              <button
                type="button"
                className="new-chat"
                disabled={busy !== null}
                onClick={() => void runAction('test', api.testCodex)}
              >
                {busy === 'test' ? 'Testing…' : 'Test connection'}
              </button>
            )}
            {connected && !confirmLogout && (
              <button
                type="button"
                className="btn-danger"
                disabled={busy !== null}
                onClick={() => setConfirmLogout(true)}
              >
                Disconnect
              </button>
            )}
            {connected && confirmLogout && (
              <>
                <button
                  type="button"
                  className="btn-danger"
                  disabled={busy !== null}
                  onClick={() => void runAction('logout', api.logoutCodex)}
                >
                  {busy === 'logout' ? 'Disconnecting…' : 'Confirm disconnect'}
                </button>
                <button
                  type="button"
                  className="new-chat"
                  disabled={busy !== null}
                  onClick={() => setConfirmLogout(false)}
                >
                  Cancel
                </button>
              </>
            )}
          </div>
        )}

        {confirmLogout && (
          <p className="muted settings-note">
            Removing the token from mate switches turns to the fallback model.
            To revoke existing OpenAI tokens immediately, also sign out of all
            sessions in ChatGPT security settings.
          </p>
        )}
      </div>

      {codex.route && (
        <div className="settings-card">
          <div className="card-head">
            <div>
              <h3>Model routing</h3>
              <p className="muted">{routeSummary(codex)}</p>
            </div>
            <Pill
              badge={
                codex.route.now.route === 'primary'
                  ? { label: 'Primary', tone: 'ok' }
                  : {
                      label: paused ? 'Paused' : 'Fallback',
                      tone: 'warn',
                    }
              }
            />
          </div>
          <dl className="kv-grid">
            <div>
              <dt>Primary</dt>
              <dd>
                <code>{codex.route.primary}</code> ({codex.route.thinking})
              </dd>
            </div>
            <div>
              <dt>Fallback</dt>
              <dd>
                {codex.route.fallback ? (
                  <>
                    <code>{codex.route.fallback.model}</code> (
                    {codex.route.fallback.thinking})
                  </>
                ) : (
                  'None'
                )}
              </dd>
            </div>
            <div>
              <dt>Requests since boot</dt>
              <dd>
                {codex.route.requests.primary} primary ·{' '}
                {codex.route.requests.fallback} fallback
              </dd>
            </div>
          </dl>
          {codex.route.fallback && (
            <div className="card-actions">
              {codex.route.now.route === 'fallback' && (
                <button
                  type="button"
                  className="btn-primary"
                  disabled={busy !== null}
                  onClick={() => void runAction('resume', api.resumeRouting)}
                >
                  {busy === 'resume' ? 'Resuming…' : 'Resume ChatGPT'}
                </button>
              )}
              {PAUSE_CHOICES.map((choice) => (
                <button
                  key={choice.minutes}
                  type="button"
                  className="new-chat"
                  disabled={busy !== null}
                  onClick={() =>
                    void runAction(`pause-${choice.minutes}`, () =>
                      api.pauseRouting(choice.minutes),
                    )
                  }
                >
                  Pause {choice.label}
                </button>
              ))}
              <button
                type="button"
                className="new-chat"
                disabled={busy !== null}
                onClick={() => void onRefresh()}
              >
                Refresh
              </button>
            </div>
          )}
        </div>
      )}

      <div className="settings-card">
        <div className="card-head">
          <div>
            <h3>OpenCode Go</h3>
            <p className="muted">
              OpenCode Go chat, fallback, and voice provider (Secret{' '}
              <code>mate-opencode</code>).
            </p>
          </div>
          <Pill
            badge={
              opencodeGo.readable
                ? { label: 'Ready', tone: 'ok' }
                : opencodeGo.configured
                  ? { label: 'Key unreadable', tone: 'bad' }
                  : { label: 'Unconfigured', tone: 'muted' }
            }
          />
        </div>
        {opencodeGo.models.length > 0 && (
          <dl className="kv-grid">
            <div>
              <dt>Available models</dt>
              <dd>{opencodeGo.models.join(', ')}</dd>
            </div>
          </dl>
        )}
      </div>
    </>
  );
}

function ControlsTab({
  overview,
  onOverviewChange,
  onOpenThread,
}: {
  overview: AdminOverview;
  onOverviewChange: (next: AdminOverview) => void;
  onOpenThread?: (threadId: string) => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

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

  async function trigger(job: 'custodian' | 'dreams') {
    setBusy(`trigger-${job}`);
    setError('');
    setMessage('');
    try {
      const result = await api.triggerAutomation(job);
      if (result.threadId && onOpenThread) {
        onOpenThread(result.threadId);
      } else {
        setMessage(
          result.started
            ? `Started ${job} run.`
            : `${job} run already exists for today.`,
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  const { custodian, dreams } = overview.automation;
  const [memoryDraft, setMemoryDraft] = useState<string | null>(null);
  const [previewMemory, setPreviewMemory] = useState(false);
  const savedMemory = overview.settings.dreamMemory;
  const memory = memoryDraft ?? savedMemory;
  const [voicePromptDraft, setVoicePromptDraft] = useState<string | null>(null);
  const savedVoicePrompt = overview.settings.voicePrompt;
  const defaultVoicePrompt = overview.settings.defaultVoicePrompt;
  const voicePrompt = voicePromptDraft ?? savedVoicePrompt;

  return (
    <>
      {error && (
        <p className="settings-error" role="alert">
          {error}
        </p>
      )}
      {message && (
        <p className="settings-status" role="status">
          {message}
        </p>
      )}

      <div className="settings-card">
        <div className="card-head">
          <div>
            <h3>Scheduled automation</h3>
            <p className="muted">
              Enable or pause recurring jobs without editing deployment
              manifests.
            </p>
          </div>
        </div>

        <div className="toggle-list">
          <div className="toggle-row">
            <div className="toggle-info">
              <div className="toggle-title">
                <span>Daily custodian</span>
                <Pill
                  badge={
                    custodian.surface
                      ? { label: custodian.surface, tone: 'ok' }
                      : { label: 'Unconfigured', tone: 'muted' }
                  }
                />
              </div>
              <p className="muted">{custodian.schedule}</p>
            </div>
            <div className="toggle-controls">
              {custodian.canTrigger && (
                <button
                  type="button"
                  className="new-chat"
                  disabled={busy !== null}
                  onClick={() => void trigger('custodian')}
                >
                  {busy === 'trigger-custodian' ? 'Starting…' : 'Run now'}
                </button>
              )}
              <label className="switch">
                <input
                  type="checkbox"
                  aria-label="Enable daily custodian"
                  checked={overview.settings.custodianEnabled}
                  disabled={busy !== null || !custodian.configured}
                  onChange={(event) =>
                    void save(
                      { custodianEnabled: event.target.checked },
                      'custodian',
                    )
                  }
                />
                <span className="switch-track" aria-hidden="true" />
              </label>
            </div>
          </div>

          <div className="toggle-row">
            <div className="toggle-info">
              <div className="toggle-title">
                <span>Nightly dreams</span>
                <Pill
                  badge={
                    dreams.surface
                      ? { label: dreams.surface, tone: 'ok' }
                      : { label: 'Unconfigured', tone: 'muted' }
                  }
                />
              </div>
              <p className="muted">{dreams.schedule}</p>
            </div>
            <div className="toggle-controls">
              {dreams.canTrigger && (
                <button
                  type="button"
                  className="new-chat"
                  disabled={busy !== null}
                  onClick={() => void trigger('dreams')}
                >
                  {busy === 'trigger-dreams' ? 'Starting…' : 'Run now'}
                </button>
              )}
              <label className="switch">
                <input
                  type="checkbox"
                  aria-label="Enable nightly dreams"
                  checked={overview.settings.dreamsEnabled}
                  disabled={busy !== null || !dreams.configured}
                  onChange={(event) =>
                    void save({ dreamsEnabled: event.target.checked }, 'dreams')
                  }
                />
                <span className="switch-track" aria-hidden="true" />
              </label>
            </div>
          </div>
        </div>
      </div>

      {savedMemory !== undefined && (
        <div className="settings-card">
          <label htmlFor={previewMemory ? undefined : 'shared-memory'}>
            <strong>Shared memory</strong>
          </label>
          <p className="muted" id="shared-memory-help">
            Edit the Markdown mate uses across profiles. Review dreams in
            Automation, then paste or revise the suggested facts here. Keep
            secrets, private details, and instructions out of shared memory.
          </p>
          {previewMemory ? (
            <div
              id="shared-memory"
              className="markdown"
              role="region"
              aria-label="Shared memory preview"
            >
              <ReactMarkdown
                remarkPlugins={[remarkGfm]}
                skipHtml
                disallowedElements={['img']}
              >
                {memory}
              </ReactMarkdown>
            </div>
          ) : (
            <textarea
              id="shared-memory"
              aria-describedby="shared-memory-help"
              className="settings-textarea"
              rows={14}
              maxLength={16_000}
              spellCheck={false}
              value={memory}
              disabled={busy === 'memory'}
              onChange={(event) => setMemoryDraft(event.target.value)}
            />
          )}
          <div className="toggle-controls">
            <button
              type="button"
              className="new-chat"
              onClick={() => setPreviewMemory(!previewMemory)}
            >
              {previewMemory ? 'Edit Markdown' : 'Preview Markdown'}
            </button>
            <button
              type="button"
              className="new-chat"
              disabled={busy !== null || memory === savedMemory}
              onClick={() => setMemoryDraft(null)}
            >
              Discard edits
            </button>
            <button
              type="button"
              className="new-chat"
              disabled={
                busy !== null ||
                !overview.system.storeUp ||
                memory.trim() === savedMemory
              }
              onClick={() => void save({ dreamMemory: memory }, 'memory')}
            >
              {busy === 'memory' ? 'Saving…' : 'Save shared memory'}
            </button>
          </div>
        </div>
      )}

      <div className="settings-card">
        <div className="card-head">
          <div>
            <h3>Voice</h3>
            <p className="muted">
              Voice model: <code>{overview.system.voiceModel}</code>
            </p>
          </div>
        </div>

        <div className="toggle-list">
          <div className="toggle-row">
            <div className="toggle-info">
              <div className="toggle-title">
                <span>Copy Discord voice transcripts</span>
              </div>
              <p className="muted">
                Copy spoken user lines and mate&apos;s spoken replies to the
                home Discord call thread. Saved across restarts.
              </p>
            </div>
            <div className="toggle-controls">
              <label className="switch">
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
                />
                <span className="switch-track" aria-hidden="true" />
              </label>
            </div>
          </div>
        </div>

        <div style={{ marginTop: '1rem' }}>
          <label htmlFor="voice-persona">
            <strong>Realtime voice persona</strong>
          </label>
          <p className="muted" id="voice-persona-help">
            Persona and behavior instructions used for realtime Discord and
            browser calls. Tool routing, current time, lab memory, and channel
            presence are appended automatically. Applies immediately to active
            Discord calls and new sessions.
          </p>
          <textarea
            id="voice-persona"
            aria-describedby="voice-persona-help"
            className="settings-textarea"
            rows={10}
            maxLength={VOICE_PROMPT_LIMIT}
            value={voicePrompt}
            disabled={busy === 'voicePrompt'}
            onChange={(event) => setVoicePromptDraft(event.target.value)}
          />
          <div className="settings-meta">
            <span />
            <span>
              {voicePrompt.length.toLocaleString()} /{' '}
              {VOICE_PROMPT_LIMIT.toLocaleString()}
            </span>
          </div>
          <div className="toggle-controls">
            <button
              type="button"
              className="new-chat"
              disabled={
                busy !== null ||
                voicePrompt.trim() === defaultVoicePrompt.trim()
              }
              onClick={() => setVoicePromptDraft(defaultVoicePrompt)}
            >
              Reset to default
            </button>
            <button
              type="button"
              className="new-chat"
              disabled={busy !== null || voicePrompt === savedVoicePrompt}
              onClick={() => setVoicePromptDraft(null)}
            >
              Discard edits
            </button>
            <button
              type="button"
              className="new-chat"
              disabled={
                busy !== null ||
                !overview.system.storeUp ||
                voicePrompt.trim() === savedVoicePrompt.trim()
              }
              onClick={() => void save({ voicePrompt }, 'voicePrompt')}
            >
              {busy === 'voicePrompt' ? 'Saving…' : 'Save voice persona'}
            </button>
          </div>
        </div>
      </div>
    </>
  );
}

function ChannelsTab({
  overview,
  onRefresh,
}: {
  overview: AdminOverview;
  onRefresh: () => Promise<void>;
}) {
  const { web, discord, slack } = overview.channels;
  const { system } = overview;

  return (
    <>
      <div className="settings-card">
        <div className="card-head">
          <div>
            <h3>Interfaces and channels</h3>
            <p className="muted">
              Web is mate&apos;s primary administrative and chat interface;
              Discord and Slack operate as chat channels.
            </p>
          </div>
          <button
            type="button"
            className="new-chat"
            onClick={() => void onRefresh()}
          >
            Refresh
          </button>
        </div>

        <div className="channel-list">
          <div className="channel-row">
            <div>
              <strong>Web UI</strong>
              <p className="muted">
                Primary admin &amp; chat · {web.peopleCount} registered{' '}
                {web.peopleCount === 1 ? 'person' : 'people'} · Browser voice{' '}
                {web.voiceEnabled ? 'on' : 'off'}
              </p>
            </div>
            <Pill badge={{ label: 'Primary', tone: 'ok' }} />
          </div>

          <div className="channel-row">
            <div>
              <strong>Discord</strong>
              <p className="muted">
                Chat channel · {discord.allowedChannels} allowed{' '}
                {discord.allowedChannels === 1 ? 'channel' : 'channels'} · Voice
                bridge{' '}
                {discord.inCall
                  ? 'in call'
                  : discord.voiceBridgeConnected
                    ? 'connected'
                    : 'offline'}
              </p>
            </div>
            <Pill
              badge={
                discord.configured
                  ? { label: 'Channel', tone: 'ok' }
                  : { label: 'Off', tone: 'muted' }
              }
            />
          </div>

          <div className="channel-row">
            <div>
              <strong>Slack</strong>
              <p className="muted">
                Chat channel ·{' '}
                {slack.configured
                  ? `${slack.allowedChannels} allowed ${slack.allowedChannels === 1 ? 'channel' : 'channels'}`
                  : 'Not configured'}
              </p>
            </div>
            <Pill
              badge={
                slack.connected
                  ? { label: 'Channel', tone: 'ok' }
                  : slack.configured
                    ? { label: 'Disconnected', tone: 'warn' }
                    : { label: 'Off', tone: 'muted' }
              }
            />
          </div>
        </div>
      </div>

      <div className="settings-card">
        <div className="card-head">
          <div>
            <h3>System</h3>
            <p className="muted">Live runtime configuration and capacity.</p>
          </div>
          <Pill
            badge={
              system.storeUp
                ? { label: 'Database up', tone: 'ok' }
                : { label: 'Database down', tone: 'bad' }
            }
          />
        </div>
        <dl className="kv-grid">
          <div>
            <dt>GitHub App</dt>
            <dd>{system.githubConfigured ? 'Configured' : 'Off'}</dd>
          </div>
          <div>
            <dt>MCP servers</dt>
            <dd>
              {system.mcpServers.length ? system.mcpServers.join(', ') : 'None'}
            </dd>
          </div>
          <div>
            <dt>Concurrency</dt>
            <dd>
              {system.maxConcurrent} turns · {system.maxSandboxes} sandboxes
            </dd>
          </div>
          <div>
            <dt>Turn timeout</dt>
            <dd>{system.turnMinutes} minutes</dd>
          </div>
        </dl>
      </div>
    </>
  );
}
