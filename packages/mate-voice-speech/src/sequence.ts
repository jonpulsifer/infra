type Stage =
  | 'ready'
  | 'queued'
  | 'drain'
  | 'speech'
  | 'commit'
  | 'request'
  | 'created'
  | 'overlap'
  | 'first_audio'
  | 'late_audio'
  | 'suppressed'
  | 'audio_end'
  | 'done'
  | 'cancelled'
  | 'cancel'
  | 'interrupt'
  | 'unexpected_end'
  | 'tool_start'
  | 'tool_end'
  | 'tool_error'
  | 'end';

export interface VoiceSample {
  stage: Stage;
  seq: number;
  turn: number;
  response: number;
  elapsedMs: number;
  beforeReady: number;
  queued?: number;
  chunks: number;
  late: number;
  suppressed: number;
  latencyMs?: number;
  tool?: number;
  durationMs?: number;
}

export class Sequence {
  private seq = 0;
  private turn = 0;
  private response = 0;
  beforeReady = 0;
  private readonly started: number;
  private commitAt: number | null = null;
  private latencyFrom: number | null = null;
  private active = false;
  private audioEnded = false;
  private id?: string;
  private chunks = 0;
  private late = 0;
  private suppressed = 0;
  private tools = 0;
  constructor(
    private readonly now: () => number,
    private readonly observe: (sample: VoiceSample) => void,
  ) {
    this.started = now();
  }
  emit(
    stage: Stage,
    extra: Pick<VoiceSample, 'latencyMs' | 'durationMs' | 'tool' | 'queued'> &
      Partial<Pick<VoiceSample, 'response' | 'turn'>> = {},
  ) {
    this.observe({
      stage,
      beforeReady: this.beforeReady,
      seq: ++this.seq,
      turn: this.turn,
      response: this.response,
      elapsedMs: this.now() - this.started,
      chunks: this.chunks,
      late: this.late,
      suppressed: this.suppressed,
      ...extra,
    });
  }
  commit() {
    this.turn++;
    this.commitAt = this.now();
    this.latencyFrom = null;
    this.emit('commit');
  }
  created(id?: string) {
    if (this.active) this.emit('overlap');
    this.response++;
    this.active = true;
    this.id = id;
    this.audioEnded = false;
    this.chunks = this.late = this.suppressed = 0;
    this.latencyFrom = this.commitAt;
    this.commitAt = null;
    this.emit('created');
  }
  private stale(id?: string) {
    return (
      !this.active ||
      (id !== undefined && this.id !== undefined && this.id !== id)
    );
  }
  audio(hushed: boolean, id?: string) {
    if (hushed) {
      if (++this.suppressed === 1) this.emit('suppressed');
      return;
    }
    if (this.audioEnded || this.stale(id)) {
      if (++this.late === 1) this.emit('late_audio');
      return;
    }
    if (++this.chunks === 1)
      this.emit(
        'first_audio',
        this.latencyFrom === null
          ? {}
          : { latencyMs: Math.max(0, this.now() - this.latencyFrom) },
      );
  }
  finish(stage: 'audio_end' | 'done' | 'cancelled', id?: string) {
    if (this.stale(id) || (stage === 'audio_end' && this.audioEnded)) {
      this.emit('unexpected_end');
      return;
    }
    this.audioEnded = true;
    if (stage !== 'audio_end') this.active = false;
    this.emit(stage);
  }
  tool() {
    const tool = ++this.tools;
    const response = this.response;
    const turn = this.turn;
    const start = this.now();
    this.emit('tool_start', { tool });
    return (failed: boolean) =>
      this.emit(failed ? 'tool_error' : 'tool_end', {
        tool,
        response,
        turn,
        durationMs: this.now() - start,
      });
  }
}
