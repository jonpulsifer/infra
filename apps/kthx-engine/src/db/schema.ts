import { relations, sql } from 'drizzle-orm';
import {
  bigint,
  bigserial,
  boolean,
  check,
  customType,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { BUILD_STATES, LOG_FIDELITIES } from '../adapters/build/contract.ts';
import {
  BLAMES,
  DEPLOY_PHASES,
  FAILURE_REASONS,
} from '../adapters/deploy/contract.ts';
import type { AuthoredManifest } from '../config/manifest.schema.ts';
import type {
  PrerequisiteResult,
  TargetDiscovery,
} from '../domain/capabilities.ts';
import type { Draft } from '../domain/creation-draft.ts';
import type { ArtifactType, DesiredDocument } from '../domain/desired-state.ts';
import type { TargetConnection } from '../domain/target.ts';
import {
  VESSEL_KINDS,
  type VesselDiscovery,
  type VesselLocation,
  type VesselPrerequisiteResult,
} from '../domain/vessel.ts';
import { FUNCTION_TARGETS } from '../functions/contract.ts';
import type { CoreSignature } from '../supply-chain/sign.ts';
import type { BackendProvenanceAssessment } from '../supply-chain/verify.ts';

const jsonbDocument = customType<{ data: unknown; driverData: unknown }>({
  dataType() {
    return 'jsonb';
  },
  toDriver(value) {
    return value;
  },
  fromDriver(value) {
    return typeof value === 'string' ? JSON.parse(value) : value;
  },
});

export const appSourceKind = pgEnum('app_source_kind', ['repo', 'archive']);

export const repositoryAccess = pgEnum('repository_access', [
  'active',
  'frozen',
]);

export const componentKind = pgEnum('component_kind', [
  'service',
  'website',
  'job',
]);

export const reachState = pgEnum('reach_state', ['none', 'private', 'public']);

export const authMode = pgEnum('auth_mode', ['none', 'proxy']);

export const artifactType = pgEnum('artifact_type', [
  'image',
  'files',
  'vercel-output',
]);

export const buildStatus = pgEnum('build_status', ['PENDING', ...BUILD_STATES]);

export const logFidelity = pgEnum('log_fidelity', LOG_FIDELITIES);

export const BUILD_REQUEST_STATES = ['PENDING', 'CLAIMED', 'DONE'] as const;

export const buildRequestState = pgEnum(
  'build_request_state',
  BUILD_REQUEST_STATES,
);

export const deployPhase = pgEnum('deploy_phase', DEPLOY_PHASES);

export const deployReason = pgEnum('deploy_reason', FAILURE_REASONS);

export const blame = pgEnum('blame', BLAMES);

export const datastoreEngine = pgEnum('datastore_engine', [
  'postgres',
  'valkey',
]);

export const datastoreProvenance = pgEnum('datastore_provenance', [
  'managed',
  'external',
]);

export const targetAdapter = pgEnum('target_adapter', [
  'kubernetes',
  'cloudrun',
  'static',
  'vercel',
  'cloudflare-pages',
]);

export const vesselKind = pgEnum('vessel_kind', VESSEL_KINDS);

export const targetStatus = pgEnum('target_status', [
  'connected',
  'disconnected',
]);

export const targetHealth = pgEnum('target_health', ['healthy', 'unhealthy']);

export const configItemKind = pgEnum('config_item_kind', [
  'secret_ref',
  'plain',
  'build_secret',
]);

export const attemptKind = pgEnum('attempt_kind', ['build', 'deploy']);

export const attemptEventType = pgEnum('attempt_event_type', ['log', 'status']);

export const webauthnPurpose = pgEnum('webauthn_purpose', [
  'enrol',
  'sign_in',
  'credential_admin',
  'add_passkey',
  'invite_enrol',
]);

export const installation = pgTable(
  'installation',
  {
    id: integer('id').primaryKey().default(1),
    manifest: jsonbDocument('manifest').$type<AuthoredManifest>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [check('installation_singleton', sql`${table.id} = 1`)],
);

export const repositories = pgTable(
  'repositories',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    fullName: text('full_name').notNull(),
    installationId: text('installation_id').notNull(),
    defaultBranch: text('default_branch').notNull(),
    authoritativeCommit: text('authoritative_commit'),
    configPullRequest: integer('config_pull_request'),
    access: repositoryAccess('access').notNull().default('active'),
    frozenReason: text('frozen_reason'),
    frozenAt: timestamp('frozen_at', { withTimezone: true }),
    reconciledAt: timestamp('reconciled_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique('repositories_full_name_unique').on(table.fullName),
    check(
      'repositories_frozen_has_reason',
      sql`(${table.access} = 'frozen') = (${table.frozenReason} is not null)`,
    ),
  ],
);

export const githubApp = pgTable(
  'github_app',
  {
    id: integer('id').primaryKey().default(1),
    appId: text('app_id').notNull(),
    slug: text('slug').notNull(),
    clientId: text('client_id').notNull(),
    encryptedPrivateKey: text('encrypted_private_key').notNull(),
    encryptedWebhookSecret: text('encrypted_webhook_secret'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [check('github_app_singleton', sql`${table.id} = 1`)],
);

export const apps = pgTable(
  'apps',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    sourceKind: appSourceKind('source_kind').notNull(),
    sourceRepoUrl: text('source_repo_url'),
    sourceRepoSubpath: text('source_repo_subpath'),
    repositoryId: uuid('repository_id').references(() => repositories.id, {
      onDelete: 'restrict',
    }),
    sourceArchiveDigest: text('source_archive_digest'),
    buildRoute: text('build_route'),
    autoDeploy: boolean('auto_deploy').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    lockReason: text('lock_reason'),
    lockedAt: timestamp('locked_at', { withTimezone: true }),
    lockedBy: text('locked_by'),
  },
  (table) => [
    check(
      'apps_lock_has_reason',
      sql`(${table.lockReason} is null) = (${table.lockedAt} is null)`,
    ),
  ],
);

export const components = pgTable(
  'components',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    appId: uuid('app_id')
      .notNull()
      .references(() => apps.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    kind: componentKind('kind').notNull(),
    expose: boolean('expose'),
    schedule: text('schedule'),
    command: jsonbDocument('command').$type<string[]>(),
    args: jsonbDocument('args').$type<string[]>(),
    reach: reachState('reach').notNull().default('private'),
    auth: authMode('auth').notNull().default('proxy'),
    zone: text('zone'),
    vanityLabel: text('vanity_label'),
    placedTargetId: uuid('placed_target_id').references(() => targets.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique('components_app_id_name_unique').on(table.appId, table.name),
  ],
);

export const builds = pgTable(
  'builds',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    componentId: uuid('component_id')
      .notNull()
      .references(() => components.id, { onDelete: 'cascade' }),
    commit: text('commit').notNull(),
    targetShape: text('target_shape').notNull().$type<ArtifactType>(),
    artifactType: artifactType('artifact_type').notNull(),
    artifactDigest: text('artifact_digest'),
    artifactRefs: jsonbDocument('artifact_refs').$type<string[]>(),
    status: buildStatus('status').notNull().default('PENDING'),
    baseDigest: text('base_digest'),
    runner: text('runner'),
    logFidelity: logFidelity('log_fidelity'),
    runUrl: text('run_url'),
    dispatchWaitingOn: text('dispatch_waiting_on'),
    deployOnSuccess: boolean('deploy_on_success').notNull().default(false),
    dispatchId: text('dispatch_id'),
    leasedAt: timestamp('leased_at', { withTimezone: true }),
    dispatchAttempts: integer('dispatch_attempts').notNull().default(0),
    nextDispatchAt: timestamp('next_dispatch_at', { withTimezone: true }),
    provenance:
      jsonbDocument('provenance').$type<BackendProvenanceAssessment>(),
    verifiedBuildLevel: integer('verified_build_level'),
    signature: jsonbDocument('signature').$type<CoreSignature>(),
    buildkitProvenanceRef: text('buildkit_provenance_ref'),
    sbomRef: text('sbom_ref'),
    buildSecretNames: jsonbDocument('build_secret_names').$type<string[]>(),
    bundleDigest: text('bundle_digest'),
    bundleLocation: text('bundle_location'),
    bundleSubpath: text('bundle_subpath'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    commitMessage: text('commit_message'),
    commitAuthor: text('commit_author'),
    commitAuthoredAt: timestamp('commit_authored_at', { withTimezone: true }),
  },
  (table) => [
    unique('builds_component_commit_shape_unique').on(
      table.componentId,
      table.commit,
      table.targetShape,
    ),
  ],
);

export const deploys = pgTable('deploys', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  componentId: uuid('component_id')
    .notNull()
    .references(() => components.id, { onDelete: 'cascade' }),
  targetId: uuid('target_id')
    .notNull()
    .references(() => targets.id, { onDelete: 'restrict' }),
  buildId: bigint('build_id', { mode: 'number' })
    .notNull()
    .references(() => builds.id, { onDelete: 'restrict' }),
  phase: deployPhase('phase').notNull().default('PENDING'),
  reason: deployReason('reason'),
  blame: blame('blame'),
  detail: text('detail'),
  debug: jsonbDocument('debug'),
  ref: text('ref'),
  url: text('url'),
  configVersion: text('config_version'),
  desired: jsonbDocument('desired').$type<DesiredDocument>().notNull(),
  orphanedAt: timestamp('orphaned_at', { withTimezone: true }),
  driftedAt: timestamp('drifted_at', { withTimezone: true }),
  observedDigest: text('observed_digest'),
  driftDetail: text('drift_detail'),
  attemptId: text('attempt_id'),
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
  requestedBy: text('requested_by'),
  cancelRequestedAt: timestamp('cancel_requested_at', { withTimezone: true }),
  cancelRequestedBy: text('cancel_requested_by'),
  soakedAt: timestamp('soaked_at', { withTimezone: true }),
  faultyAt: timestamp('faulty_at', { withTimezone: true }),
});

export const componentTargetDesired = pgTable(
  'component_target_desired',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    componentId: uuid('component_id')
      .notNull()
      .references(() => components.id, { onDelete: 'cascade' }),
    targetId: uuid('target_id')
      .notNull()
      .references(() => targets.id, { onDelete: 'cascade' }),
    desiredBuildId: bigint('desired_build_id', { mode: 'number' }).references(
      () => builds.id,
      { onDelete: 'restrict' },
    ),
    desiredDeployId: bigint('desired_deploy_id', {
      mode: 'number',
    }).references(() => deploys.id, { onDelete: 'restrict' }),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique('component_target_desired_pair_unique').on(
      table.componentId,
      table.targetId,
    ),
  ],
);

export const datastores = pgTable(
  'datastores',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    engine: datastoreEngine('engine').notNull(),
    provenance: datastoreProvenance('provenance').notNull(),
    appId: uuid('app_id').references(() => apps.id, { onDelete: 'set null' }),
    vesselId: uuid('vessel_id')
      .notNull()
      .references(() => vessels.id, { onDelete: 'restrict' }),
    ref: text('ref'),
    phase: deployPhase('phase').notNull().default('PENDING'),
    detail: text('detail'),
    connectionRef: text('connection_ref'),
    serverName: text('server_name'),
    requestedStorageGiB: bigint('requested_storage_gib', { mode: 'number' }),
    permittedNamespace: text('permitted_namespace'),
    permittedAt: timestamp('permitted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique('datastores_vessel_name_unique').on(table.vesselId, table.name),
  ],
);

export const vessels = pgTable(
  'vessels',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    kind: vesselKind('kind').notNull(),
    location: jsonbDocument('location').$type<VesselLocation>(),
    servedHosts: text('served_hosts').array(),
    reachableRegistries: text('reachable_registries').array(),
    prerequisites:
      jsonbDocument('prerequisites').$type<
        readonly VesselPrerequisiteResult[]
      >(),
    discovery: jsonbDocument('discovery').$type<VesselDiscovery>(),
    inspectedAt: timestamp('inspected_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [unique('vessels_name_unique').on(table.name)],
);

export const targets = pgTable(
  'targets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    adapter: targetAdapter('adapter').notNull(),
    vesselId: uuid('vessel_id')
      .notNull()
      .references(() => vessels.id, { onDelete: 'restrict' }),
    status: targetStatus('status').notNull().default('connected'),
    rank: integer('rank').notNull(),
    connection: jsonbDocument('connection').$type<TargetConnection>(),
    health: targetHealth('health').notNull(),
    prerequisites:
      jsonbDocument('prerequisites').$type<readonly PrerequisiteResult[]>(),
    discovery: jsonbDocument('discovery').$type<TargetDiscovery>(),
    inspectedAt: timestamp('inspected_at', { withTimezone: true }),
    reaches: reachState('reaches').array(),
    authReaches: reachState('auth_reaches').array(),
    minBuildLevel: integer('min_build_level'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique('targets_vessel_adapter_unique').on(table.vesselId, table.adapter),
  ],
);

export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    displayName: text('display_name').notNull(),
    gatewayIdentity: text('gateway_identity'),
    ownerLogin: text('owner_login'),
    personId: text('person_id'),
    login: text('login'),
    role: text('role').$type<'admin' | 'member'>().notNull().default('member'),
    isOwner: boolean('is_owner').notNull().default(false),
    disabledAt: timestamp('disabled_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique('users_gateway_identity_unique').on(table.gatewayIdentity),
    unique('users_person_id_unique').on(table.personId),
    unique('users_login_unique').on(table.login),
  ],
);

export const memberInvites = pgTable('member_invites', {
  id: uuid('id').primaryKey().defaultRandom(),
  tokenHash: text('token_hash').notNull().unique(),
  personId: text('person_id').notNull(),
  login: text('login').notNull(),
  displayName: text('display_name').notNull(),
  role: text('role').$type<'admin' | 'member'>().notNull().default('member'),
  createdBy: uuid('created_by').references(() => users.id, {
    onDelete: 'set null',
  }),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  consumedAt: timestamp('consumed_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const creationDrafts = pgTable(
  'creation_drafts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    agentId: text('agent_id'),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
    revision: integer('revision').notNull().default(0),
    draft: jsonbDocument('draft').$type<Draft>().notNull(),
    completedAppId: uuid('completed_app_id').references(() => apps.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      'creation_drafts_one_owner',
      sql`num_nonnulls(${table.userId}, ${table.agentId}) = 1`,
    ),
  ],
);

export const credentials = pgTable(
  'credentials',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    credentialId: text('credential_id').notNull(),
    rpId: text('rp_id'),
    publicKey: text('public_key').notNull(),
    algorithm: integer('algorithm').notNull(),
    signCount: bigint('sign_count', { mode: 'number' }).notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
  },
  (table) => [
    unique('credentials_credential_id_unique').on(table.credentialId),
  ],
);

export const sessions = pgTable(
  'sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(),
    kind: text('kind')
      .$type<'browser' | 'agent'>()
      .notNull()
      .default('browser'),
    role: text('role').$type<
      'admin' | 'member' | 'deployer' | 'viewer' | 'none'
    >(),
    allowedApps: jsonbDocument('allowed_apps').$type<string[] | null>(),
    allowedCommands: jsonbDocument('allowed_commands').$type<string[] | null>(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    lastUsedIp: text('last_used_ip'),
    lastUsedAgent: text('last_used_agent'),
  },
  (table) => [unique('sessions_token_hash_unique').on(table.tokenHash)],
);

export const enrolments = pgTable(
  'enrolments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    tokenHash: text('token_hash').notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    consumedAt: timestamp('consumed_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [unique('enrolments_token_hash_unique').on(table.tokenHash)],
);

export const webauthnChallenges = pgTable('webauthn_challenges', {
  challenge: text('challenge').primaryKey(),
  purpose: webauthnPurpose('purpose').notNull(),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
});

export const PINNED_ENVIRONMENT = 'default';

export const configItems = pgTable(
  'config_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    componentId: uuid('component_id')
      .notNull()
      .references(() => components.id, { onDelete: 'cascade' }),
    targetId: uuid('target_id')
      .notNull()
      .references(() => targets.id, { onDelete: 'cascade' }),
    environment: text('environment').notNull().default(PINNED_ENVIRONMENT),
    key: text('key').notNull(),
    kind: configItemKind('kind').notNull().default('secret_ref'),
    storeRef: text('store_ref'),
    storeVersion: text('store_version'),
    plainValue: text('plain_value'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    unique('config_items_scope_key_unique').on(
      table.componentId,
      table.targetId,
      table.environment,
      table.key,
    ),
    check(
      'config_items_environment_pinned',
      sql`${table.environment} = ${sql.raw(`'${PINNED_ENVIRONMENT}'`)}`,
    ),
  ],
);

export const configAction = pgEnum('config_action', ['set', 'removed']);

export const configAuditEvents = pgTable('config_audit_events', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  componentId: uuid('component_id')
    .notNull()
    .references(() => components.id, { onDelete: 'cascade' }),
  targetId: uuid('target_id')
    .notNull()
    .references(() => targets.id, { onDelete: 'cascade' }),
  key: text('key').notNull(),
  action: configAction('action').notNull(),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
  displayName: text('display_name'),
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const attemptEvents = pgTable(
  'attempt_events',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    appId: uuid('app_id')
      .notNull()
      .references(() => apps.id, { onDelete: 'cascade' }),
    componentId: uuid('component_id')
      .notNull()
      .references(() => components.id, { onDelete: 'cascade' }),
    attemptKind: attemptKind('attempt_kind').notNull(),
    buildId: bigint('build_id', { mode: 'number' }).references(
      () => builds.id,
      { onDelete: 'cascade' },
    ),
    deployId: bigint('deploy_id', { mode: 'number' }).references(
      () => deploys.id,
      { onDelete: 'cascade' },
    ),
    eventType: attemptEventType('event_type').notNull(),
    line: text('line'),
    phase: text('phase'),
    resource: text('resource'),
    reason: deployReason('reason'),
    blame: blame('blame'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      'attempt_events_exactly_one_attempt',
      sql`(${table.buildId} is not null) <> (${table.deployId} is not null)`,
    ),
    check(
      'attempt_events_kind_matches_reference',
      sql`(${table.attemptKind} = 'build' and ${table.buildId} is not null) or (${table.attemptKind} = 'deploy' and ${table.deployId} is not null)`,
    ),
    index('attempt_events_build_id_id_idx')
      .on(table.buildId, table.id)
      .where(sql`${table.buildId} is not null`),
    index('attempt_events_deploy_id_id_idx')
      .on(table.deployId, table.id)
      .where(sql`${table.deployId} is not null`),
  ],
);

export const registryCredentials = pgTable('registry_credentials', {
  host: text('host').primaryKey(),
  username: text('username').notNull(),
  secret: text('secret').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const buildRequests = pgTable(
  'build_requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    class: text('class').notNull(),
    request: jsonbDocument('request').notNull(),
    state: buildRequestState('state').notNull().default('PENDING'),
    leaseExpires: timestamp('lease_expires', { withTimezone: true }),
    claimant: text('claimant'),
    result: jsonbDocument('result'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index('build_requests_state_class_created_at_idx').on(
      table.state,
      table.class,
      table.createdAt,
    ),
  ],
);

export const functions = pgTable(
  'functions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull().unique(),
    target: text('target').notNull(),
    source: text('source').notNull(),
    env: text('env'),
    url: text('url'),
    deployedAt: timestamp('deployed_at', { withTimezone: true }),
    error: text('error'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      'functions_target',
      sql`${table.target} in (${sql.raw(
        FUNCTION_TARGETS.map((target) => `'${target}'`).join(','),
      )})`,
    ),
  ],
);

export const sourceBundles = pgTable(
  'source_bundles',
  {
    repository: text('repository').notNull(),
    commit: text('commit').notNull(),
    digest: text('digest').notNull(),
    location: text('location').notNull(),
    stagedAt: timestamp('staged_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    commitMessage: text('commit_message'),
    commitAuthor: text('commit_author'),
    commitAuthoredAt: timestamp('commit_authored_at', { withTimezone: true }),
  },
  (table) => [
    primaryKey({
      name: 'source_bundles_repository_commit_pk',
      columns: [table.repository, table.commit],
    }),
  ],
);

export const appsRelations = relations(apps, ({ one, many }) => ({
  components: many(components),
  datastores: many(datastores),
  repository: one(repositories, {
    fields: [apps.repositoryId],
    references: [repositories.id],
  }),
}));

export const githubPullStates = pgTable(
  'github_pull_states',
  {
    repositoryId: uuid('repository_id')
      .notNull()
      .references(() => repositories.id, { onDelete: 'cascade' }),
    number: integer('number').notNull(),
    state: text('state').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.repositoryId, t.number] })],
);

export const repositoriesRelations = relations(repositories, ({ many }) => ({
  apps: many(apps),
}));

export const componentsRelations = relations(components, ({ one, many }) => ({
  app: one(apps, { fields: [components.appId], references: [apps.id] }),
  builds: many(builds),
  deploys: many(deploys),
  configItems: many(configItems),
  desiredTargets: many(componentTargetDesired),
  placedTarget: one(targets, {
    fields: [components.placedTargetId],
    references: [targets.id],
  }),
}));

export const buildsRelations = relations(builds, ({ one, many }) => ({
  component: one(components, {
    fields: [builds.componentId],
    references: [components.id],
  }),
  deploys: many(deploys),
}));

export const deploysRelations = relations(deploys, ({ one }) => ({
  component: one(components, {
    fields: [deploys.componentId],
    references: [components.id],
  }),
  target: one(targets, {
    fields: [deploys.targetId],
    references: [targets.id],
  }),
  build: one(builds, { fields: [deploys.buildId], references: [builds.id] }),
}));

export const componentTargetDesiredRelations = relations(
  componentTargetDesired,
  ({ one }) => ({
    component: one(components, {
      fields: [componentTargetDesired.componentId],
      references: [components.id],
    }),
    target: one(targets, {
      fields: [componentTargetDesired.targetId],
      references: [targets.id],
    }),
    desiredBuild: one(builds, {
      fields: [componentTargetDesired.desiredBuildId],
      references: [builds.id],
    }),
    desiredDeploy: one(deploys, {
      fields: [componentTargetDesired.desiredDeployId],
      references: [deploys.id],
    }),
  }),
);

export const datastoresRelations = relations(datastores, ({ one }) => ({
  app: one(apps, { fields: [datastores.appId], references: [apps.id] }),
  vessel: one(vessels, {
    fields: [datastores.vesselId],
    references: [vessels.id],
  }),
}));

export const targetsRelations = relations(targets, ({ one, many }) => ({
  vessel: one(vessels, {
    fields: [targets.vesselId],
    references: [vessels.id],
  }),
  deploys: many(deploys),
}));

export const vesselsRelations = relations(vessels, ({ many }) => ({
  targets: many(targets),
  datastores: many(datastores),
}));

export const configItemsRelations = relations(configItems, ({ one }) => ({
  component: one(components, {
    fields: [configItems.componentId],
    references: [components.id],
  }),
  target: one(targets, {
    fields: [configItems.targetId],
    references: [targets.id],
  }),
}));

export const usersRelations = relations(users, ({ many }) => ({
  credentials: many(credentials),
  sessions: many(sessions),
  creationDrafts: many(creationDrafts),
}));

export const creationDraftsRelations = relations(creationDrafts, ({ one }) => ({
  user: one(users, {
    fields: [creationDrafts.userId],
    references: [users.id],
  }),
  completedApp: one(apps, {
    fields: [creationDrafts.completedAppId],
    references: [apps.id],
  }),
}));

export const credentialsRelations = relations(credentials, ({ one }) => ({
  user: one(users, { fields: [credentials.userId], references: [users.id] }),
}));

export const sessionsRelations = relations(sessions, ({ one }) => ({
  user: one(users, { fields: [sessions.userId], references: [users.id] }),
}));

export const attemptEventsRelations = relations(attemptEvents, ({ one }) => ({
  app: one(apps, { fields: [attemptEvents.appId], references: [apps.id] }),
  component: one(components, {
    fields: [attemptEvents.componentId],
    references: [components.id],
  }),
  build: one(builds, {
    fields: [attemptEvents.buildId],
    references: [builds.id],
  }),
  deploy: one(deploys, {
    fields: [attemptEvents.deployId],
    references: [deploys.id],
  }),
}));

export type App = typeof apps.$inferSelect;
export type NewApp = typeof apps.$inferInsert;
export type Repository = typeof repositories.$inferSelect;
export type NewRepository = typeof repositories.$inferInsert;
export type Component = typeof components.$inferSelect;
export type NewComponent = typeof components.$inferInsert;
export type Build = typeof builds.$inferSelect;
export type NewBuild = typeof builds.$inferInsert;
export type Deploy = typeof deploys.$inferSelect;
export type NewDeploy = typeof deploys.$inferInsert;
export type ComponentTargetDesired = typeof componentTargetDesired.$inferSelect;
export type NewComponentTargetDesired =
  typeof componentTargetDesired.$inferInsert;
export type Datastore = typeof datastores.$inferSelect;
export type NewDatastore = typeof datastores.$inferInsert;
export type Target = typeof targets.$inferSelect;
export type Vessel = typeof vessels.$inferSelect;
export type NewVessel = typeof vessels.$inferInsert;
export type NewTarget = typeof targets.$inferInsert;
export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;
export type Credential = typeof credentials.$inferSelect;
export type NewCredential = typeof credentials.$inferInsert;
export type Session = typeof sessions.$inferSelect;
export type NewSession = typeof sessions.$inferInsert;
export type CreationDraft = typeof creationDrafts.$inferSelect;
export type NewCreationDraft = typeof creationDrafts.$inferInsert;
export type Enrolment = typeof enrolments.$inferSelect;
export type NewEnrolment = typeof enrolments.$inferInsert;
export type WebauthnChallenge = typeof webauthnChallenges.$inferSelect;
export type NewWebauthnChallenge = typeof webauthnChallenges.$inferInsert;
export type ConfigItem = typeof configItems.$inferSelect;
export type NewConfigItem = typeof configItems.$inferInsert;
export type ConfigAuditEvent = typeof configAuditEvents.$inferSelect;
export type NewConfigAuditEvent = typeof configAuditEvents.$inferInsert;
export type AttemptEvent = typeof attemptEvents.$inferSelect;
export type NewAttemptEvent = typeof attemptEvents.$inferInsert;
export type BuildRequest = typeof buildRequests.$inferSelect;
export type NewBuildRequest = typeof buildRequests.$inferInsert;
export type FunctionRow = typeof functions.$inferSelect;
export type NewFunctionRow = typeof functions.$inferInsert;
export type SourceBundle = typeof sourceBundles.$inferSelect;
export type NewSourceBundle = typeof sourceBundles.$inferInsert;
