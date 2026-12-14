import type { ImageContent } from '@earendil-works/pi-ai';
import type { MessageRef, ThreadRef } from './channel.ts';
import type { TeardownReason, TurnIdentityContext } from './lease.ts';
import type { PromptResult, PromptSink } from './sandbox.ts';
import type { ThreadRow } from './thread-store.ts';

export interface InterruptedRun {
  readonly operationId: string;
  readonly startedAt: number;
}

export interface BrainSession {
  readonly key: string;
  readonly ref: ThreadRef;
  readonly resumed: boolean;
  readonly interrupted: InterruptedRun | null;
}

export interface TurnContext {
  readonly rex?: import('./rex-tool.ts').RexGrant;
  readonly asker: string;
  readonly message: MessageRef;
  readonly model?: string;
  readonly image?: ImageContent;
  readonly turnContext?: TurnIdentityContext;
}

export class BrainUnavailable extends Error {
  override readonly name = 'BrainUnavailable';
}

export class TurnAbandoned extends Error {
  override readonly name = 'TurnAbandoned';
}

export interface Brain {
  open(row: ThreadRow): Promise<BrainSession>;
  prompt(
    session: BrainSession,
    text: string,
    sink: PromptSink,
    turn: TurnContext,
  ): Promise<PromptResult>;
  resume(
    session: BrainSession,
    sink: PromptSink,
    turn: TurnContext,
  ): Promise<PromptResult>;
  discard(session: BrainSession): Promise<void>;
  cancel(session: BrainSession): Promise<void>;
  release(ref: ThreadRef, reason: TeardownReason): Promise<void>;
  releaseHarness?(ref: ThreadRef): Promise<void>;
  forget(ref: ThreadRef): Promise<void>;
  abandon(): Promise<void>;
}
