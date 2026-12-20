import type { VoiceTuning } from '../lib/types.ts';
import { CAPTURE_WORKLET_SOURCE } from './capture-worklet-source.ts';
import { Player } from './playback.ts';
import { parseTalk, type TalkMessage, talkUrl } from './talk.ts';

export type CallState = 'connecting' | 'live' | 'ended';

export type CallHandlers = {
  onState: (state: CallState, reason?: string) => void;
  onLevel?: (level: number | null) => void;
  onMessage: (message: TalkMessage) => void;
};

export function micLevel(frame: ArrayBuffer): number | null {
  if (!frame.byteLength || frame.byteLength % 2) return null;
  const pcm = new DataView(frame);
  let sum = 0;
  for (let i = 0; i < frame.byteLength; i += 2)
    sum += (pcm.getInt16(i, true) / 32768) ** 2;
  const rms = Math.sqrt(sum / (frame.byteLength / 2));
  return Math.max(0, Math.round(100 * (1 + (20 * Math.log10(rms)) / 60)));
}
const HANGUP_GRACE_MS = 1000;

export class Call {
  private readonly context: AudioContext;
  private readonly player: Player;
  private socket: WebSocket | null = null;
  private stream: MediaStream | null = null;
  private capture: AudioWorkletNode | null = null;
  private levelTimer?: ReturnType<typeof setTimeout>;
  private workletUrl: string | null = null;
  private state: CallState = 'connecting';

  constructor(
    private readonly thread: string | null,
    private readonly voice: string,
    private readonly handlers: CallHandlers,
    readonly mode: 'talk' | 'listen' = 'talk',
    private readonly preview?: { persona: string; tuning?: VoiceTuning },
  ) {
    this.context = new AudioContext({ latencyHint: 'interactive' });
    void this.context.resume();
    this.player = new Player(this.context);
    void this.start().catch((error: unknown) =>
      this.end(error instanceof Error ? error.message : 'the call failed'),
    );
  }

  private async start(): Promise<void> {
    if (this.mode === 'talk') {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      if (this.ended) return this.release();
      this.workletUrl = URL.createObjectURL(
        new Blob([CAPTURE_WORKLET_SOURCE], { type: 'application/javascript' }),
      );
      await this.context.audioWorklet.addModule(this.workletUrl);
      if (this.ended) return this.release();
      await this.context.resume();

      if (this.ended) return;
      const source = this.context.createMediaStreamSource(this.stream);
      this.capture = new AudioWorkletNode(this.context, 'mate-capture', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        channelCount: 1,
        channelCountMode: 'explicit',
      });
      const sink = this.context.createGain();
      sink.gain.value = 0;
      source
        .connect(this.capture)
        .connect(sink)
        .connect(this.context.destination);
    } else {
      await this.context.resume();
    }

    if (this.ended) return;
    const socket = new WebSocket(
      talkUrl(
        location,
        this.preview ? null : this.thread,
        this.voice,
        this.preview ? 'preview' : this.mode,
      ),
    );
    socket.binaryType = 'arraybuffer';
    this.socket = socket;
    if (this.preview)
      socket.onopen = () => {
        if (!this.ended)
          socket.send(
            JSON.stringify({
              type: 'preview',
              persona: this.preview?.persona,
              tuning: this.preview?.tuning,
            }),
          );
      };
    if (this.capture) {
      let nextLevel = 0;
      this.capture.port.onmessage = (event: MessageEvent<ArrayBuffer>) => {
        if (
          (!this.preview || this.state === 'live') &&
          socket.readyState === WebSocket.OPEN
        )
          socket.send(event.data);
        if (
          this.preview &&
          !this.ended &&
          this.handlers.onLevel &&
          performance.now() >= nextLevel
        ) {
          nextLevel = performance.now() + 125;
          this.handlers.onLevel(micLevel(event.data));
          clearTimeout(this.levelTimer);
          this.levelTimer = setTimeout(
            () => this.handlers.onLevel?.(null),
            1000,
          );
        }
      };
    }
    socket.onmessage = (event: MessageEvent<ArrayBuffer | string>) =>
      this.receive(event.data);
    socket.onclose = () => this.end('the call closed');
    socket.onerror = () => this.end('the call could not connect');
  }

  private get ended(): boolean {
    return this.state === 'ended';
  }

  private receive(data: ArrayBuffer | string): void {
    if (this.ended) return;
    if (typeof data !== 'string') {
      this.player.enqueue(data);
      return;
    }
    const message = parseTalk(data);
    if (!message) return;
    switch (message.type) {
      case 'ready':
        this.state = 'live';
        this.handlers.onState('live');
        break;
      case 'hush':
        this.player.flush();
        break;
      case 'ended':
        this.end(message.reason || 'the call ended');
        break;
    }
    this.handlers.onMessage(message);
  }

  setVoice(voice: string): void {
    if (this.state === 'ended' || this.mode !== 'talk') return;
    if (this.socket?.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify({ type: 'set_voice', voice }));
    }
  }

  hangup(): void {
    if (this.state === 'ended') return;
    const socket = this.socket;
    if (socket?.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ type: 'hangup' }));
      setTimeout(() => socket.close(1000), HANGUP_GRACE_MS);
    }
    this.end('you hung up', socket?.readyState !== WebSocket.OPEN);
  }

  private end(reason: string, closeSocket = true): void {
    if (this.state === 'ended') return;
    this.state = 'ended';
    if (closeSocket) this.socket?.close(1000);
    this.release();
    this.handlers.onState('ended', reason);
  }

  private release(): void {
    clearTimeout(this.levelTimer);
    this.player.flush();
    if (this.capture) this.capture.port.onmessage = null;
    for (const track of this.stream?.getTracks() ?? []) track.stop();
    if (this.workletUrl) {
      URL.revokeObjectURL(this.workletUrl);
      this.workletUrl = null;
    }
    void this.context.close().catch(() => {});
  }
}
