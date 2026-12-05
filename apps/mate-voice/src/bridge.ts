import { type FromMate, PROTOCOL_VERSION } from '@repo/mate-voice-protocol';
import { relayAdapter } from './adapter.ts';
import { Call, type Connect } from './call.ts';
import type { Config } from './config.ts';
import type { EngineConversation } from './engine.ts';
import type { MateLink } from './link.ts';
import type { Log } from './log.ts';
import type { NativeSpeech } from './native.ts';
import type { Playback } from './playback.ts';
import type { RealtimeRelay } from './realtime-relay.ts';

export const VERSION = '0.1.0';

export interface BridgeDeps {
  config: Config;
  link: Pick<MateLink, 'send'> & Partial<Pick<MateLink, 'sendBinary'>>;
  log: Log;
  connect?: Connect;
  playback?: () => Playback;
  joinTone?: Buffer | null;
  engine?: (call: {
    playback: Playback;
    onEnd(reason: string): void;
  }) => EngineConversation;
  speech?: (call: {
    playback: Playback;
    ownerId: string;
    onTranscript(userId: string, text: string, final: boolean): void;
    onBargeIn(heardChars: number): void;
    onDeaf(reason: string): void;
  }) => NativeSpeech;
  realtime?: (call: {
    playback: Playback;
    ownerId: string;
    onAudio(pcm24k: Buffer): void;
    onTranscript(userId: string, text: string, final: boolean): void;
  }) => RealtimeRelay;
}

export class Bridge {
  private call: Call | null = null;
  private callRealtime = false;
  private engine: EngineConversation | null = null;
  private speech: NativeSpeech | null = null;
  private relay: RealtimeRelay | null = null;
  private orphan: ReturnType<typeof setTimeout> | null = null;
  unvoicedChars = 0;

  constructor(private readonly deps: BridgeDeps) {}

  get inCall(): boolean {
    return this.call !== null;
  }

  onLinkOpen(): void {
    if (this.orphan) clearTimeout(this.orphan);
    this.orphan = null;
    this.deps.link.send({
      type: 'ready',
      protocol: PROTOCOL_VERSION,
      version: VERSION,
      ...(this.deps.realtime ? { realtime: true } : {}),
    });
    if (this.call)
      this.deps.link.send({ type: 'state', call: this.call.state() });
  }

  onLinkClose(): void {
    if (!this.call || this.orphan) return;
    this.orphan = setTimeout(() => {
      this.orphan = null;
      this.deps.log.warn('mate unreachable; leaving the call', {
        orphanMs: this.deps.config.orphanMs,
      });
      this.call?.leave();
    }, this.deps.config.orphanMs);
  }

  async onMessage(message: FromMate): Promise<void> {
    const { log } = this.deps;
    switch (message.type) {
      case 'hello':
        if (message.protocol !== PROTOCOL_VERSION) {
          log.error('mate speaks another protocol', {
            mate: message.protocol,
            bridge: PROTOCOL_VERSION,
          });
        }
        return;
      case 'join':
        await this.join(message);
        return;
      case 'voice_state':
        this.call?.adapter.onVoiceStateUpdate(message.data);
        return;
      case 'voice_server':
        this.call?.adapter.onVoiceServerUpdate(message.data);
        return;
      case 'speak':
        if (this.speech) this.speech.say(message.text, message.final);
        else this.unvoicedChars += message.text.length;
        return;
      case 'announce':
        if (this.speech) this.speech.announce(message.text);
        else this.unvoicedChars += message.text.length;
        return;
      case 'audio_end':
        this.relay?.endAudio();
        return;
      case 'stop_playback':
        if (this.relay) this.relay.hush();
        else if (this.speech) this.speech.hush();
        else this.call?.playback.stop();
        return;
      case 'leave':
        this.call?.leave();
        return;
      case 'heartbeat':
        return;
    }
  }

  onBinary(pcm24k: Buffer): void {
    this.relay?.play(pcm24k);
  }

  stop(): void {
    if (this.orphan) clearTimeout(this.orphan);
    this.orphan = null;
    this.engine?.stop();
    this.engine = null;
    this.speech?.stop();
    this.speech = null;
    this.relay?.stop();
    this.relay = null;
    this.call?.leave();
  }

  private converse(call: Call): void {
    const { link, log } = this.deps;
    if (this.callRealtime && this.deps.realtime) {
      this.relay = this.deps.realtime({
        playback: call.playback,
        ownerId: call.state().ownerId,
        onAudio: (pcm24k) => {
          link.sendBinary?.(pcm24k);
        },
        onTranscript: (userId, text, final) =>
          link.send({ type: 'transcript', speakerId: userId, text, final }),
      });
      return;
    }
    if (this.deps.speech) {
      const speech = this.deps.speech({
        playback: call.playback,
        ownerId: call.state().ownerId,
        onTranscript: (userId, text, final) =>
          link.send({ type: 'transcript', speakerId: userId, text, final }),
        onBargeIn: (heardChars) => link.send({ type: 'barge_in', heardChars }),
        onDeaf: (reason) => {
          if (this.speech !== speech) return;
          log.warn('speech: the call went deaf', { reason });
        },
      });
      this.speech = speech;
      void speech.start();
      return;
    }
    const make = this.deps.engine;
    if (!make) return;
    const engine = make({
      playback: call.playback,
      onEnd: (reason) => {
        if (this.engine !== engine) return;
        this.engine = null;
        this.deps.log.info('speech engine: conversation over', { reason });
      },
    });
    this.engine = engine;
    void engine.start();
  }

  private async join(
    message: Extract<FromMate, { type: 'join' }>,
  ): Promise<void> {
    const { config, link, log } = this.deps;
    if (this.call) {
      log.warn('join while in a call; leaving the old one first');
      this.call.leave();
    }
    this.callRealtime = Boolean(message.realtime && this.deps.realtime);
    const adapter = relayAdapter(
      (payload) => link.send({ type: 'gateway', payload: payload as never }),
      log,
    );
    const call = new Call({
      guildId: message.guildId,
      channelId: message.channelId,
      ownerId: message.ownerId,
      ...(this.callRealtime ? { realtime: true } : {}),
      adapter,
      log,
      joinTimeoutMs: config.joinTimeoutMs,
      rejoinCap: config.rejoinCap,
      resubscribeCap: config.resubscribeCap,
      onState: (state) => {
        link.send({ type: 'state', call: state });
        if (
          state.status === 'ready' &&
          this.call === call &&
          !this.engine &&
          !this.speech &&
          !this.relay
        ) {
          this.converse(call);
        }
        if (state.status === 'destroyed' && this.call === call) {
          this.call = null;
          this.callRealtime = false;
          this.engine?.stop();
          this.engine = null;
          this.speech?.stop();
          this.speech = null;
          this.relay?.stop();
          this.relay = null;
          link.send({ type: 'state', call: null });
        }
      },
      onStall: (reason, code) => link.send({ type: 'stall', reason, code }),
      onSpeaking: (userId, speaking) =>
        link.send({ type: 'speaking', userId, speaking }),
      onFrame: (userId, opus) => {
        if (this.relay) this.relay.hear(userId, opus);
        else if (this.speech) this.speech.hear(userId, opus);
        else if (userId === message.ownerId) this.engine?.hear(opus);
      },
      connect: this.deps.connect,
      playback: this.deps.playback?.(),
      joinTone: this.deps.joinTone,
    });
    this.call = call;
    try {
      await call.join();
    } catch (error) {
      log.warn('join failed', { error: (error as Error).message });
    }
  }
}
