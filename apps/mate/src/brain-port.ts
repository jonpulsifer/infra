import type { ImageContent } from '@earendil-works/pi-ai';
import type { MessageRef, ThreadRef } from './channel.ts';
import type { TeardownReason, TurnIdentityContext } from './lease.ts';
import type { PromptResult, PromptSink } from './sandbox.ts';
import type { SubagentStreamView } from './session-stream.ts';
import type { ThreadRow } from './thread-store.ts';

export interface SubagentTranscriptItem {
  readonly id: string;
  readonly role: 'user' | 'assistant' | 'tool';
  readonly text: string;
  readonly toolName?: string;
  readonly toolState?: 'in_progress' | 'complete' | 'error';
  readonly isError?: boolean;
  readonly timestamp?: string;
}

export interface SubagentDetailView {
  readonly subagent: SubagentStreamView;
  readonly transcript: readonly SubagentTranscriptItem[];
}

export interface InterruptedRun {
  readonly operationId: string;
  readonly startedAt: number;
}

export interface BrainSession {
  readonly steered?: readonly string[];
  readonly key: string;
  readonly ref: ThreadRef;
  readonly resumed: boolean;
  readonly interrupted: InterruptedRun | null;
}

export interface TurnContext {
  readonly wake?: true;
  readonly steer?: (
    admit: (id: string, text: string) => Promise<boolean>,
  ) => Promise<void>;
  readonly crewOwner?: true;
  readonly directPersonal?: true;
  readonly requester?: string;
  readonly rex?: import('./rex-tool.ts').RexGrant;
  readonly asker: string;
  readonly message: MessageRef;
  readonly model?: string;
  readonly effort?: ThreadRow['effort'];
  readonly image?: ImageContent;
  readonly images?: readonly ImageContent[];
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
  cancel(session: BrainSession): Promise<boolean>;
  release(ref: ThreadRef, reason: TeardownReason): Promise<void>;
  releaseHarness?(ref: ThreadRef): Promise<void>;
  forget(ref: ThreadRef): Promise<void>;
  abandon(): Promise<void>;
  listSubagents?(
    row: ThreadRow,
    includePendingReview?: boolean,
  ): Promise<SubagentStreamView[]>;
  subagentTranscript?(
    row: ThreadRow,
    subagentId: string,
    includePendingReview?: boolean,
  ): Promise<SubagentDetailView | null>;
  stopSubagent?(
    row: ThreadRow,
    subagentId: string,
  ): Promise<boolean | 'stopping'>;
  messageSubagent?(
    row: ThreadRow,
    subagentId: string,
    text: string,
    steer?: boolean,
    retryRun?: number,
    retryCreatedAt?: string,
    steerRun?: number,
    steerCreatedAt?: string,
  ): Promise<boolean>;
}
