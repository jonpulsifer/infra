import type { ModelThinkingLevel as ThinkingLevel } from '@earendil-works/pi-ai';
import {
  type Api,
  type AuthEvent,
  type AuthPrompt,
  type Model,
  type Models,
  ModelsError,
} from '@earendil-works/pi-ai';
import { utc as at, type Clock, type Handle } from './clock.ts';
import type { CredentialChange } from './credential-store.ts';
import type { Log } from './log.ts';
import type { ChatgptSignIn, Instruments } from './metrics.ts';
import { CHATGPT, STORE_DOWN } from './notices.ts';
import {
  CHATGPT_PROVIDER,
  type ModelRouter,
  REASONS,
  type RouteReason,
  type RouterStatus,
  refreshFailure,
  spec,
} from './route.ts';
import type { Command, CommandContext, Commands } from './threads.ts';

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
export const REFRESH_MARGIN_MS = 2 * DAY_MS;
export const CHECK_MS = 6 * 3_600_000;
export const RETRY_MS = 15 * MINUTE_MS;
export const LOGIN_TIMEOUT_MS = 16 * MINUTE_MS;
export const PROOF_TIMEOUT_MS = 60_000;
export const PAUSE_DEFAULT_MINUTES = 60;
export const PAUSE_MAX_MINUTES = 7 * 24 * 60;
export const DEVICE_CODE_WAIT_MS = 15_000;
const DEVICE_CODE = 'device_code';
const DEVICE_CODE_SECONDS = 15 * 60;
export const PROOF_PROMPT = 'Reply with the single word pong.';

export type ChatgptCommand =
  | { readonly kind: 'login' | 'status' | 'logout' | 'resume' }
  | { readonly kind: 'pause'; readonly minutes: number };

const COMMAND =
  /^chatgpt (login|status|logout|resume|pause(?: (\d{1,5})m?)?)$/i;

export function parseChatgptCommand(text: string): ChatgptCommand | null {
  const match = COMMAND.exec(text.trim().replace(/\s+/g, ' '));
  const verb = match?.[1]?.split(' ')[0]?.toLowerCase();
  if (!match || !verb) return null;
  if (verb === 'pause') {
    const asked = match[2] ? Number(match[2]) : PAUSE_DEFAULT_MINUTES;
    return {
      kind: 'pause',
      minutes: Math.min(Math.max(asked, 1), PAUSE_MAX_MINUTES),
    };
  }
  return { kind: verb as 'login' | 'status' | 'logout' | 'resume' };
}

export type SignIn =
  | { readonly state: 'unknown' }
  | { readonly state: 'none' }
  | { readonly state: 'good'; readonly expires: number }
  | {
      readonly state: 'refused';
      readonly expires: number;
      readonly at: number;
      readonly by: 'refresh' | 'chatgpt';
    };

export type CheckResult =
  | 'none'
  | 'fresh'
  | 'refreshed'
  | 'refused'
  | 'transient'
  | 'store';

export interface WatchedCredentials {
  read(
    providerId: string,
  ): Promise<{ type: string; expires?: number } | undefined>;
  onChange(listener: (change: CredentialChange) => void): () => void;
}

export interface ChatgptKeeperOptions {
  readonly models: Pick<Models, 'getAuth'>;
  readonly credentials: WatchedCredentials;
  readonly clock: Clock;
  readonly log: Log;
  readonly metrics?: Pick<Instruments, 'chatgpt'>;
  readonly router?: Pick<
    ModelRouter,
    'credentialChanged' | 'authBroken' | 'onTokenRefused'
  > | null;
}

export class ChatgptKeeper {
  private signIn: SignIn = { state: 'unknown' };
  private timer: Handle | null = null;
  private running: Promise<CheckResult> | null = null;
  private stopped = false;
  private writes = 0;
  private refusedAt: number | null = null;

  constructor(private readonly options: ChatgptKeeperOptions) {
    options.credentials.onChange((change) => {
      if (change.providerId !== CHATGPT_PROVIDER) return;
      if (change.stored) this.writes += 1;
      this.refusedAt = null;
      this.set(
        change.stored && change.expires !== null
          ? { state: 'good', expires: change.expires }
          : { state: 'none' },
      );
      options.router?.credentialChanged(change.stored);
    });
    options.router?.onTokenRefused((again) => {
      if (this.stopped) return;
      if (again) this.refusedByChatgpt();
      else void this.forceRefresh();
    });
  }

  state(): SignIn {
    return this.signIn;
  }

  start(ready: Promise<void>): void {
    void ready.then(() => {
      if (!this.stopped) void this.check();
    });
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) this.options.clock.cancel(this.timer);
    this.timer = null;
  }

  check(): Promise<CheckResult> {
    this.running ??= this.run().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  async forceRefresh(): Promise<CheckResult> {
    if ((await this.running) === 'refreshed') return 'refreshed';
    this.refusedAt ??= this.options.clock.now();
    return this.check();
  }

  private async run(): Promise<CheckResult> {
    const force = this.refusedAt !== null;
    const result = await this.attempt(force);
    const failed = result === 'transient' || result === 'store';
    if (force && !failed && this.refusedAt !== null) {
      this.refusedAt = null;
      this.set(this.signIn);
    }
    this.schedule(failed || this.refusedAt !== null ? RETRY_MS : CHECK_MS);
    return result;
  }

  private async attempt(force: boolean): Promise<CheckResult> {
    const { credentials, models, clock, log } = this.options;
    let stored: { type: string; expires?: number } | undefined;
    try {
      stored = await credentials.read(CHATGPT_PROVIDER);
    } catch {
      log.warn('the ChatGPT sign-in could not be read; retrying');
      return 'store';
    }
    if (stored?.type !== 'oauth' || typeof stored.expires !== 'number') {
      this.set({ state: 'none' });
      this.options.router?.credentialChanged(false);
      return 'none';
    }
    const { expires } = stored;
    const known = this.signIn;
    if (known.state === 'refused' && known.expires === expires) {
      return 'refused';
    }
    this.set({ state: 'good', expires });
    const left = expires - clock.now();
    if (!force && left >= REFRESH_MARGIN_MS) return 'fresh';
    const writes = this.writes;
    try {
      const auth = await models.getAuth(CHATGPT_PROVIDER, {
        minOAuthValidityMs: force
          ? Math.max(left, 0) + MINUTE_MS
          : REFRESH_MARGIN_MS,
      });
      if (!auth) return 'none';
    } catch (error) {
      if (this.writes !== writes && this.signIn.state === 'good') {
        return this.refreshed();
      }
      const failure = refreshFailure(error);
      if (failure.kind === 'refused') {
        this.set({ state: 'refused', expires, at: clock.now(), by: 'refresh' });
        this.options.router?.authBroken();
        log.error(
          'OpenAI refused the ChatGPT refresh; Crew stays signed out until `chatgpt login`',
          { status: failure.status },
        );
        return 'refused';
      }
      log.warn('the ChatGPT refresh failed; retrying', { why: failure.why });
      return failure.kind;
    }
    return this.refreshed();
  }

  private refusedByChatgpt(): void {
    const known = this.signIn;
    if (known.state !== 'good') return;
    const { clock, log } = this.options;
    this.set({
      state: 'refused',
      expires: known.expires,
      at: clock.now(),
      by: 'chatgpt',
    });
    log.error(
      'chatgpt.com refused a fresh ChatGPT token too; Crew stays signed out until `chatgpt login`',
    );
  }

  private refreshed(): CheckResult {
    if (this.signIn.state === 'good') {
      this.options.log.info('the ChatGPT token is refreshed', {
        expiresAt: new Date(this.signIn.expires).toISOString(),
      });
    }
    return 'refreshed';
  }

  private schedule(ms: number): void {
    const { clock } = this.options;
    if (this.timer) clock.cancel(this.timer);
    this.timer = null;
    if (this.stopped) return;
    this.timer = clock.after(ms, () => {
      this.timer = null;
      void this.check();
    });
  }

  private set(signIn: SignIn): void {
    this.signIn = signIn;
    this.options.metrics?.chatgpt(gauge(signIn, this.refusedAt));
  }
}

function gauge(signIn: SignIn, refusedAt: number | null): ChatgptSignIn | null {
  switch (signIn.state) {
    case 'unknown':
      return null;
    case 'good':
      return {
        signedIn: true,
        expiresAt: Math.min(signIn.expires, refusedAt ?? signIn.expires),
      };
    default:
      return { signedIn: false, expiresAt: null };
  }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error ?? '');
}

type LoginFailure =
  | { kind: 'expired' }
  | { kind: 'device-refused'; status: number }
  | { kind: 'failed'; why: string };

export function loginFailure(error: unknown): LoginFailure {
  if (error instanceof ModelsError && error.code === 'auth') {
    return {
      kind: 'failed',
      why: 'Crew could not save it, because its memory is unreachable',
    };
  }
  const text = message(error);
  if (/device code login is not enabled/i.test(text)) {
    return { kind: 'device-refused', status: 404 };
  }
  const start = /device code request failed with status (\d{3})/i.exec(text);
  if (start) return { kind: 'device-refused', status: Number(start[1]) };
  if (/device flow timed out/i.test(text)) return { kind: 'expired' };
  if (/device auth failed with status/i.test(text)) {
    return { kind: 'failed', why: 'OpenAI refused the code' };
  }
  const exchange = /token exchange failed \((\d{3})\)/i.exec(text)?.[1];
  if (exchange) {
    return {
      kind: 'failed',
      why: `the token exchange failed (HTTP ${exchange})`,
    };
  }
  if (/accountId|missing fields|Invalid OpenAI Codex device/i.test(text)) {
    return {
      kind: 'failed',
      why: 'OpenAI answered with a token Crew cannot use',
    };
  }
  if (/timed? ?out/i.test(text)) return { kind: 'failed', why: 'it timed out' };
  if (
    error instanceof TypeError ||
    /fetch|connect|socket|network|ECONN|ENOTFOUND/i.test(text)
  ) {
    return { kind: 'failed', why: 'auth.openai.com could not be reached' };
  }
  return { kind: 'failed', why: 'an unexpected error' };
}

class SignInExpired extends Error {}
class SignInCancelled extends Error {}
class SignInInterrupted extends Error {}
class NotWhispered extends Error {}

function refusal(error: unknown): Record<string, unknown> {
  if (!(error instanceof Error)) return { error: 'unknown' };
  const code = (error as { code?: unknown }).code;
  return {
    error: error.name,
    ...(typeof code === 'string' || typeof code === 'number' ? { code } : {}),
  };
}

interface Pending {
  readonly abort: AbortController;
  until: number;
  readonly ended: Promise<void>;
  state: 'starting' | 'waiting' | 'proving';
  verificationUri: string | null;
  userCode: string | null;
}

type Proof =
  | { readonly ok: true; readonly ms: number; readonly at: number }
  | { readonly ok: false; readonly why: string; readonly at: number };

export class ChatgptActionError extends Error {
  constructor(
    readonly status: 400 | 503,
    message: string,
  ) {
    super(message);
  }
}

export interface ChatgptSnapshot {
  readonly enabled: boolean;
  readonly usesPrimary: boolean;
  readonly model: string;
  readonly signIn:
    | { readonly state: 'unknown' }
    | { readonly state: 'none' }
    | {
        readonly state: 'good';
        readonly expiresAt: string;
        readonly expired: boolean;
      }
    | {
        readonly state: 'refused';
        readonly at: string;
        readonly by: 'refresh' | 'chatgpt';
      };
  readonly route: {
    readonly primary: string;
    readonly thinking: ThinkingLevel;
    readonly fallback: {
      readonly model: string;
      readonly thinking: ThinkingLevel;
    } | null;
    readonly now:
      | { readonly route: 'primary' }
      | {
          readonly route: 'fallback';
          readonly reason: RouteReason;
          readonly message: string;
          readonly since: string;
          readonly retryAt: string | null;
          readonly status: number | null;
        };
    readonly requests: { readonly primary: number; readonly fallback: number };
  } | null;
  readonly pendingLogin: {
    readonly state: 'starting' | 'waiting' | 'proving';
    readonly verificationUri: string | null;
    readonly userCode: string | null;
    readonly expiresAt: string;
  } | null;
  readonly proof: {
    readonly ok: boolean;
    readonly ms?: number;
    readonly why?: string;
    readonly at: string;
  } | null;
  readonly lastError: {
    readonly message: string;
    readonly at: string;
  } | null;
}

export interface ChatgptAccountOptions {
  readonly models: Pick<Models, 'login' | 'logout' | 'completeSimple'>;
  readonly keeper: ChatgptKeeper;
  readonly credentials: Pick<WatchedCredentials, 'read'>;
  readonly model: Model<Api> | null;
  readonly lane: {
    readonly model: Model<Api>;
    readonly thinking: ThinkingLevel;
  };
  readonly router: Pick<ModelRouter, 'pause' | 'resume' | 'status'> | null;
  readonly clock: Clock;
  readonly log: Log;
  readonly loginTimeoutMs?: number;
  readonly deviceCodeWaitMs?: number;
  readonly onPauseChange?: (untilMs: number | null) => Promise<void> | void;
}

export class ChatgptAccount implements Commands {
  private pending: Pending | null = null;
  private proof: Proof | null = null;
  private lastError: { readonly message: string; readonly at: number } | null =
    null;

  constructor(private readonly options: ChatgptAccountOptions) {}

  parse(text: string): Command | null {
    const command = parseChatgptCommand(text);
    if (!command) return null;
    return { run: (context) => this.run(command, context) };
  }

  paused(): number | null {
    const now = this.options.router?.status().now;
    return now?.route === 'fallback' && now.reason === 'paused'
      ? now.retryAt
      : null;
  }

  snapshot(): ChatgptSnapshot {
    const now = this.options.clock.now();
    const rawSignIn = this.options.keeper.state();
    let signIn: ChatgptSnapshot['signIn'];
    switch (rawSignIn.state) {
      case 'unknown':
        signIn = { state: 'unknown' };
        break;
      case 'none':
        signIn = { state: 'none' };
        break;
      case 'good':
        signIn = {
          state: 'good',
          expiresAt: new Date(rawSignIn.expires).toISOString(),
          expired: rawSignIn.expires <= now,
        };
        break;
      case 'refused':
        signIn = {
          state: 'refused',
          at: new Date(rawSignIn.at).toISOString(),
          by: rawSignIn.by,
        };
        break;
    }
    const routerStatus = this.options.router?.status() ?? null;
    const route: ChatgptSnapshot['route'] = routerStatus
      ? {
          primary: spec(routerStatus.primary),
          thinking: this.options.lane.thinking,
          fallback: routerStatus.fallback
            ? {
                model: spec(routerStatus.fallback.model),
                thinking: routerStatus.fallback.thinking,
              }
            : null,
          now:
            routerStatus.now.route === 'primary'
              ? { route: 'primary' }
              : {
                  route: 'fallback',
                  reason: routerStatus.now.reason,
                  message: REASONS[routerStatus.now.reason],
                  since: new Date(routerStatus.now.since).toISOString(),
                  retryAt:
                    routerStatus.now.retryAt === null
                      ? null
                      : new Date(routerStatus.now.retryAt).toISOString(),
                  status: routerStatus.now.status,
                },
          requests: { ...routerStatus.requests },
        }
      : null;
    return {
      enabled: true,
      usesPrimary: this.usesChatgpt(),
      model: this.named(this.options.model),
      signIn,
      route,
      pendingLogin: this.pending
        ? {
            state: this.pending.state,
            verificationUri: this.pending.verificationUri,
            userCode: this.pending.userCode,
            expiresAt: new Date(this.pending.until).toISOString(),
          }
        : null,
      proof: this.proof
        ? this.proof.ok
          ? {
              ok: true,
              ms: this.proof.ms,
              at: new Date(this.proof.at).toISOString(),
            }
          : {
              ok: false,
              why: this.proof.why,
              at: new Date(this.proof.at).toISOString(),
            }
        : null,
      lastError: this.lastError
        ? {
            message: this.lastError.message,
            at: new Date(this.lastError.at).toISOString(),
          }
        : null,
    };
  }

  async startWebLogin(): Promise<ChatgptSnapshot> {
    const { clock, log, models } = this.options;
    try {
      await this.options.credentials.read(CHATGPT_PROVIDER);
    } catch {
      log.warn('no ChatGPT sign-in starts while mate-db cannot be read');
      throw new ChatgptActionError(503, STORE_DOWN);
    }
    if (this.pending) return this.snapshot();
    this.lastError = null;
    const abort = new AbortController();
    const ended = Promise.withResolvers<void>();
    const codeReady = Promise.withResolvers<void>();
    const pending: Pending = {
      abort,
      until: clock.now() + DEVICE_CODE_SECONDS * 1000,
      ended: ended.promise,
      state: 'starting',
      verificationUri: null,
      userCode: null,
    };
    this.pending = pending;
    const timeout = clock.after(
      this.options.loginTimeoutMs ?? LOGIN_TIMEOUT_MS,
      () => abort.abort(new SignInExpired()),
    );
    const notify = (event: AuthEvent) => {
      if (event.type !== 'device_code') return;
      const now = clock.now();
      const seconds = event.expiresInSeconds ?? DEVICE_CODE_SECONDS;
      pending.until = now + seconds * 1000;
      pending.verificationUri = event.verificationUri;
      pending.userCode = event.userCode;
      pending.state = 'waiting';
      codeReady.resolve();
    };
    const prompt = async (asked: AuthPrompt): Promise<string> => {
      if (
        asked.type === 'select' &&
        asked.options.some((option) => option.id === DEVICE_CODE)
      ) {
        return DEVICE_CODE;
      }
      throw new Error(`Crew answers no ${asked.type} prompt`);
    };
    void (async () => {
      try {
        await models.login(CHATGPT_PROVIDER, 'oauth', {
          signal: abort.signal,
          prompt,
          notify,
        });
        pending.state = 'proving';
        codeReady.resolve();
        log.info('Crew is signed in to ChatGPT');
        await this.options.keeper.check();
        await this.prove();
      } catch (error) {
        this.recordWebFailure(abort.signal.reason ?? error);
      } finally {
        clock.cancel(timeout);
        if (this.pending === pending) this.pending = null;
        codeReady.resolve();
        ended.resolve();
      }
    })();
    let waitHandle: Handle | null = null;
    const wait = new Promise<void>((resolve) => {
      waitHandle = clock.after(
        this.options.deviceCodeWaitMs ?? DEVICE_CODE_WAIT_MS,
        resolve,
      );
    });
    await Promise.race([codeReady.promise, ended.promise, wait]);
    if (waitHandle) clock.cancel(waitHandle);
    return this.snapshot();
  }

  async cancelLogin(): Promise<ChatgptSnapshot> {
    const pending = this.pending;
    if (pending) {
      pending.abort.abort(new SignInCancelled());
      await pending.ended;
    }
    return this.snapshot();
  }

  async logoutWeb(): Promise<ChatgptSnapshot> {
    if (this.pending) {
      const pending = this.pending;
      pending.abort.abort(new SignInCancelled());
      await pending.ended;
    }
    try {
      await this.options.models.logout(CHATGPT_PROVIDER);
    } catch {
      throw new ChatgptActionError(
        503,
        `${CHATGPT.logoutFailed}, because its memory is unreachable.`,
      );
    }
    this.proof = null;
    this.lastError = null;
    this.options.log.info('Crew signed out of ChatGPT');
    return this.snapshot();
  }

  async testConnection(): Promise<ChatgptSnapshot> {
    await this.prove();
    return this.snapshot();
  }

  async pauseWeb(minutes: number): Promise<ChatgptSnapshot> {
    const { clock, router } = this.options;
    const fallback = this.fallback();
    if (!router || !fallback) {
      throw new ChatgptActionError(400, this.unrouted('pause'));
    }
    const clamped = Math.min(
      Math.max(Math.round(minutes), 1),
      PAUSE_MAX_MINUTES,
    );
    const until = clock.now() + clamped * MINUTE_MS;
    router.pause(until);
    await this.options.onPauseChange?.(until);
    return this.snapshot();
  }

  async resumeWeb(): Promise<ChatgptSnapshot> {
    const { router } = this.options;
    const fallback = this.fallback();
    if (!router || !fallback) {
      throw new ChatgptActionError(400, this.unrouted('resume'));
    }
    router.resume();
    await this.options.onPauseChange?.(null);
    return this.snapshot();
  }

  private recordWebFailure(reason: unknown): void {
    if (reason instanceof SignInCancelled) return;
    const now = this.options.clock.now();
    if (reason instanceof SignInInterrupted) {
      this.options.log.info('Crew stops waiting for the ChatGPT sign-in code');
      this.lastError = {
        message: 'Crew restarted before the sign-in finished.',
        at: now,
      };
      return;
    }
    const failure: LoginFailure =
      reason instanceof SignInExpired
        ? { kind: 'expired' }
        : loginFailure(reason);
    this.options.log.warn('the ChatGPT sign-in failed', {
      why: failure.kind === 'failed' ? failure.why : failure.kind,
    });
    switch (failure.kind) {
      case 'expired':
        this.lastError = {
          message: 'The sign-in code expired unused.',
          at: now,
        };
        return;
      case 'device-refused':
        this.lastError = {
          message: `OpenAI refused to start a device sign-in (HTTP ${failure.status}), which it does when device sign-in is off for the account.`,
          at: now,
        };
        return;
      case 'failed':
        this.lastError = {
          message: `ChatGPT sign-in failed: ${failure.why}.`,
          at: now,
        };
    }
  }

  async stop(): Promise<void> {
    const pending = this.pending;
    if (!pending) return;
    pending.abort.abort(new SignInInterrupted());
    await pending.ended;
  }

  private async run(
    command: ChatgptCommand,
    context: CommandContext,
  ): Promise<void> {
    switch (command.kind) {
      case 'login':
        return this.login(context);
      case 'status':
        return this.say(context, this.status());
      case 'logout':
        return this.logout(context);
      case 'pause':
        return this.pause(context, command.minutes);
      case 'resume':
        return this.resume(context);
    }
  }

  private async login(context: CommandContext): Promise<void> {
    const { channel, thread, authorId } = context;
    const { clock, log, models } = this.options;
    try {
      await this.options.credentials.read(CHATGPT_PROVIDER);
    } catch {
      log.warn('no ChatGPT sign-in starts while mate-db cannot be read');
      await this.say(context, STORE_DOWN);
      return;
    }
    if (this.pending) {
      await this.say(
        context,
        `${CHATGPT.codeWaiting}, until ${at(this.pending.until, clock.now())}.`,
      );
      return;
    }
    const whisper = channel.whisper?.bind(channel);
    if (!whisper) {
      await this.say(
        context,
        channel.name === 'web'
          ? '🔑 Open Settings in Crew on the web to connect ChatGPT.'
          : `${CHATGPT.noWhisper}, so it did not start a sign-in.`,
      );
      return;
    }
    const abort = new AbortController();
    const ended = Promise.withResolvers<void>();
    const pending: Pending = {
      abort,
      until: clock.now() + DEVICE_CODE_SECONDS * 1000,
      ended: ended.promise,
      state: 'starting',
      verificationUri: null,
      userCode: null,
    };
    this.pending = pending;
    const timeout = clock.after(
      this.options.loginTimeoutMs ?? LOGIN_TIMEOUT_MS,
      () => abort.abort(new SignInExpired()),
    );
    let told: Promise<void> = Promise.resolve();
    const notify = (event: AuthEvent) => {
      if (event.type !== 'device_code') return;
      const now = clock.now();
      const seconds = event.expiresInSeconds ?? DEVICE_CODE_SECONDS;
      pending.until = now + seconds * 1000;
      pending.verificationUri = event.verificationUri;
      pending.userCode = event.userCode;
      pending.state = 'waiting';
      const code = `Sign Crew in to ChatGPT: open ${event.verificationUri} while signed in to your own ChatGPT account, and enter ${event.userCode}. The code expires at ${at(pending.until, now)}.`;
      told = whisper(thread, authorId, code).then(
        () =>
          this.say(
            context,
            `${CHATGPT.codeSent}${channel.name === 'discord' ? ' by DM' : ' that only you can see, in this channel'}. It works for ${Math.round(seconds / 60)} minutes.`,
          ),
        (error) => {
          abort.abort(new NotWhispered(undefined, { cause: error }));
        },
      );
    };
    const prompt = async (asked: AuthPrompt): Promise<string> => {
      if (
        asked.type === 'select' &&
        asked.options.some((option) => option.id === DEVICE_CODE)
      ) {
        return DEVICE_CODE;
      }
      throw new Error(`Crew answers no ${asked.type} prompt`);
    };
    try {
      await models.login(CHATGPT_PROVIDER, 'oauth', {
        signal: abort.signal,
        prompt,
        notify,
      });
    } catch (error) {
      await told;
      await this.failed(context, abort.signal.reason ?? error);
      return;
    } finally {
      clock.cancel(timeout);
      this.pending = null;
      ended.resolve();
    }
    await told;
    log.info('Crew is signed in to ChatGPT');
    await this.options.keeper.check();
    await this.say(context, this.signedIn(await this.prove()));
  }

  private async failed(context: CommandContext, reason: unknown) {
    if (reason instanceof SignInCancelled) return;
    if (reason instanceof SignInInterrupted) {
      this.options.log.info('Crew stops waiting for the ChatGPT sign-in code');
      await this.say(
        context,
        `${CHATGPT.interrupted}. Say \`chatgpt login\` again for a new code.`,
      );
      return;
    }
    const discord = context.channel.name === 'discord';
    if (reason instanceof NotWhispered) {
      this.options.log.warn(
        'the ChatGPT sign-in code could not be sent privately',
        refusal(reason.cause),
      );
      await this.say(
        context,
        discord
          ? `${CHATGPT.notSent} by DM, so Crew cancelled the sign-in. Allow direct messages from members of this server, then say \`chatgpt login\` again.`
          : `${CHATGPT.notSent} privately, so Crew cancelled the sign-in. Say \`chatgpt login\` again.`,
      );
      return;
    }
    const failure: LoginFailure =
      reason instanceof SignInExpired
        ? { kind: 'expired' }
        : loginFailure(reason);
    this.options.log.warn('the ChatGPT sign-in failed', {
      why: failure.kind === 'failed' ? failure.why : failure.kind,
    });
    switch (failure.kind) {
      case 'expired':
        await this.say(
          context,
          `${CHATGPT.codeExpired}. Say \`chatgpt login\` for a new one.`,
        );
        return;
      case 'device-refused':
        await this.say(
          context,
          `${CHATGPT.deviceRefused} (HTTP ${failure.status}), which it does when device sign-in is off for the account.`,
        );
        return;
      case 'failed':
        await this.say(context, `${CHATGPT.failed}: ${failure.why}.`);
    }
  }

  private async prove(): Promise<Proof> {
    const { clock, log, model, models } = this.options;
    const startedAt = clock.now();
    if (!model)
      return { ok: false, why: 'pi lists no ChatGPT model', at: startedAt };
    const seen: { status: number | null } = { status: null };
    let why: string;
    try {
      const answer = await models.completeSimple(
        model,
        {
          messages: [
            { role: 'user', content: PROOF_PROMPT, timestamp: Date.now() },
          ],
        },
        {
          reasoning: 'low',
          transport: 'sse',
          timeoutMs: PROOF_TIMEOUT_MS,
          signal: AbortSignal.timeout(PROOF_TIMEOUT_MS),
          onResponse: (response) => {
            seen.status = response.status;
          },
        },
      );
      if (answer.stopReason !== 'error' && answer.stopReason !== 'aborted') {
        this.proof = { ok: true, ms: clock.now() - startedAt, at: clock.now() };
        return this.proof;
      }
      why = proofFailure(
        answer.stopReason,
        answer.errorMessage ?? '',
        seen.status,
      );
    } catch (error) {
      why = proofFailure('error', message(error), seen.status);
    }
    log.warn('the ChatGPT test request failed', { why });
    this.proof = { ok: false, why, at: clock.now() };
    return this.proof;
  }

  private signedIn(proof: Proof): string {
    const tested = this.named(this.options.model);
    const lane = spec(this.options.lane.model);
    const fallback = this.fallback();
    if (!this.usesChatgpt()) {
      if (proof.ok) {
        return `${CHATGPT.signedIn}. A test request to ${tested} answered in ${seconds(proof.ms)}. MATE_MODEL is ${lane}, so turns do not use it yet.`;
      }
      return `${CHATGPT.proofFailed} a test request to ${tested} failed (${proof.why}). Crew keeps answering with ${lane}; \`chatgpt status\` says more.`;
    }
    if (proof.ok) {
      return `${CHATGPT.signedIn}. A test request to ${tested} answered in ${seconds(proof.ms)}, so turns use it from now on${fallback ? `, with ${fallback} as the fallback` : ''}.`;
    }
    const meanwhile = fallback
      ? `Crew answers with ${fallback} while ChatGPT fails`
      : 'Crew has no fallback, so turns fail while ChatGPT does';
    return `${CHATGPT.proofFailed} a test request to ${tested} failed (${proof.why}). ${meanwhile}; \`chatgpt status\` says more.`;
  }

  private async logout(context: CommandContext): Promise<void> {
    this.pending?.abort.abort(new SignInCancelled());
    try {
      await this.options.models.logout(CHATGPT_PROVIDER);
    } catch {
      await this.say(
        context,
        `${CHATGPT.logoutFailed}, because its memory is unreachable. Say \`chatgpt logout\` again in a minute.`,
      );
      return;
    }
    this.proof = null;
    this.options.log.info('Crew signed out of ChatGPT');
    const answering = this.usesChatgpt()
      ? this.fallback()
      : spec(this.options.lane.model);
    const then = answering
      ? ` and answers with ${answering}`
      : ', and turns fail until the next sign-in';
    await this.say(
      context,
      `${CHATGPT.signedOut}${then}. Its last tokens stay valid at OpenAI until they expire; to end them now, sign out of all sessions in ChatGPT's security settings.`,
    );
  }

  private async pause(context: CommandContext, minutes: number) {
    const { clock, router } = this.options;
    const fallback = this.fallback();
    if (!router || !fallback) {
      await this.say(context, `${CHATGPT.status}${this.unrouted('pause')}`);
      return;
    }
    const now = clock.now();
    const until = now + minutes * MINUTE_MS;
    router.pause(until);
    this.options.onPauseChange?.(until);
    await this.say(
      context,
      `${CHATGPT.paused} until ${at(until, now)}, or until Crew restarts, and ${fallback} answers. Say \`chatgpt resume\` to end it sooner.`,
    );
  }

  private async resume(context: CommandContext) {
    const { router } = this.options;
    const fallback = this.fallback();
    if (!router || !fallback) {
      await this.say(context, `${CHATGPT.status}${this.unrouted('resume')}`);
      return;
    }
    router.resume();
    this.options.onPauseChange?.(null);
    const now = router.status().now;
    await this.say(
      context,
      now.route === 'fallback' && now.retryAt === null
        ? `${CHATGPT.resumed}, but ${REASONS[now.reason]}, so ${fallback} answers until a sign-in.`
        : `${CHATGPT.resumed}, so the next request tries it.`,
    );
  }

  private unrouted(verb: 'pause' | 'resume'): string {
    return this.usesChatgpt()
      ? `MATE_FALLBACK_MODEL is none, so nothing answers in ChatGPT's place and there is nothing to ${verb}.`
      : `turns use ${spec(this.options.lane.model)}, not ChatGPT, so there is nothing to ${verb}.`;
  }

  private usesChatgpt(): boolean {
    return this.options.lane.model.provider === CHATGPT_PROVIDER;
  }

  private fallback(): string | null {
    const fallback = this.options.router?.status().fallback;
    return fallback ? spec(fallback.model) : null;
  }

  private status(): string {
    const now = this.options.clock.now();
    const signIn = this.options.keeper.state();
    const { lane, router } = this.options;
    const lines = [`${CHATGPT.status}${signInLine(signIn, now)}`];
    if (router) {
      lines.push(...routeLines(router.status(), lane.thinking, now));
    } else {
      lines.push(
        `Turns use ${spec(lane.model)} (${lane.thinking}), not ChatGPT.`,
      );
    }
    if (this.pending) {
      lines.push(
        `A sign-in is waiting for its code, until ${at(this.pending.until, now)}.`,
      );
    }
    if (this.proof) {
      lines.push(
        this.proof.ok
          ? `The last test request answered in ${seconds(this.proof.ms)}, at ${at(this.proof.at, now)}.`
          : `The last test request failed (${this.proof.why}), at ${at(this.proof.at, now)}.`,
      );
    }
    return lines.join(' ');
  }

  private named(model: Model<Api> | null): string {
    return model ? spec(model) : CHATGPT_PROVIDER;
  }

  private async say(context: CommandContext, text: string): Promise<void> {
    await context.channel.post(context.thread, text).catch((error) =>
      this.options.log.warn('a chatgpt reply failed', {
        threadId: context.thread.thread,
        error: error instanceof Error ? error.name : 'unknown',
      }),
    );
  }
}

function signInLine(signIn: SignIn, now: number): string {
  switch (signIn.state) {
    case 'unknown':
      return 'unknown, because Crew has not read its memory yet or cannot reach it.';
    case 'none':
      return 'not signed in. Say `chatgpt login` to sign in.';
    case 'good':
      return signIn.expires > now
        ? `signed in, token good until ${at(signIn.expires, now)}.`
        : `signed in, but its token expired at ${at(signIn.expires, now)} and Crew has not refreshed it.`;
    case 'refused':
      return signIn.by === 'refresh'
        ? `signed out, because OpenAI refused the token refresh at ${at(signIn.at, now)}. Say \`chatgpt login\` to sign in again.`
        : `signed out, because chatgpt.com refused a fresh token too, at ${at(signIn.at, now)}. Say \`chatgpt login\` to sign in again.`;
  }
}

function routeLines(
  route: RouterStatus,
  thinking: ThinkingLevel,
  now: number,
): string[] {
  const primary = `${spec(route.primary)} (${thinking})`;
  const lines = [
    route.fallback
      ? `Route: ${primary}, fallback ${spec(route.fallback.model)} (${route.fallback.thinking}).`
      : `Route: ${primary}, with no fallback.`,
  ];
  const state = route.now;
  if (state.route === 'primary') {
    lines.push('Now: primary.');
  } else {
    const why = `${REASONS[state.reason]}${state.status === null ? '' : `, HTTP ${state.status}`}`;
    const since = `Now: fallback since ${at(state.since, now)} (${why})`;
    if (state.reason === 'paused' && state.retryAt !== null) {
      lines.push(`${since} until ${at(state.retryAt, now)}.`);
    } else if (state.retryAt === null) {
      lines.push(`${since}, until a sign-in.`);
    } else if (state.retryAt <= now) {
      lines.push(`${since}; the next request tries ChatGPT again.`);
    } else {
      lines.push(
        `${since}; trying ChatGPT again at ${at(state.retryAt, now)}.`,
      );
    }
  }
  lines.push(
    `Since start: ${route.requests.primary} requests on ChatGPT, ${route.requests.fallback} on the fallback.`,
  );
  return lines;
}

function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)} s`;
}

function proofFailure(
  stopReason: string,
  text: string,
  status: number | null,
): string {
  if (stopReason === 'aborted' || /timed? ?out|abort/i.test(text)) {
    return 'it timed out';
  }
  if (status === 429 || /usage limit/i.test(text)) {
    return "ChatGPT's usage limit is reached";
  }
  if (status !== null && status >= 400) return `HTTP ${status}`;
  if (/not configured/i.test(text)) return 'Crew holds no sign-in';
  if (
    status === null &&
    /fetch|connect|socket|network|ECONN|ENOTFOUND/i.test(text)
  ) {
    return 'chatgpt.com could not be reached';
  }
  return 'an unexpected error';
}
