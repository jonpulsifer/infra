import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Button } from '../../ui/button.tsx';
import { Card, CardContent, CardHeader, CardTitle } from '../../ui/card.tsx';
import { ErrorState } from '../../ui/error-state.tsx';
import { api } from './lib/api.ts';
import type {
  AdminOverview,
  EditableAdminSettings,
  Me,
  VoicePolicy,
  VoiceTuning,
} from './lib/types.ts';
import { ModelSelect } from './model-select.tsx';

import { Call } from './voice/call.ts';

const defaultTuning: VoiceTuning = {
  interruptions: true,
  eagerness: 'default',
  pace: 'default',
  replyLength: 'default',
};
const tuningChoices = [
  [
    'eagerness',
    'End of turn',
    {
      default: 'Call default',
      low: 'Wait longer',
      medium: 'Balanced',
      high: 'Respond sooner',
    },
  ],
  [
    'pace',
    'Speaking pace',
    { default: 'Persona default', slower: 'Slower', faster: 'Faster' },
  ],
  [
    'replyLength',
    'Reply length',
    {
      default: 'Persona default',
      brief: 'One short sentence',
      detailed: 'A few sentences',
    },
  ],
] as const;
const controls: [keyof VoicePolicy, string][] = [
  ['voiceToolsDisabled', 'Disable all voice tools'],
  ['voiceSharedToolsDisabled', 'Disable tools in shared Discord'],
  ['voiceMcpDisabled', 'Disable direct MCP tools'],
  ['voicePrivateLookupsDisabled', 'Disable direct GitHub and recall tools'],
  ['voiceDelegationDisabled', 'Disable task delegation and status'],
  ['voiceConfirmTasks', 'Require confirmation for every task'],
];
const VOICE_PROMPT_LIMIT = 8000;
export function VoiceEditor({
  account,
  layout,
}: {
  account?: Me;
  layout: (content: ReactNode, busy: boolean, dirty: boolean) => ReactNode;
}) {
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let active = true;
    void api.adminOverview().then(
      (next) => {
        if (active) setOverview(next);
      },
      (cause: Error) => {
        if (active) setError(cause.message);
      },
    );
    return () => {
      active = false;
    };
  }, [attempt]);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [nameDraft, setNameDraft] = useState<string | null>(null);
  const [voicePromptDraft, setVoicePromptDraft] = useState<string | null>(null);
  const [tuningDraft, setTuningDraft] = useState<VoiceTuning | null>(null);
  if (!overview)
    return layout(
      error ? (
        <ErrorState
          title="Could not load Voice"
          message={error}
          onRetry={() => {
            setError('');
            retry(attempt + 1);
          }}
        />
      ) : (
        <p role="status">Loading Voice…</p>
      ),
      false,
      false,
    );
  const policy = overview.settings;
  const savedTuning = policy.voiceTuning ?? defaultTuning;
  const tuning = tuningDraft ?? savedTuning;
  const tuningDirty =
    tuning.interruptions !== savedTuning.interruptions ||
    tuningChoices.some(([key]) => tuning[key] !== savedTuning[key]);
  const delegates =
    !policy.voiceToolsDisabled && !policy.voiceDelegationDisabled;
  const privateSummary = policy.voiceToolsDisabled
    ? 'No tools.'
    : `${[
        'Built-ins',
        policy.voiceMcpDisabled ? 'no MCP' : 'eligible MCP',
        policy.voicePrivateLookupsDisabled
          ? 'no private lookups'
          : 'eligible private lookups',
        delegates ? 'delegation where available' : 'no delegation',
      ].join(' · ')}.`;
  const savedName = overview.settings.discordVoiceName ?? '';
  const discordVoiceName = nameDraft ?? savedName;
  const models = overview.modelControls;
  const disableModels = busy !== null || !overview.system.storeUp;
  const savedVoicePrompt = overview.settings.voicePrompt;
  const defaultVoicePrompt = overview.settings.defaultVoicePrompt;
  const voicePrompt = voicePromptDraft ?? savedVoicePrompt;

  async function save(patch: EditableAdminSettings, label: string) {
    setBusy(label);
    setError('');
    setMessage('');
    try {
      const next = await api.updateAdminSettings(patch);
      setOverview(next);
      if (label === 'voiceTuning') setTuningDraft(null);
      if (label === 'discordVoiceName') setNameDraft(null);
      if (label === 'voicePrompt') setVoicePromptDraft(null);
      setMessage(
        label === 'voicePrompt' ? 'Voice persona saved.' : 'Settings saved.',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  return layout(
    <div className="space-y-4 min-w-0 xl:col-span-2">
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
              disabled={disableModels}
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
          <p className="text-sm text-muted-foreground">
            Browser and Discord calls share the realtime persona. Private calls
            can start tasks. Shared Discord calls only have room-safe tools.
            Choose your personal browser voice in the Voice call menu in chat.
          </p>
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
          <label className="block text-sm">
            Discord voice bot name
            <input
              className="mt-2 block w-full rounded-sm border border-input bg-background p-2"
              maxLength={64}
              placeholder="No fixed name"
              value={discordVoiceName}
              disabled={disableModels}
              onChange={(event) => setNameDraft(event.target.value)}
            />
          </label>
          <p className="text-xs text-muted-foreground">
            Leave blank for a generic assistant. Applies to new Discord calls,
            not browser calls. Speakers use their Discord display names.
          </p>
          <button
            type="button"
            className="rounded-sm border border-input px-3 py-2 text-sm disabled:opacity-50"
            disabled={
              busy !== null ||
              !overview.system.storeUp ||
              discordVoiceName.trim() === savedName
            }
            onClick={() => void save({ discordVoiceName }, 'discordVoiceName')}
          >
            Save Discord name
          </button>
          {policy.voiceTuning && models?.realtime !== null && (
            <fieldset disabled={busy !== null} className="space-y-3 text-sm">
              <legend>Conversation tuning</legend>
              <p className="text-xs text-muted-foreground">
                New ElevenLabs realtime sessions in browser and Discord only.
                End of turn uses meaning and pauses, not a fixed silence timer.
                Defaults: balanced in private, longer waits in shared Discord.
                Pace and length are suggestions, not limits.
              </p>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={tuning.interruptions}
                  onChange={(e) =>
                    setTuningDraft({
                      ...tuning,
                      interruptions: e.target.checked,
                    })
                  }
                />
                Allow speech to interrupt a reply
              </label>
              <div className="grid gap-2 sm:grid-cols-3">
                {tuningChoices.map(([key, label, choices]) => (
                  <label key={key} className="grid gap-1">
                    {label}
                    <select
                      aria-label={label}
                      className="rounded-sm border border-input bg-background p-2"
                      value={tuning[key]}
                      onChange={(e) =>
                        setTuningDraft({ ...tuning, [key]: e.target.value })
                      }
                    >
                      {Object.entries(choices).map(([value, text]) => (
                        <option key={value} value={value}>
                          {text}
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setTuningDraft(defaultTuning)}
                >
                  Reset tuning
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={!tuningDirty}
                  onClick={() => setTuningDraft(null)}
                >
                  Discard tuning
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={disableModels || !tuningDirty}
                  onClick={() =>
                    void save({ voiceTuning: tuning }, 'voiceTuning')
                  }
                >
                  Save tuning
                </Button>
              </div>
            </fieldset>
          )}
          <label className="grid gap-1 text-sm">
            Realtime voice persona
            <textarea
              aria-label="Realtime voice persona"
              rows={8}
              maxLength={VOICE_PROMPT_LIMIT}
              value={voicePrompt}
              disabled={busy === 'voicePrompt'}
              onChange={(event) => setVoicePromptDraft(event.target.value)}
              className="w-full rounded-sm border border-input bg-background p-3 text-sm text-foreground focus-visible:border-ring focus-visible:outline-none"
            />
          </label>
          {account?.person.voice && account.person.voicePreview && (
            <VoiceTest
              tuning={policy.voiceTuning ? tuning : undefined}
              persona={voicePrompt}
              account={account}
            />
          )}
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
      <Card>
        <CardHeader>
          <CardTitle>Capabilities</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4 text-sm">
          <p>
            These limits only remove access. Account, agent and connection
            permissions still apply. Changes save immediately. Reconnect to
            refresh the tool list.
          </p>
          {policy.voiceToolsDisabled === undefined ? (
            <p>Voice limits are unavailable on this server.</p>
          ) : (
            <>
              <div className="grid gap-3 sm:grid-cols-2">
                {controls.map(([key, label]) => (
                  <label key={key} className="flex items-center gap-2">
                    <input
                      aria-label={label}
                      type="checkbox"
                      className="size-4 accent-primary"
                      disabled={disableModels || policy[key] === undefined}
                      checked={policy[key] === true}
                      onChange={(event) =>
                        void save({ [key]: event.target.checked }, key)
                      }
                    />
                    {label}
                  </label>
                ))}
              </div>
              <div className="space-y-2 rounded-md border p-3">
                <p>
                  <strong>Browser:</strong> {privateSummary}{' '}
                  {delegates && 'Tasks go to the current chat.'}
                </p>
                <p>
                  <strong>Discord · owner alone:</strong> {privateSummary} No
                  recall.{' '}
                  {delegates &&
                    'Tasks go to the home call thread when available, otherwise to a linked personal web chat.'}
                </p>
                <p>
                  <strong>Discord · shared:</strong>{' '}
                  {policy.voiceToolsDisabled || policy.voiceSharedToolsDisabled
                    ? 'No tools.'
                    : `Room tools only${policy.voiceMcpDisabled ? '' : ', including eligible voice MCP tools'}.`}{' '}
                  No delegation, task status, private GitHub lookup or recall.
                  Realtime mixes speakers.
                </p>
                <p>
                  <strong>Task confirmation:</strong>{' '}
                  {!delegates
                    ? 'Delegation off.'
                    : policy.voiceConfirmTasks
                      ? 'Every task requires “confirm” and the four-digit code within one minute. A transcript is not proof of identity.'
                      : 'Realtime has no enforced confirmation. Turn-based calls ask for a yes unless the model marks the task read-only.'}
                </p>
              </div>
              <p className="text-xs text-muted-foreground">
                No agent selection. Direct tool limits do not restrict the tools
                of a delegated chat. Limits do not cancel running work or affect
                slash commands, personal instruction commands or device
                speakers. Previews never have tools.
              </p>
            </>
          )}
        </CardContent>
      </Card>
    </div>,
    busy !== null,
    tuningDirty ||
      discordVoiceName !== savedName ||
      voicePrompt !== savedVoicePrompt,
  );
}

function VoiceTest({
  account,
  persona,
  tuning,
}: {
  account: Me;
  persona: string;
  tuning?: VoiceTuning;
}) {
  const [voice, setVoice] = useState(account.defaultVoice ?? '');
  const [status, setStatus] = useState(
    'Test the current draft without saving or starting tasks.',
  );
  const [stats, setStats] = useState<{
    latencyMs: number | null;
    interruptions: number;
  } | null>(null);
  const [level, setLevel] = useState<number | null>(null);
  const current = useRef<Call | null>(null);
  useEffect(
    () => () => {
      const call = current.current;
      current.current = null;
      call?.hangup();
    },
    [],
  );
  function toggle() {
    if (current.current) {
      current.current.hangup();
      return;
    }
    setStats(null);
    setLevel(null);
    setStatus('Connecting…');
    try {
      const call = new Call(
        null,
        voice,
        {
          onState(state, reason) {
            if (current.current !== call) return;
            if (state === 'ended') {
              current.current = null;
              setStatus(
                reason === 'you hung up'
                  ? 'Test stopped.'
                  : `Test ended: ${reason}`,
              );
            } else if (state === 'live')
              setStatus('Live — speak now. Restart to hear new edits.');
          },
          onLevel(value) {
            if (current.current === call) setLevel(value);
          },
          onMessage(message) {
            if (current.current === call && message.type === 'preview_stats')
              setStats(message);
          },
        },
        'talk',
        { persona, tuning },
      );
      current.current = call;
    } catch {
      setStatus('Could not start browser audio.');
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      {account.voices?.length ? (
        <select
          className="rounded-sm border border-input bg-background p-2"
          aria-label="Test voice selection"
          value={voice}
          disabled={!!current.current}
          onChange={(e) => setVoice(e.target.value)}
        >
          {!account.defaultVoice && <option value="">Personal default</option>}
          {account.voices.map((v) => (
            <option key={v.id} value={v.id}>
              {v.label}
            </option>
          ))}
        </select>
      ) : null}
      <Button type="button" size="sm" variant="outline" onClick={toggle}>
        {current.current ? 'Stop test' : 'Test voice'}
      </Button>
      <span role="status" className="text-xs text-muted-foreground">
        {status}
      </span>
      {current.current && (
        <div className="flex w-full flex-wrap items-center gap-3 text-xs tabular-nums">
          <span>
            Mic level{' '}
            {level === null ? (
              'unavailable'
            ) : (
              <meter aria-label="Mic level" value={level} min={0} max={100} />
            )}
          </span>
          <span>
            Commit to first audio:{' '}
            {stats?.latencyMs == null ? 'unavailable' : `${stats.latencyMs} ms`}
          </span>
          <span>Interruptions: {stats?.interruptions ?? 'unavailable'}</span>
        </div>
      )}
    </div>
  );
}
