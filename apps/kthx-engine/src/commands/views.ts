import type {
  Blame,
  DeployPhase,
  FailureReason,
} from '../adapters/deploy/contract.ts';
import type { TargetAdapter } from '../config/manifest.schema.ts';
import type {
  ArtifactType,
  Auth,
  ComponentKind,
  Reach,
} from '../domain/desired-state.ts';
import type { Exclusion } from '../domain/placement.ts';
import type { AnyPrerequisite, Remediation } from '../domain/remediation.ts';
import type {
  VesselDiscovery,
  VesselKind,
  VesselRole,
} from '../domain/vessel.ts';
import {
  FUNCTION_TARGETS,
  type FunctionTarget,
} from '../functions/contract.ts';
import type { FunctionProbe } from '../functions/readiness.ts';

export interface PrerequisiteRowView {
  readonly name: AnyPrerequisite;
  readonly met: boolean;
  readonly detail?: string;
  readonly remediation?: Remediation;
}

export type { DeployPhase };

const PHASE_WORD = {
  PENDING: 'Queued',
  APPLYING: 'Applying',
  WAITING: 'Releasing',
  LIVE: 'Live',
  FAILED: 'Deploy failed',
} as const satisfies Record<DeployPhase, string>;

export function deployPhaseWord(
  phase: DeployPhase,
  superseded = false,
): string {
  if (superseded) return 'Superseded';
  return PHASE_WORD[phase];
}

export function isInFlight(phase: DeployPhase): boolean {
  return phase === 'PENDING' || phase === 'APPLYING' || phase === 'WAITING';
}

export type StepStatus = 'done' | 'running' | 'failed' | 'waiting';

export interface ChecklistItem {
  readonly name: string;
  readonly status: StepStatus;
  readonly detail?: string;
}

export interface ResourceCheck extends Omit<ChecklistItem, 'status'> {
  readonly status: StepStatus | 'unconfirmed';
}

export interface LogLine {
  readonly text: string;
  readonly tone?: 'error' | 'muted';
}

export type LogFidelity = 'LIVE_TEXT' | 'LIVE_STATUS' | 'ON_COMPLETION';

export interface Diagnosis {
  readonly reason: FailureReason;
  readonly blame: Blame | null;
  readonly detail: string;
  readonly evidence: string | null;
}

export interface BuildView {
  readonly status: StepStatus;
  readonly duration?: string;
  readonly fidelity: LogFidelity;
  readonly steps: readonly ChecklistItem[];
  readonly stepTimes?: readonly StepTime[];
  readonly log: readonly LogLine[] | null;
  readonly logTotal: number;
  readonly runner: string;
  readonly runnerAdapter: string | null;
  readonly runUrl: string | null;
}

export interface CommitHeadlineView {
  readonly commitMessage?: string | null;
  readonly commitAuthor?: string | null;
  readonly commitAuthoredAt?: string | null;
}

export type SourceView =
  | ({
      readonly kind: 'repo';
      readonly repo: string;
      readonly commit: string;
      readonly subpath: string;
    } & CommitHeadlineView)
  | {
      readonly kind: 'archive';
      readonly digest: string;
      readonly location: string | null;
      readonly subpath: string;
      readonly extracted: boolean;
    };

export interface DriftView {
  readonly since: string;
  readonly at: string;
  readonly observedDigest: string | null;
  readonly detail: string | null;
}

export interface StepTime {
  readonly startMs: number;
  readonly endMs: number | null;
}

export interface Revision {
  readonly id: number;
  readonly buildId: number;
  readonly phase: DeployPhase;
  readonly commit: string;
  readonly message: string | null;
  readonly artifactDigest: string | null;
  readonly configVersion: string | null;
  readonly at: string;
  readonly url: string | null;
  readonly faulty: boolean;
  readonly drifted: boolean;
  readonly orphaned: boolean;
  readonly observedDigest: string | null;
  readonly rollbackable: boolean;
}

export interface DeployView {
  readonly evidence?: BuildEvidence;
  readonly revisions?: readonly Revision[];
  readonly timeline?: readonly { id: number; phase: string; at: string }[];
  readonly id: number | null;
  readonly buildId: number;
  readonly componentId: string;
  readonly targetId: string;
  readonly appId: string;
  readonly app: string;
  readonly component: string;
  readonly target: string;
  readonly commit: string;
  readonly phase: DeployPhase;
  readonly phaseWord: string;
  readonly headline: string;
  readonly url: string;
  readonly urlLive: boolean;
  readonly previousReleaseServing: boolean;
  readonly diagnosis: Diagnosis | null;
  readonly drift: DriftView | null;
  readonly faultyAt?: string;
  readonly cancelRequestedBy?: string;
  readonly resources: readonly ResourceCheck[];
  readonly source: SourceView;
  readonly build: BuildView | null;
  readonly deployLog: readonly LogLine[] | null;
  readonly when: string;
  readonly at: string;
  readonly current: boolean;
  readonly superseded?: boolean;
  readonly moving?: boolean;
  readonly configVersion: string | null;
  readonly artifactDigest: string | null;
  readonly previousDeployId: number | null;
  readonly rollbackable: boolean;
  readonly expectedDuration?: ExpectedDuration;
  readonly requestedBy?: string;
}

export interface ExpectedDuration {
  readonly p90Ms: number;
  readonly samples: number;
}

export interface DeployListItem extends CommitHeadlineView {
  readonly id: number;
  readonly buildId: number;
  readonly componentId: string;
  readonly targetId: string;
  readonly component: string;
  readonly target: string;
  readonly commit: string;
  readonly phase: DeployPhase;
  readonly when: string;
  readonly at: string;
  readonly current: boolean;
  readonly configVersion: string | null;
  readonly rollbackable: boolean;
  readonly requestedBy?: string;
  readonly faulty?: boolean;
}

export type BuildStatus = 'PENDING' | 'RUNNING' | 'SUCCEEDED' | 'FAILED';

export interface BuildEvidence {
  readonly sourceDigest: string | null;
  readonly signed: boolean;
  readonly provenanceLevel: number | null;
  readonly supplied: boolean;
}

export interface BuildListItem extends CommitHeadlineView {
  readonly evidence?: BuildEvidence;
  readonly id: number;
  readonly appId: string;
  readonly app: string;
  readonly componentId: string;
  readonly component: string;
  readonly commit: string;
  readonly targetShape: string;
  readonly artifactType: ArtifactType;
  readonly artifactDigest: string | null;
  readonly status: BuildStatus;
  readonly runner: string | null;
  readonly runnerAdapter?: string | null;
  readonly when: string;
  readonly at: string;
  readonly deployId: number | null;
  readonly dispatchWaitingOn: string | null;
}

export interface DeployLedgerItem extends DeployListItem {
  readonly appId: string;
  readonly app: string;
}

export interface ActivityEntry {
  readonly kind: 'build' | 'deploy';
  readonly title: string;
  readonly detail: string;
  readonly when: string;
  readonly status: 'ok' | 'failed' | 'info';
  readonly deployId: number | null;
  readonly buildId: number | null;
}

export interface Execution {
  readonly name: string;
  readonly outcome: 'passed' | 'failed' | 'running';
  readonly detail: string;
  readonly when: string;
}

export type Runtime =
  | {
      readonly kind: 'stream';
      readonly componentId: string;
      readonly targetId: string;
      readonly lines: readonly LogLine[];
      readonly reach: string;
    }
  | {
      readonly kind: 'executions';
      readonly componentId?: string;
      readonly targetId?: string;
      readonly executions: readonly Execution[];
      readonly retained: number;
      readonly because?: string;
    }
  | { readonly kind: 'none'; readonly because: string };

export interface DatastoreView {
  readonly id: string;
  readonly name: string;
  readonly engine: 'postgres' | 'valkey';
  readonly provenance: 'managed' | 'external';
  readonly attachedTo: string | null;
  readonly target: string;
  readonly phase: DeployPhase;
  readonly detail?: string;
}

export interface DatastoreListItem {
  readonly requestedStorageGiB: number | null;
  readonly clusterLocal: boolean;
  readonly id: string;
  readonly name: string;
  readonly engine: 'postgres' | 'valkey';
  readonly provenance: 'managed' | 'external';
  readonly attachedTo: string | null;
  readonly target: string;
  readonly vesselId: string;
  readonly appId: string | null;
  readonly phase: DeployPhase;
  readonly provisioned: boolean;
  readonly detail?: string;
  readonly when: string;
  readonly at: string;
}

export interface DatastoreVesselOption {
  readonly vesselId: string;
  readonly label: string;
  readonly engines: readonly ('postgres' | 'valkey')[];
}

export interface DatastoreDetailView extends DatastoreListItem {
  readonly object: string | null;
  readonly objectError?: string;
}

export interface ComponentView {
  readonly id: string;
  readonly name: string;
  readonly kind: ComponentKind;
  readonly phase: DeployPhase;
  readonly artifact: string;
  readonly reach: Reach;
  readonly auth: Auth;
  readonly target?: string;
  readonly serving?: readonly {
    readonly targetId: string;
    readonly label: string;
  }[];
  readonly url?: string;
  readonly urlLive?: boolean;
  readonly when?: string;
}

export interface ZoneOptionView {
  readonly name: string;
  readonly reaches: readonly ('private' | 'public')[];
}

export interface ComponentDomainView {
  readonly componentId: string;
  readonly component: string;
  readonly reach: Reach;
  readonly serves: boolean;
  readonly label: string | null;
  readonly zone: string | null;
  readonly servingZones: readonly string[];
  readonly zoneFits: boolean;
  readonly canonical: string | null;
  readonly vanity: string | null;
  readonly hostnames: readonly string[];
}

export interface AppDomainView {
  readonly zones: readonly ZoneOptionView[];
  readonly components: readonly ComponentDomainView[];
}

export interface WorkspaceView extends CommitHeadlineView {
  readonly app: string;
  readonly appId?: string;
  readonly domain?: AppDomainView;
  readonly componentId?: string;
  readonly targetId?: string;
  readonly vesselId?: string;
  readonly latestDeployId?: number;
  readonly latestBuildId?: number;
  readonly releaseBuildId?: number;
  readonly releaseEvidence?: BuildEvidence &
    Pick<
      BuildListItem,
      'runner' | 'runnerAdapter' | 'artifactDigest' | 'commit'
    >;
  readonly target: string;
  readonly vessel: string;
  readonly prerequisitesMet: boolean;
  readonly phase: DeployPhase;
  readonly url: string;
  readonly urlLive: boolean;
  readonly faulty?: boolean;
  readonly release: string;
  readonly components: readonly ComponentView[];
  readonly configKeys: readonly string[];
  readonly datastores: readonly DatastoreView[];
  readonly activity: readonly ActivityEntry[];
  readonly runtime: Runtime;
  readonly autoDeploy: boolean | null;
  readonly buildRoute: string | null;
  readonly archiveSourced?: boolean;
  readonly buildRouteOptions: readonly BuildRouteOptionView[];
  readonly commit?: string;
  readonly when?: string;
  readonly at?: string;
  readonly diagnosis?: Diagnosis;
  readonly drift?: DriftView;
  readonly unmetPrerequisites?: readonly PrerequisiteRowView[];
  readonly lock?: AppLockView;
  readonly source?: WorkspaceSourceView;
}

export interface AppLockView {
  readonly reason: string;
  readonly by: string;
  readonly since: string;
  readonly at: string;
}

export interface WorkspaceSourceView {
  readonly branch: string;
  readonly url?: string;
  readonly pending: {
    readonly commit: string;
    readonly dispatched: boolean;
  } | null;
}

export interface AppSourceView {
  readonly repo: string;
  readonly url: string | null;
  readonly branch: string | null;
  readonly subpath: string;
  readonly commit: string | null;
  readonly manifest: AppManifestView;
}

export type AppManifestView =
  | { readonly path: string; readonly state: 'present'; readonly text: string }
  | { readonly path: string; readonly state: 'absent' }
  | {
      readonly path: string;
      readonly state: 'unread';
      readonly because: string;
    };

export interface BuildRouteOptionView {
  readonly name: string;
  readonly adapter: string | null;
  readonly level: 1 | 2 | 3;
  readonly eligible: boolean;
  readonly reason: string;
}

export interface TargetOptionView {
  readonly targetId: string;
  readonly vessel: string;
  readonly adapter: string;
  readonly rank: number;
  readonly candidate: boolean;
  readonly artifactType: ArtifactType | null;
  readonly canonical: string | null;
  readonly reasons: readonly Exclusion[];
  readonly detail: readonly string[];
}

interface RepositoryIdentityView {
  readonly repositoryId: string | number;
  readonly fullName: string;
  readonly defaultBranch: string;
  readonly cloneUrl: string;
}

export interface RepositoryOptionView extends RepositoryIdentityView {
  readonly alreadyDeploys: boolean;
}

export interface GrantedRepositoryView extends RepositoryIdentityView {
  readonly rowExists: boolean;
}

export type RepositoryConnectorView =
  | { readonly state: 'unavailable' }
  | {
      readonly state: 'unauthorized';
      readonly setup: {
        readonly action: string;
        readonly manifest: string;
      };
    }
  | {
      readonly state: 'authorized';
      readonly slug: string;
      readonly appId: string;
      readonly installUrl: string;
    };

export type RepoConnectionHealth = 'connected' | 'connection_lost';

export interface LinkedRepoView {
  readonly repositoryId: string | number;
  readonly fullName: string;
  readonly defaultBranch: string;
  readonly health: RepoConnectionHealth;
  readonly error: string | null;
  readonly lastReconciledSha: string | null;
  readonly staleReason: string | null;
  readonly appSubpaths: readonly string[];
  readonly configPullRequest: number | null;
}

export interface AppListItem extends CommitHeadlineView {
  readonly placedVesselIds?: readonly string[];
  readonly id: string;
  readonly name: string;
  readonly phase: DeployPhase;
  readonly target: string;
  readonly vessel: string;
  readonly url: string;
  readonly urlLive: boolean;
  readonly faulty?: boolean;
  readonly kind: ComponentKind;
  readonly source: string;
  readonly artifact: string;
  readonly componentCount?: number;
  readonly failing?: number;
  readonly commit?: string;
  readonly when?: string;
  readonly at?: string;
  readonly deployId?: number;
}

export function appStatusWord(
  app: Pick<AppListItem, 'deployId' | 'faulty' | 'phase'>,
): string {
  if (app.deployId === undefined) return 'Never deployed';
  if (app.faulty) return 'Faulty';
  return deployPhaseWord(app.phase);
}

export function targetName(vessel: string, adapter: string): string {
  return vessel ? `${vessel}/${adapter}` : adapter;
}

export interface SiteListItem {
  readonly provisioned: boolean;
  readonly name: string;
  readonly url: string;
  readonly owner?: string | null;
  readonly release: number | null;
  readonly held: boolean;
  readonly createdAt: string;
  readonly at?: string;
  readonly when?: string;
}

export interface SiteView extends SiteListItem {
  readonly releases: readonly {
    n: number;
    digest: string;
    size: number;
    at: string;
  }[];
  readonly usage: {
    dbBytes: number;
    filesBytes: number;
    aiRequestsToday: number;
    aiTokensToday: number;
  };
  readonly quotas: {
    docBytes: number;
    dbBytes: number;
    fileBytes: number;
    filesBytes: number;
    aiRequestsDay: number;
    aiTokensDay: number;
  };
}

export type SitesReach =
  | { readonly state: 'off' }
  | { readonly state: 'unreadable'; readonly reason: string }
  | { readonly state: 'ok'; readonly total: number };

export type AppRowView =
  | { readonly kind: 'app'; readonly key: string; readonly app: AppListItem }
  | {
      readonly kind: 'site';
      readonly key: string;
      readonly site: SiteListItem;
    };

export interface AppRowsView {
  readonly rows: readonly AppRowView[];
  readonly sites: SitesReach;
  readonly next: string | null;
}

export type SiteResult =
  | { readonly state: 'ok'; readonly site: SiteView }
  | { readonly state: 'unreadable'; readonly reason: string };

export function siteStatusWord(
  site: Pick<SiteListItem, 'release'>,
): 'Live' | 'Never deployed' {
  return site.release === null ? 'Never deployed' : 'Live';
}

export interface CloudBoundaryFacts {
  readonly serviceAccount?: string;
  readonly servedHosts?: string[];
  readonly reachableRegistries?: string[];
  readonly logHistorySeconds?: number;
}

export interface TargetListItem {
  readonly id: string;
  readonly vessel: string;
  readonly adapter: TargetAdapter;
  readonly rank: number;
  readonly health: 'healthy' | 'unhealthy';
  readonly prerequisiteFailures?: readonly string[];
  readonly prerequisites: readonly PrerequisiteRowView[];
  readonly kinds: readonly ComponentKind[];
  readonly canonical: string | null;
  readonly status: 'connected' | 'disconnected';
  readonly configured: boolean;
  readonly inspectedAt: string | null;
  readonly connectionDivergence: readonly string[];
  readonly edit:
    | {
        readonly kind: 'cluster';
        readonly apiServer: string;
        readonly proposal: TargetConnectionProposal;
      }
    | {
        readonly kind: 'gcp-project';
        readonly project: string;
        readonly carried: CloudBoundaryFacts;
        readonly proposal: TargetConnectionProposal;
      }
    | {
        readonly kind: 'vercel-team';
        readonly team: string;
        readonly proposal: TargetConnectionProposal;
      }
    | {
        readonly kind: 'cloudflare-account';
        readonly account: string;
        readonly proposal: TargetConnectionProposal;
      }
    | null;
  readonly vesselRoles: readonly VesselRole[];
}

export interface VesselListItem {
  readonly name: string;
  readonly kind: VesselKind;
  readonly roles: readonly VesselRole[];
  readonly health: 'healthy' | 'unhealthy';
  readonly prerequisites: readonly PrerequisiteRowView[];
  readonly inspectedAt: string | null;
  readonly discovery: VesselDiscovery | null;
}

export interface PendingTargetConnection {
  readonly kind: VesselKind;
  readonly vessel: string;
  readonly surfaces: readonly string[];
  readonly proposal: TargetConnectionProposal;
}

export interface TargetConnectionProposal {
  readonly carriedFrom: string | null;
  readonly namespace?: string;
  readonly deliveryFlavour?: 'flux-helmrelease' | 'argo-application';
  readonly sourceRef?: {
    readonly name: string;
    readonly namespace: string;
  };
  readonly chartValues?: Record<string, unknown>;
  readonly region?: string;
  readonly policyEndpoint?: string;
}

export type { FunctionTarget };
export { FUNCTION_TARGETS };

export interface FunctionListItem {
  readonly id: string;
  readonly name: string;
  readonly target: FunctionTarget;
  readonly url: string | null;
  readonly deployedAt: string | null;
  readonly error: string | null;
  readonly updatedAt: string;
}

export interface FunctionDetail extends FunctionListItem {
  readonly source: string;
  readonly envKeys: readonly string[];
}

export type { FunctionProbe };
