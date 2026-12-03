import { unionOfClaims, type VesselKind } from '../domain/vessel.ts';

type Document = Record<string, unknown>;

function asDocument(value: unknown): Document | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Document)
    : null;
}

export function upgradeManifestDocument(document: unknown): unknown {
  return renameBuildWorkflow(
    renameAppChart(
      dropControlPlane(
        dropDeviceFlowIdentity(
          listDnsZones(
            movePinnedBuildWorkflowToMain(
              scrubPlaceholderBuildWorkflow(
                nameInstallationVessels(
                  dropTargetNames(addDeclaredVessels(document)),
                ),
              ),
            ),
          ),
        ),
      ),
    ),
  );
}

const BUILD_WORKFLOW_FILES = {
  old: '/.github/workflows/spindrift-build.yml@',
  current: '/.github/workflows/kthx-engine-build.yml@',
};

function renameBuildWorkflow(document: unknown): unknown {
  const manifest = asDocument(document);
  const github = asDocument(manifest?.github);
  const workflow = github?.buildWorkflow;
  if (manifest === null || github === null || typeof workflow !== 'string') {
    return document;
  }
  const at = workflow.indexOf(BUILD_WORKFLOW_FILES.old);
  if (at <= 0) return document;
  const ref = workflow.slice(at + BUILD_WORKFLOW_FILES.old.length);
  return {
    ...manifest,
    github: {
      ...github,
      buildWorkflow: `${workflow.slice(0, at)}${BUILD_WORKFLOW_FILES.current}${ref}`,
    },
  };
}

const APP_CHART_NAMES = { old: 'spindrift-app', current: 'kthx-app' };

function renameAppChart(document: unknown): unknown {
  const manifest = asDocument(document);
  const charts = asDocument(manifest?.charts);
  const app = charts?.app;
  if (manifest === null || charts === null || typeof app !== 'string') {
    return document;
  }
  const suffix = `/${APP_CHART_NAMES.old}`;
  if (!app.endsWith(suffix)) return document;
  return {
    ...manifest,
    charts: {
      ...charts,
      app: `${app.slice(0, -suffix.length)}/${APP_CHART_NAMES.current}`,
    },
  };
}

function dropControlPlane(document: unknown): unknown {
  const manifest = asDocument(document);
  if (manifest === null || !('controlPlane' in manifest)) return document;
  const { controlPlane: _served, ...rest } = manifest;
  return rest;
}

function listDnsZones(document: unknown): unknown {
  const manifest = asDocument(document);
  const dns = asDocument(manifest?.dns);
  const zones = asDocument(dns?.zones);
  if (manifest === null || dns === null || zones === null) return document;

  const privateZone = firstString(zones.private);
  const publicZone = firstString(zones.public);
  if (privateZone === null || publicZone === null) return document;

  return {
    ...manifest,
    dns: {
      ...dns,
      zones:
        privateZone === publicZone
          ? [{ name: privateZone, reaches: ['private', 'public'] }]
          : [
              { name: privateZone, reaches: ['private'] },
              { name: publicZone, reaches: ['public'] },
            ],
    },
  };
}

function dropDeviceFlowIdentity(document: unknown): unknown {
  const manifest = asDocument(document);
  const github = asDocument(manifest?.github);
  if (
    manifest === null ||
    github === null ||
    !('clientId' in github || 'oauthBaseUrl' in github)
  ) {
    return document;
  }
  const { clientId: _retired, oauthBaseUrl, ...rest } = github;
  return {
    ...manifest,
    github: {
      ...rest,
      ...(typeof rest.webBaseUrl === 'string' || oauthBaseUrl === undefined
        ? {}
        : { webBaseUrl: oauthBaseUrl }),
    },
  };
}

const SEED_PINNED_WORKFLOW_REF = '@0a7d0ea0ca5c9963eea1104c5802a8af2901d4b6';

function movePinnedBuildWorkflowToMain(document: unknown): unknown {
  const manifest = asDocument(document);
  const github = asDocument(manifest?.github);
  const workflow = github?.buildWorkflow;
  if (
    manifest === null ||
    github === null ||
    typeof workflow !== 'string' ||
    !workflow.endsWith(SEED_PINNED_WORKFLOW_REF)
  ) {
    return document;
  }
  return {
    ...manifest,
    github: {
      ...github,
      buildWorkflow: `${workflow.slice(0, -SEED_PINNED_WORKFLOW_REF.length)}@main`,
    },
  };
}

function scrubPlaceholderBuildWorkflow(document: unknown): unknown {
  const manifest = asDocument(document);
  const github = asDocument(manifest?.github);
  if (
    manifest === null ||
    github === null ||
    github.buildWorkflow !==
      'spindrift/infra/.github/workflows/spindrift-build.yml@0a7d0ea0ca5c9963eea1104c5802a8af2901d4b6'
  ) {
    return document;
  }
  return { ...manifest, github: { ...github, buildWorkflow: null } };
}

function nameInstallationVessels(document: unknown): unknown {
  const manifest = asDocument(document);
  if (manifest === null) return document;
  if (asDocument(manifest.installation) !== null) return document;
  if (typeof manifest.installation !== 'string') return document;

  const vessels = Array.isArray(manifest.vessels) ? manifest.vessels : null;
  const targets = Array.isArray(manifest.targets) ? manifest.targets : null;
  const cloud = asDocument(manifest.cloud);
  const sources = asDocument(manifest.sources);
  const secretStore = asDocument(manifest.secretStore);
  if (vessels === null || targets === null) return document;

  const declared = vessels.flatMap((seed) => {
    const vessel = asDocument(seed);
    return vessel === null || typeof vessel.name !== 'string' ? [] : [vessel];
  });
  if (declared.length !== vessels.length) return document;

  const home = homeVesselIn(declared, cloud?.homeVesselProject);
  const controlPlane = asDocument(targets[0])?.vessel;
  if (home === null || typeof controlPlane !== 'string') return document;

  const buckets = sources?.buckets;
  const sourceBucket =
    firstString(sources?.defaultBucket) ??
    (Array.isArray(buckets) ? firstString(buckets[0]) : null);
  const artifactsProject = firstString(cloud?.artifactsProject);
  const secretStoreContainer = firstString(secretStore?.container);
  if (
    sourceBucket === null ||
    artifactsProject === null ||
    secretStoreContainer === null
  ) {
    return document;
  }

  const { defaultBucket: _moved, ...remainingSources } = sources ?? {};
  const { container: _held, ...remainingStore } = secretStore ?? {};
  const { cloud: _derivedNow, ...rest } = manifest;
  return {
    ...rest,
    installation: {
      name: manifest.installation,
      controlPlaneVessel: controlPlane,
      homeVessel: home.name,
    },
    sources: remainingSources,
    secretStore: remainingStore,
    vessels: declared.map((vessel) =>
      vessel === home
        ? {
            ...vessel,
            shared: { sourceBucket, artifactsProject, secretStoreContainer },
          }
        : vessel,
    ),
  };
}

function homeVesselIn(
  declared: readonly Document[],
  homeVesselProject: unknown,
): (Document & { name: string }) | null {
  const named =
    typeof homeVesselProject === 'string'
      ? declared.find(
          (vessel) =>
            asDocument(vessel.location)?.project === homeVesselProject,
        )
      : undefined;
  const home =
    named ?? declared.find((vessel) => vessel.kind === 'gcp-project') ?? null;
  return home === null ? null : (home as Document & { name: string });
}

function firstString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function dropTargetNames(document: unknown): unknown {
  const manifest = asDocument(document);
  if (manifest === null) return document;

  const seeds = Array.isArray(manifest.targets) ? manifest.targets : null;
  if (seeds === null) return document;
  if (!seeds.some((seed) => asDocument(seed) !== null && 'name' in seed)) {
    return document;
  }

  return {
    ...manifest,
    targets: seeds.map((seed) => {
      const target = asDocument(seed);
      if (target === null) return seed;
      const { name: _discarded, ...rest } = target;
      return rest;
    }),
  };
}

function addDeclaredVessels(document: unknown): unknown {
  const manifest = asDocument(document);
  if (manifest === null || 'vessels' in manifest) return document;

  const seeds = Array.isArray(manifest.targets) ? manifest.targets : null;
  if (seeds === null) return document;

  const vessels = new Map<
    string,
    {
      name: string;
      backfilled: VesselKind;
      kind?: VesselKind;
      location?: Document;
      served: (readonly string[] | undefined)[];
      registries: (readonly string[] | undefined)[];
    }
  >();
  const targets: Document[] = [];

  for (const seed of seeds) {
    const target = asDocument(seed);
    const adapter = target?.adapter;
    const name = target?.name;
    if (
      target === null ||
      typeof name !== 'string' ||
      (adapter !== 'kubernetes' &&
        adapter !== 'cloudrun' &&
        adapter !== 'static')
    ) {
      return document;
    }

    const vesselName =
      adapter === 'kubernetes' ? name : stripSuffix(name, `-${adapter}`);
    const vessel = vessels.get(vesselName) ?? {
      name: vesselName,
      backfilled: adapter === 'kubernetes' ? 'cluster' : 'gcp-project',
      served: [],
      registries: [],
    };

    const connection = asDocument(target.connection);
    if (connection !== null) {
      const {
        apiServer,
        project,
        servedHosts,
        reachableRegistries,
        ...surface
      } = connection;
      const boundary = boundaryOf(apiServer, project);
      if (boundary !== null && vessel.kind === undefined) {
        vessel.kind = boundary.kind;
        vessel.location = boundary.location;
      }
      vessel.served.push(asStrings(servedHosts));
      if (adapter !== 'static') {
        vessel.registries.push(asStrings(reachableRegistries));
      }
      targets.push({ ...target, vessel: vesselName, connection: surface });
    } else {
      targets.push({ ...target, vessel: vesselName });
    }
    vessels.set(vesselName, vessel);
  }

  const declared: Document[] = [];
  for (const {
    name,
    backfilled,
    kind,
    location,
    served,
    registries,
  } of vessels.values()) {
    declared.push({
      name,
      kind: kind ?? backfilled,
      ...(location === undefined ? {} : { location }),
      ...(served.some((claim) => claim !== undefined)
        ? { servedHosts: unionOfClaims(served) }
        : {}),
      ...(registries.some((claim) => claim !== undefined)
        ? { reachableRegistries: unionOfClaims(registries) }
        : {}),
    });
  }

  return {
    ...manifest,
    vessels: declared,
    targets,
  };
}

function stripSuffix(value: string, suffix: string): string {
  return value.endsWith(suffix) ? value.slice(0, -suffix.length) : value;
}

function boundaryOf(
  apiServer: unknown,
  project: unknown,
): { kind: VesselKind; location: Document } | null {
  if (typeof apiServer === 'string') {
    return { kind: 'cluster', location: { apiServer } };
  }
  if (typeof project === 'string') {
    return { kind: 'gcp-project', location: { project } };
  }
  return null;
}

function asStrings(value: unknown): readonly string[] | undefined {
  return Array.isArray(value) && value.every((it) => typeof it === 'string')
    ? value
    : undefined;
}
