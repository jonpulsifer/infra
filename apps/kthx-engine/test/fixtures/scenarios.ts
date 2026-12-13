import type {
  AppListItem,
  AppRowsView,
  ChecklistItem,
  DeployView,
  GrantedRepositoryView,
  LinkedRepoView,
  LogLine,
  RepositoryOptionView,
  SiteView,
  TargetListItem,
  TargetOptionView,
  VesselListItem,
  WorkspaceView,
} from '../../src/commands/views.ts';
import type {
  Auth,
  ComponentKind,
  Reach,
} from '../../src/domain/desired-state.ts';
import type { Draft } from '../../src/web/views/apps/new/draft.ts';

const APEX = 'apps.example';

const BUILD_STEPS_OK: readonly ChecklistItem[] = [
  { name: 'checkout', status: 'done', detail: '1.2s' },
  { name: 'detect frontend', status: 'done', detail: '0.4s' },
  { name: 'plan runtime', status: 'done', detail: '3.1s' },
  { name: 'install dependencies', status: 'done', detail: '11.8s' },
  { name: 'run build', status: 'done', detail: '24.6s' },
  { name: 'export image', status: 'done', detail: '6.0s' },
  { name: 'push registry', status: 'done', detail: '8.4s' },
];

const LOG_OK: readonly LogLine[] = [
  { text: '#8 [builder 4/6] RUN install', tone: 'muted' },
  { text: '#8 1284 packages installed [11.80s]' },
  { text: '#9 [builder 5/6] RUN build', tone: 'muted' },
  { text: '#9 Creating an optimized production build ...' },
  { text: '#9 Route (app)                    Size   First Load' },
  { text: '#9 ┌ ○ /                        4.71 kB     102 kB' },
  { text: '#9 └ ○ /about                   1.02 kB      98 kB' },
  { text: '#9 DONE  compiled successfully in 24.6s' },
  { text: '#11 exporting to image', tone: 'muted' },
  { text: '#11 naming to registry.example/almanac@sha256:9f2c1a…' },
];

const RESOURCES_OK: readonly ChecklistItem[] = [
  { name: 'Deployment/web', status: 'done', detail: '2/2 ready' },
  { name: 'Service/web', status: 'done', detail: 'ClusterIP allocated' },
  { name: 'HTTPRoute/web', status: 'done', detail: 'accepted by gateway' },
  { name: 'DNSEndpoint/web', status: 'done', detail: 'published' },
];

function resourcesFailingWith(detail: string): readonly ChecklistItem[] {
  return [
    { name: 'Deployment/web', status: 'failed', detail },
    ...RESOURCES_OK.slice(1),
  ];
}

const BASE = {
  id: 42,
  buildId: 41,
  componentId: '00000000-0000-4000-8000-000000000041',
  targetId: '00000000-0000-4000-8000-000000000042',
  appId: '00000000-0000-4000-8000-000000000040',
  app: 'almanac',
  component: 'web',
  target: 'Metal',
  commit: 'dd9b103',
  url: `almanac.${APEX}`,
  deployLog: [
    { text: 'controller accepted the deploy', tone: 'muted' },
    { text: 'platform reconciliation reached a terminal state' },
  ],
  source: {
    kind: 'repo',
    repo: 'https://vcs.example/example/almanac',
    commit: 'dd9b103',
    subpath: 'apps/web',
  },
  when: '40s ago',
  at: '2026-07-29T10:00:00.000Z',
  drift: null,
  current: true,
  configVersion: 'sha256:5c1f9e2a44b7',
  artifactDigest: 'sha256:9f2c1a7e30b4',
  previousDeployId: 40,
  rollbackable: false,
} as const;

const BUILT = {
  status: 'done',
  duration: '55.5s',
  fidelity: 'LIVE_TEXT',
  steps: BUILD_STEPS_OK,
  log: LOG_OK,
  logTotal: 812,
  runner: 'hosted runner',
  runnerAdapter: 'github-actions',
  runUrl: 'https://example.invalid/acme/widgets/actions/runs/1234567890',
} as const;

export const DEPLOY_SCENARIOS = {
  live: {
    ...BASE,
    phase: 'LIVE',
    phaseWord: 'Live',
    headline: 'Deployed 40 seconds ago',
    urlLive: true,
    previousReleaseServing: false,
    diagnosis: null,
    resources: RESOURCES_OK,
    build: BUILT,
  },

  building: {
    ...BASE,
    phase: 'WAITING',
    phaseWord: 'Building',
    headline: 'Building on a hosted runner',
    urlLive: false,
    previousReleaseServing: true,
    diagnosis: null,
    resources: RESOURCES_OK.map((resource) => ({
      name: resource.name,
      status: 'waiting' as const,
    })),
    build: {
      status: 'running',
      duration: '31s',
      fidelity: 'LIVE_STATUS',
      steps: [
        ...BUILD_STEPS_OK.slice(0, 4),
        { name: 'run build', status: 'running', detail: '14s' },
        { name: 'export image', status: 'waiting' },
        { name: 'push registry', status: 'waiting' },
      ],
      log: null,
      logTotal: 0,
      runner: 'hosted runner',
      runnerAdapter: 'github-actions',
      runUrl: 'https://example.invalid/acme/widgets/actions/runs/1234567890',
    },
  },

  buildFailed: {
    ...BASE,
    phase: 'FAILED',
    phaseWord: 'Build failed',
    headline: 'Build failed after 19 seconds',
    urlLive: false,
    previousReleaseServing: true,
    diagnosis: {
      reason: 'BUILD_FAILED',
      blame: 'developer',
      detail:
        "Type error in app/page.tsx line 14 — 'sesion' should be 'session'.",
      evidence: [
        'ERROR: failed to solve: process "/bin/sh -c run build"',
        '  did not complete successfully: exit code: 1',
        'frontend: zero-config builder',
      ].join('\n'),
    },
    resources: [],
    build: {
      status: 'failed',
      duration: '19.4s',
      fidelity: 'LIVE_TEXT',
      steps: [
        ...BUILD_STEPS_OK.slice(0, 4),
        { name: 'run build', status: 'failed', detail: '2.9s' },
        { name: 'export image', status: 'waiting' },
        { name: 'push registry', status: 'waiting' },
      ],
      log: [
        { text: '#9 [builder 5/6] RUN build', tone: 'muted' },
        { text: '#9 Creating an optimized production build ...' },
        { text: '#9 Failed to compile.', tone: 'error' },
        { text: '#9 ./app/page.tsx:14:22', tone: 'error' },
        {
          text: "#9 Type error: Property 'sesion' does not exist on type",
          tone: 'error',
        },
        { text: "#9 'Viewer'. Did you mean 'session'?", tone: 'error' },
        { text: '#9 > 14 |   return <Hello name={viewer.sesion.name} />;' },
        { text: '#9 ERROR: exited with code 1', tone: 'error' },
      ],
      logTotal: 8,
      runner: 'hosted runner',
      runnerAdapter: 'github-actions',
      runUrl: 'https://example.invalid/acme/widgets/actions/runs/1234567890',
    },
  },

  imageUnpullable: {
    ...BASE,
    phase: 'FAILED',
    phaseWord: 'Deploy failed',
    headline: "Deploy failed — the cluster can't pull the image",
    urlLive: false,
    previousReleaseServing: true,
    diagnosis: {
      reason: 'ARTIFACT_UNAVAILABLE',
      blame: 'platform',
      detail:
        "Metal can't authenticate to the registry. The image built fine — the cluster's pull credential is rejected.",
      evidence: [
        'Events (Pod/web-…):',
        '  Failed  kubelet  Failed to pull image',
        '    failed to authorize: 401 Unauthorized',
        '  BackOff kubelet  Back-off pulling image',
      ].join('\n'),
    },
    resources: resourcesFailingWith('0/2 ready — ImagePullBackOff'),
    build: BUILT,
  },

  crashLooping: {
    ...BASE,
    phase: 'FAILED',
    phaseWord: 'Deploy failed',
    headline: 'Deploy failed — the container keeps exiting',
    urlLive: false,
    previousReleaseServing: true,
    diagnosis: {
      reason: 'STARTUP_FAILED',
      blame: 'developer',
      detail:
        'The container exits immediately on start: DATABASE_URL is not set.',
      evidence: [
        'Last log line before exit (Pod/web-…):',
        '  Error: DATABASE_URL is required',
        '  exit code 1',
        '',
        'Restart count: 5   Last state: Terminated',
      ].join('\n'),
    },
    resources: resourcesFailingWith('0/2 ready — CrashLoopBackOff ×5'),
    build: BUILT,
  },

  extracted: {
    ...BASE,
    source: {
      kind: 'archive',
      digest: `sha256:${'b1'.repeat(32)}`,
      location: 'gs://bundles.example/almanac/b119.tar.zst',
      subpath: '.',
      extracted: true,
    },
    commit: `sha256:${'b1'.repeat(32)}`,
    phase: 'LIVE',
    phaseWord: 'Live',
    headline: 'Uploaded output released to Static hosting',
    target: 'Static hosting',
    urlLive: true,
    previousReleaseServing: false,
    diagnosis: null,
    resources: RESOURCES_OK.slice(2),
    build: null,
    artifactDigest: `sha256:${'b1'.repeat(32)}`,
  },

  neverReady: {
    ...BASE,
    phase: 'FAILED',
    phaseWord: 'Deploy failed',
    headline: 'Deploy failed — never became healthy',
    urlLive: false,
    previousReleaseServing: true,
    diagnosis: {
      reason: 'UNHEALTHY',
      blame: 'developer',
      detail:
        'The container starts but /healthz never returns 200. Gave up after 10 minutes.',
      evidence: [
        'Events (Pod/web-…):',
        '  Warning  Unhealthy  kubelet',
        '    Readiness probe failed: statuscode 503  (×48)',
        '',
        'Probe: GET :3000/healthz  period=10s  timeout=1s',
      ].join('\n'),
    },
    resources: resourcesFailingWith('0/2 ready — readiness probe failing'),
    build: BUILT,
  },

  wedged: {
    ...BASE,
    phase: 'LIVE',
    phaseWord: 'Live',
    headline: 'Deployed 21 hours ago',
    urlLive: true,
    previousReleaseServing: false,
    diagnosis: null,
    drift: {
      since: '21h ago',
      at: '2026-07-28T13:00:00.000Z',
      observedDigest: null,
      detail: [
        'Helm upgrade failed for release spindrift-apps/almanac-web with chart',
        'spindrift-app@0.2.0: execution error at (spindrift-app/templates/httproute.yaml:26:4):',
        'platform.gateway.name is required for a Component whose reach is not none:',
        'a route with no gateway attaches to nothing',
      ].join('\n'),
    },
    resources: RESOURCES_OK,
    build: BUILT,
  },

  drifted: {
    ...BASE,
    phase: 'LIVE',
    phaseWord: 'Live',
    headline: 'Deployed 3 days ago',
    urlLive: true,
    previousReleaseServing: false,
    diagnosis: null,
    drift: {
      since: '2h ago',
      at: '2026-07-29T08:00:00.000Z',
      observedDigest: 'sha256:1b8e44c07af2',
      detail: null,
    },
    resources: RESOURCES_OK,
    build: BUILT,
  },
} as const satisfies Record<string, DeployView>;

export const BUILD_ATTEMPT: DeployView = {
  ...BASE,
  id: null,
  phase: 'WAITING',
  phaseWord: 'Built',
  headline: 'Built — ready to deploy to Metal',
  urlLive: false,
  previousReleaseServing: true,
  diagnosis: null,
  resources: [],
  deployLog: null,
  current: false,
  configVersion: null,
  previousDeployId: null,
  rollbackable: false,
  build: BUILT,
};

export type DeployScenarioName = keyof typeof DEPLOY_SCENARIOS;

export const DEPLOY_SCENARIO_NAMES = Object.keys(
  DEPLOY_SCENARIOS,
) as DeployScenarioName[];

export const WORKSPACE_SCENARIOS = {
  service: {
    app: 'beacon',
    target: 'Metal',
    vessel: 'driftwood',
    prerequisitesMet: true,
    phase: 'LIVE',
    url: `beacon.${APEX}`,
    urlLive: true,
    release: 'Deploy 42',
    autoDeploy: false,
    buildRoute: null,
    buildRouteOptions: [],
    components: [
      {
        id: 'component-beacon-web',
        name: 'web',
        kind: 'service',
        phase: 'LIVE',
        artifact: 'image · sha256:93a7…fe21',
        reach: 'private',
        auth: 'proxy',
      },
    ],
    configKeys: ['DATABASE_URL', 'PORT'],
    datastores: [
      {
        id: 'datastore-beacon-primary',
        name: 'primary',
        engine: 'postgres',
        provenance: 'managed',
        attachedTo: 'web',
        target: 'Metal',
        phase: 'LIVE',
      },
      {
        id: 'datastore-beacon-cache',
        name: 'cache',
        engine: 'valkey',
        provenance: 'managed',
        attachedTo: null,
        target: 'Metal',
        phase: 'WAITING',
        detail: 'Waiting for 1 shard to report ready',
      },
    ],
    activity: [
      {
        kind: 'deploy',
        title: 'Deploy 42 live',
        detail: 'Artifact reconciled on Metal; all resources healthy.',
        when: '8m ago',
        status: 'ok',
        deployId: 42,
        buildId: null,
      },
      {
        kind: 'build',
        title: 'Build passed',
        detail: 'main · 7f3d2c1 · hosted runner',
        when: '9m ago',
        status: 'ok',
        deployId: null,
        buildId: 41,
      },
      {
        kind: 'deploy',
        title: 'Deploy 40 failed',
        detail: 'STARTUP_FAILED · developer · DATABASE_URL missing',
        when: '1d ago',
        status: 'failed',
        deployId: 40,
        buildId: null,
      },
      {
        kind: 'build',
        title: 'Build 39 failed',
        detail: 'main · 4a91b02 · exit 1 in run build',
        when: '1d ago',
        status: 'failed',
        deployId: null,
        buildId: 39,
      },
    ],
    runtime: {
      kind: 'stream',
      componentId: '00000000-0000-4000-8000-000000000041',
      targetId: '00000000-0000-4000-8000-000000000042',
      lines: [
        { text: '── Deploy 42 · 8m ago ──', tone: 'muted' },
        { text: 'web-6d9f  listening on :3000' },
        { text: 'web-6d9f  GET /healthz 200  4ms' },
        { text: 'web-6d9f  GET / 200  31ms' },
      ],
      reach: '7 days',
    },
  },

  website: {
    app: 'almanac',
    target: 'Static hosting',
    vessel: 'driftwood',
    prerequisitesMet: true,
    phase: 'LIVE',
    url: `almanac.${APEX}`,
    urlLive: true,
    release: 'Deploy 17',
    autoDeploy: false,
    buildRoute: null,
    buildRouteOptions: [],
    components: [
      {
        id: 'component-almanac-web',
        name: 'web',
        kind: 'website',
        phase: 'LIVE',
        artifact: 'files · sha256:b119…02a8',
        reach: 'public',
        auth: 'none',
      },
    ],
    configKeys: [],
    datastores: [],
    activity: [
      {
        kind: 'deploy',
        title: 'Deploy 17 live',
        detail: 'Files released to static hosting.',
        when: '2h ago',
        status: 'ok',
        deployId: 17,
        buildId: null,
      },
      {
        kind: 'build',
        title: 'Build passed',
        detail: 'main · 91dc4ab · hosted runner',
        when: '2h ago',
        status: 'ok',
        deployId: null,
        buildId: 16,
      },
    ],
    runtime: {
      kind: 'none',
      because:
        'Static files are served by the Target, so there is no process output to stream. Build and deploy events remain in Activity.',
    },
  },

  job: {
    app: 'ledger',
    target: 'Cloud Run',
    vessel: 'driftwood',
    prerequisitesMet: true,
    phase: 'LIVE',
    url: `ledger.${APEX}`,
    urlLive: false,
    release: 'Execution 118',
    autoDeploy: false,
    buildRoute: null,
    buildRouteOptions: [],
    components: [
      {
        id: 'component-ledger-nightly',
        name: 'nightly',
        kind: 'job',
        phase: 'LIVE',
        artifact: 'image · sha256:7cc2…198f',
        reach: 'none',
        auth: 'none',
      },
    ],
    configKeys: ['BUCKET'],
    datastores: [
      {
        id: 'datastore-ledger-archive',
        name: 'archive',
        engine: 'postgres',
        provenance: 'external',
        attachedTo: 'nightly',
        target: 'Cloud Run',
        phase: 'LIVE',
      },
    ],
    activity: [
      {
        kind: 'deploy',
        title: 'Execution 118 passed',
        detail: '02:14 · 1,284 objects copied',
        when: '8m ago',
        status: 'ok',
        deployId: 118,
        buildId: null,
      },
      {
        kind: 'deploy',
        title: 'Execution 116 failed',
        detail: 'exit 1 · bucket unavailable',
        when: '1d ago',
        status: 'failed',
        deployId: 116,
        buildId: null,
      },
    ],
    runtime: {
      kind: 'executions',
      retained: 10,
      executions: [
        {
          name: 'Execution 118',
          outcome: 'passed',
          detail: '1,284 objects copied in 2m14s',
          when: '8m ago',
        },
        {
          name: 'Execution 117',
          outcome: 'passed',
          detail: '1,190 objects copied in 2m02s',
          when: '1d ago',
        },
        {
          name: 'Execution 116',
          outcome: 'failed',
          detail: 'exit 1 · bucket unavailable',
          when: '2d ago',
        },
      ],
    },
  },

  jobBehindService: {
    app: 'quay',
    componentId: 'component-quay-nightly',
    target: 'Kubernetes',
    vessel: 'driftwood',
    prerequisitesMet: true,
    phase: 'LIVE',
    url: '',
    urlLive: false,
    release: 'Deploy 61',
    autoDeploy: true,
    buildRoute: null,
    buildRouteOptions: [],
    components: [
      {
        id: 'component-quay-web',
        name: 'web',
        kind: 'service',
        phase: 'LIVE',
        artifact: 'image · sha256:41ba…c7d0',
        reach: 'private',
        auth: 'proxy',
      },
      {
        id: 'component-quay-nightly',
        name: 'nightly',
        kind: 'job',
        phase: 'LIVE',
        artifact: 'image · sha256:41ba…c7d0',
        reach: 'none',
        auth: 'none',
      },
    ],
    configKeys: ['RETENTION_DAYS'],
    datastores: [],
    activity: [
      {
        kind: 'deploy',
        title: 'Deploy 61 live',
        detail: 'CronJob reconciled; nothing triggers it but a person.',
        when: '3h ago',
        status: 'ok',
        deployId: 61,
        buildId: null,
      },
    ],
    runtime: {
      kind: 'executions',
      componentId: 'component-quay-nightly',
      targetId: 'target-quay-metal',
      retained: 10,
      executions: [
        {
          name: 'nightly-29154360',
          outcome: 'passed',
          detail: '412 rows pruned in 0m11s',
          when: '3h ago',
        },
      ],
    },
  },
} as const satisfies Record<string, WorkspaceView>;

export type WorkspaceScenarioName = keyof typeof WORKSPACE_SCENARIOS;

export const WORKSPACE_SCENARIO_NAMES = Object.keys(
  WORKSPACE_SCENARIOS,
) as WorkspaceScenarioName[];

export const TARGET_OPTIONS: readonly TargetOptionView[] = [
  {
    targetId: 'metal',
    vessel: 'metal',
    adapter: 'kubernetes',
    rank: 1,
    candidate: true,
    artifactType: 'image',
    canonical: `almanac.metal.${APEX}`,
    reasons: [],
    detail: [],
  },
  {
    targetId: 'cloud',
    vessel: 'vessel-a',
    adapter: 'cloudrun',
    rank: 2,
    candidate: true,
    artifactType: 'image',
    canonical: `almanac.run.${APEX}`,
    reasons: [],
    detail: [],
  },
  {
    targetId: 'static',
    vessel: 'vessel-a',
    adapter: 'static',
    rank: 3,
    candidate: false,
    artifactType: null,
    canonical: `almanac.static.${APEX}`,
    reasons: ['KIND_UNSUPPORTED'],
    detail: ['a static Target takes a website and nothing else'],
  },
  {
    targetId: 'remote',
    vessel: 'remote',
    adapter: 'kubernetes',
    rank: 4,
    candidate: false,
    artifactType: null,
    canonical: `almanac.remote.${APEX}`,
    reasons: ['UNHEALTHY', 'REACH_UNSUPPORTED'],
    detail: [
      'the prerequisite checklist has an unmet item: no writable secret store',
      'a public reach is not asserted for this Target',
    ],
  },
];

export const INITIAL_DRAFT: Draft = {
  entry: 'repo',
  source: {
    kind: 'repo',
    repo: 'example/almanac',
    url: 'https://vcs.example/example/almanac',
    subpath: 'apps/web',
  },
  appName: 'almanac',
  componentName: 'web',
  detection: {
    kind: 'service' satisfies ComponentKind,
    reason: 'the zero-config builder found a start command',
    available: ['service', 'job'],
    unavailable: {
      website: 'the framework is not configured to emit static files',
    },
  },
  kind: 'service',
  vessel: {
    name: 'driftwood',
    ready: true,
    note: 'the default shared vessel',
  },
  targetId: 'metal',
  reach: 'private' satisfies Reach,
  auth: 'proxy' satisfies Auth,
  config: [
    { name: 'LOG_LEVEL', supplied: true },
    { name: 'DATABASE_URL', supplied: false },
  ],
};

const VCS = 'https://vcs.example';

export const REPOSITORY_OPTIONS: readonly RepositoryOptionView[] = [
  {
    repositoryId: 100001,
    fullName: 'example-org/infra',
    defaultBranch: 'main',
    cloneUrl: `${VCS}/example-org/infra.git`,
    alreadyDeploys: true,
  },
  {
    repositoryId: 100002,
    fullName: 'example-org/hub',
    defaultBranch: 'main',
    cloneUrl: `${VCS}/example-org/hub.git`,
    alreadyDeploys: true,
  },
  {
    repositoryId: 100003,
    fullName: 'example-org/site',
    defaultBranch: 'main',
    cloneUrl: `${VCS}/example-org/site.git`,
    alreadyDeploys: false,
  },
  {
    repositoryId: 100004,
    fullName: 'example-org/api',
    defaultBranch: 'main',
    cloneUrl: `${VCS}/example-org/api.git`,
    alreadyDeploys: true,
  },
  {
    repositoryId: 100005,
    fullName: 'example-org/weather-card',
    defaultBranch: 'main',
    cloneUrl: `${VCS}/example-org/weather-card.git`,
    alreadyDeploys: false,
  },
];

export const REPOSITORY_GRANT: readonly GrantedRepositoryView[] = [
  {
    repositoryId: 100001,
    fullName: 'example-org/infra',
    defaultBranch: 'main',
    cloneUrl: `${VCS}/example-org/infra.git`,
    rowExists: true,
  },
  {
    repositoryId: 100003,
    fullName: 'example-org/site',
    defaultBranch: 'main',
    cloneUrl: `${VCS}/example-org/site.git`,
    rowExists: true,
  },
  {
    repositoryId: 200001,
    fullName: 'example-org/almanac',
    defaultBranch: 'main',
    cloneUrl: `${VCS}/example-org/almanac.git`,
    rowExists: false,
  },
  {
    repositoryId: 200002,
    fullName: 'example-org/ledger',
    defaultBranch: 'trunk',
    cloneUrl: `${VCS}/example-org/ledger.git`,
    rowExists: false,
  },
];

export const LINKED_REPOS: readonly LinkedRepoView[] = [
  {
    repositoryId: 100001,
    fullName: 'example-org/infra',
    defaultBranch: 'main',
    health: 'connected',
    error: null,
    lastReconciledSha: 'a1b2c3d',
    staleReason: null,
    appSubpaths: ['apps/hub', 'apps/api', 'apps/wiki'],
    configPullRequest: null,
  },
  {
    repositoryId: 100002,
    fullName: 'example-org/hub',
    defaultBranch: 'main',
    health: 'connected',
    error: null,
    lastReconciledSha: 'e4f5g6h',
    staleReason: null,
    appSubpaths: ['.'],
    configPullRequest: 42,
  },
  {
    repositoryId: 100004,
    fullName: 'example-org/api',
    defaultBranch: 'main',
    health: 'connection_lost',
    error:
      'Installation suspended — the GitHub App installation was suspended by the account owner.',
    lastReconciledSha: 'i7j8k9l',
    staleReason: null,
    appSubpaths: ['.'],
    configPullRequest: null,
  },
];

export const APP_LIST: readonly AppListItem[] = [
  {
    id: '00000000-0000-4000-8000-0000000000a1',
    name: 'hub',
    phase: 'LIVE',
    target: 'Primary',
    vessel: 'vessel-a',
    url: 'hub.apps.example',
    urlLive: true,
    kind: 'service',
    source: 'example-org/infra',
    artifact: 'image · a1b2c3d4e5f6',
  },
  {
    id: '00000000-0000-4000-8000-0000000000a2',
    name: 'api',
    phase: 'LIVE',
    target: 'Primary',
    vessel: 'vessel-a',
    url: 'api.apps.example',
    urlLive: true,
    kind: 'service',
    source: 'example-org/api',
    artifact: 'image · m3n4o5p6q7r8',
  },
  {
    id: '00000000-0000-4000-8000-0000000000a3',
    name: 'wiki',
    phase: 'FAILED',
    target: 'Cloud Run · vessel-a',
    vessel: 'vessel-a',
    url: 'wiki.apps.example',
    urlLive: true,
    kind: 'website',
    source: 'example-org/infra',
    artifact: 'image · q6r7s8t9u0v1',
  },
  {
    id: '00000000-0000-4000-8000-0000000000a4',
    name: 'weather-card',
    phase: 'APPLYING',
    target: 'Firebase · vessel-a',
    vessel: 'vessel-a',
    url: 'weather-card.web.app',
    urlLive: false,
    kind: 'website',
    source: 'archive',
    artifact: 'files · sha256:d82a1234',
  },
];

export const APP_ROWS: AppRowsView = {
  rows: [
    ...APP_LIST.map((app, index) => ({
      kind: 'app' as const,
      key: app.id,
      app: {
        ...app,
        target: ['kubernetes', 'kubernetes', 'cloudrun', 'cloudflare-pages'][
          index
        ]!,
        deployId: 40 + index,
        at: '2026-08-03T12:00:00.000Z',
        when: `${index + 2}h ago`,
      },
    })),
    {
      kind: 'site',
      key: 'site:acme',
      site: {
        name: 'acme',
        provisioned: true,
        url: 'https://acme.sites.example',
        owner: 'ada@example.org',
        release: 7,
        held: false,
        createdAt: '2026-07-30T12:00:00.000Z',
        at: '2026-08-03T11:00:00.000Z',
        when: '3h ago',
      },
    },
    {
      kind: 'site',
      key: 'site:pinned-demo',
      site: {
        name: 'pinned-demo',
        provisioned: true,
        url: 'https://pinned-demo.sites.example',
        owner: null,
        release: 3,
        held: true,
        createdAt: '2026-07-21T09:00:00.000Z',
        at: '2026-07-22T09:30:00.000Z',
        when: '12d ago',
      },
    },
    {
      kind: 'site',
      key: 'site:blank',
      site: {
        name: 'blank',
        provisioned: false,
        url: 'https://blank.sites.example',
        owner: null,
        release: null,
        held: false,
        createdAt: '2026-08-02T08:00:00.000Z',
      },
    },
  ],
  sites: { state: 'ok', total: 57 },
  next: 'blank',
};

export const SITE_VIEW: SiteView = {
  name: 'acme',
  url: 'https://acme.sites.example',
  owner: 'ada@example.org',
  release: 7,
  held: true,
  createdAt: '2026-07-30T12:00:00.000Z',
  at: '2026-08-03T11:00:00.000Z',
  when: '3h ago',
  provisioned: true,
  releases: [
    {
      n: 7,
      digest: `sha256:${'7a1c'.repeat(16)}`,
      size: 184_320,
      at: '2026-08-03T11:00:00.000Z',
    },
    {
      n: 6,
      digest: `sha256:${'6b2d'.repeat(16)}`,
      size: 181_002,
      at: '2026-08-01T15:20:00.000Z',
    },
    {
      n: 5,
      digest: `sha256:${'5c3e'.repeat(16)}`,
      size: 2_400_000,
      at: '2026-07-30T12:05:00.000Z',
    },
  ],
  usage: {
    dbBytes: 1_258_291,
    filesBytes: 52_428_800,
    aiRequestsToday: 12,
    aiTokensToday: 48_210,
  },
  quotas: {
    docBytes: 1_048_576,
    dbBytes: 104_857_600,
    fileBytes: 26_214_400,
    filesBytes: 1_073_741_824,
    aiRequestsDay: 200,
    aiTokensDay: 500_000,
  },
};

const CLUSTER_CHECKLIST = [
  { name: 'DELIVERY_OPERATOR', met: true },
  { name: 'CHART_SOURCE', met: true },
  { name: 'WRITABLE_STORE', met: true },
  { name: 'OIDC_FEDERATION', met: true },
  { name: 'VESSEL', met: true },
  { name: 'CHART_CONTRACT', met: true },
] as const;

const CLOUD_CHECKLIST = [
  { name: 'PLATFORM_API', met: true },
  { name: 'OIDC_FEDERATION', met: true },
  { name: 'VESSEL', met: true },
] as const;

export const TARGET_LIST: readonly TargetListItem[] = [
  {
    id: 'target-primary',
    vessel: 'primary',
    adapter: 'kubernetes',
    rank: 1,
    health: 'healthy',
    prerequisites: [...CLUSTER_CHECKLIST],
    kinds: ['service', 'website', 'job'],
    canonical: '*.primary.apps.example',
    status: 'connected',
    configured: true,
    inspectedAt: '2026-08-02T12:00:00.000Z',
    connectionDivergence: [
      'connection.chartValues.platform.gateway.name',
      'connection.chartValues.platform.gateway.namespace',
    ],
    edit: {
      kind: 'cluster',
      apiServer: 'https://primary.example:6443',
      proposal: { carriedFrom: 'primary/kubernetes', namespace: 'apps' },
    },
    vesselRoles: ['controlPlane'],
  },
  {
    id: 'target-cloudrun',
    vessel: 'vessel-a',
    adapter: 'cloudrun',
    rank: 2,
    health: 'healthy',
    prerequisites: [...CLOUD_CHECKLIST],
    kinds: ['service', 'website', 'job'],
    canonical: '*.northamerica-northeast1.run.app',
    status: 'connected',
    configured: true,
    inspectedAt: '2026-08-02T12:00:00.000Z',
    connectionDivergence: [],
    edit: null,
    vesselRoles: ['home'],
  },
  {
    id: 'target-static',
    vessel: 'vessel-a',
    adapter: 'static',
    rank: 3,
    health: 'healthy',
    prerequisites: [...CLOUD_CHECKLIST],
    kinds: ['website'],
    canonical: '*.web.app',
    status: 'connected',
    configured: true,
    inspectedAt: '2026-08-02T12:00:00.000Z',
    connectionDivergence: [],
    edit: null,
    vesselRoles: ['home'],
  },
  {
    id: 'target-secondary',
    vessel: 'secondary',
    adapter: 'kubernetes',
    rank: 4,
    health: 'unhealthy',
    prerequisiteFailures: ['no Flux controller answers in this cluster'],
    prerequisites: [
      {
        name: 'DELIVERY_OPERATOR',
        met: false,
        detail: 'no Flux controller answers in this cluster',
        remediation: {
          kind: 'none',
          reason:
            'a delivery operator is installed into the cluster itself, which is the GitOps tree rather than Terraform',
        },
      },
      { name: 'CHART_SOURCE', met: true },
      { name: 'WRITABLE_STORE', met: true },
      { name: 'OIDC_FEDERATION', met: true },
      { name: 'VESSEL', met: true },
      { name: 'CHART_CONTRACT', met: true },
    ],
    kinds: ['service', 'website', 'job'],
    canonical: '*.secondary.apps.example',
    status: 'connected',
    configured: true,
    inspectedAt: '2026-08-02T12:00:00.000Z',
    connectionDivergence: [],
    edit: {
      kind: 'cluster',
      apiServer: 'https://secondary.example:6443',
      proposal: { carriedFrom: 'secondary/kubernetes', namespace: 'apps' },
    },
    vesselRoles: ['app'],
  },
];

export const VESSEL_LIST: readonly VesselListItem[] = [
  {
    name: 'primary',
    kind: 'cluster',
    roles: ['controlPlane'],
    health: 'healthy',
    prerequisites: [],
    inspectedAt: '2026-08-02T12:00:00.000Z',
    discovery: null,
  },
  {
    name: 'vessel-a',
    kind: 'gcp-project',
    roles: ['home'],
    health: 'unhealthy',
    prerequisites: [
      {
        name: 'SOURCE_BUCKET',
        met: false,
        detail: 'example-source-bucket is not a bucket in example-vessel',
        remediation: {
          kind: 'generated',
          summary:
            'Declare example-source-bucket in example-vessel, at the location this boundary’s connected surface names.',
          destination: {
            kind: 'root',
            path: 'terraform/projects/cloud/storage.tf',
          },
          declares: [
            '"google_storage_bucket" "kthx_engine_source"',
            '"example-source-bucket"',
          ],
          terraform:
            'resource "google_storage_bucket" "kthx_engine_source" {\n  name = "example-source-bucket"\n}\n',
        },
      },
      { name: 'SECRET_STORE', met: true },
      {
        name: 'SIGNER_KEY',
        met: false,
        detail:
          'no signing key with that reference is in this location, or its purpose is not signing',
        remediation: {
          kind: 'none',
          reason:
            'a signing key’s algorithm was never observed here, and a key created under the wrong one cannot be changed afterwards',
        },
      },
      { name: 'ARTIFACTS_PROJECT', met: true },
    ],
    inspectedAt: '2026-08-02T12:00:00.000Z',
    discovery: null,
  },
  {
    name: 'secondary',
    kind: 'cluster',
    roles: ['app'],
    health: 'healthy',
    prerequisites: [],
    inspectedAt: '2026-08-02T12:00:00.000Z',
    discovery: null,
  },
];
