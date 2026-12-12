import type { ToolCall } from './channel.ts';

export type Update =
  | { kind: 'text'; delta: string }
  | { kind: 'status'; line: string | null }
  | { kind: 'model'; model: string }
  | { kind: 'tool'; call: ToolCall };

export interface PromptSink {
  update(update: Update): void;
}

export type StopReason = 'end_turn' | 'cancelled' | 'error';

export interface PromptResult {
  stopReason: StopReason;
  error?: string;
  firstTokenMs?: number | null;
  costUsd?: number | null;
  reset?: boolean;
  notice?: string | null;
}
