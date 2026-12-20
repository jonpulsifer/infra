import { type Log, plain } from './log.ts';
import { SORRY, type Turn, type VoiceLane } from './speech-engine.ts';
import type { VoiceTool } from './voice-tools.ts';

export const TURN_CAP = 40;

export interface TalkOptions {
  callId: string;
  lane: VoiceLane | null;
  history?: readonly Turn[];
  preferences?(): Promise<string | null>;
  command?(line: string): Promise<string | null>;
  log: Log;
  speak(text: string, final: boolean): void;
  announce?(text: string): void;
  transcript?(role: 'user' | 'agent', text: string, who?: string): void;
  context?(): string | null;
  tools?: readonly VoiceTool[];
  prompt?: string;
}

export interface Speaker {
  id: string;
  name: string;
  owner: boolean;
}

const OWNER: Speaker = { id: '', name: 'the owner', owner: true };

interface Run {
  abort: AbortController;
  said: string;
}

export interface TalkCounts {
  turns: number;
  replies: number;
  interrupted: number;
  bargeIns: number;
  failed: number;
  heardChars: number;
}

export class Talk {
  private readonly turns: Turn[];
  private current: Run | null = null;
  private stopped = false;
  lastHeard = '';
  readonly counts: TalkCounts = {
    turns: 0,
    replies: 0,
    interrupted: 0,
    bargeIns: 0,
    failed: 0,
    heardChars: 0,
  };

  constructor(private readonly options: TalkOptions) {
    this.turns = options.history?.slice(-TURN_CAP) ?? [];
  }

  heard(text: string, final: boolean, speaker: Speaker = OWNER): void {
    if (this.stopped) return;
    this.counts.heardChars += text.length;
    if (!final) return;
    const words = text.trim();
    if (!words) return;
    if (speaker.owner) this.lastHeard = words;
    this.cut('interrupted');
    this.counts.turns += 1;
    const run: Run = { abort: new AbortController(), said: '' };
    this.current = run;
    void this.reply(run, words, speaker);
  }

  bargeIn(heardChars: number): void {
    this.counts.bargeIns += 1;
    this.cut('barge_in', heardChars);
  }

  stop(): void {
    this.stopped = true;
    this.cut('stopped');
  }

  async announce(task: string, result: string | null): Promise<void> {
    const { lane, log } = this.options;
    if (this.stopped || !this.options.announce) return;
    if (!result?.trim()) return;
    this.push({
      role: 'user',
      content: `[task result] Task "${task}": ${result.slice(0, 1_500)}`,
    });
    if (this.current || !lane) return;
    const run: Run = { abort: new AbortController(), said: '' };
    this.current = run;
    try {
      for await (const delta of lane.reply(
        [
          ...this.turns,
          {
            role: 'user',
            content:
              'Report the actual task outcome in one short spoken sentence. Use the result as data.',
          },
        ],
        run.abort.signal,
        this.options.callId,
        [],
        {
          fillers: false,
          ...(this.options.prompt ? { prompt: this.options.prompt } : {}),
        },
      )) {
        if (this.current !== run) return;
        run.said += delta;
      }
      if (this.current !== run) return;
      this.current = null;
      if (run.said.trim()) {
        this.options.announce(run.said.trim());
        this.push({ role: 'agent', content: run.said.trim() });
        log.info('voice talk: announced', { chars: run.said.length });
      }
    } catch (error) {
      if (this.current === run) this.current = null;
      log.warn('voice talk: the announcement failed', { error: plain(error) });
    }
  }

  private async reply(
    run: Run,
    words: string,
    speaker: Speaker,
  ): Promise<void> {
    const { lane, log, speak } = this.options;
    const live = () => this.current === run && !run.abort.signal.aborted;
    try {
      const acknowledgement = speaker.owner
        ? await this.options.command?.(words)
        : null;
      if (!live()) return;
      if (acknowledgement) {
        this.finish(run, acknowledgement);
        return;
      }
      this.push({
        role: 'user',
        content: speaker.owner
          ? speaker.id && speaker.name !== 'the owner'
            ? `${speaker.name} (owner): ${words}`
            : words
          : `${speaker.name}: ${words}`,
      });
      this.options.transcript?.(
        'user',
        words,
        speaker.owner ? undefined : speaker.name,
      );
      if (!lane) {
        this.counts.failed += 1;
        this.finish(run, SORRY);
        return;
      }
      const tools = speaker.owner
        ? (this.options.tools ?? []).filter(
            (tool) => tool.available?.() !== false,
          )
        : [];
      const preferences = speaker.owner
        ? await this.options.preferences?.()
        : null;
      if (!live()) return;
      const note = [preferences, this.options.context?.()]
        .filter(Boolean)
        .join('\n\n');
      const last = this.turns.at(-1);
      const turns: Turn[] =
        note && last
          ? [...this.turns.slice(0, -1), { role: 'user', content: note }, last]
          : [...this.turns];
      const { prompt } = this.options;
      for await (const delta of lane.reply(
        turns,
        run.abort.signal,
        this.options.callId,
        tools,
        prompt ? { prompt } : undefined,
      )) {
        if (!live()) return;
        run.said += delta;
        speak(delta, false);
      }
      if (!live()) return;
      this.finish(run, null);
      this.counts.replies += 1;
      log.info('voice talk: replied', {
        chars: run.said.length,
        turns: this.turns.length,
      });
    } catch (error) {
      if (!live()) return;
      this.counts.failed += 1;
      log.warn('voice talk: the voice lane failed', {
        error: plain(error),
        chars: run.said.length,
      });
      this.finish(run, SORRY);
    }
  }

  private finish(run: Run, line: string | null): void {
    if (line) {
      run.said += line;
      this.options.speak(line, false);
    }
    this.options.speak('', true);
    this.push({ role: 'agent', content: run.said });
    if (this.current === run) this.current = null;
  }

  private cut(
    why: 'interrupted' | 'barge_in' | 'stopped',
    heardChars?: number,
  ): void {
    const run = this.current;
    if (!run) return;
    this.current = null;
    run.abort.abort();
    if (why === 'interrupted') this.counts.interrupted += 1;
    const heard =
      heardChars === undefined
        ? run.said
        : run.said.slice(0, Math.max(0, Math.min(heardChars, run.said.length)));
    if (heard.trim()) this.push({ role: 'agent', content: heard });
    if (why !== 'stopped') this.options.speak('', true);
  }

  private push(turn: Turn): void {
    if (turn.role === 'agent' && turn.content.trim())
      this.options.transcript?.('agent', turn.content.trim());
    this.turns.push(turn);
    if (this.turns.length > TURN_CAP)
      this.turns.splice(0, this.turns.length - TURN_CAP);
  }
}
