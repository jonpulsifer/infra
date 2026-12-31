import type { ModelThinkingLevel } from '@earendil-works/pi-ai';
import type {
  ChannelName,
  Inbound,
  MessageRef,
  Outcome,
  ReplyAuthor,
  ThreadRef,
  ToolCall,
} from './channel.ts';
import type {
  EngineAccessPolicy,
  GithubPolicy,
  SiteAccessPolicy,
} from './github-policy.ts';
import type { SandboxGoneReason, SandboxState } from './lease.ts';
import type { ThreadTopic } from './thread-topic.ts';

export type ThreadRowState = 'open' | 'closed';
export type ThreadVisibility = 'private' | 'household' | 'space';
export type SpaceId = string;
export type ThreadMemberRole = 'owner' | 'editor' | 'viewer';

export interface ThreadMember {
  readonly threadKey: string;
  readonly personId: string;
  readonly role: ThreadMemberRole;
  readonly addedBy: string;
  readonly createdAt: number;
}

export interface MemberStore {
  listForThread(threadKey: string): Promise<ThreadMember[]>;
  get(threadKey: string, personId: string): Promise<ThreadMember | undefined>;
  listThreadsForPerson(personId: string): Promise<ThreadMember[]>;
  favouritesForPerson(personId: string): Promise<Set<string>>;
  setFavourite(
    threadKey: string,
    personId: string,
    favourite: boolean,
  ): Promise<void>;
  upsert(input: {
    threadKey: string;
    personId: string;
    role: ThreadMemberRole;
    addedBy: string;
  }): Promise<ThreadMember>;
  remove(threadKey: string, personId: string): Promise<boolean>;
  countByThreads(threadKeys: readonly string[]): Promise<Map<string, number>>;
}

export interface TurnMark {
  readonly asker: string;
  readonly message: MessageRef;
  readonly startedAt: number;
  readonly resumes: number;
  readonly team?: {
    readonly coordinator: ReplyAuthor;
    readonly permissionFingerprint: string;
  };
}

export type AutomationOrigin = {
  readonly id: string;
  readonly slug?: string;
  readonly title: string;
  readonly model?: string;
  readonly githubPolicy?: GithubPolicy;
  readonly siteAccess?: SiteAccessPolicy;
  readonly enginePolicy?: EngineAccessPolicy;
};

export interface QueuedPrompt
  extends Pick<Inbound, 'image' | 'images' | 'model' | 'effort'> {
  readonly requiresGrant?: boolean;
  readonly sessionId: string;
  readonly authorId: string;
  readonly message: MessageRef;
  readonly text: string;
  readonly raw: string;
  readonly asked: string | null;
  readonly team?: TurnMark['team'];
}

export interface ThreadRow {
  readonly queued?: readonly QueuedPrompt[];
  readonly key: string;
  readonly ref: ThreadRef;
  readonly state: ThreadRowState;
  readonly sessionId: string;
  readonly quarantined: readonly string[];
  readonly sandbox: string | null;
  readonly sandboxState?: SandboxState;
  readonly activeSnapshotId?: string | null;
  readonly archived?: boolean;
  readonly workspaceReset: SandboxGoneReason | null;
  readonly turns: number;
  readonly turn: TurnMark | null;
  readonly profile: string;
  readonly automationId?: string;
  readonly automationSlug?: string;
  readonly automationOrigin?: AutomationOrigin;
  readonly topic?: ThreadTopic;
  readonly model: string | null;
  readonly effort?: ModelThinkingLevel;
  readonly mcpTools?: readonly string[];
  readonly person: string | null;
  readonly visibility?: ThreadVisibility;
  readonly spaceId?: SpaceId | null;
  readonly createdAt: number;
  readonly chatAt?: number;
  readonly updatedAt: number;
}

export interface ThreadRowPatch {
  readonly queued?: readonly QueuedPrompt[];
  readonly state?: ThreadRowState;
  readonly sessionId?: string;
  readonly quarantined?: readonly string[];
  readonly sandbox?: string | null;
  readonly sandboxState?: SandboxState;
  readonly activeSnapshotId?: string | null;
  readonly archived?: boolean;
  readonly workspaceReset?: SandboxGoneReason | null;
  readonly turns?: number;
  readonly turn?: TurnMark | null;
  readonly visibility?: ThreadVisibility;
  readonly spaceId?: SpaceId | null;
  readonly mcpTools?: readonly string[];
}

export interface ThreadListFilter {
  readonly state?: ThreadRowState;
  readonly channel?: ChannelName;
  readonly person?: string;
}

export interface ThreadStore {
  get(key: string): Promise<ThreadRow | undefined>;
  open(
    ref: ThreadRef,
    profile: string,
    person?: string | null,
    automation?: AutomationOrigin,
  ): Promise<ThreadRow>;
  create(
    ref: ThreadRef,
    profile: string,
    person: string,
    model?: string | null,
    opts?: {
      readonly effort?: ModelThinkingLevel;
      readonly visibility?: ThreadVisibility;
      readonly spaceId?: SpaceId | null;
      readonly mcpTools?: readonly string[];
    },
  ): Promise<boolean>;
  recordPersonTurn(person: string, day: string): Promise<void>;
  personTurns(person: string, day: string): Promise<number>;
  rename(key: string, title: string): Promise<void>;
  setTopic(key: string, topic: ThreadTopic): Promise<void>;
  patch(key: string, patch: ThreadRowPatch): Promise<void>;
  touchChat(key: string): Promise<boolean>;
  archiveIdleWeb(before: number, key?: string): Promise<void>;
  list(filter: ThreadListFilter): Promise<ThreadRow[]>;
  closedBefore(
    before: number,
    limit: number,
    profiles: readonly string[],
  ): Promise<ThreadRow[]>;
  deleteClosed(key: string, before: number): Promise<ThreadRow | undefined>;
  delete(key: string): Promise<void>;
}

export interface TurnTrace {
  readonly thread: string;
  readonly messageId: string;
  readonly author?: ReplyAuthor;
  readonly tools: readonly ToolCall[];
  readonly steps: readonly string[];
  readonly outcome: Outcome | null;
  readonly sandbox: string | null;
  readonly createdAt: number;
}

export interface TurnTraceStore {
  save(trace: Omit<TurnTrace, 'createdAt'>): Promise<void>;
  forMessages(
    thread: string,
    messageIds: readonly string[],
  ): Promise<Map<string, TurnTrace>>;
}
