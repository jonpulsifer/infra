import type { SandboxGoneReason } from './lease.ts';
import type { MessageRef, SurfaceName, ThreadRef } from './surface.ts';
import type { ThreadTopic } from './thread-topic.ts';

export type ThreadRowState = 'open' | 'closed';

export interface TurnMark {
  readonly asker: string;
  readonly message: MessageRef;
  readonly startedAt: number;
  readonly resumes: number;
}

export interface ThreadRow {
  readonly key: string;
  readonly ref: ThreadRef;
  readonly state: ThreadRowState;
  readonly sessionId: string;
  readonly quarantined: readonly string[];
  readonly sandbox: string | null;
  readonly workspaceReset: SandboxGoneReason | null;
  readonly turns: number;
  readonly turn: TurnMark | null;
  readonly profile: string;
  readonly topic?: ThreadTopic;
  readonly model: string | null;
  readonly person: string | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface ThreadRowPatch {
  readonly state?: ThreadRowState;
  readonly sessionId?: string;
  readonly quarantined?: readonly string[];
  readonly sandbox?: string | null;
  readonly workspaceReset?: SandboxGoneReason | null;
  readonly turns?: number;
  readonly turn?: TurnMark | null;
}

export interface ThreadListFilter {
  readonly state?: ThreadRowState;
  readonly surface?: SurfaceName;
  readonly person?: string;
}

export interface ThreadStore {
  get(key: string): Promise<ThreadRow | undefined>;
  open(
    ref: ThreadRef,
    profile: string,
    person?: string | null,
  ): Promise<ThreadRow>;
  create(
    ref: ThreadRef,
    profile: string,
    person: string,
    model?: string | null,
  ): Promise<boolean>;
  claimTurn(profile: string, day: string, cap: number): Promise<boolean>;
  claimPersonTurn(person: string, day: string, cap: number): Promise<boolean>;
  personTurns(person: string, day: string): Promise<number>;
  setTopic(key: string, topic: ThreadTopic): Promise<void>;
  patch(key: string, patch: ThreadRowPatch): Promise<void>;
  list(filter: ThreadListFilter): Promise<ThreadRow[]>;
  closedBefore(
    before: number,
    limit: number,
    profiles: readonly string[],
  ): Promise<ThreadRow[]>;
  deleteClosed(key: string, before: number): Promise<ThreadRow | undefined>;
  delete(key: string): Promise<void>;
}
