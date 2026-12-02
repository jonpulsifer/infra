import workletUrl from './capture-worklet.ts?worker&url';
import { Player } from './playback.ts';
import { parseTalk, type TalkMessage, talkUrl } from './talk.ts';

export type CallState = 'connecting' | 'live' | 'ended';

export type CallHandlers = {
  onState: (state: CallState, reason?: string) => void;
  onMessage: (message: TalkMessage) => void;
};

/** How long a hangup waits for the server's `ended` before it closes. */
const HANGUP_GRACE_MS = 1000;

/**
 * One browser voice call. Construct it inside the click handler that starts
 * the call: Safari only lets a user gesture start an AudioContext.
 */
export class Call {
  private readonly context: AudioContext;
  private readonly player: Player;
  private socket: WebSocket | null = null;
  private stream: MediaStream | null = null;
  private capture: AudioWorkletNode | null = null;
  private state: CallState = 'connecting';

  constructor(
    private readonly thread: string | null,
    private readonly voiceProfile: string,
    private readonly handlers: CallHandlers,
  ) {
    this.context = new AudioContext({ latencyHint: 'interactive' });
    void this.context.resume();
    this.player = new Player(this.context);
    void this.start().catch((error: unknown) =>
      this.end(error instanceof Error ? error.message : 'the call failed'),
    );
  }

  private async start(): Promise<void> {
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
    if (this.ended) return this.release();
    await this.context.audioWorklet.addModule(workletUrl);
    if (this.ended) return this.release();
    await this.context.resume();

    const source = this.context.createMediaStreamSource(this.stream);
    this.capture = new AudioWorkletNode(this.context, 'mate-capture', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      channelCount: 1,
      channelCountMode: 'explicit',
    });
    // A worklet only runs while the graph pulls on it; the muted gain pulls.
    const sink = this.context.createGain();
    sink.gain.value = 0;
    source
      .connect(this.capture)
      .connect(sink)
      .connect(this.context.destination);

    const socket = new WebSocket(
      talkUrl(location, this.thread, this.voiceProfile),
    );
    socket.binaryType = 'arraybuffer';
    this.socket = socket;
    this.capture.port.onmessage = (event: MessageEvent<ArrayBuffer>) => {
      if (socket.readyState === WebSocket.OPEN) socket.send(event.data);
    };
    socket.onmessage = (event: MessageEvent<ArrayBuffer | string>) =>
      this.receive(event.data);
    socket.onclose = () => this.end('the call closed');
    socket.onerror = () => this.end('the call could not connect');
  }

  private get ended(): boolean {
    return this.state === 'ended';
  }

  private receive(data: ArrayBuffer | string): void {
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

  hangup(): void {
    if (this.state === 'ended') return;
    const socket = this.socket;
    if (socket?.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ type: 'hangup' }));
      setTimeout(() => socket.close(1000), HANGUP_GRACE_MS);
    }
    this.end('you hung up', false);
  }

  private end(reason: string, closeSocket = true): void {
    if (this.state === 'ended') return;
    this.state = 'ended';
    if (closeSocket) this.socket?.close(1000);
    this.release();
    this.handlers.onState('ended', reason);
  }

  private release(): void {
    this.player.flush();
    if (this.capture) this.capture.port.onmessage = null;
    for (const track of this.stream?.getTracks() ?? []) track.stop();
    void this.context.close().catch(() => {});
  }
}
