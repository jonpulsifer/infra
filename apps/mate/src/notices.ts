import type { MintStep } from './lease.ts';
import { NO_REPLY, STOPPED } from './reply.ts';

export const RESTARTED =
  '🔄 Crew restarted and paused here. Reply “continue” to check progress and pick up the task.';
export const RESUMING = '🔄 Crew restarted · Resuming…';
export const RECOVERING_WORKSPACE =
  '🔄 Crew restarted · Checking progress in a fresh workspace…';
export const NEVER_STARTED =
  '🔄 Crew restarted before starting this request. Please resend it.';
export const TURN_WAITING = '⏳ waiting for a free turn';
export const GAVE_UP_WAITING =
  '💤 gave up waiting for a free turn — reply to try again';
export const STORE_DOWN =
  "⚠️ Crew can't reach its memory right now — try again in a minute";
export const THREAD_CLOSED = '💤 closed for now — reply to pick this back up';
export const SANDBOX_RELEASED = '💤 Sandbox released';
export const SANDBOX_SUSPENDED = '💤 Sandbox suspended';
export const SANDBOX_SNAPSHOTTED = '💾 Sandbox snapshotted to S3';
export const SESSION_PAUSED = '💤 Session paused';
export const HARNESS_FAILED = '⚠️ the agent hit an error';
export const UNDELIVERED = "⚠️ couldn't deliver the reply";
export const THREAD_SPENT = '🛑 this thread has used its';
export const DAY_SPENT = '🛑 the daily budget of';

export const RUNS_AS = '🔒 this thread runs as';
export const PROFILE_UNKNOWN = '🚫 no agent opens a thread as';
export const PROFILE_GONE = "⚠️ this thread's agent is not declared:";
export const RECORD_GONE =
  "⚠️ this thread's record is gone — mention Crew in a new thread";
export const PROFILE_PLACE = '🚫 put the agent first:';
export const UNRUN = '⚠️ this assignment never started — reply here to run it';
export const PROFILE_CEILING = '🚫 your agent permissions do not reach';
export const NOT_A_PERSON = '🚫 Crew does not know who is asking';
export const PERSON_DAY_SPENT = '🛑 your daily budget of';
export const NOTHING_TO_STOP = '✋ nothing to stop here';

export const WAITING = '⏳ waiting for a free worker';
export const MINT_STEPS: Record<MintStep, string> = {
  reusing: "⏳ waking this thread's worker",
  resuming: "⏳ resuming this thread's suspended worker",
  adopting: '⏳ grabbing a warm worker',
  restoring: '⏳ restoring workspace snapshot',
  refreshing: '⏳ updating its checkout',
  creating: '⏳ asking for a worker',
  booting: '⏳ booting a worker and cloning the repo',
};
export const CONNECTING = '🔌 connecting to the worker';
export const SANDBOX_READY = '🖥️ worker ready';
export const MINT_FAILED = "⚠️ couldn't start a worker";
export const SANDBOX_LOST =
  '⚠️ the worker died, and its files with it — the next command starts a fresh one';

export const CHATGPT = {
  codeSent: '🔑 Sent you a sign-in code',
  codeWaiting: '🔑 A sign-in is already waiting for its code',
  signedIn: '✅ Crew is signed in to ChatGPT',
  proofFailed: '⚠️ Crew is signed in to ChatGPT, but',
  codeExpired: '⌛ The sign-in code expired unused',
  interrupted: '🔄 Crew restarted before the sign-in finished',
  notSent: "⚠️ Couldn't send you the code",
  noWhisper: '⚠️ Crew cannot send a sign-in code privately here',
  deviceRefused: '⚠️ OpenAI refused to start a device sign-in',
  failed: '⚠️ ChatGPT sign-in failed',
  signedOut: '🔓 Crew signed out of ChatGPT',
  logoutFailed: '⚠️ Crew could not sign out of ChatGPT',
  paused: '⏸️ ChatGPT is paused',
  resumed: '▶️ ChatGPT is not paused',
  status: 'ℹ️ ChatGPT: ',
} as const;

export const LIMIT_FALLBACK =
  "↪️ ChatGPT's usage limit is reached, so Crew answers with";
export const SIGNED_OUT =
  '🔑 Crew is not signed in to ChatGPT, so it answers with';
export const SIGN_IN_BROKE =
  "🔑 Crew's ChatGPT sign-in stopped working, so it answers with";
export const PRIMARY_REFUSING =
  "↪️ ChatGPT is refusing Crew's requests, so it answers with";

export const STOPPED_WAITING =
  '💤 gave up waiting for a worker — reply to try again';
export const SANDBOX_CLOSED = '💤 worker closed — reply to pick this back up';
export const ATTACHING = '🔌 connecting to the agent';
export const ATTACH_FAILED = "⚠️ the worker started but the agent didn't answer";
export const SANDBOX_DIED = '⚠️ the worker died mid-turn';

const PREFIXES: readonly string[] = [
  '🔄 Crew restarted',
  TURN_WAITING,
  GAVE_UP_WAITING,
  STORE_DOWN,
  THREAD_CLOSED,
  SANDBOX_RELEASED,
  SANDBOX_SUSPENDED,
  SANDBOX_SNAPSHOTTED,
  SESSION_PAUSED,
  HARNESS_FAILED,
  UNDELIVERED,
  THREAD_SPENT,
  DAY_SPENT,
  RUNS_AS,
  PROFILE_UNKNOWN,
  PROFILE_GONE,
  RECORD_GONE,
  PROFILE_PLACE,
  PROFILE_CEILING,
  NOT_A_PERSON,
  PERSON_DAY_SPENT,
  UNRUN,
  NOTHING_TO_STOP,
  WAITING,
  ...Object.values(MINT_STEPS),
  CONNECTING,
  SANDBOX_READY,
  MINT_FAILED,
  SANDBOX_LOST,
  ...Object.values(CHATGPT),
  LIMIT_FALLBACK,
  SIGNED_OUT,
  SIGN_IN_BROKE,
  PRIMARY_REFUSING,
  STOPPED_WAITING,
  SANDBOX_CLOSED,
  ATTACHING,
  ATTACH_FAILED,
  SANDBOX_DIED,
  NO_REPLY,
  STOPPED,
];

export function isNotice(content: string): boolean {
  const text = content
    .trim()
    .replace(/\bmate\b/g, 'Crew')
    .replace(/\bsandbox\b/g, 'worker');
  if (!text) return true;
  return PREFIXES.some((prefix) => text.startsWith(prefix));
}
