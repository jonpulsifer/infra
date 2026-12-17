import { eq } from 'drizzle-orm';
import type { z } from 'zod';
import { apps, builds, components, datastores, deploys } from '../db/schema.ts';
import {
  listAgentTokens,
  listAgentTokensInput,
  mintAgentToken,
  mintAgentTokenInput,
  revokeAgentToken,
  revokeAgentTokenInput,
} from './agent-tokens.ts';
import { setAppAutoDeploy, setAppAutoDeployInput } from './apps/auto-deploy.ts';
import { setAppBuildRoute, setAppBuildRouteInput } from './apps/build-route.ts';
import { deleteApp, deleteAppInput } from './apps/delete.ts';
import { deployApp, deployAppRequestInput } from './apps/deploy.ts';
import { listApps, listAppsInput } from './apps/list.ts';
import {
  resolveComponentPlacement,
  resolveComponentPlacementInput,
} from './apps/resolve-placement.ts';
import { listAppRows, listAppRowsInput } from './apps/rows.ts';
import { setAppLock, setAppLockInput } from './apps/set-lock.ts';
import { getAppSource, getAppSourceInput } from './apps/source.ts';
import { uploadArchive, uploadArchiveInput } from './apps/upload-archive.ts';
import { getAppWorkspace, getAppWorkspaceInput } from './apps/workspace.ts';
import { listArtifacts, listArtifactsInput } from './artifacts/list.ts';
import { adoptBuild, adoptBuildInput } from './builds/adopt.ts';
import { cancelBuild, cancelBuildInput } from './builds/cancel.ts';
import { dispatchBuild, dispatchBuildInput } from './builds/dispatch.ts';
import { getBuildDetail, getBuildDetailInput } from './builds/get-detail.ts';
import { listBuilds, listBuildsInput } from './builds/list.ts';
import { listBuildRoutes, listBuildRoutesInput } from './builds/list-routes.ts';
import {
  setComponentCommand,
  setComponentCommandInput,
} from './components/command.ts';
import { createComponent, createComponentInput } from './components/create.ts';
import { deleteComponent, deleteComponentInput } from './components/delete.ts';
import {
  setComponentDomain,
  setComponentDomainInput,
} from './components/domain.ts';
import { placeComponent, placeComponentInput } from './components/place.ts';
import {
  setComponentReach,
  setComponentReachInput,
} from './components/reach.ts';
import {
  restartComponent,
  restartComponentInput,
} from './components/restart.ts';
import { runComponent, runComponentInput } from './components/run.ts';
import {
  setComponentSchedule,
  setComponentScheduleInput,
} from './components/schedule.ts';
import {
  unplaceComponent,
  unplaceComponentInput,
} from './components/unplace.ts';
import {
  setComponentVanity,
  setComponentVanityInput,
} from './components/vanity.ts';
import { setComponentZone, setComponentZoneInput } from './components/zone.ts';
import {
  setBuildSecrets,
  setBuildSecretsInput,
} from './config/build-secrets.ts';
import { replaceConfig, replaceConfigInput } from './config/replace.ts';
import { setConfig, setConfigInput } from './config/set.ts';
import {
  completeCreationDraft,
  completeCreationDraftInput,
  getCreationDraft,
  getCreationDraftInput,
  saveCreationDraft,
  saveCreationDraftInput,
  startCreationDraft,
  startCreationDraftInput,
} from './creation-drafts/lifecycle.ts';
import { attachDatastore, attachDatastoreInput } from './datastores/attach.ts';
import { createDatastore, createDatastoreInput } from './datastores/create.ts';
import {
  destroyDatastore,
  destroyDatastoreInput,
} from './datastores/destroy.ts';
import { detachDatastore, detachDatastoreInput } from './datastores/detach.ts';
import { getDatastore, getDatastoreInput } from './datastores/get.ts';
import { listDatastores, listDatastoresInput } from './datastores/list.ts';
import { cancelDeploy, cancelDeployInput } from './deploys/cancel.ts';
import { createDeploy, createDeployInput } from './deploys/create.ts';
import { getDeployDetail, getDeployDetailInput } from './deploys/get-detail.ts';
import { listDeploys, listDeploysInput } from './deploys/list.ts';
import { listAllDeploys, listAllDeploysInput } from './deploys/list-all.ts';
import { rollbackDeploy, rollbackDeployInput } from './deploys/rollback.ts';
import {
  canManageExternalMcp,
  getDeveloperSurfaces,
  getDeveloperSurfacesInput,
  setExternalMcpConnection,
  setExternalMcpConnectionInput,
} from './developer/surfaces.ts';
import { deleteFunction, deleteFunctionInput } from './functions/delete.ts';
import { getFunction, getFunctionInput } from './functions/get.ts';
import { listFunctions, listFunctionsInput } from './functions/list.ts';
import { probeFunction, probeFunctionInput } from './functions/probe.ts';
import { runFunction, runFunctionInput } from './functions/run.ts';
import { saveFunction, saveFunctionInput } from './functions/save.ts';
import {
  configureInstallation,
  configureInstallationInput,
} from './installation/configure.ts';
import {
  discoverInstallationFacts,
  discoverInstallationFactsInput,
} from './installation/discover.ts';
import {
  getInstallationManifest,
  getInstallationManifestInput,
} from './installation/get.ts';
import {
  connectRepository,
  connectRepositoryInput,
} from './repositories/connect.ts';
import {
  inspectRepository,
  inspectRepositoryInput,
} from './repositories/inspect.ts';
import {
  listRepositories,
  listRepositoriesInput,
} from './repositories/list.ts';
import {
  listPullStates,
  listPullStatesInput,
} from './repositories/pull-states.ts';
import { getSite, getSiteInput } from './sites/get.ts';
import { listSources, listSourcesInput } from './sources/list.ts';
import {
  forgetRegistryCredential,
  forgetRegistryCredentialInput,
} from './storage/forget-registry-credential.ts';
import {
  listSourceBuckets,
  listSourceBucketsInput,
} from './storage/list-buckets.ts';
import {
  listArtifactRegistries,
  listArtifactRegistriesInput,
} from './storage/list-registries.ts';
import {
  setRegistryCredential,
  setRegistryCredentialInput,
} from './storage/set-registry-credential.ts';
import {
  testBucketPermissions,
  testBucketPermissionsInput,
} from './storage/test-bucket.ts';
import {
  testRegistryReachability,
  testRegistryReachabilityInput,
} from './storage/test-registry.ts';
import { useSourceBucket, useSourceBucketInput } from './storage/use-bucket.ts';
import {
  useArtifactRegistry,
  useArtifactRegistryInput,
} from './storage/use-registry.ts';
import { connectTarget, connectTargetInput } from './targets/connect.ts';
import {
  disconnectTarget,
  disconnectTargetInput,
} from './targets/disconnect.ts';
import { listTargets, listTargetsInput } from './targets/list.ts';
import { probeCluster, probeClusterInput } from './targets/probe.ts';
import {
  openPrerequisiteRemediation,
  openPrerequisiteRemediationInput,
} from './targets/remediate.ts';
import { getClusterUsage, getClusterUsageInput } from './targets/usage.ts';
import {
  type Command,
  type CommandContext,
  type CommandIssue,
  type CommandResult,
  failed,
  type Principal,
} from './types.ts';

export interface CommandDescriptor<Input, Output> {
  readonly input: z.ZodType<Input>;
  readonly handler: Command<Input, Output>;
}

export type AnyCommandDescriptor = CommandDescriptor<any, any>;

export const commandRegistry = {
  mintAgentToken: { input: mintAgentTokenInput, handler: mintAgentToken },
  listAgentTokens: {
    input: listAgentTokensInput,
    handler: listAgentTokens((): readonly string[] => commandNames),
  },
  revokeAgentToken: {
    input: revokeAgentTokenInput,
    handler: revokeAgentToken,
  },
  deleteApp: { input: deleteAppInput, handler: deleteApp },
  deployApp: { input: deployAppRequestInput, handler: deployApp },
  setAppAutoDeploy: {
    input: setAppAutoDeployInput,
    handler: setAppAutoDeploy,
  },
  setAppLock: { input: setAppLockInput, handler: setAppLock },
  setAppBuildRoute: { input: setAppBuildRouteInput, handler: setAppBuildRoute },
  getAppWorkspace: { input: getAppWorkspaceInput, handler: getAppWorkspace },
  getAppSource: { input: getAppSourceInput, handler: getAppSource },
  getDeployDetail: { input: getDeployDetailInput, handler: getDeployDetail },
  getBuildDetail: { input: getBuildDetailInput, handler: getBuildDetail },
  listBuilds: { input: listBuildsInput, handler: listBuilds },
  listBuildRoutes: {
    input: listBuildRoutesInput,
    handler: listBuildRoutes,
  },
  listAllDeploys: { input: listAllDeploysInput, handler: listAllDeploys },
  listApps: { input: listAppsInput, handler: listApps },
  listAppRows: { input: listAppRowsInput, handler: listAppRows },
  getSite: { input: getSiteInput, handler: getSite },
  setExternalMcpConnection: {
    input: setExternalMcpConnectionInput,
    handler: setExternalMcpConnection,
  },
  getDeveloperSurfaces: {
    input: getDeveloperSurfacesInput,
    handler: getDeveloperSurfaces,
  },
  listDeploys: { input: listDeploysInput, handler: listDeploys },
  getClusterUsage: { input: getClusterUsageInput, handler: getClusterUsage },
  listTargets: { input: listTargetsInput, handler: listTargets },
  listPullStates: { input: listPullStatesInput, handler: listPullStates },
  listRepositories: {
    input: listRepositoriesInput,
    handler: listRepositories,
  },
  startCreationDraft: {
    input: startCreationDraftInput,
    handler: startCreationDraft,
  },
  getCreationDraft: {
    input: getCreationDraftInput,
    handler: getCreationDraft,
  },
  saveCreationDraft: {
    input: saveCreationDraftInput,
    handler: saveCreationDraft,
  },
  completeCreationDraft: {
    input: completeCreationDraftInput,
    handler: completeCreationDraft,
  },
  createComponent: { input: createComponentInput, handler: createComponent },
  placeComponent: { input: placeComponentInput, handler: placeComponent },
  setComponentReach: {
    input: setComponentReachInput,
    handler: setComponentReach,
  },
  setComponentZone: {
    input: setComponentZoneInput,
    handler: setComponentZone,
  },
  setComponentVanity: {
    input: setComponentVanityInput,
    handler: setComponentVanity,
  },
  setComponentDomain: {
    input: setComponentDomainInput,
    handler: setComponentDomain,
  },
  runComponent: { input: runComponentInput, handler: runComponent },
  restartComponent: {
    input: restartComponentInput,
    handler: restartComponent,
  },
  setComponentSchedule: {
    input: setComponentScheduleInput,
    handler: setComponentSchedule,
  },
  setComponentCommand: {
    input: setComponentCommandInput,
    handler: setComponentCommand,
  },
  unplaceComponent: {
    input: unplaceComponentInput,
    handler: unplaceComponent,
  },
  deleteComponent: {
    input: deleteComponentInput,
    handler: deleteComponent,
  },
  createDatastore: { input: createDatastoreInput, handler: createDatastore },
  attachDatastore: { input: attachDatastoreInput, handler: attachDatastore },
  detachDatastore: { input: detachDatastoreInput, handler: detachDatastore },
  destroyDatastore: {
    input: destroyDatastoreInput,
    handler: destroyDatastore,
  },
  listDatastores: { input: listDatastoresInput, handler: listDatastores },
  getDatastore: { input: getDatastoreInput, handler: getDatastore },
  listFunctions: { input: listFunctionsInput, handler: listFunctions },
  getFunction: { input: getFunctionInput, handler: getFunction },
  saveFunction: { input: saveFunctionInput, handler: saveFunction },
  runFunction: { input: runFunctionInput, handler: runFunction },
  deleteFunction: { input: deleteFunctionInput, handler: deleteFunction },
  probeFunction: { input: probeFunctionInput, handler: probeFunction },
  setConfig: { input: setConfigInput, handler: setConfig },
  setBuildSecrets: { input: setBuildSecretsInput, handler: setBuildSecrets },
  configureInstallation: {
    input: configureInstallationInput,
    handler: configureInstallation,
  },
  getInstallationManifest: {
    input: getInstallationManifestInput,
    handler: getInstallationManifest,
  },
  discoverInstallationFacts: {
    input: discoverInstallationFactsInput,
    handler: discoverInstallationFacts,
  },
  replaceConfig: { input: replaceConfigInput, handler: replaceConfig },
  uploadArchive: { input: uploadArchiveInput, handler: uploadArchive },
  adoptBuild: { input: adoptBuildInput, handler: adoptBuild },
  cancelBuild: { input: cancelBuildInput, handler: cancelBuild },
  dispatchBuild: { input: dispatchBuildInput, handler: dispatchBuild },
  createDeploy: { input: createDeployInput, handler: createDeploy },
  rollbackDeploy: { input: rollbackDeployInput, handler: rollbackDeploy },
  cancelDeploy: { input: cancelDeployInput, handler: cancelDeploy },
  connectRepository: {
    input: connectRepositoryInput,
    handler: connectRepository,
  },
  inspectRepository: {
    input: inspectRepositoryInput,
    handler: inspectRepository,
  },
  probeCluster: { input: probeClusterInput, handler: probeCluster },
  openPrerequisiteRemediation: {
    input: openPrerequisiteRemediationInput,
    handler: openPrerequisiteRemediation,
  },
  connectTarget: { input: connectTargetInput, handler: connectTarget },
  disconnectTarget: {
    input: disconnectTargetInput,
    handler: disconnectTarget,
  },
  resolveComponentPlacement: {
    input: resolveComponentPlacementInput,
    handler: resolveComponentPlacement,
  },
  listSourceBuckets: {
    input: listSourceBucketsInput,
    handler: listSourceBuckets,
  },
  testBucketPermissions: {
    input: testBucketPermissionsInput,
    handler: testBucketPermissions,
  },
  useSourceBucket: {
    input: useSourceBucketInput,
    handler: useSourceBucket,
  },
  listArtifactRegistries: {
    input: listArtifactRegistriesInput,
    handler: listArtifactRegistries,
  },
  testRegistryReachability: {
    input: testRegistryReachabilityInput,
    handler: testRegistryReachability,
  },
  useArtifactRegistry: {
    input: useArtifactRegistryInput,
    handler: useArtifactRegistry,
  },
  listSources: {
    input: listSourcesInput,
    handler: listSources,
  },
  listArtifacts: {
    input: listArtifactsInput,
    handler: listArtifacts,
  },
  setRegistryCredential: {
    input: setRegistryCredentialInput,
    handler: setRegistryCredential,
  },
  forgetRegistryCredential: {
    input: forgetRegistryCredentialInput,
    handler: forgetRegistryCredential,
  },
} as const satisfies Readonly<Record<string, AnyCommandDescriptor>>;

export type CommandName = keyof typeof commandRegistry;

export const commandNames: readonly CommandName[] = Object.keys(
  commandRegistry,
) as CommandName[];

export const MEMBER_ALLOWED_COMMANDS: ReadonlySet<CommandName> = new Set([
  'listApps',
  'listAppRows',
  'getAppWorkspace',
  'getAppSource',
  'listDeploys',
  'listAllDeploys',
  'getDeployDetail',
  'listBuilds',
  'getBuildDetail',
  'listBuildRoutes',
  'getSite',
  'listTargets',
  'listRepositories',
  'listDatastores',
  'getDatastore',
  'listFunctions',
  'getFunction',
  'getInstallationManifest',
  'listSourceBuckets',
  'listArtifactRegistries',
  'listSources',
  'listArtifacts',
  'getDeveloperSurfaces',
]);

export const DEPLOYER_ALLOWED_COMMANDS: ReadonlySet<CommandName> = new Set([
  ...MEMBER_ALLOWED_COMMANDS,
  'deployApp',
  'createDeploy',
  'rollbackDeploy',
  'cancelDeploy',
  'dispatchBuild',
  'cancelBuild',
  'adoptBuild',
  'uploadArchive',
  'restartComponent',
  'runComponent',
  'setConfig',
  'replaceConfig',
  'setBuildSecrets',
  'setAppAutoDeploy',
  'setAppBuildRoute',
  'saveFunction',
  'probeFunction',
]);

export function isCommandAllowedForPrincipal(
  name: CommandName,
  principal: Principal,
): boolean {
  if (
    principal.installationOwner === false &&
    (name === 'mintAgentToken' ||
      name === 'listAgentTokens' ||
      name === 'revokeAgentToken')
  )
    return false;
  if (name === 'setExternalMcpConnection' && !canManageExternalMcp(principal))
    return false;
  if (principal.role === 'none') {
    return false;
  }
  if (principal.role === 'viewer' || principal.role === 'member') {
    if (!MEMBER_ALLOWED_COMMANDS.has(name)) return false;
  } else if (principal.role === 'deployer') {
    if (!DEPLOYER_ALLOWED_COMMANDS.has(name)) return false;
  }
  if (
    principal.allowedCommands &&
    principal.allowedCommands.length > 0 &&
    !principal.allowedCommands.includes(name)
  ) {
    return false;
  }
  return true;
}

const UNSCOPED_READ_COMMANDS: ReadonlySet<CommandName> = new Set([
  'listTargets',
  'listRepositories',
  'listPullStates',
  'listBuildRoutes',
  'listSourceBuckets',
  'listArtifactRegistries',
  'getInstallationManifest',
  'getDeveloperSurfaces',
  'getClusterUsage',
  'getSite',
]);

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function matchesAllowedApp(
  allowed: ReadonlySet<string>,
  app: { id: string; name: string } | null | undefined,
): boolean {
  if (!app) return false;
  return allowed.has(app.name) || allowed.has(app.id);
}

async function isInputWithinAllowedApps(
  name: CommandName,
  input: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  context: CommandContext,
): Promise<boolean> {
  if (UNSCOPED_READ_COMMANDS.has(name)) return true;

  if (
    name === 'deployApp' ||
    name === 'getAppWorkspace' ||
    name === 'deleteApp'
  ) {
    const raw = typeof input.name === 'string' ? input.name.trim() : '';
    if (!raw) return false;
    if (allowed.has(raw)) return true;
    const [row] = await context.db
      .select({ id: apps.id, name: apps.name })
      .from(apps)
      .where(UUID_RE.test(raw) ? eq(apps.id, raw) : eq(apps.name, raw))
      .limit(1);
    return matchesAllowedApp(allowed, row);
  }

  if (name === 'getAppSource' || name === 'listDeploys') {
    const raw = typeof input.app === 'string' ? input.app.trim() : '';
    if (!raw) return false;
    if (allowed.has(raw)) return true;
    const [row] = await context.db
      .select({ id: apps.id, name: apps.name })
      .from(apps)
      .where(UUID_RE.test(raw) ? eq(apps.id, raw) : eq(apps.name, raw))
      .limit(1);
    return matchesAllowedApp(allowed, row);
  }

  if (typeof input.appId === 'string') {
    if (allowed.has(input.appId)) return true;
    if (!UUID_RE.test(input.appId)) return false;
    const [row] = await context.db
      .select({ id: apps.id, name: apps.name })
      .from(apps)
      .where(eq(apps.id, input.appId))
      .limit(1);
    return matchesAllowedApp(allowed, row);
  }

  if (typeof input.componentId === 'string') {
    if (!UUID_RE.test(input.componentId)) return false;
    const [row] = await context.db
      .select({ id: apps.id, name: apps.name })
      .from(components)
      .innerJoin(apps, eq(components.appId, apps.id))
      .where(eq(components.id, input.componentId))
      .limit(1);
    return matchesAllowedApp(allowed, row);
  }

  if (name === 'getDeployDetail' || name === 'cancelDeploy') {
    const numericId =
      typeof input.id === 'number'
        ? input.id
        : typeof input.id === 'string' && /^\d+$/.test(input.id)
          ? Number(input.id)
          : Number.NaN;
    if (!Number.isSafeInteger(numericId)) return false;
    const [row] = await context.db
      .select({ id: apps.id, name: apps.name })
      .from(deploys)
      .innerJoin(components, eq(deploys.componentId, components.id))
      .innerJoin(apps, eq(components.appId, apps.id))
      .where(eq(deploys.id, numericId))
      .limit(1);
    return matchesAllowedApp(allowed, row);
  }

  if (
    name === 'getBuildDetail' ||
    name === 'cancelBuild' ||
    name === 'dispatchBuild'
  ) {
    const rawId = name === 'dispatchBuild' ? input.buildId : input.id;
    const numericId =
      typeof rawId === 'number'
        ? rawId
        : typeof rawId === 'string' && /^\d+$/.test(rawId)
          ? Number(rawId)
          : Number.NaN;
    if (!Number.isSafeInteger(numericId)) return false;
    const [row] = await context.db
      .select({ id: apps.id, name: apps.name })
      .from(builds)
      .innerJoin(components, eq(builds.componentId, components.id))
      .innerJoin(apps, eq(components.appId, apps.id))
      .where(eq(builds.id, numericId))
      .limit(1);
    return matchesAllowedApp(allowed, row);
  }

  if (
    name === 'getDatastore' ||
    name === 'detachDatastore' ||
    name === 'destroyDatastore'
  ) {
    const id = typeof input.datastoreId === 'string' ? input.datastoreId : '';
    if (!id || !UUID_RE.test(id)) return false;
    const [ds] = await context.db
      .select({ appId: datastores.appId })
      .from(datastores)
      .where(eq(datastores.id, id))
      .limit(1);
    if (!ds?.appId) return false;
    if (allowed.has(ds.appId)) return true;
    const [app] = await context.db
      .select({ id: apps.id, name: apps.name })
      .from(apps)
      .where(eq(apps.id, ds.appId))
      .limit(1);
    return matchesAllowedApp(allowed, app);
  }

  return false;
}

const FILTERED_APP_LIST_COMMANDS: ReadonlySet<CommandName> = new Set([
  'listApps',
  'listAppRows',
  'listAllDeploys',
  'listBuilds',
  'listArtifacts',
  'listSources',
  'listDatastores',
]);

function filterScopedResult(
  name: CommandName,
  value: unknown,
  allowed: ReadonlySet<string>,
): unknown {
  const obj = value as Record<string, unknown>;
  switch (name) {
    case 'listApps':
      return {
        ...obj,
        apps: (obj.apps as Array<{ id: string; name: string }>).filter(
          (item) => allowed.has(item.name) || allowed.has(item.id),
        ),
      };
    case 'listAppRows':
      return {
        ...obj,
        rows: (
          obj.rows as Array<{ kind: string; id: string; name: string }>
        ).filter((item) =>
          item.kind === 'app'
            ? allowed.has(item.name) || allowed.has(item.id)
            : true,
        ),
      };
    case 'listAllDeploys':
      return {
        ...obj,
        deploys: (obj.deploys as Array<{ appId: string; app: string }>).filter(
          (item) => allowed.has(item.app) || allowed.has(item.appId),
        ),
      };
    case 'listBuilds':
      return {
        ...obj,
        builds: (obj.builds as Array<{ appId: string; app: string }>).filter(
          (item) => allowed.has(item.app) || allowed.has(item.appId),
        ),
      };
    case 'listArtifacts':
      return {
        ...obj,
        artifacts: (obj.artifacts as Array<{ app: string }>).filter((item) =>
          allowed.has(item.app),
        ),
      };
    case 'listSources':
      return {
        ...obj,
        sources: (obj.sources as Array<{ app: string }>).filter((item) =>
          allowed.has(item.app),
        ),
      };
    case 'listDatastores':
      return {
        ...obj,
        datastores: (
          obj.datastores as Array<{
            appId: string | null;
            attachedTo: string | null;
          }>
        ).filter(
          (item) =>
            (item.appId !== null && allowed.has(item.appId)) ||
            (item.attachedTo !== null && allowed.has(item.attachedTo)),
        ),
      };
    default:
      return value;
  }
}

export function isCommandName(name: string): name is CommandName {
  return Object.hasOwn(commandRegistry, name);
}

export async function dispatch(
  name: string,
  input: unknown,
  context: CommandContext,
): Promise<CommandResult<unknown>> {
  if (!isCommandName(name)) {
    return failed('UNKNOWN_COMMAND', `there is no command named ${name}`);
  }
  if (!isCommandAllowedForPrincipal(name, context.principal)) {
    return failed('FORBIDDEN', `this principal is not allowed to run ${name}`);
  }

  const descriptor: AnyCommandDescriptor = commandRegistry[name];
  const parsed = descriptor.input.safeParse(input);
  if (!parsed.success) {
    return failed(
      'INVALID_INPUT',
      'the input given to this command is not valid',
      issuesOf(parsed.error),
    );
  }

  const scopedApps = context.principal.allowedApps;
  if (scopedApps && scopedApps.length > 0) {
    const allowedSet = new Set(scopedApps);
    if (FILTERED_APP_LIST_COMMANDS.has(name)) {
      const res = await descriptor.handler(parsed.data, context);
      if (!res.ok) return res;
      return {
        ok: true,
        value: filterScopedResult(name, res.value, allowedSet),
      };
    }
    const okApp = await isInputWithinAllowedApps(
      name,
      parsed.data as Record<string, unknown>,
      allowedSet,
      context,
    );
    if (!okApp) {
      return failed(
        'FORBIDDEN',
        `this credential is not scoped to run ${name} on that app`,
      );
    }
  }

  return descriptor.handler(parsed.data, context);
}

function issuesOf(error: z.ZodError): readonly CommandIssue[] {
  return error.issues.map((issue) => ({
    path: issue.path.map(String).join('.'),
    message: issue.message,
  }));
}
