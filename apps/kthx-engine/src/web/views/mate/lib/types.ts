import type { AgentSprite, SpriteRecipe } from '@repo/agent-sprites/recipe';
import type { AgentBlock, AgentBlockKind } from './agent-blocks.ts';

export type GithubPreset =
  'read' | 'triage' | 'contribute' | 'maintain' | 'custom';

export type PermissionLevel = 'read' | 'write' | 'admin';

export type GithubRepoPolicyEntry = {
  repo: string;
  preset: GithubPreset;
  permissions?: Record<string, PermissionLevel>;
};

export type GithubPolicy = {
  mode: 'none' | 'selected';
  repos: GithubRepoPolicyEntry[];
};

export type PersonalGithubSettings = {
  revision: number;
  checkout: string;
  repos: GithubRepoPolicyEntry[];
  checkoutActionsWrite: boolean;
  actionsWriteAllowed: boolean;
};

export type SiteGrantRole = 'viewer' | 'editor' | 'admin';

export type SiteAccessPolicy = {
  allowedSites?: string[] | null;
  maxRole?: SiteGrantRole;
};

export type EngineAccessPolicy = {
  role: 'none' | 'viewer' | 'deployer' | 'admin';
  allowedApps?: string[] | null;
  allowedCommands?: string[] | null;
};

export type DiscoveredRepository = {
  fullName: string;
  owner: string;
  name: string;
  installationId: number;
  private: boolean;
  defaultBranch: string;
};

export type SiteGrant = {
  site: string;
  subject: string;
  role: SiteGrantRole;
  grantedBy: string;
  createdAt: string;
  updatedAt: string;
};

export type AutomationInput = {
  title: string;
  slug?: string;
  prompt: string;
  profile: string;
  model?: string | null;
  enabled: boolean;
  schedule: { time: string; timezone: string; weekday: number | null };
  githubPolicy?: GithubPolicy;
  siteAccess?: SiteAccessPolicy;
  enginePolicy?: EngineAccessPolicy;
};

export type ScheduledAutomation = AutomationInput & {
  id: string;
  slug?: string;
  identityEmail?: string;
};

export type AutomationCatalogue = {
  automations: ScheduledAutomation[];
  profiles: string[];
  profileNames?: Record<string, string>;
  profileSprites?: Record<string, AgentSprite>;
  models?: string[];
};

export type ThreadState = 'idle' | 'queued' | 'running' | 'closed';
export type SandboxState = 'active' | 'suspended' | 'snapshotted' | 'none';
export type SnapshotKind = 'cold' | 'checkpoint';
export type SnapshotTrigger =
  'quiet' | 'preempted' | 'suspend-expired' | 'manual' | 'no-pvc';
export type SnapshotCodec = 'tar.zst' | 'tar.gz';

export type ThreadSnapshot = {
  id: string;
  threadKey: string;
  kind: SnapshotKind;
  trigger: SnapshotTrigger;
  label: string | null;
  sandboxName: string | null;
  sizeBytes: number;
  sha256: string;
  codec: SnapshotCodec;
  gitBranch: string | null;
  gitSha: string | null;
  gitDirty: boolean | null;
  shapeKey: string | null;
  createdAt: string;
  expiresAt: string | null;
};

export type SnapshotEvent =
  | { action: 'created' | 'restored'; snapshot: ThreadSnapshot }
  | { action: 'deleted'; snapshotId: string };

export type ArtifactVisibility =
  'private' | 'household' | 'unlisted' | 'public';

export type Artifact = {
  site: string;
  threadId?: string;
  threadKey?: string;
  url: string;
  title: string | null;
  visibility: ArtifactVisibility;
  version: number;
  pinnedToOps: boolean;
  pinnedTitle: string | null;
  createdBy?: string | null;
  updatedAt?: string;
};

export type ArtifactEvent = {
  site: string;
  url: string;
  title: string | null;
  visibility: ArtifactVisibility;
  version: number;
  pinnedToOps: boolean;
  pinnedTitle?: string | null;
  filesChanged?: readonly string[];
  deleted?: boolean;
};

export type SiteFileItem = {
  path: string;
  content: string;
  encoding: 'utf8' | 'base64';
  size: number;
  contentType: string;
};

export type SiteUploadItem = {
  path: string;
  url: string;
  size: number;
  type: string;
  updated_at: string;
};

export type ThreadVisibility = 'private' | 'household' | 'space';
export type SpaceId = string;
export type ThreadMemberRole = 'owner' | 'editor' | 'viewer';

export type CallPeer = {
  id: string;
  name: string;
  mode: 'talk' | 'listen';
};

export type DiscordVoice = {
  inCall: boolean;
  voice: string | null;
};

export type Thread = {
  id: string;
  title: string;
  pullDiffs?: Record<
    string,
    { files: number; additions: number; deletions: number }
  >;
  pullObserved?: Record<string, number>;
  pullStates?: Record<string, string>;
  pullLinks?: string[];
  summary?: string;
  topicPending?: boolean;
  profile: string;
  sprite?: AgentSprite;
  automationId?: string;
  model?: string | null;
  effort?: string;
  sandbox?: string | null;
  sandboxState?: SandboxState;
  activeSnapshotId?: string | null;
  workerMetricsUrl?: string | null;
  state: ThreadState;
  turns?: number;
  updatedAt: string;
  source?: 'slack' | 'discord';
  archived?: boolean;
  favourite?: boolean;
  visibility?: ThreadVisibility;
  spaceId?: SpaceId | null;
  ownerId?: string | null;
  role?: ThreadMemberRole;
  canDrive?: boolean;
  canReply?: boolean;
  canStop?: boolean;
  memberCount?: number;
  wait?: 'timer' | 'reply';
  callPeers?: CallPeer[];
};

export type PersonSummary = {
  id: string;
  name: string;
  profile: string;
  admin: boolean;
  superAdmin?: boolean;
};

export type ThreadMember = {
  personId: string;
  name: string;
  profile: string | null;
  role: ThreadMemberRole;
  addedBy: string;
};

export type PresenceParticipant = {
  personId: string;
  name: string;
  joinedAt?: number;
};

export type PresenceState = {
  participants: PresenceParticipant[];
  typing: { personId: string; name: string }[];
};

export type SubagentIsolation = 'shared' | 'worktree' | 'ephemeral-sandbox';
export type SubagentStatus = 'running' | 'idle' | 'done' | 'failed' | 'aborted';

export type SubagentHandoff = {
  summary: string;
  status: 'complete' | 'partial' | 'blocked' | 'failed';
  findings?: string[];
  filesChanged?: string[];
  verification?: string[];
  nextSteps?: string[];
  artifacts?: string[];
  source: 'structured' | 'text-fallback';
};

export type SubagentSummary = {
  id: string;
  parentId: string | null;
  role: string;
  agent?: string;
  title: string;
  model: string;
  isolation: SubagentIsolation;
  mode: 'foreground' | 'background';
  status: SubagentStatus;
  stopping?: boolean;
  pendingReview?: readonly string[];
  run?: number;
  lastIntervention?: string;
  retryRun?: number;
  toolGate?: { run: number; revision: number; held: boolean };
  maxTurns?: number;
  branch?: string | null;
  worktreePath?: string | null;
  currentTool?: string | null;
  liveText?: string;
  toolCount: number;
  turns: number;
  costUsd: number;
  costEstimated?: boolean;
  totalTokens?: number;
  createdAt: string;
  updatedAt: string;
  finishedAt?: string | null;
  handoff?: SubagentHandoff | null;
  error?: string | null;
};

export type SubagentTranscriptItem = {
  id: string;
  role: 'user' | 'assistant' | 'tool';
  text: string;
  toolName?: string;
  toolState?: 'in_progress' | 'complete' | 'error';
  isError?: boolean;
  timestamp?: string;
};

export type SubagentDetail = {
  subagent: SubagentSummary;
  transcript: SubagentTranscriptItem[];
};

export type ToolCallSubagentSummary = {
  id: string;
  role: string;
  agent?: string;
  model?: string;
  isolation?: SubagentIsolation;
  status: SubagentStatus;
  branch?: string | null;
  currentTool?: string | null;
  toolCount?: number;
  turns?: number;
  costUsd?: number;
  costEstimated?: boolean;
  totalTokens?: number;
  summary?: string | null;
};

export type ContextInspector = {
  tiers: (1 | 2 | 3 | 4 | 5)[];
  skills: number;
  repositoryInstructions: number;
  repositorySkills: number;
  agentMemory: boolean;
  sharedMemory: boolean;
  teamMemory?: boolean;
  customPersona: boolean;
  agentInstructions: boolean;
  tools: number;
  shell: boolean;
  delegation: boolean;
};

export type ToolCall = {
  context?: {
    used: number;
    limit: number;
    inspector?: ContextInspector;
    sizes?: { label: string; tokens: number }[];
  };
  id: string;
  title: string;
  state: 'in_progress' | 'complete' | 'error';
  failure?: 'failed' | 'interrupted' | 'unknown';
  diagnostic?: string;
  afterSteps?: number;
  durationMs?: number;
  retryOf?: string[];
  tests?: { passed: number; failed: number; skipped: number };
  subagentId?: string;
  subagent?: ToolCallSubagentSummary;
};

export type Outcome = 'done' | 'stopped' | 'failed';

export type Message = {
  id: string;
  role: 'user' | 'assistant' | 'notice';
  author: string;
  authorId?: string;
  authorName?: string;
  kind?: 'prompt' | 'note';
  text: string;
  tools: ToolCall[];
  steps: string[];
  outcome: Outcome | null;
  createdAt: string;
  imageName?: string;
  imageNames?: string[];
};

export type UploadImage = { name: string; mimeType: string; data: string };

export type Attachment = { name: string; type: string; text: string };

export type SubagentRole =
  'researcher' | 'planner' | 'implementer' | 'reviewer' | 'verifier';
export type SubagentSettings = {
  instructions?: string;
  routing?: 'parent' | 'fast' | 'cross-family';
  model?: string;
  thinking?: 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh';
  maxTurns?: number;
};

export type TeamDefinition = {
  id: string;
  name: string;
  description: string;
  coordinator: string;
  members: string[];
  delegationFlow: string;
};
export type TeamVersion = {
  revision: number;
  kind: 'draft' | 'published';
  at: number;
  actor: string;
  definition: TeamDefinition;
};
export type TeamRecord = {
  id: string;
  revision: number;
  live: TeamDefinition | null;
  history: TeamVersion[];
};
export type TeamCatalogue = {
  teams: TeamRecord[];
  canReviewMemory: boolean;
};
type TeamNote = {
  text: string;
  revision: number;
  actor: string;
  at: number;
};
export type TeamMemory = {
  text: string;
  revision: number;
  proposals: Array<TeamNote & { id: string }>;
  history: TeamNote[];
};

export type AgentDefinition = {
  teammates?: string[];
  links?: Partial<
    Record<AgentBlockKind, { source: string; base: AgentBlock['values'] }>
  >;
  communication?: CommunicationPreferences;
  sprite?: AgentSprite;
  webNarration?: boolean;
  sitePalette?: boolean;
  persona?: string;
  delegationFlow?: string;
  disabledSubagentRoles?: SubagentRole[];
  specialists?: Record<
    string,
    SubagentSettings & {
      baseRole: SubagentRole;
      description: string;
      disabled?: boolean;
    }
  >;
  subagentDefaults?: Partial<Record<SubagentRole, SubagentSettings>>;
  description?: string | null;
  displayName?: string | null;
  defaultModel?: string | null;
  prompt: string;
  tools: string[] | null;
  skills: string[] | null;
  repositories: { name: string; access: 'read' | 'read-write' }[];
  setup: string;
  sandboxPool?: string | null;
  githubPolicy?: GithubPolicy;
  siteAccess?: SiteAccessPolicy;
  enginePolicy?: EngineAccessPolicy;
};

export type AgentRemoval = {
  owner: string;
  sites: readonly string[];
  blockers: readonly string[];
  recipients: readonly { login: string; label: string }[];
};

export type AgentVersions = {
  revision: number;
  history: Array<{
    revision: number;
    kind: 'draft' | 'published';
    label: string;
    actor: string;
    at: number;
    definition: AgentDefinition;
  }>;
};
export type AgentPlaygroundMessage = {
  role: 'user' | 'assistant';
  text: string;
};
export type AgentPlaygroundResult = {
  text: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number | null;
};
export type AgentCatalogue = {
  playground?: { models: string[]; maxMessages: number; maxCharacters: number };
  versioning?: boolean;
  linksRevision?: string;
  settings?: Record<
    string,
    {
      label: string;
      description: string;
      options?: { value: string; label: string; description: string }[];
      defaultValue?: string;
      min?: number;
      max?: number;
    }
  >;
  defaultPersonas?: Record<'deployment' | 'repositories', string>;
  subagentRoles?: Array<{
    id: SubagentRole;
    instructions: string;
    modelTier: 'coding' | 'strong' | 'fast' | 'cross-family';
    defaultMaxTurns: number;
    defaultIsolation: string;
    readOnly: boolean;
  }>;
  agents: {
    id: string;
    identityEmail?: string;
    mode: string;
    workspace?: 'deployment' | 'repositories';
    inheritedGithubPolicy?: GithubPolicy;
    peerOptions?: Array<{ id: string; roles: string[]; reason?: string }>;
    subagentAccess?: false | 'readonly' | 'full';
    builtIn?: boolean;
    personalChat?: true;
    requiredFor?: string;
    permissions?: {
      ceiling: string[];
      eligible: boolean;
      effective?: string[];
    };
    inheritedEngineRole?: 'admin' | 'viewer';
    definition: AgentDefinition;
    tools: string[];
    mcpPatterns?: string[];
    privateMcpPrefixes?: string[];
  }[];
  skills: string[];
  repositories: string[];
  models?: string[];
  customTools: string[];
  customMcpPatterns?: string[];
  customPrivateMcpPrefixes?: string[];
};

export type RexTargetView = {
  id: string;
  label: string;
  host: string;
  directPort?: number;
  direct?: boolean;
};

export type RexHost = {
  name: string;
  host: string;
  platform: 'Linux' | 'Windows' | 'macOS';
  enabled: boolean;
  isDefault: boolean;
};
export type Me = {
  teamTargets?: Record<string, { coordinator: string; description: string }>;
  defaultSprite?: SpriteRecipe | null;
  spaces?: string[];
  rexHost?: string;
  rexTallboyHost?: string;
  rexTargets?: RexTargetView[];
  rexRegistry?: { approved: string[]; rows: RexHost[] };
  canManageAgents?: boolean;
  canManagePersonalGithub?: boolean;
  person: {
    id: string;
    name: string;
    profile: string;
    voice: boolean;
    voicePreview?: boolean;
    owner?: boolean;
    admin?: boolean;
    superAdmin?: boolean;
  };
  profiles: string[];
  profileNames?: Record<string, string>;
  profileSprites?: Record<string, AgentSprite>;
  voices?: { id: string; label: string }[];
  defaultVoice?: string | null;
  models?: string[];
  textOnlyModels?: string[];
  modelEfforts?: Record<string, string[]>;
  defaultModel?: string | null;
  profileDescriptions?: Record<string, string>;
  profileModels?: Record<string, string>;
  personalProfile?: { id: string; personalChat: true; name?: string };
  turnsToday?: number;
  dailyTurns?: number | null;
  turnsPerThread?: number | null;
  unlimited?: boolean;
  fallback?: boolean;
};

export type PrincipalLimitOverride = {
  superAdmin?: boolean;
  unlimited?: boolean;
  dailyTurns?: number | null;
  turnsPerThread?: number | null;
};

export type ProfileLimitOverride = {
  turnsPerThread?: number | null;
  turnsPerDay?: number | null;
};

export type PrincipalLimitEntry = {
  id: string;
  name: string;
  logins: string[];
  profile: string;
  registryProfile?: string;
  agentGrants?: string[];
  profileOverride?: string | null;
  admin: boolean;
  superAdmin: boolean;
  owner?: boolean;
  defaultSuperAdmin: boolean;
  unlimited: boolean;
  defaultDailyTurns: number;
  dailyTurns: number | null;
  turnsPerThread: number | null;
  turnsToday: number;
  override: PrincipalLimitOverride | null;
};

export type ProfileLimitEntry = {
  displayName?: string;
  personalChat?: true;
  id: string;
  mode: 'interactive' | 'automation' | 'job';
  defaultTurnsPerThread: number | null;
  defaultTurnsPerDay: number | null;
  turnsPerThread: number | null;
  turnsPerDay: number | null;
  override: ProfileLimitOverride | null;
};

export type CodexSignIn =
  | { state: 'unknown' }
  | { state: 'none' }
  | { state: 'good'; expiresAt: string; expired: boolean }
  | { state: 'refused'; at: string; by: 'refresh' | 'chatgpt' };

export type CodexRouteNow =
  | { route: 'primary' }
  | {
      route: 'fallback';
      reason:
        | 'limit'
        | 'auth'
        | 'unconfigured'
        | 'transient'
        | 'rejected'
        | 'store'
        | 'paused';
      message: string;
      since: string;
      retryAt: string | null;
      status: number | null;
    };

export type CodexSnapshot = {
  enabled: boolean;
  usesPrimary: boolean;
  model: string;
  signIn: CodexSignIn;
  route: {
    primary: string;
    thinking: string;
    fallback: { model: string; thinking: string } | null;
    now: CodexRouteNow;
    requests: { primary: number; fallback: number };
  } | null;
  pendingLogin: {
    state: 'starting' | 'waiting' | 'proving';
    verificationUri: string | null;
    userCode: string | null;
    expiresAt: string;
  } | null;
  proof: {
    ok: boolean;
    ms?: number;
    why?: string;
    at: string;
  } | null;
  lastError: {
    message: string;
    at: string;
  } | null;
};

export type ModelControl = {
  selected: string | null;
  choices: readonly string[];
  effective: readonly string[];
};

export type SandboxPoolOverview = {
  name: string;
  primary: boolean;
  spares: number;
  egressBandwidth: string | null;
  mirror: string | null;
  runtimes: string[];
};

export type VoiceTuning = {
  interruptions: boolean;
  eagerness: 'default' | 'low' | 'medium' | 'high';
  pace: 'default' | 'slower' | 'faster';
  replyLength: 'default' | 'brief' | 'detailed';
};
export type VoicePolicy = {
  voiceToolsDisabled: boolean;
  voiceSharedToolsDisabled: boolean;
  voiceMcpDisabled: boolean;
  voicePrivateLookupsDisabled: boolean;
  voiceDelegationDisabled: boolean;
  voiceConfirmTasks: boolean;
};
type StreamHealth = {
  attempts: number;
  errors: number;
  completed: number;
  meanMs: number | null;
};
export type ProviderHealthSnapshot = {
  primary: StreamHealth;
  fallback: StreamHealth;
  direct: StreamHealth;
  failures: Record<string, number>;
  masked: number;
  trials: number;
  retries: number;
  recoveries: number;
  lastRecoveryMs: number | null;
};

export type AdminOverview = {
  modelControls?: {
    fallback?: ModelControl;
    titles: ModelControl;
    voice: ModelControl;
    realtime: ModelControl | null;
  };
  providers: {
    codex: CodexSnapshot;
    health?: ProviderHealthSnapshot;
  };
  settings: Partial<VoicePolicy> & {
    voiceTranscripts: boolean;
    spaces?: string[];
    discordVoiceName: string;
    voiceTuning?: VoiceTuning;
    voicePrompt: string;
    defaultVoicePrompt: string;
    dreamMemory: string;
    maxTurnsPerThread?: number | null;
    apertureSpend?: {
      day: string;
      billedUsd: number;
      estimatedUsd: number;
      heldUsd: number;
    } | null;
    apertureBudget?: { dailyUsd: number; alertPercent: number } | null;
    maxTurnsPerDay?: number | null;
    defaultMaxTurnsPerThread?: number;
    defaultMaxTurnsPerDay?: number;
    sandboxShape: SandboxShape;
    defaultSandboxShape: SandboxShape;
    sandboxPool?: string | null;
    turnCap: number | null;
    sandboxCap: number | null;
  };
  limits?: {
    principals: PrincipalLimitEntry[];
    teams?: { id: string; displayName: string }[];
    profiles: ProfileLimitEntry[];
  };
  sandboxes: {
    runtimes: string[];
    mirror: string | null;
    spares: number;
    pools?: SandboxPoolOverview[];
    meter: TurnMeterSummary | null;
    snapshots?: {
      storageClass: string | null;
      homeSize: string;
      workspaceSize: string;
      s3Configured: boolean;
      s3Bucket: string | null;
      maxSuspendMinutes: number;
      retentionDays: number;
      maxSnapshotsPerThread: number;
      count: number;
      totalBytes: number;
    };
  };
  channels: {
    web: {
      enabled: true;
      peopleCount: number;
      voiceEnabled: boolean;
    };
    discord: {
      configured: boolean;
      allowedChannels: number;
      voiceBridgeConnected: boolean;
      inCall: boolean;
    };
  };
  system: {
    storeUp: boolean;
    githubConfigured: boolean;
    mcpServers: string[];
    turnMinutes: number;
    voiceModel: string;
  };
};

export type SandboxShape = {
  runtime: string;
  cpuRequest: string;
  cpuLimit: string | null;
  memoryRequest: string;
  memoryLimit: string;
  scratchLimit: string | null;
};

export type Quantiles = {
  p50: number | null;
  p90: number | null;
  max: number | null;
};

export type TurnMeterSummary = {
  days: number;
  turns: number;
  durationMs: Quantiles;
  firstTokenMs: Quantiles;
  mintMs: Quantiles;
  cpuSeconds: Quantiles;
  memoryPeakBytes: Quantiles;
  ioWriteBytes: Quantiles;
  netRxBytes: Quantiles;
  netTxBytes?: Quantiles;
  cacheHitRatio: number | null;
  sources: Record<string, number>;
  shapes: Record<string, number>;
};

export type EditableAdminSettings = Partial<VoicePolicy> & {
  titleModel?: string | null;
  fallbackModel?: string | null;
  voiceAssistantModel?: string | null;
  realtimeVoiceModel?: string | null;
  voiceTranscripts?: boolean;
  spaces?: string[];
  discordVoiceName?: string;
  voiceTuning?: VoiceTuning;
  voicePrompt?: string;
  dreamMemory?: string;
  maxTurnsPerThread?: number | null;
  apertureBudget?: { dailyUsd: number; alertPercent: number } | null;
  maxTurnsPerDay?: number | null;
  principalLimits?: Record<string, PrincipalLimitOverride>;
  agentGrants?: Record<string, string[]>;
  profileLimits?: Record<string, ProfileLimitOverride>;
  sandboxShape?: SandboxShape;
  sandboxPool?: string | null;
  turnCap?: number | null;
  sandboxCap?: number | null;
};

export type PromptSection = {
  tier: number;
  title: string;
  source: string;
  text: string;
};

type GuardrailPolicy = { core: string | null; vault: string | null };
export type GuardrailsState = {
  policyDefaults?: { core: string; vault: string };
  policy?: GuardrailPolicy | null;
  defaultText: string;
  revision: number;
  text: string | null;
  history: {
    revision: number;
    policy?: GuardrailPolicy | null;
    text: string | null;
    actor: string;
    at: number;
    rollbackTo?: number;
  }[];
};
export type GuardrailsChange = { expectedRevision: number } & (
  | { text: string | null; policy?: GuardrailPolicy | null }
  | { rollbackTo: number }
);
export type CommunicationPreferences = {
  verbosity?: 'minimal' | 'concise' | 'detailed';
  progress?: 'none' | 'milestones' | 'frequent';
  toolLabels?: boolean;
  decisionMarker?: boolean;
  completionSummary?: boolean;
  instructions?: string;
};
