import {
  ArrowDownWideNarrow,
  Box,
  ChevronRight,
  Code2,
  ExternalLink,
  Folder,
  GitBranch,
  Globe,
  Lock,
  RefreshCw,
  Rocket,
  Shield,
} from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import type {
  ActivityEntry,
  AppDomainView,
  AppLockView,
  BuildRouteOptionView,
  ComponentDomainView,
  ComponentView,
  DatastoreView,
  LogLine,
  PrerequisiteRowView,
  TargetListItem,
  WorkspaceView,
} from '../../../commands/views.ts';
import { isInFlight } from '../../../commands/views.ts';
import type {
  Auth,
  ComponentKind,
  Reach,
} from '../../../domain/desired-state.ts';
import { isLabel } from '../../../domain/naming.ts';
import { BUILD_ADAPTER, runnerLabel } from '../../client/build-adapters.ts';
import { command, type InputOf, type TransportFailure } from '../../client.ts';
import {
  type AppDeletionControls,
  DeleteAppButton,
  DeleteAppDialog,
  useAppDeletion,
} from '../../components/delete-app.tsx';
import { DiagnosisPanel, DriftPanel } from '../../components/diagnosis.tsx';
import { AppIcon } from '../../components/identity.tsx';
import { EmptyState, LogPane } from '../../components/log-pane.tsx';
import {
  BuilderIcon,
  BuildProof,
  ReleaseFlow,
} from '../../components/release-flow.tsx';
import { SettingSelect } from '../../components/setting-select.tsx';
import { PhasePill } from '../../components/status.tsx';
import { Topology } from '../../components/topology.tsx';
import { consolePath } from '../../impersonation.ts';
import { useRead } from '../../poll.ts';
import { subscribeRuntime } from '../../stream-client.ts';
import { OptionSelector } from '../../ui/ai-elements/model-selector.tsx';
import { Badge } from '../../ui/badge.tsx';
import { Button } from '../../ui/button.tsx';
import { Card, CardContent, CardHeader, Eyebrow } from '../../ui/card.tsx';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '../../ui/collapsible.tsx';
import { Ref } from '../../ui/copy.tsx';
import { Declaration } from '../../ui/declaration.tsx';
import { Field, Input } from '../../ui/field.tsx';
import { Logo, TargetIcon } from '../../ui/logo.tsx';
import { Page } from '../../ui/page.tsx';
import { Tabs } from '../../ui/tabs.tsx';
import { Timestamp } from '../../ui/timestamp.tsx';
import { notify } from '../../ui/toast.tsx';
import { cn, normaliseUrl } from '../../ui/utils.ts';
import { UPLOAD_PATH } from '../../upload-path.ts';
import { DetailSkeleton, ScreenFailure, ScreenNotFound } from '../screen.tsx';
import {
  ComponentUploadButton,
  type StageArchive,
  type StagedUpload,
  type SubmitUpload,
} from './component-upload.tsx';
import {
  AUTH_NOTE,
  AUTHS,
  KIND_NOTE,
  KINDS,
  REACH_NOTE,
  REACHES,
} from './new/summary.tsx';
import { Releases } from './releases.tsx';
import { WorkspaceAside } from './workspace-aside.tsx';

export type SetReach = (change: {
  readonly componentId: string;
  readonly reach: Reach;
  readonly auth: Auth;
}) => Promise<
  | { readonly ok: true; readonly pendingRelease: readonly string[] }
  | { readonly ok: false; readonly message: string }
>;

export type CreateComponent = (create: {
  readonly name: string;
  readonly kind: ComponentKind;
  readonly schedule?: string;
  readonly command?: string[];
}) => Promise<
  { readonly ok: true } | { readonly ok: false; readonly message: string }
>;

export type MoveComponent = (move: {
  readonly componentId: string;
  readonly targetId: string;
  readonly supply: readonly { readonly key: string; readonly value: string }[];
}) => Promise<
  | { readonly ok: true; readonly carried: readonly string[] }
  | {
      readonly ok: false;
      readonly message: string;
      readonly demanded: readonly string[];
    }
>;

export type UnplaceComponent = (pair: {
  readonly componentId: string;
  readonly targetId: string;
}) => Promise<
  | { readonly ok: true; readonly destroyed: boolean }
  | { readonly ok: false; readonly message: string }
>;

export type SetAutoDeploy = (
  autoDeploy: boolean,
) => Promise<
  { readonly ok: true } | { readonly ok: false; readonly message: string }
>;

export type SetLock = (
  reason: string | null,
) => Promise<
  { readonly ok: true } | { readonly ok: false; readonly message: string }
>;

export type SetDomain = (choice: {
  readonly componentId: string;
  readonly label: string | null;
  readonly zone: string | null;
}) => Promise<
  { readonly ok: true } | { readonly ok: false; readonly message: string }
>;

export type SetBuildRoute = (
  route: string | null,
) => Promise<
  { readonly ok: true } | { readonly ok: false; readonly message: string }
>;

export type RunJob = (
  env?: Readonly<Record<string, string>>,
) => Promise<
  { readonly ok: true } | { readonly ok: false; readonly message: string }
>;

export type RestartService = () => Promise<
  { readonly ok: true } | { readonly ok: false; readonly message: string }
>;

export type SetConfig = (change: {
  readonly entries: readonly { key: string; value: string }[];
  readonly removals: readonly string[];
}) => Promise<
  | {
      readonly ok: true;
      readonly written: readonly string[];
      readonly removed: readonly string[];
      readonly notDeployed: string | null;
    }
  | { readonly ok: false; readonly message: string }
>;

export type AttachDatastore = (
  datastoreId: string,
) => Promise<
  { readonly ok: true } | { readonly ok: false; readonly message: string }
>;

export function Workspace({
  view,
  onDeploy,
  onRebuild,
  deploying = false,
  onNavigate,
  deletion,
  onSetReach,
  onSetConfig,
  onSelectComponent,
  onCreateComponent,
  onMoveComponent,
  onUnplaceComponent,
  targets = [],
  onRunJob,
  onRestartService,
  onSetAutoDeploy,
  onSetLock,
  onSetBuildRoute,
  onSetDomain,
  onAttachDatastore,
  onFollowExecution,
  executionLines,
  isAdmin = true,
  settingsOwner = isAdmin,
  tab = 'overview',
  onStageArchive,
  onUploadArchive,
}: {
  isAdmin?: boolean;
  settingsOwner?: boolean;
  view: WorkspaceView;
  onStageArchive?: StageArchive;
  onUploadArchive?: SubmitUpload;
  onDeploy?: () => void;
  onRebuild?: () => void;
  deploying?: boolean;
  onNavigate?: (path: string) => void;
  deletion?: AppDeletionControls;
  onSetReach?: SetReach;
  onSetConfig?: SetConfig;
  onSelectComponent?: (component: string) => void;
  onCreateComponent?: CreateComponent;
  onMoveComponent?: MoveComponent;
  onUnplaceComponent?: UnplaceComponent;
  targets?: readonly TargetListItem[];
  onRunJob?: RunJob;
  onRestartService?: RestartService;
  onSetAutoDeploy?: SetAutoDeploy;
  onSetLock?: SetLock;
  onSetBuildRoute?: SetBuildRoute;
  onSetDomain?: SetDomain;
  onAttachDatastore?: AttachDatastore;
  onFollowExecution?: (execution: string | null) => void;
  executionLines?: readonly LogLine[];
  tab?: WorkspaceTab;
}) {
  const selected =
    view.components.find((component) => component.id === view.componentId) ??
    view.components[0];

  const [current, setCurrent] = useState<WorkspaceTab>(
    !isAdmin && tab === 'config' ? 'overview' : tab,
  );

  return (
    <Page className="@container max-w-[1320px] gap-3 [overflow-wrap:anywhere]">
      <header className="flex flex-wrap items-center gap-3 pb-1">
        <AppIcon name={view.app} className="size-10" />
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-semibold tracking-tight">
              {view.app}
            </h1>
            <PhasePill phase={view.phase} faulty={view.faulty} />
          </div>
          <div className="flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground">
            <span>
              {selected ? `${selected.kind} · ${selected.name}` : 'app'}
            </span>
            {view.url && (
              <a
                aria-label={`Open app: ${view.url}`}
                className="inline-flex items-center gap-1 hover:text-brand"
                href={normaliseUrl(view.url)}
                target="_blank"
                rel="noreferrer noopener"
              >
                {view.url}
                <ExternalLink aria-hidden="true" className="size-3 shrink-0" />
              </a>
            )}
          </div>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {isAdmin && deletion && view.appId && (
            <DeleteAppButton
              appId={view.appId}
              name={view.app}
              deletion={deletion}
            />
          )}
          {isAdmin && onRebuild && (
            <Button variant="outline" onClick={onRebuild} disabled={deploying}>
              <RefreshCw aria-hidden="true" />
              Rebuild
            </Button>
          )}
          {isAdmin && onDeploy && (
            <Button onClick={onDeploy} disabled={deploying}>
              <Rocket aria-hidden="true" />
              {deploying ? 'Deploying...' : 'Deploy'}
            </Button>
          )}
        </div>
      </header>
      {current === 'overview' && selected ? (
        <AppReleaseFlow
          view={view}
          component={selected}
          routed={!!onNavigate}
        />
      ) : null}

      <Hero
        view={view}
        {...(selected === undefined ? {} : { component: selected })}
        onNavigate={onNavigate}
        settingsOwner={settingsOwner}
        {...(onSetAutoDeploy === undefined ? {} : { onSetAutoDeploy })}
        {...(onSetLock === undefined ? {} : { onSetLock })}
      />

      {view.diagnosis ? (
        <DiagnosisPanel
          diagnosis={view.diagnosis}
          previousReleaseServing={false}
          url={view.url}
        />
      ) : null}
      {view.drift && !view.faulty ? (
        <DriftPanel
          drift={view.drift}
          url={view.url}
          {...(onDeploy ? { onRedeploy: onDeploy } : {})}
          busy={deploying}
        />
      ) : null}

      <Tabs
        variant="pill"
        items={isAdmin ? TABS : TABS.filter((t) => t.id !== 'config')}
        current={current}
        onSelect={(id) => setCurrent(id as WorkspaceTab)}
        label="Views of this App"
      />

      <div
        className={cn(
          'grid items-start gap-4',
          current !== 'releases' &&
            onNavigate &&
            '@4xl:grid-cols-[minmax(0,1fr)_minmax(18rem,30%)]',
        )}
      >
        <div className="flex min-w-0 flex-col gap-3 @container">
          {current === 'overview' ? (
            <>
              {view.components.length === 0 ? (
                <Card>
                  <CardContent>
                    <EmptyState title="This App has no Components yet.">
                      A Component is what gets built and placed. The Config tab
                      declares one.
                    </EmptyState>
                  </CardContent>
                </Card>
              ) : (
                <Topology
                  components={view.components}
                  datastores={view.datastores}
                  {...(selected === undefined
                    ? {}
                    : { selectedId: selected.id })}
                  {...(onSelectComponent === undefined
                    ? {}
                    : { onSelect: onSelectComponent })}
                  {...(onNavigate ? { onNavigate } : {})}
                >
                  {selected === undefined ? null : (
                    <SelectedComponent key={selected.id} component={selected} />
                  )}
                </Topology>
              )}
              <div className="grid gap-4 [&>*]:min-w-0 @3xl:grid-cols-2">
                <Activity entries={view.activity} onNavigate={onNavigate} />
                <Runtime
                  view={view}
                  {...(selected === undefined
                    ? {}
                    : { component: selected.name })}
                  onNavigate={onNavigate}
                  {...(onRunJob ? { onRun: onRunJob } : {})}
                  {...(onRestartService ? { onRestart: onRestartService } : {})}
                  {...(onFollowExecution ? { onFollowExecution } : {})}
                  {...(executionLines ? { executionLines } : {})}
                />
              </div>
            </>
          ) : null}

          {current === 'releases' ? (
            view.appId === undefined ? (
              <EmptyState title="Release history is unavailable without an app ID." />
            ) : (
              <Releases
                isAdmin={isAdmin}
                app={view.appId}
                {...(onNavigate ? { onNavigate } : {})}
              />
            )
          ) : null}

          {isAdmin && current === 'config' ? (
            <>
              {(view.appId ||
                (view.buildRouteOptions.length > 0 && onSetBuildRoute)) && (
                <Card className="px-4">
                  <h2 className="flex items-center gap-2 text-sm font-semibold">
                    <Code2
                      className="size-4 text-muted-foreground"
                      aria-hidden="true"
                    />
                    Source &amp; build
                  </h2>
                  <div className="grid items-start gap-3 [&>*]:min-w-0 [&>*:only-child]:col-span-full @lg:grid-cols-2">
                    {view.appId && (
                      <SourceSection
                        app={view.appId}
                        archive={!!view.archiveSourced}
                        key={view.appId}
                      />
                    )}
                    {view.buildRouteOptions.length > 0 && onSetBuildRoute && (
                      <BuildRoutePicker
                        key={view.buildRoute ?? ''}
                        buildRoute={view.buildRoute}
                        options={view.buildRouteOptions}
                        onSetBuildRoute={onSetBuildRoute}
                      />
                    )}
                  </div>
                </Card>
              )}
              <Components
                components={view.components}
                archiveSourced={view.archiveSourced === true}
                {...(onStageArchive ? { onStageArchive } : {})}
                {...(onUploadArchive ? { onUploadArchive } : {})}
                {...(selected === undefined ? {} : { selectedId: selected.id })}
                {...(onSetReach === undefined ? {} : { onSetReach })}
                {...(onSelectComponent === undefined
                  ? {}
                  : { onSelectComponent })}
                {...(onCreateComponent === undefined
                  ? {}
                  : { onCreateComponent })}
                {...(onMoveComponent === undefined ? {} : { onMoveComponent })}
                {...(onUnplaceComponent === undefined
                  ? {}
                  : { onUnplaceComponent })}
                targets={targets}
                datastores={view.datastores}
                {...(onNavigate ? { onNavigate } : {})}
                {...(onAttachDatastore ? { onAttachDatastore } : {})}
              />
              {view.domain === undefined ? null : (
                <DomainSection
                  domain={view.domain}
                  {...(onSetDomain === undefined ? {} : { onSetDomain })}
                />
              )}
              <ConfigSection
                configKeys={view.configKeys}
                {...(selected === undefined
                  ? {}
                  : { component: selected.name })}
                {...(onSetConfig === undefined ? {} : { onSetConfig })}
              />
            </>
          ) : null}
        </div>
        {current !== 'releases' && onNavigate && (
          <WorkspaceAside
            view={view}
            onNavigate={onNavigate}
            showAll={() => setCurrent('releases')}
          />
        )}
      </div>
    </Page>
  );
}

export type WorkspaceTab = 'overview' | 'releases' | 'config';

const TABS = [
  { id: 'overview', label: 'Overview' },
  { id: 'releases', label: 'Releases' },
  { id: 'config', label: 'Config' },
] as const satisfies readonly { id: WorkspaceTab; label: string }[];

function AppReleaseFlow({
  view,
  routed,
  component,
}: {
  view: WorkspaceView;
  component: ComponentView;
  routed: boolean;
}) {
  const domain = view.domain?.components.find(
    (item) => item.componentId === component.id,
  );
  const exposed = component.reach !== 'none' && domain?.serves !== false;
  const addresses = new Map<string, boolean>();
  if (exposed) {
    for (const host of domain?.hostnames ?? [])
      addresses.set(normaliseUrl(host), false);
    if (view.url) addresses.set(normaliseUrl(view.url), view.urlLive);
  }
  const build = view.releaseBuildId;
  const deploy = view.latestDeployId;
  const builder = view.releaseEvidence
    ? runnerLabel(
        view.releaseEvidence.runner,
        view.releaseEvidence.runnerAdapter,
      )
    : null;
  return (
    <ReleaseFlow
      heading={
        <div className="flex flex-wrap items-center justify-between gap-2">
          <a
            href="#/builds"
            className="inline-flex items-center gap-1 text-sm font-semibold hover:text-brand"
          >
            Supply chain
            <ChevronRight aria-hidden="true" className="size-4" />
          </a>
          {view.releaseEvidence && build !== undefined && (
            <BuildProof
              key={build}
              id={build}
              evidence={view.releaseEvidence}
              runner={builder}
              commit={view.releaseEvidence.commit}
              artifactDigest={view.releaseEvidence.artifactDigest}
            />
          )}
        </div>
      }
      steps={[
        {
          label: 'Source',
          icon: view.source?.url ? (
            <Logo name="github" className="size-4" />
          ) : undefined,
          value: view.archiveSourced
            ? 'Uploaded archive'
            : (view.source?.branch ?? 'Repository'),
          href: view.source?.url,
        },
        {
          label: view.archiveSourced ? 'Build / import' : 'Build',
          value:
            build === undefined
              ? 'No build recorded'
              : `#${build} · ${builder ?? (view.releaseEvidence?.supplied ? 'Imported' : 'Build')}`,
          icon: (
            <BuilderIcon
              runner={
                view.releaseEvidence?.runnerAdapter ??
                view.releaseEvidence?.runner
              }
            />
          ),
          href:
            build === undefined
              ? undefined
              : `${routed ? '#' : ''}/builds/${build}`,
        },
        {
          label: 'Artifact',
          copy: view.releaseEvidence?.artifactDigest ?? undefined,
          value:
            component.artifact === 'none'
              ? 'No artifact recorded'
              : component.artifact,
        },
        {
          label: 'Deploy',
          value:
            deploy === undefined
              ? 'Not deployed'
              : `Deploy #${deploy}${component.target ? ` · ${component.target}` : ''}`,
          href:
            deploy === undefined
              ? undefined
              : `${routed ? '#' : ''}/deploys/${deploy}`,
        },
      ]}
      ingress={{
        addresses: Array.from(addresses, ([label, live]) => ({
          label,
          href: live ? label : undefined,
        })),
        detail: exposed
          ? `${component.reach === 'private' ? 'Private network' : 'Public network'}${component.auth === 'proxy' ? ' · proxy authentication' : ''}${addresses.size === 0 ? ' · no address yet' : ''}`
          : 'No network ingress',
      }}
    />
  );
}

function heroHeadline(view: WorkspaceView, component?: ComponentView): string {
  const subject = component?.name ?? 'Your App';
  if (view.faulty) return `${subject} is faulty`;
  if (view.url === '') {
    return view.phase === 'LIVE'
      ? `${subject} is deployed`
      : `${subject} has no release yet`;
  }
  return view.urlLive
    ? `${subject} is live`
    : `${subject} has no release serving yet`;
}

function Hero({
  view,
  component,
  onNavigate,
  settingsOwner,
  onSetAutoDeploy,
  onSetLock,
}: {
  view: WorkspaceView;
  component?: ComponentView;
  onNavigate?: (path: string) => void;
  settingsOwner: boolean;
  onSetAutoDeploy?: SetAutoDeploy;
  onSetLock?: SetLock;
}) {
  const releasePath =
    view.latestDeployId !== undefined
      ? `/deploys/${view.latestDeployId}`
      : view.latestBuildId !== undefined
        ? `/builds/${view.latestBuildId}`
        : null;

  const targetPath = view.targetId
    ? `/settings/targets/${encodeURIComponent(view.targetId)}`
    : '/settings/targets';
  const onOpenTarget =
    settingsOwner && onNavigate ? () => onNavigate(targetPath) : undefined;
  const targetLabel = (
    <>
      <TargetIcon adapter={view.target} />
      <strong>{view.target}</strong>
      <span className="text-muted-foreground">on {view.vessel}</span>
    </>
  );

  const repo = view.source?.url;
  const commitUrl = (sha: string) =>
    repo === undefined ? {} : { href: `${repo}/commit/${sha}` };

  const policy =
    (view.autoDeploy !== null && onSetAutoDeploy) ||
    (view.lock === undefined && onSetLock);

  return (
    <Card className="flex-row flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2.5 [overflow-wrap:anywhere]">
      {view.lock ? (
        <LockBanner
          lock={view.lock}
          {...(onSetLock === undefined ? {} : { onSetLock })}
        />
      ) : null}
      <div className="flex min-w-0 flex-1 basis-[26rem] flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-[1_1_14rem] flex-wrap items-center gap-x-2 gap-y-1">
          <p className="text-sm font-semibold">
            {heroHeadline(view, component)}
          </p>
          {releasePath && onNavigate ? (
            <button
              type="button"
              onClick={() => onNavigate(releasePath)}
              className="text-xs text-muted-foreground hover:text-foreground"
            >
              {view.release} →
            </button>
          ) : (
            <Eyebrow>{view.release}</Eyebrow>
          )}
          {view.commit || view.at ? (
            <div className="flex w-full min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
              {view.commit ? (
                <Ref
                  value={view.commit}
                  kind="commit"
                  headline={view.commitMessage}
                  {...commitUrl(view.commit)}
                />
              ) : null}
              {view.at ? (
                <Timestamp
                  at={view.at}
                  when={view.when}
                  className="font-mono"
                />
              ) : null}
            </div>
          ) : null}
          {view.source?.pending ? (
            <p className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
              <span className="font-mono">{view.source.branch}</span> is at{' '}
              <Ref
                value={view.source.pending.commit}
                kind="commit"
                {...commitUrl(view.source.pending.commit)}
              />
              , live is{' '}
              {view.commit ? (
                <Ref
                  value={view.commit}
                  kind="commit"
                  {...commitUrl(view.commit)}
                />
              ) : (
                'nothing'
              )}
              {' — '}
              {view.lock
                ? 'held by the lock'
                : view.source.pending.dispatched
                  ? 'a deploy is coming'
                  : 'press Rebuild to ship it'}
            </p>
          ) : null}
        </div>

        <div className="flex min-w-0 flex-col gap-1">
          {onOpenTarget ? (
            <button
              type="button"
              onClick={onOpenTarget}
              className="flex flex-wrap items-center gap-2 text-left text-[13px] hover:underline"
            >
              {view.targetId ? targetLabel : 'Target Settings'}
            </button>
          ) : (
            <div className="flex flex-wrap items-center gap-2 text-[13px]">
              {targetLabel}
            </div>
          )}
          <Prerequisites
            met={view.prerequisitesMet}
            unmet={view.unmetPrerequisites ?? []}
            {...(onOpenTarget ? { onOpenTarget } : {})}
          />
        </div>
      </div>

      {policy ? (
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <div className="ml-auto flex flex-wrap items-center gap-2">
            {view.autoDeploy !== null && onSetAutoDeploy ? (
              <AutoDeployToggle
                autoDeploy={view.autoDeploy}
                onSetAutoDeploy={onSetAutoDeploy}
              />
            ) : null}
            {view.lock === undefined && onSetLock ? (
              <LockControl onSetLock={onSetLock} />
            ) : null}
          </div>
        </div>
      ) : null}
    </Card>
  );
}

function LockBanner({
  lock,
  onSetLock,
}: {
  lock: AppLockView;
  onSetLock?: SetLock;
}) {
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);

  const unlock = async () => {
    if (onSetLock === undefined) return;
    setBusy(true);
    setRefusal(null);
    try {
      const result = await onSetLock(null);
      if (!result.ok) setRefusal(result.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex basis-full flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-status-building/40 bg-status-building/10 px-3.5 py-2.5 text-[12.5px]">
      <span className="font-mono text-[13px] font-semibold text-status-building">
        LOCKED
      </span>
      <span className="text-foreground">{lock.reason}</span>
      <span className="text-muted-foreground" title={lock.at}>
        by {lock.by}, {lock.since}
      </span>
      {onSetLock ? (
        <Button
          size="sm"
          variant="outline"
          className="ml-auto"
          onClick={unlock}
          disabled={busy}
        >
          {busy ? 'Unlocking…' : 'Unlock'}
        </Button>
      ) : null}
      {refusal ? (
        <p className="basis-full text-xs text-destructive">{refusal}</p>
      ) : null}
    </div>
  );
}

function LockControl({ onSetLock }: { onSetLock: SetLock }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);

  const submit = async () => {
    setSaving(true);
    setRefusal(null);
    try {
      const result = await onSetLock(reason.trim());
      if (!result.ok) {
        setRefusal(result.message);
      } else {
        setOpen(false);
        setReason('');
      }
    } finally {
      setSaving(false);
    }
  };

  if (!open) {
    return (
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
        <Lock aria-hidden="true" />
        Lock deploys
      </Button>
    );
  }

  return (
    <form
      className="flex flex-col items-end gap-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <Input
        value={reason}
        onChange={(event) => setReason(event.target.value)}
        placeholder="why nothing should go out"
        aria-label="Lock reason"
        className="w-64"
      />
      <div className="flex gap-1.5">
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => setOpen(false)}
          disabled={saving}
        >
          Cancel
        </Button>
        <Button type="submit" size="sm" disabled={saving || !reason.trim()}>
          {saving ? 'Locking…' : 'Lock'}
        </Button>
      </div>
      {refusal ? (
        <p className="max-w-[22rem] text-left text-xs text-destructive">
          {refusal}
        </p>
      ) : null}
    </form>
  );
}

function Prerequisites({
  met,
  unmet,
  onOpenTarget,
}: {
  met: boolean;
  unmet: readonly PrerequisiteRowView[];
  onOpenTarget?: () => void;
}) {
  if (met) {
    return (
      <p className="text-xs text-muted-foreground">All prerequisites passing</p>
    );
  }

  if (unmet.length === 0) {
    return (
      <p className="text-xs text-muted-foreground">
        A prerequisite is unmet
        {onOpenTarget ? (
          <>
            {' — '}
            <button
              type="button"
              onClick={onOpenTarget}
              className="underline hover:text-foreground"
            >
              open the Target
            </button>
          </>
        ) : null}
      </p>
    );
  }

  return (
    <Collapsible className="text-right text-xs text-muted-foreground">
      <CollapsibleTrigger className="cursor-pointer text-status-building hover:text-foreground">
        {unmet.length === 1
          ? '1 prerequisite unmet'
          : `${unmet.length} prerequisites unmet`}
      </CollapsibleTrigger>
      <CollapsibleContent forceMount className="data-[state=closed]:hidden">
        <ul className="mt-1.5 flex flex-col gap-1">
          {unmet.map((row) => (
            <li key={row.name}>
              <span className="font-mono">{row.name}</span>
              {row.detail ? <> — {row.detail}</> : null}
            </li>
          ))}
        </ul>
        {onOpenTarget ? (
          <button
            type="button"
            onClick={onOpenTarget}
            className="mt-1.5 underline hover:text-foreground"
          >
            Open the Target to clear these
          </button>
        ) : null}
      </CollapsibleContent>
    </Collapsible>
  );
}

function AutoDeployToggle({
  autoDeploy,
  onSetAutoDeploy,
}: {
  autoDeploy: boolean;
  onSetAutoDeploy: SetAutoDeploy;
}) {
  const [on, setOn] = useState(autoDeploy);
  const [saving, setSaving] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);

  const flip = async () => {
    const wanted = !on;
    setOn(wanted);
    setSaving(true);
    setRefusal(null);
    try {
      const result = await onSetAutoDeploy(wanted);
      if (!result.ok) {
        setOn(!wanted);
        setRefusal(result.message);
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-col items-end gap-1">
      <button
        type="button"
        onClick={flip}
        disabled={saving}
        role="switch"
        aria-checked={on}
        className={cn(
          'inline-flex h-8 items-center gap-2 rounded-sm border px-2.5 text-xs',
          'transition-colors duration-100 ease-out disabled:opacity-50',
          on
            ? 'border-primary/40 bg-accent text-accent-foreground'
            : 'border-border text-muted-foreground hover:border-primary hover:text-foreground',
        )}
      >
        <span
          aria-hidden="true"
          className={cn(
            'relative inline-block h-4 w-7 shrink-0 rounded-full transition-colors duration-150 ease-out',
            on ? 'bg-primary' : 'bg-border',
          )}
        >
          <span
            className={cn(
              'absolute top-0.5 left-0.5 size-3 rounded-full bg-card transition-transform duration-150 ease-out',
              on && 'translate-x-3',
            )}
          />
        </span>
        Deploy on push: {on ? 'on' : 'off'}
      </button>
      {refusal ? (
        <p className="max-w-[22rem] text-left text-xs text-destructive">
          {refusal}
        </p>
      ) : null}
    </div>
  );
}

function BuildRoutePicker({
  buildRoute,
  options,
  onSetBuildRoute,
}: {
  buildRoute: string | null;
  options: readonly BuildRouteOptionView[];
  onSetBuildRoute: SetBuildRoute;
}) {
  const [current, setCurrent] = useState(buildRoute);
  const [saving, setSaving] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);

  const choose = async (route: string | null) => {
    const previous = current;
    setCurrent(route);
    setSaving(true);
    setRefusal(null);
    try {
      const result = await onSetBuildRoute(route);
      if (!result.ok) {
        setCurrent(previous);
        setRefusal(result.message);
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-col gap-2">
      <SettingSelect
        label="Builder"
        compare
        disabled={saving}
        value={current === null ? 'auto' : `route:${current}`}
        onChange={(value) =>
          void choose(value === 'auto' ? null : value.slice(6))
        }
        options={[
          {
            value: 'auto',
            title: 'Rank order',
            icon: <ArrowDownWideNarrow className="size-4" />,
            note: 'First eligible builder in rank order. Changes save immediately.',
          },
          ...options.map((option) => {
            const platform = option.adapter
              ? BUILD_ADAPTER[option.adapter]
              : undefined;
            return {
              value: `route:${option.name}`,
              title: platform?.label ?? option.name,
              disabled: !option.eligible,
              icon: platform ? (
                <Logo name={platform.logo} className="size-4" />
              ) : null,
              note: [
                option.name,
                `SLSA L${option.level}`,
                !option.eligible && option.reason,
              ]
                .filter(Boolean)
                .join(' · '),
            };
          }),
        ]}
      />
      {refusal ? (
        <p className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {refusal}
        </p>
      ) : null}
    </div>
  );
}

function SectionHeader({
  eyebrow,
  title,
  action,
  onAction,
}: {
  eyebrow: string;
  title: string;
  action?: string;
  onAction?: () => void;
}) {
  return (
    <CardHeader>
      <div>
        <Eyebrow>{eyebrow}</Eyebrow>
        <h2 className="text-base font-semibold tracking-tight">{title}</h2>
      </div>
      {action && onAction ? (
        <Button
          variant="outline"
          size="sm"
          className="ml-auto"
          onClick={onAction}
        >
          {action}
        </Button>
      ) : null}
    </CardHeader>
  );
}

function Row({
  badge,
  title,
  detail,
  trailing,
  onSelect,
  selected,
}: {
  badge: ReactNode;
  title: string;
  detail: string;
  trailing?: ReactNode;
  onSelect?: () => void;
  selected?: boolean;
}) {
  const body = (
    <>
      {badge}
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">{title}</p>
        <p className="break-words text-xs text-muted-foreground">{detail}</p>
      </div>
    </>
  );

  return (
    <div
      className={cn(
        'flex items-center gap-3 border-b border-border py-1.5 last:border-b-0',
        selected && 'border-l-2 border-l-accent pl-2',
      )}
    >
      {onSelect ? (
        <button
          type="button"
          aria-pressed={selected}
          onClick={onSelect}
          className="flex min-w-0 flex-1 items-center gap-3 rounded-sm text-left hover:bg-secondary/40"
        >
          {body}
        </button>
      ) : (
        body
      )}
      {trailing ??
        (onSelect ? (
          <ChevronRight
            aria-hidden="true"
            className="size-4 shrink-0 text-muted-foreground"
          />
        ) : null)}
    </div>
  );
}

function componentDetail(component: ComponentView): string {
  const parts = [
    component.phase,
    `${component.reach}${component.auth === 'proxy' ? ' + auth' : ''}`,
    component.artifact,
  ];
  if (component.target) parts.push(component.target);
  if (component.url) parts.push(component.url);
  if (component.when) parts.push(component.when);
  return parts.join(' · ');
}

function Fact({
  label,
  value,
  mono = false,
}: {
  label: string;
  value: ReactNode;
  mono?: boolean;
}) {
  return (
    <div className="min-w-0">
      <Eyebrow>{label}</Eyebrow>
      <p className={cn('truncate text-sm', mono && 'font-mono')}>{value}</p>
    </div>
  );
}

function SelectedComponent({ component }: { component: ComponentView }) {
  return (
    <div className="flex flex-wrap items-start gap-x-8 gap-y-3 motion-safe:animate-rise">
      <div className="min-w-0">
        <Eyebrow>{component.kind}</Eyebrow>
        <p className="truncate text-sm font-semibold tracking-tight">
          {component.name}
        </p>
      </div>
      <Fact
        label="Reach"
        value={
          component.auth === 'proxy'
            ? `${component.reach} · proxy`
            : component.reach
        }
        mono
      />
      <Fact label="Artifact" value={component.artifact} mono />
      <Fact
        label="Placement"
        value={component.target ?? 'not placed yet'}
        mono
      />
      {component.when ? <Fact label="Released" value={component.when} /> : null}
    </div>
  );
}

function Components({
  components,
  selectedId,
  onSetReach,
  onSelectComponent,
  onCreateComponent,
  onMoveComponent,
  onUnplaceComponent,
  targets = [],
  archiveSourced = false,
  onStageArchive,
  onUploadArchive,
  datastores = [],
  onNavigate,
  onAttachDatastore,
}: {
  components: readonly ComponentView[];
  archiveSourced?: boolean;
  onStageArchive?: StageArchive;
  onUploadArchive?: SubmitUpload;
  selectedId?: string;
  onSetReach?: SetReach;
  onSelectComponent?: (component: string) => void;
  onCreateComponent?: CreateComponent;
  onMoveComponent?: MoveComponent;
  onUnplaceComponent?: UnplaceComponent;
  targets?: readonly TargetListItem[];
  datastores?: readonly DatastoreView[];
  onNavigate?: (path: string) => void;
  onAttachDatastore?: AttachDatastore;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const [placing, setPlacing] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const movable =
    onMoveComponent && onUnplaceComponent && targets.length > 0
      ? { onMoveComponent, onUnplaceComponent }
      : null;

  return (
    <Card>
      <SectionHeader
        eyebrow="App structure"
        title="Components"
        {...(onCreateComponent
          ? {
              action: adding ? 'Close' : 'Add Component',
              onAction: () => setAdding((current) => !current),
            }
          : {})}
      />
      <CardContent className="pt-0">
        {onCreateComponent && adding ? (
          <NewComponentForm
            onCreateComponent={onCreateComponent}
            onDone={() => setAdding(false)}
          />
        ) : null}
        {components.length === 0 ? (
          <EmptyState title="This App has no Components yet.">
            A Component is what gets built and placed.{' '}
            {onCreateComponent
              ? 'Add Component declares one.'
              : 'The create flow declares the first one.'}
          </EmptyState>
        ) : null}
        {components.map((component) => {
          const moves =
            movable && (component.serving?.length ?? 0) > 0 ? movable : null;
          return (
            <div key={component.name}>
              <Row
                badge={<Badge tone="accent">{component.kind}</Badge>}
                title={component.name}
                detail={componentDetail(component)}
                selected={component.id === selectedId}
                {...(onSelectComponent === undefined
                  ? {}
                  : { onSelect: () => onSelectComponent(component.name) })}
                trailing={
                  onSetReach || moves || (onStageArchive && onUploadArchive) ? (
                    <div className="relative flex shrink-0 items-center gap-2">
                      {onStageArchive && onUploadArchive ? (
                        <ComponentUploadButton
                          component={component}
                          archiveSourced={archiveSourced}
                          onStage={onStageArchive}
                          onSubmit={onUploadArchive}
                        />
                      ) : null}
                      {onSetReach ? (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() =>
                            setEditing((current) =>
                              current === component.id ? null : component.id,
                            )
                          }
                        >
                          {editing === component.id ? 'Cancel' : 'Reach'}
                        </Button>
                      ) : null}
                      {moves ? (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() =>
                            setPlacing((current) =>
                              current === component.id ? null : component.id,
                            )
                          }
                        >
                          {placing === component.id ? 'Cancel' : 'Move'}
                        </Button>
                      ) : null}
                    </div>
                  ) : undefined
                }
              />
              {onSetReach && editing === component.id ? (
                <ReachEditor
                  component={component}
                  onSetReach={onSetReach}
                  onDone={() => setEditing(null)}
                />
              ) : null}
              {moves && placing === component.id ? (
                <PlacementEditor
                  component={component}
                  targets={targets}
                  onMoveComponent={moves.onMoveComponent}
                  onUnplaceComponent={moves.onUnplaceComponent}
                  onDone={() => setPlacing(null)}
                />
              ) : null}
            </div>
          );
        })}
        <DatastoreLine
          datastores={datastores}
          {...(onNavigate ? { onNavigate } : {})}
          {...(onAttachDatastore ? { onAttachDatastore } : {})}
        />
      </CardContent>
    </Card>
  );
}

function DatastoreLine({
  datastores,
  onNavigate,
  onAttachDatastore,
}: {
  datastores: readonly DatastoreView[];
  onNavigate?: (path: string) => void;
  onAttachDatastore?: AttachDatastore;
}) {
  const [chosen, setChosen] = useState('');
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);

  const attached = datastores.filter((row) => row.attachedTo !== null);
  const free = datastores.filter((row) => row.attachedTo === null);
  const pick = chosen === '' ? free[0]?.id : chosen;

  if (attached.length === 0 && (free.length === 0 || !onAttachDatastore)) {
    return null;
  }

  const attach = () => {
    if (!onAttachDatastore || pick === undefined) return;
    setBusy(true);
    setRefusal(null);
    void onAttachDatastore(pick).then((result) => {
      setBusy(false);
      if (!result.ok) setRefusal(result.message);
    });
  };

  return (
    <div className="mt-3 border-t border-border pt-3">
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span className="font-medium text-foreground">Datastores</span>
        {attached.length === 0 ? (
          <span>none attached</span>
        ) : (
          attached.map((datastore) => (
            <button
              key={datastore.id}
              type="button"
              disabled={!onNavigate}
              onClick={() => onNavigate?.(`/datastores/${datastore.id}`)}
              className="rounded-full border border-border px-2 py-0.5 font-mono text-foreground enabled:hover:border-input disabled:cursor-default"
            >
              {datastore.name} · {datastore.engine}
              {datastore.phase === 'LIVE' ? '' : ` · ${datastore.phase}`}
            </button>
          ))
        )}
        {onAttachDatastore && free.length > 0 ? (
          <span className="ml-auto flex items-center gap-2">
            <OptionSelector
              name="attach-datastore"
              label="Datastore to attach"
              value={pick ?? ''}
              disabled={busy}
              options={free.map((datastore) => ({
                value: datastore.id,
                label: `${datastore.name} · ${datastore.engine}`,
              }))}
              onValueChange={setChosen}
            />
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={attach}
            >
              {busy ? 'Attaching…' : 'Attach'}
            </Button>
          </span>
        ) : null}
      </div>
      {refusal ? (
        <p className="mt-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {refusal}
        </p>
      ) : null}
      <p className="pt-2 text-xs text-muted-foreground">
        A Postgres connection arrives as DATABASE_URL and a Valkey one as
        REDIS_URL, on the next Deploy — attaching writes a row, it does not
        restart what is running.
      </p>
    </div>
  );
}

export function NewComponentForm({
  onCreateComponent,
  onDone,
  kind: initialKind = 'service',
}: {
  onCreateComponent: CreateComponent;
  onDone: () => void;
  kind?: ComponentKind;
}) {
  const [name, setName] = useState('');
  const [kind, setKind] = useState<ComponentKind>(initialKind);
  const [schedule, setSchedule] = useState('');
  const [entrypoint, setEntrypoint] = useState('');
  const [saving, setSaving] = useState(false);
  const [outcome, setOutcome] = useState<
    | { readonly kind: 'created'; readonly name: string }
    | { readonly kind: 'refused'; readonly message: string }
    | null
  >(null);

  const save = async () => {
    setSaving(true);
    setOutcome(null);
    const created = name.trim();
    try {
      const result = await onCreateComponent({
        name: created,
        kind,
        ...(kind === 'job' && schedule.trim() !== ''
          ? { schedule: schedule.trim() }
          : {}),
        ...(entrypoint.trim() === '' ? {} : { command: argvOf(entrypoint) }),
      });
      if (result.ok) {
        setOutcome({ kind: 'created', name: created });
        setName('');
        setSchedule('');
        setEntrypoint('');
      } else {
        setOutcome({ kind: 'refused', message: result.message });
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-col gap-3 border-b border-border pb-3">
      <Field
        name="component-name"
        label="Name"
        value={name}
        onChange={(event) => setName(event.target.value)}
        placeholder="worker"
        hint="Lowercase DNS label — it appears in this Component's hostname and in its own registry repository."
      />
      <SettingSelect
        label="Component type"
        value={kind}
        options={KINDS.map((value) => ({
          value,
          title: value,
          icon: <Box className="size-4" />,
          note: KIND_NOTE[value],
        }))}
        onChange={setKind}
        compare
      />
      {kind === 'job' ? (
        <Field
          name="component-schedule"
          label="Schedule"
          value={schedule}
          onChange={(event) => setSchedule(event.target.value)}
          placeholder="0 3 * * *"
          hint="Five cron fields. Leave it empty for a job that only runs when something asks it to — an unscheduled job is placed suspended."
        />
      ) : null}
      <Field
        name="component-entrypoint"
        label="Entrypoint"
        value={entrypoint}
        onChange={(event) => setEntrypoint(event.target.value)}
        placeholder="node job.js"
        hint="How this Component runs the image. Leave it empty for the image's own — a second Component off one image is usually this field and nothing else."
      />

      {outcome?.kind === 'refused' ? (
        <p className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {outcome.message}
        </p>
      ) : null}
      {outcome?.kind === 'created' ? (
        <p className="rounded-md border border-status-building/40 bg-status-building/10 px-3 py-2 text-xs">
          Created. Nothing is built and nothing is placed — select{' '}
          {outcome.name} and Deploy to build it and write its placement. It is
          private behind the proxy until Reach says otherwise.
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          disabled={saving || name.trim() === ''}
          onClick={() => {
            void save();
          }}
        >
          {saving ? 'Adding…' : 'Add Component'}
        </Button>
        <Button variant="ghost" size="sm" onClick={onDone} disabled={saving}>
          {outcome?.kind === 'created' ? 'Close' : 'Cancel'}
        </Button>
      </div>
    </div>
  );
}

export function ReachEditor({
  component,
  onSetReach,
  onDone,
}: {
  component: ComponentView;
  onSetReach: SetReach;
  onDone: () => void;
}) {
  const [reach, setReach] = useState(component.reach);
  const [auth, setAuth] = useState(component.auth);
  const [saving, setSaving] = useState(false);
  const [outcome, setOutcome] = useState<
    | { readonly kind: 'saved'; readonly pendingRelease: readonly string[] }
    | { readonly kind: 'refused'; readonly message: string }
    | null
  >(null);

  const save = async () => {
    setSaving(true);
    setOutcome(null);
    try {
      const result = await onSetReach({
        componentId: component.id,
        reach,
        auth: reach === 'none' ? 'none' : auth,
      });
      setOutcome(
        result.ok
          ? { kind: 'saved', pendingRelease: result.pendingRelease }
          : { kind: 'refused', message: result.message },
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-col gap-3 border-b border-border py-3 last:border-b-0">
      <div className="grid gap-3 sm:grid-cols-2">
        <SettingSelect
          label="Reach"
          compare
          value={reach}
          options={REACHES.map((value) => ({
            value,
            title: value,
            icon: <Globe className="size-4" />,
            note: REACH_NOTE[value],
          }))}
          onChange={setReach}
        />
        {reach !== 'none' && (
          <SettingSelect
            label="Sign-in"
            compare
            value={auth}
            options={AUTHS.map((value) => ({
              value,
              title: value,
              icon: <Shield className="size-4" />,
              note: AUTH_NOTE[value],
            }))}
            onChange={setAuth}
          />
        )}
      </div>
      {outcome?.kind === 'refused' ? (
        <p className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {outcome.message}
        </p>
      ) : null}
      {outcome?.kind === 'saved' ? (
        <p className="rounded-md border border-status-building/40 bg-status-building/10 px-3 py-2 text-xs">
          {outcome.pendingRelease.length === 0
            ? 'Saved. Nothing is placing the previous answer, so the next release carries this one.'
            : `Saved. ${outcome.pendingRelease.join(' and ')} still ${outcome.pendingRelease.length === 1 ? 'serves' : 'serve'} the previous answer — Deploy to place this one.`}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          disabled={saving}
          onClick={() => {
            void save();
          }}
        >
          {saving ? 'Saving…' : 'Save reach'}
        </Button>
        <Button variant="ghost" size="sm" onClick={onDone} disabled={saving}>
          {outcome?.kind === 'saved' ? 'Close' : 'Cancel'}
        </Button>
        <p className="text-xs text-muted-foreground">
          Reach is rendered into the release, so this takes effect on the next
          Deploy rather than on the one that is serving.
        </p>
      </div>
    </div>
  );
}

export function PlacementEditor({
  component,
  targets,
  onMoveComponent,
  onUnplaceComponent,
  onDone,
}: {
  component: ComponentView;
  targets: readonly TargetListItem[];
  onMoveComponent: MoveComponent;
  onUnplaceComponent: UnplaceComponent;
  onDone: () => void;
}) {
  const [chosen, setChosen] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [outcome, setOutcome] = useState<
    | {
        readonly kind: 'moved';
        readonly to: string;
        readonly carried: readonly string[];
      }
    | {
        readonly kind: 'retired';
        readonly from: string;
        readonly destroyed: boolean;
      }
    | {
        readonly kind: 'refused';
        readonly message: string;
        readonly demanded: readonly string[];
      }
    | null
  >(null);

  const offered = targets.filter((target) =>
    target.kinds.includes(component.kind),
  );
  const serving = component.serving ?? [];
  const servingIds = new Set(serving.map((pair) => pair.targetId));

  const move = async (
    supply: readonly { key: string; value: string }[],
  ): Promise<void> => {
    if (chosen === null) return;
    const to = offered.find((target) => target.id === chosen) ?? null;
    setSaving(true);
    setOutcome(null);
    try {
      const result = await onMoveComponent({
        componentId: component.id,
        targetId: chosen,
        supply,
      });
      setOutcome(
        result.ok
          ? {
              kind: 'moved',
              to: to === null ? 'the Target' : `${to.vessel}/${to.adapter}`,
              carried: result.carried,
            }
          : {
              kind: 'refused',
              message: result.message,
              demanded: result.demanded,
            },
      );
    } finally {
      setSaving(false);
    }
  };

  const retire = async (pair: { targetId: string; label: string }) => {
    setSaving(true);
    setOutcome(null);
    try {
      const result = await onUnplaceComponent({
        componentId: component.id,
        targetId: pair.targetId,
      });
      setOutcome(
        result.ok
          ? { kind: 'retired', from: pair.label, destroyed: result.destroyed }
          : { kind: 'refused', message: result.message, demanded: [] },
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-col gap-3 border-b border-border py-3 last:border-b-0">
      <div className="flex flex-col gap-1.5">
        <Eyebrow>Still serving</Eyebrow>
        {serving.map((pair) => (
          <div key={pair.targetId} className="flex items-center gap-2 text-xs">
            <span className="font-mono">{pair.label}</span>
            <Button
              variant="outline"
              size="sm"
              className="ml-auto"
              disabled={saving}
              onClick={() => {
                void retire(pair);
              }}
            >
              Unplace
            </Button>
          </div>
        ))}
      </div>

      <div className="flex flex-col gap-1.5">
        <Eyebrow>Move to</Eyebrow>
        {offered.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            No connected Target takes a {component.kind}.
          </p>
        ) : (
          <SettingSelect
            label="Target"
            value={chosen}
            onChange={setChosen}
            disabled={saving}
            compare
            options={offered.map((target) => ({
              value: target.id,
              title: `${target.vessel}/${target.adapter}`,
              icon: <TargetIcon adapter={target.adapter} />,
              note: servingIds.has(target.id)
                ? 'Already serving this component'
                : `rank ${target.rank} · ${target.health}`,
            }))}
          />
        )}
      </div>

      {outcome?.kind === 'refused' ? (
        outcome.demanded.length === 0 ? (
          <p className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            {outcome.message}
          </p>
        ) : (
          <SupplyDemand
            message={outcome.message}
            demanded={outcome.demanded}
            busy={saving}
            onSupply={(supply) => {
              void move(supply);
            }}
          />
        )
      ) : null}
      {outcome?.kind === 'moved' ? (
        <p className="rounded-md border border-status-building/40 bg-status-building/10 px-3 py-2 text-xs">
          Moved to {outcome.to}. Nothing is running there yet — Deploy places
          the artifact that is already built, and where the new Target cannot
          take that Build&apos;s shape Deploy says so and Rebuild is the answer.
          {outcome.carried.length === 0
            ? ''
            : ` ${outcome.carried.join(', ')} came with it as references; no value was read.`}{' '}
          Whatever was serving before is still serving until it is unplaced.
        </p>
      ) : null}
      {outcome?.kind === 'retired' ? (
        <p className="rounded-md border border-status-building/40 bg-status-building/10 px-3 py-2 text-xs">
          {outcome.destroyed
            ? `Torn down on ${outcome.from}. That address answers nothing now.`
            : `Retired ${outcome.from}. Nothing was running there to tear down.`}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          disabled={saving || chosen === null}
          onClick={() => {
            void move([]);
          }}
        >
          {saving ? 'Moving…' : 'Move'}
        </Button>
        <Button variant="ghost" size="sm" onClick={onDone} disabled={saving}>
          {outcome === null || outcome.kind === 'refused' ? 'Cancel' : 'Close'}
        </Button>
      </div>
    </div>
  );
}

export function SupplyDemand({
  message,
  demanded,
  busy,
  onSupply,
}: {
  message: string;
  demanded: readonly string[];
  busy?: boolean;
  onSupply: (supply: readonly { key: string; value: string }[]) => void;
}) {
  const [values, setValues] = useState<Record<string, string>>({});

  return (
    <div className="flex flex-col gap-3 rounded-md border border-status-building/40 bg-status-building/10 px-3 py-3">
      <p className="text-xs">{message}</p>
      {demanded.map((key) => (
        <Field
          key={key}
          name={`supply-${key}`}
          label={key}
          value={values[key] ?? ''}
          onChange={(event) =>
            setValues((current) => ({ ...current, [key]: event.target.value }))
          }
          type="password"
          hint="Written through the ordinary config path — pinned, audited, and never read back."
        />
      ))}
      <div>
        <Button
          size="sm"
          disabled={busy || demanded.some((key) => (values[key] ?? '') === '')}
          onClick={() =>
            onSupply(demanded.map((key) => ({ key, value: values[key] ?? '' })))
          }
        >
          {busy ? 'Moving…' : 'Supply and move'}
        </Button>
      </div>
    </div>
  );
}

function SourceSection({ app, archive }: { app: string; archive: boolean }) {
  const read = useRead([['getAppSource', { app }]], null, [app]);
  const source = read.type === 'success' ? read.value[0].source : null;
  if (read.type === 'loading')
    return <p className="text-xs text-muted-foreground">Loading source…</p>;
  if (read.type === 'error')
    return (
      <p role="alert" className="text-xs text-destructive">
        {read.failure.message}{' '}
        <Button size="xs" variant="outline" onClick={read.reload}>
          Retry
        </Button>
      </p>
    );
  if (source === null)
    return (
      <p className="text-sm text-muted-foreground">
        {archive ? 'Uploaded archive' : 'No repository connected.'}
      </p>
    );

  const { manifest } = source;
  const manifestUrl =
    source.url === null || source.commit === null
      ? null
      : `${source.url}/blob/${source.commit}/${manifest.path}`;

  return (
    <div className="flex flex-col gap-2">
      <div className="flex min-w-0 items-center gap-2 text-sm font-semibold">
        <Logo name="github" className="size-4" />
        {source.url ? (
          <a
            href={normaliseUrl(source.url)}
            target="_blank"
            rel="noreferrer noopener"
            className="inline-flex min-w-0 items-center gap-1 hover:text-brand"
          >
            <span className="truncate">{source.repo}</span>
            <ExternalLink aria-hidden="true" className="size-3 shrink-0" />
          </a>
        ) : (
          source.repo
        )}
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span className="flex min-w-0 items-center gap-1.5">
          <GitBranch aria-hidden="true" className="size-3.5 shrink-0" />
          {source.branch ?? 'No linked branch'}
          {source.commit
            ? ` · ${source.commit.slice(0, 7)}`
            : ' · nothing adopted yet'}
        </span>
        <span className="flex min-w-0 items-center gap-1.5">
          <Folder className="size-3.5 shrink-0" aria-hidden="true" />
          {source.subpath === '.' ? 'Repository root' : source.subpath}
        </span>
      </div>
      <Row
        badge={
          <Badge tone={manifest.state === 'present' ? 'accent' : 'idle'}>
            {manifest.state === 'present'
              ? 'declared'
              : manifest.state === 'absent'
                ? 'detected'
                : 'unknown'}
          </Badge>
        }
        title={manifest.path}
        detail={
          manifest.state === 'present'
            ? 'on the default branch, so it wins over detection'
            : manifest.state === 'absent'
              ? 'not in this scope — detection decides how this builds'
              : manifest.because
        }
        trailing={
          manifest.state === 'present' && manifestUrl !== null ? (
            <Button variant="outline" size="sm" asChild>
              <a href={manifestUrl} target="_blank" rel="noreferrer noopener">
                Open
              </a>
            </Button>
          ) : undefined
        }
      />
      {manifest.state === 'present' ? (
        <div className="pt-2">
          <Declaration
            title="What it says"
            label={manifest.path}
            text={manifest.text}
            note="The adopted file itself, as kthx read it. Editing it is a pull request against the repository — nothing here writes to it."
          />
        </div>
      ) : null}
    </div>
  );
}

function DomainSection({
  domain,
  onSetDomain,
}: {
  domain: AppDomainView;
  onSetDomain?: SetDomain;
}) {
  return (
    <>
      {domain.components.map((component) => (
        <ComponentDomainCard
          key={component.componentId}
          zones={domain.zones}
          domain={component}
          {...(onSetDomain === undefined ? {} : { onSetDomain })}
        />
      ))}
    </>
  );
}

function ComponentDomainCard({
  zones,
  domain,
  onSetDomain,
}: {
  zones: AppDomainView['zones'];
  domain: ComponentDomainView;
  onSetDomain?: SetDomain;
}) {
  const [choice, setChoice] = useState<'none' | 'apex' | 'label'>(
    domain.label === null ? 'none' : domain.label === '@' ? 'apex' : 'label',
  );
  const [label, setLabel] = useState(
    domain.label === null || domain.label === '@' ? '' : domain.label,
  );
  const [zone, setZone] = useState(domain.zone ?? '');
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const routes = domain.reach !== 'none';
  const shownZone = zone === '' ? (domain.servingZones[0] ?? '') : zone;
  const named = domain.serves && choice !== 'none';
  const issue =
    named && choice === 'label' && !isLabel(label)
      ? 'One lowercase label: letters, numbers and hyphens.'
      : null;
  const preview = !named
    ? null
    : choice === 'apex'
      ? shownZone
      : label === ''
        ? null
        : `${label}.${shownZone}`;

  const save = async () => {
    if (onSetDomain === undefined || issue !== null) return;
    setSaving(true);
    setFailure(null);
    const result = await onSetDomain({
      componentId: domain.componentId,
      zone: zone === '' ? null : zone,
      label: !named ? null : choice === 'apex' ? '@' : label,
    });
    setSaving(false);
    if (!result.ok) setFailure(result.message);
  };

  return (
    <Card>
      <SectionHeader
        eyebrow={`${domain.component} address`}
        title={`Domain for ${domain.component}`}
      />
      <CardContent className="flex flex-col gap-4">
        {!domain.zoneFits && domain.zone !== null ? (
          <p className="rounded-md border border-destructive bg-destructive/10 px-3 py-2.5 text-sm text-destructive">
            {domain.zone} does not serve {domain.reach}, so this Component's
            names are minted in {domain.servingZones[0] ?? 'no zone'} instead.
            Pick a zone that serves {domain.reach}.
          </p>
        ) : null}

        <dl className="grid gap-1 text-sm sm:grid-cols-[auto_1fr] sm:gap-x-4">
          <dt className="text-muted-foreground">Canonical</dt>
          <dd className="break-all font-mono">
            {domain.canonical ??
              (routes ? 'Named by its Target' : 'None: its reach is none')}
          </dd>
          <dt className="text-muted-foreground">Vanity</dt>
          <dd className="break-all font-mono">{domain.vanity ?? 'None'}</dd>
          <dt className="text-muted-foreground">Zones for {domain.reach}</dt>
          <dd className="break-all font-mono">
            {domain.servingZones.length > 0
              ? domain.servingZones.join(', ')
              : 'None'}
          </dd>
        </dl>

        {domain.serves ? (
          <SettingSelect<'none' | 'apex' | 'label'>
            label="Address"
            value={choice}
            onChange={setChoice}
            options={[
              {
                value: 'none',
                title: 'No name of its own',
                note: 'Only the address the Target mints.',
              },
              {
                value: 'apex',
                title: 'The domain itself',
                note:
                  (shownZone || 'The bare domain') +
                  ' — published once. Moving it later is a hand edit in DNS.',
              },
              {
                value: 'label',
                title: 'A name under it',
                note: shownZone
                  ? `something.${shownZone}`
                  : 'One label under the domain.',
              },
            ]}
          />
        ) : (
          <p className="text-xs text-muted-foreground">
            Only a website or an exposed service takes a name of its own.
          </p>
        )}

        {named && choice === 'label' ? (
          <Field
            name={`vanity-${domain.componentId}`}
            label="Name"
            value={label}
            onChange={(event) => setLabel(event.target.value)}
            issue={issue}
            hint="One lowercase label. Letters, numbers and hyphens."
          />
        ) : null}

        {routes && zones.length > 1 ? (
          <Field
            name={`zone-${domain.componentId}`}
            label="Which domain"
            hint={`Only a domain that serves ${domain.reach} can name this Component.`}
          >
            <OptionSelector
              id={`zone-${domain.componentId}`}
              label="Which domain"
              fullWidth
              value={zone}
              options={[
                {
                  value: '',
                  label: `The first that serves ${domain.reach}${domain.servingZones[0] ? ` — ${domain.servingZones[0]}` : ''}`,
                },
                ...zones.map((option) => ({
                  value: option.name,
                  label: `${option.name} — reachable from ${option.reaches.join(' and ')}`,
                  disabled: !domain.servingZones.includes(option.name),
                })),
              ]}
              onValueChange={setZone}
            />
          </Field>
        ) : null}

        {failure ? <p className="text-sm text-destructive">{failure}</p> : null}

        {routes ? (
          <div className="flex flex-wrap items-center gap-3">
            <Button
              disabled={onSetDomain === undefined || saving || issue !== null}
              onClick={save}
            >
              {saving ? 'Saving…' : 'Save domain'}
            </Button>
            <p className="text-xs text-muted-foreground">
              {preview === null
                ? `${domain.component} answers on the address its Target mints.`
                : choice === 'apex'
                  ? `${domain.component} answers on ${preview} after its next deploy. A bare domain is published once — if it already points somewhere, change it in your DNS provider.`
                  : `${domain.component} answers on ${preview} after its next deploy.`}
            </p>
          </div>
        ) : null}

        {domain.hostnames.length > 0 ? (
          <p className="text-xs text-muted-foreground">
            Publishing now:{' '}
            <span className="font-mono">{domain.hostnames.join(', ')}</span>
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}

function ConfigSection({
  configKeys,
  component,
  onSetConfig,
}: {
  configKeys: readonly string[];
  component?: string;
  onSetConfig?: SetConfig;
}) {
  const [adding, setAdding] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  return (
    <Card>
      <SectionHeader
        eyebrow={
          component === undefined
            ? 'App configuration'
            : `Configuration for ${component}`
        }
        title="Config"
        {...(onSetConfig
          ? {
              action: adding ? 'Close' : 'Set variable',
              onAction: () => setAdding((current) => !current),
            }
          : {})}
      />
      <CardContent className="pt-0">
        {onSetConfig && adding ? (
          <ConfigVarForm
            onSetConfig={onSetConfig}
            onDone={() => setAdding(false)}
          />
        ) : null}
        {deleteError ? (
          <p className="mb-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            {deleteError}
          </p>
        ) : null}
        {configKeys.length === 0 ? (
          <EmptyState title="No configuration is set.">
            Values are write-only — kthx stores one secret per variable and
            never reads one back, including here.
          </EmptyState>
        ) : (
          configKeys.map((key) => (
            <Row
              key={key}
              badge={<Badge tone="idle">env</Badge>}
              title={key}
              detail="value is write-only"
              trailing={
                onSetConfig ? (
                  <DeleteConfigVarButton
                    configKey={key}
                    onSetConfig={onSetConfig}
                    onError={setDeleteError}
                  />
                ) : undefined
              }
            />
          ))
        )}
        <p className="pt-2 text-xs text-muted-foreground">
          A config change redeploys what is running under a new configVersion —
          or says why nothing was redeployed, the same way Deploy does.
        </p>
      </CardContent>
    </Card>
  );
}

function ConfigVarForm({
  onSetConfig,
  onDone,
}: {
  onSetConfig: SetConfig;
  onDone: () => void;
}) {
  const [key, setKey] = useState('');
  const [value, setValue] = useState('');
  const [saving, setSaving] = useState(false);
  const [outcome, setOutcome] = useState<
    | { readonly kind: 'saved'; readonly notDeployed: string | null }
    | { readonly kind: 'refused'; readonly message: string }
    | null
  >(null);

  const save = async () => {
    setSaving(true);
    setOutcome(null);
    try {
      const result = await onSetConfig({
        entries: [{ key: key.trim(), value }],
        removals: [],
      });
      if (result.ok) {
        setOutcome({ kind: 'saved', notDeployed: result.notDeployed });
        setKey('');
        setValue('');
      } else {
        setOutcome({ kind: 'refused', message: result.message });
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-col gap-3 border-b border-border pb-3">
      <div className="grid gap-2 sm:grid-cols-2">
        <Field
          name="config-key"
          label="Key"
          value={key}
          onChange={(event) => setKey(event.target.value)}
          placeholder="DATABASE_URL"
        />
        <Field
          name="config-value"
          label="Value"
          type="password"
          value={value}
          onChange={(event) => setValue(event.target.value)}
          placeholder="written once, never shown again"
        />
      </div>
      {outcome?.kind === 'refused' ? (
        <p className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {outcome.message}
        </p>
      ) : null}
      {outcome?.kind === 'saved' ? (
        <p className="rounded-md border border-status-building/40 bg-status-building/10 px-3 py-2 text-xs">
          {outcome.notDeployed ??
            'Saved. Redeployed under the new configuration.'}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          disabled={saving || key.trim() === ''}
          onClick={() => {
            void save();
          }}
        >
          {saving ? 'Saving…' : 'Save variable'}
        </Button>
        <Button variant="ghost" size="sm" onClick={onDone} disabled={saving}>
          {outcome?.kind === 'saved' ? 'Close' : 'Cancel'}
        </Button>
      </div>
    </div>
  );
}

export function DeleteConfigVarButton({
  configKey,
  onSetConfig,
  onError,
}: {
  configKey: string;
  onSetConfig: SetConfig;
  onError: (message: string | null) => void;
}) {
  return (
    <Button
      variant="ghost"
      size="sm"
      onClick={() => {
        onError(null);
        void onSetConfig({ entries: [], removals: [configKey] }).then(
          (result) => {
            if (!result.ok) onError(result.message);
          },
        );
      }}
    >
      Delete
    </Button>
  );
}

const MARKER_TONE = {
  ok: 'border-status-live bg-status-live',
  failed: 'border-destructive bg-destructive',
  info: 'border-border bg-card',
} as const satisfies Record<ActivityEntry['status'], string>;

function Activity({
  entries,
  onNavigate,
}: {
  entries: readonly ActivityEntry[];
  onNavigate?: (path: string) => void;
}) {
  return (
    <Card>
      <CardHeader className="flex-wrap">
        <div>
          <Eyebrow>Recent checkpoints</Eyebrow>
          <h2 className="text-base font-semibold tracking-tight">
            What happened
          </h2>
        </div>
        {onNavigate ? (
          <div className="ml-auto flex flex-wrap gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => onNavigate('/builds')}
            >
              Browse Builds
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => onNavigate('/deploys')}
            >
              Browse Deploys
            </Button>
          </div>
        ) : null}
      </CardHeader>
      <CardContent className="pt-0">
        {entries.length === 0 ? (
          <EmptyState title="Nothing has happened yet.">
            Build and deploy checkpoints land here as they arrive.
          </EmptyState>
        ) : (
          <ol className="relative flex flex-col">
            <span
              aria-hidden="true"
              className="absolute left-[5px] top-3 bottom-3 w-px bg-border-soft"
            />
            {entries.map((entry, index) => (
              <ActivityRow key={index} entry={entry} onNavigate={onNavigate} />
            ))}
          </ol>
        )}
      </CardContent>
    </Card>
  );
}

function ActivityRow({
  entry,
  onNavigate,
}: {
  entry: ActivityEntry;
  onNavigate?: (path: string) => void;
}) {
  const path =
    entry.deployId !== null
      ? `/deploys/${entry.deployId}`
      : entry.buildId !== null
        ? `/builds/${entry.buildId}`
        : null;

  const body = (
    <>
      <span
        aria-hidden="true"
        className={cn(
          'relative z-10 mt-[7px] size-[11px] shrink-0 rounded-full border-2',
          MARKER_TONE[entry.status],
        )}
      />
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <Badge tone={entry.kind === 'deploy' ? 'accent' : 'idle'}>
            {entry.kind}
          </Badge>
          <p className="truncate text-sm font-medium">{entry.title}</p>
          <span className="ml-auto shrink-0 font-mono text-xs text-muted-foreground">
            {entry.when}
          </span>
        </div>
        {entry.detail ? (
          <p className="truncate text-xs text-muted-foreground">
            {entry.detail}
          </p>
        ) : null}
      </div>
    </>
  );

  const shape = 'flex w-full items-start gap-2.5 py-2 text-left';

  return (
    <li className="relative">
      {path === null || !onNavigate ? (
        <div className={shape}>{body}</div>
      ) : (
        <button
          type="button"
          onClick={() => onNavigate(path)}
          className={cn(shape, 'rounded-md hover:bg-secondary/50')}
        >
          {body}
        </button>
      )}
    </li>
  );
}

function Runtime({
  view,
  component,
  onNavigate,
  onRun,
  onRestart,
  onFollowExecution,
  executionLines,
}: {
  view: WorkspaceView;
  component?: string;
  onNavigate?: (path: string) => void;
  onRun?: RunJob;
  onRestart?: RestartService;
  onFollowExecution?: (execution: string | null) => void;
  executionLines?: readonly LogLine[];
}) {
  const runtime = view.runtime;
  const latestDeployId = view.latestDeployId;
  const [following, setFollowing] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);
  const [parameters, setParameters] = useState<
    readonly { id: string; key: string; value: string }[]
  >([]);

  const follow = (execution: string) => {
    const next = following === execution ? null : execution;
    setFollowing(next);
    onFollowExecution?.(next);
  };

  const start = async () => {
    if (!onRun) return;
    setStarting(true);
    setRunError(null);
    const env = Object.fromEntries(
      parameters
        .filter((parameter) => parameter.key.trim() !== '')
        .map((parameter) => [parameter.key.trim(), parameter.value]),
    );
    const result = await onRun(Object.keys(env).length === 0 ? undefined : env);
    setStarting(false);
    if (!result.ok) setRunError(result.message);
    else setParameters([]);
  };

  const editParameter = (
    id: string,
    change: Partial<{ key: string; value: string }>,
  ) =>
    setParameters((current) =>
      current.map((parameter) =>
        parameter.id === id ? { ...parameter, ...change } : parameter,
      ),
    );
  const [restarting, setRestarting] = useState(false);
  const [restartError, setRestartError] = useState<string | null>(null);
  const restart = async () => {
    if (!onRestart) return;
    setRestarting(true);
    setRestartError(null);
    const result = await onRestart();
    setRestarting(false);
    if (!result.ok) setRestartError(result.message);
  };

  return (
    <Card>
      <SectionHeader
        eyebrow={
          component === undefined
            ? 'Component output'
            : `Output of ${component}`
        }
        title={TITLE[runtime.kind]}
        action={ACTION[runtime.kind]}
        onAction={
          latestDeployId && onNavigate
            ? () => onNavigate(`/deploys/${latestDeployId}`)
            : undefined
        }
      />
      <CardContent className="pt-0">
        {runtime.kind === 'none' ? (
          <EmptyState title="No runtime exists for this Component.">
            {runtime.because}
          </EmptyState>
        ) : runtime.kind === 'executions' ? (
          <>
            {onRun ? (
              <div className="flex flex-col gap-2 pb-2">
                <div className="flex flex-wrap items-center gap-3">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={starting}
                    onClick={() => void start()}
                  >
                    {starting ? 'Starting...' : 'Run now'}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={starting}
                    onClick={() =>
                      setParameters((current) => [
                        ...current,
                        { id: crypto.randomUUID(), key: '', value: '' },
                      ])
                    }
                  >
                    Add parameter
                  </Button>
                  {runError ? (
                    <p className="text-xs text-destructive">{runError}</p>
                  ) : null}
                </div>
                {parameters.map((parameter) => (
                  <div
                    key={parameter.id}
                    className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]"
                  >
                    <Field
                      name={`run-parameter-${parameter.id}-key`}
                      label="Name"
                      value={parameter.key}
                      onChange={(event) =>
                        editParameter(parameter.id, { key: event.target.value })
                      }
                      placeholder="SNAPSHOT"
                    />
                    <Field
                      name={`run-parameter-${parameter.id}-value`}
                      label="Value"
                      value={parameter.value}
                      onChange={(event) =>
                        editParameter(parameter.id, {
                          value: event.target.value,
                        })
                      }
                      placeholder="for this run only"
                    />
                    <Button
                      variant="ghost"
                      size="sm"
                      className="self-end"
                      disabled={starting}
                      onClick={() =>
                        setParameters((current) =>
                          current.filter((row) => row.id !== parameter.id),
                        )
                      }
                    >
                      Remove
                    </Button>
                  </div>
                ))}
              </div>
            ) : null}
            {runtime.because ? (
              <EmptyState title="These runs could not be read.">
                {runtime.because}
              </EmptyState>
            ) : runtime.executions.length === 0 ? (
              <EmptyState title="This job has not run yet.">
                A run started here, or by the schedule, appears in this list.
              </EmptyState>
            ) : null}
            {runtime.executions.map((execution) => (
              <div key={execution.name}>
                <button
                  type="button"
                  className="w-full text-left"
                  onClick={
                    onFollowExecution ? () => follow(execution.name) : undefined
                  }
                >
                  <Row
                    badge={
                      <Badge tone={EXECUTION_TONE[execution.outcome]}>
                        {execution.outcome}
                      </Badge>
                    }
                    title={execution.name}
                    detail={`${execution.detail} · ${execution.when}`}
                  />
                </button>
                {following === execution.name ? (
                  <FollowedLog lines={executionLines ?? []} />
                ) : null}
              </div>
            ))}
            {runtime.because ? null : (
              <p className="pt-2 text-xs text-muted-foreground">
                Showing the last {runtime.retained} runs. The history lives on
                the Target, not here.
              </p>
            )}
          </>
        ) : (
          <>
            {onRestart ? (
              <div className="flex items-center gap-3 pb-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={restarting}
                  onClick={() => void restart()}
                >
                  {restarting ? 'Restarting...' : 'Restart'}
                </Button>
                {restartError ? (
                  <p className="text-xs text-destructive">{restartError}</p>
                ) : null}
              </div>
            ) : null}
            <FollowedLog lines={runtime.lines} />
            <p className="pt-2 text-xs text-muted-foreground">
              This Target keeps {runtime.reach} of history. Deploys are markers
              on this stream, never a filter.
            </p>
          </>
        )}
      </CardContent>
    </Card>
  );
}

const TAIL_LINES = 2_000;

function FollowedLog({ lines }: { lines: readonly LogLine[] }) {
  const dropped = Math.max(0, lines.length - TAIL_LINES);
  return (
    <>
      <LogPane lines={dropped === 0 ? lines : lines.slice(dropped)} follow />
      {dropped === 0 ? null : (
        <p className="pt-1.5 text-xs text-muted-foreground">
          Showing the last {TAIL_LINES} lines — {dropped} older{' '}
          {dropped === 1 ? 'line has' : 'lines have'} scrolled out of this pane.
        </p>
      )}
    </>
  );
}

const TITLE = {
  stream: 'Runtime',
  executions: 'Recent runs',
  none: 'Runtime',
} as const satisfies Record<WorkspaceView['runtime']['kind'], string>;

const ACTION = {
  stream: 'Open logs',
  executions: 'All executions',
  none: 'Build activity',
} as const satisfies Record<WorkspaceView['runtime']['kind'], string>;

const EXECUTION_TONE = {
  passed: 'success',
  failed: 'destructive',
  running: 'warning',
} as const;

export function refreshedWorkspace(
  current: WorkspaceView,
  fresh: WorkspaceView,
): WorkspaceView {
  const sameSubject =
    current.componentId === fresh.componentId &&
    current.targetId === fresh.targetId;
  if (
    sameSubject &&
    current.runtime.kind === 'none' &&
    fresh.runtime.kind === 'stream' &&
    current.latestDeployId === fresh.latestDeployId &&
    current.phase === fresh.phase
  ) {
    return { ...fresh, runtime: current.runtime };
  }
  const accumulated = current.runtime;
  if (
    accumulated.kind !== 'stream' ||
    fresh.runtime.kind !== 'stream' ||
    accumulated.componentId !== fresh.runtime.componentId ||
    accumulated.targetId !== fresh.runtime.targetId
  ) {
    return fresh;
  }
  return {
    ...fresh,
    runtime: { ...fresh.runtime, lines: accumulated.lines },
  };
}

export function targetForFirstDeploy(view: WorkspaceView): string | undefined {
  if (view.targetId !== undefined) return undefined;
  return view.components.find((component) => component.target !== undefined)
    ?.target;
}

export function argvOf(entrypoint: string): string[] {
  return entrypoint.trim().split(/\s+/);
}

export function componentCreation(
  appId: string,
  create: {
    name: string;
    kind: ComponentKind;
    schedule?: string;
    command?: string[];
  },
): InputOf<'createComponent'> {
  const common = {
    appId,
    name: create.name,
    reach: 'private',
    auth: 'proxy',
    ...(create.command === undefined ? {} : { command: create.command }),
  } as const;
  switch (create.kind) {
    case 'service':
      return { ...common, kind: 'service', expose: true };
    case 'website':
      return { ...common, kind: 'website' };
    case 'job':
      return {
        ...common,
        kind: 'job',
        ...(create.schedule === undefined ? {} : { schedule: create.schedule }),
      };
  }
}

export function demandedKeys(failure: TransportFailure): readonly string[] {
  return (failure.issues ?? [])
    .filter((issue) => issue.path.startsWith('supply.'))
    .map((issue) => issue.path.slice('supply.'.length));
}
export function WorkspaceScreen({
  appName,
  onNavigate,
  isAdmin = true,
  settingsOwner = isAdmin,
}: {
  isAdmin?: boolean;
  settingsOwner?: boolean;
  appName: string;
  onNavigate: (path: string) => void;
}) {
  if (!appName) {
    return (
      <ScreenNotFound
        title={'No App named ""'}
        message="No App name provided"
        onNavigate={onNavigate}
      />
    );
  }
  return (
    <AppWorkspace
      isAdmin={isAdmin}
      settingsOwner={settingsOwner}
      appName={appName}
      onNavigate={onNavigate}
    />
  );
}

function AppWorkspace({
  appName,
  onNavigate,
  isAdmin = true,
  settingsOwner = isAdmin,
}: {
  isAdmin?: boolean;
  settingsOwner?: boolean;
  appName: string;
  onNavigate: (path: string) => void;
}) {
  const [deploying, setDeploying] = useState(false);
  const [component, setComponent] = useState<string | null>(null);
  const [following, setFollowing] = useState<string | null>(null);
  const [runLines, setRunLines] = useState<readonly LogLine[]>([]);

  const deletion = useAppDeletion(() => onNavigate('/apps'));

  const targetList = useRead([['listTargets', {}]], null);
  const targets =
    targetList.type === 'success' ? targetList.value[0].targets : [];

  const read = useRead(
    [
      [
        'getAppWorkspace',
        { name: appName, ...(component === null ? {} : { component }) },
      ],
    ],
    (current) =>
      current !== null && isInFlight(current[0].workspace.phase)
        ? 2_000
        : 20_000,
    [appName, component],
    ([fresh], [current]) => [
      {
        ...fresh,
        workspace: refreshedWorkspace(current.workspace, fresh.workspace),
      },
    ],
  );

  const view = read.type === 'success' ? read.value[0].workspace : null;
  const runtime = view?.runtime.kind === 'stream' ? view.runtime : null;
  useEffect(() => {
    if (runtime === null) return;
    return subscribeRuntime(
      {
        componentId: runtime.componentId,
        targetId: runtime.targetId,
      },
      (page) => {
        read.update((current) => {
          const [{ workspace }] = current;
          if (workspace.runtime.kind !== 'stream') return current;
          if (page.kind === 'error') return current;
          if (page.kind === 'none') {
            return [
              {
                ...current[0],
                workspace: {
                  ...workspace,
                  runtime: { kind: 'none', because: page.because },
                },
              },
            ];
          }
          if (page.entries.length === 0) return current;
          return [
            {
              ...current[0],
              workspace: {
                ...workspace,
                runtime: {
                  ...workspace.runtime,
                  lines: [
                    ...workspace.runtime.lines,
                    ...page.entries.map((entry) => ({
                      text: `${entry.replica}  ${entry.line}`,
                    })),
                  ],
                },
              },
            },
          ];
        });
      },
    );
  }, [runtime?.componentId, runtime?.targetId]);

  const runs = view?.runtime.kind === 'executions' ? view.runtime : null;
  useEffect(() => {
    setRunLines([]);
    if (runs === null || following === null) return;
    if (runs.componentId === undefined || runs.targetId === undefined) return;
    return subscribeRuntime(
      {
        componentId: runs.componentId,
        targetId: runs.targetId,
        execution: following,
      },
      (page) => {
        if (page.kind === 'none') {
          setRunLines([{ text: page.because }]);
          return;
        }
        if (page.kind === 'error') {
          setRunLines([{ text: page.message }]);
          return;
        }
        if (page.entries.length === 0) return;
        setRunLines((lines) => [
          ...lines,
          ...page.entries.map((entry) => ({
            text: `${entry.replica}  ${entry.line}`,
          })),
        ]);
      },
    );
  }, [runs?.componentId, runs?.targetId, following]);

  if (read.type === 'loading') return <DetailSkeleton />;

  if (read.type === 'error') {
    return read.failure.code === 'NOT_FOUND' ? (
      <ScreenNotFound
        title={`No App named "${appName}"`}
        message={read.failure.message}
        onNavigate={onNavigate}
      />
    ) : (
      <ScreenFailure
        title="Failed to load workspace"
        message={read.failure.message}
        width="reading"
        onRetry={read.reload}
      />
    );
  }

  const workspace = read.value[0].workspace;

  const handleDeploy = async (rebuild: boolean) => {
    const firstPlacement = targetForFirstDeploy(workspace);
    setDeploying(true);
    try {
      const result = await command('deployApp', {
        name: workspace.appId ?? appName,
        rebuild,
        ...(workspace.componentId === undefined
          ? {}
          : { component: workspace.componentId }),
        ...(firstPlacement === undefined ? {} : { target: firstPlacement }),
      });
      if (result.ok) {
        onNavigate(
          result.value.deployId === null
            ? `/builds/${result.value.buildId}`
            : `/deploys/${result.value.deployId}`,
        );
      } else {
        notify({
          tone: 'destructive',
          title: 'Deploy refused',
          detail: result.failure.message,
        });
      }
    } catch (e: unknown) {
      notify({
        tone: 'destructive',
        title: 'Deploy failed',
        detail: e instanceof Error ? e.message : 'Server failure',
      });
    } finally {
      setDeploying(false);
    }
  };

  const handleSetReach: SetReach = async (change) => {
    try {
      const result = await command('setComponentReach', change);
      if (!result.ok) return { ok: false, message: result.failure.message };
      read.reload();
      return { ok: true, pendingRelease: result.value.pendingRelease };
    } catch (cause: unknown) {
      return {
        ok: false,
        message: cause instanceof Error ? cause.message : 'Saving reach failed',
      };
    }
  };

  const handleSetAutoDeploy: SetAutoDeploy = async (autoDeploy) => {
    const appId = workspace.appId;
    if (appId === undefined) {
      return { ok: false, message: 'This App has no id to set the switch on' };
    }
    try {
      const result = await command('setAppAutoDeploy', { appId, autoDeploy });
      return result.ok
        ? { ok: true }
        : { ok: false, message: result.failure.message };
    } catch (cause: unknown) {
      return {
        ok: false,
        message:
          cause instanceof Error
            ? cause.message
            : 'Saving deploy-on-push failed',
      };
    }
  };

  const handleSetLock: SetLock = async (reason) => {
    const appId = workspace.appId;
    if (appId === undefined) {
      return { ok: false, message: 'This App has no id to lock' };
    }
    try {
      const result = await command('setAppLock', { appId, reason });
      if (!result.ok) return { ok: false, message: result.failure.message };
      read.reload();
      return { ok: true };
    } catch (cause: unknown) {
      return {
        ok: false,
        message:
          cause instanceof Error ? cause.message : 'Saving the lock failed',
      };
    }
  };

  const handleSetComponentDomain: SetDomain = async (choice) => {
    try {
      const result = await command('setComponentDomain', choice);
      if (!result.ok) return { ok: false, message: result.failure.message };
      read.reload();
      return { ok: true };
    } catch (cause: unknown) {
      return {
        ok: false,
        message:
          cause instanceof Error ? cause.message : 'Saving the domain failed',
      };
    }
  };

  const handleSetAppBuildRoute: SetBuildRoute = async (route) => {
    const appId = workspace.appId;
    if (appId === undefined) {
      return { ok: false, message: 'This App has no id to set a builder on' };
    }
    try {
      const result = await command('setAppBuildRoute', { appId, route });
      return result.ok
        ? { ok: true }
        : { ok: false, message: result.failure.message };
    } catch (cause: unknown) {
      return {
        ok: false,
        message:
          cause instanceof Error ? cause.message : 'Saving the builder failed',
      };
    }
  };

  const handleStageArchive: StageArchive = async (file) => {
    const response = await fetch(consolePath(UPLOAD_PATH), {
      method: 'POST',
      headers: { 'x-filename': file.name },
      body: file,
    });
    const body = (await response.json()) as
      | { ok: true; value: StagedUpload }
      | { ok: false; failure: { message: string } };
    if (!body.ok) throw new Error(body.failure.message);
    return body.value;
  };

  const handleUploadArchive: SubmitUpload = async (request) => {
    try {
      const result = await command('uploadArchive', {
        ...request,
        subpath: '.',
      });
      if (!result.ok) return { ok: false, message: result.failure.message };
      onNavigate(`/builds/${result.value.buildId}`);
      return { ok: true };
    } catch (cause: unknown) {
      return {
        ok: false,
        message: cause instanceof Error ? cause.message : 'The upload failed',
      };
    }
  };

  const handleSetConfig: SetConfig = async (change) => {
    const { componentId, targetId } = workspace;
    if (componentId === undefined || targetId === undefined) {
      return {
        ok: false,
        message: 'This App has no Component placed on a Target yet',
      };
    }
    try {
      const result = await command('setConfig', {
        componentId,
        targetId,
        entries: [...change.entries],
        removals: [...change.removals],
      });
      if (!result.ok) return { ok: false, message: result.failure.message };
      read.reload();
      return {
        ok: true,
        written: result.value.written,
        removed: result.value.removed,
        notDeployed: result.value.notDeployed,
      };
    } catch (cause: unknown) {
      return {
        ok: false,
        message:
          cause instanceof Error ? cause.message : 'Saving config failed',
      };
    }
  };

  const handleSelectComponent = (name: string) => {
    setFollowing(null);
    setComponent(name);
  };

  const handleCreateComponent: CreateComponent = async (create) => {
    const appId = workspace.appId;
    if (appId === undefined) {
      return { ok: false, message: 'This App has no id to add a Component to' };
    }
    try {
      const result = await command(
        'createComponent',
        componentCreation(appId, create),
      );
      if (!result.ok) return { ok: false, message: result.failure.message };
      read.reload();
      return { ok: true };
    } catch (cause: unknown) {
      return {
        ok: false,
        message:
          cause instanceof Error
            ? cause.message
            : 'Creating the Component failed',
      };
    }
  };

  const handleMoveComponent: MoveComponent = async (move) => {
    try {
      const result = await command('placeComponent', {
        componentId: move.componentId,
        targetId: move.targetId,
        supply: move.supply.map((entry) => ({
          key: entry.key,
          value: entry.value,
        })),
      });
      if (!result.ok) {
        return {
          ok: false,
          message: result.failure.message,
          demanded: demandedKeys(result.failure),
        };
      }
      read.reload();
      return { ok: true, carried: result.value.carried };
    } catch (cause: unknown) {
      return {
        ok: false,
        message: cause instanceof Error ? cause.message : 'The move failed',
        demanded: [],
      };
    }
  };

  const handleUnplaceComponent: UnplaceComponent = async (pair) => {
    try {
      const result = await command('unplaceComponent', pair);
      if (!result.ok) return { ok: false, message: result.failure.message };
      read.reload();
      return { ok: true, destroyed: result.value.destroyed };
    } catch (cause: unknown) {
      return {
        ok: false,
        message:
          cause instanceof Error ? cause.message : 'Retiring the pair failed',
      };
    }
  };

  const handleRunJob: RunJob = async (env) => {
    if (runs?.componentId === undefined || runs.targetId === undefined) {
      return { ok: false, message: 'This job has not been placed on a Target' };
    }
    try {
      const result = await command('runComponent', {
        componentId: runs.componentId,
        targetId: runs.targetId,
        ...(env === undefined ? {} : { env }),
      });
      if (!result.ok) return { ok: false, message: result.failure.message };
      read.reload();
      return { ok: true };
    } catch (cause: unknown) {
      return {
        ok: false,
        message:
          cause instanceof Error ? cause.message : 'Starting the run failed',
      };
    }
  };

  const handleRestartService: RestartService = async () => {
    if (runtime === null) {
      return {
        ok: false,
        message: 'This service has not been placed on a Target',
      };
    }
    try {
      const result = await command('restartComponent', {
        componentId: runtime.componentId,
        targetId: runtime.targetId,
      });
      if (!result.ok) return { ok: false, message: result.failure.message };
      read.reload();
      return { ok: true };
    } catch (cause: unknown) {
      return {
        ok: false,
        message: cause instanceof Error ? cause.message : 'The restart failed',
      };
    }
  };

  const handleAttachDatastore: AttachDatastore = async (datastoreId) => {
    const appId = workspace.appId;
    if (appId === undefined) {
      return {
        ok: false,
        message: 'This App has no id to attach a Datastore to',
      };
    }
    try {
      const result = await command('attachDatastore', { datastoreId, appId });
      if (!result.ok) return { ok: false, message: result.failure.message };
      read.reload();
      return { ok: true };
    } catch (cause: unknown) {
      return {
        ok: false,
        message: cause instanceof Error ? cause.message : 'Attaching failed',
      };
    }
  };

  if (!isAdmin)
    return (
      <Workspace
        view={workspace}
        isAdmin={false}
        settingsOwner={settingsOwner}
        onSelectComponent={handleSelectComponent}
        onNavigate={onNavigate}
      />
    );

  return (
    <>
      <Workspace
        view={workspace}
        settingsOwner={settingsOwner}
        onDeploy={() => handleDeploy(false)}
        onRebuild={() => handleDeploy(true)}
        deploying={deploying}
        onNavigate={onNavigate}
        deletion={deletion}
        onSetReach={handleSetReach}
        onSetAutoDeploy={handleSetAutoDeploy}
        onSetLock={handleSetLock}
        onSetBuildRoute={handleSetAppBuildRoute}
        onSetDomain={handleSetComponentDomain}
        onStageArchive={handleStageArchive}
        onUploadArchive={handleUploadArchive}
        onSetConfig={handleSetConfig}
        onSelectComponent={handleSelectComponent}
        onCreateComponent={handleCreateComponent}
        onMoveComponent={handleMoveComponent}
        onUnplaceComponent={handleUnplaceComponent}
        targets={targets}
        onAttachDatastore={handleAttachDatastore}
        {...(runtime === null
          ? {}
          : { onRestartService: handleRestartService })}
        {...(runs === null
          ? {}
          : {
              onRunJob: handleRunJob,
              onFollowExecution: setFollowing,
              executionLines: runLines,
            })}
      />
      <DeleteAppDialog deletion={deletion} />
    </>
  );
}
