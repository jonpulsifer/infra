import { Container, Package } from 'lucide-react';
import {
  componentRepositories,
  registryApiBase,
} from '../../../domain/artifact-name.ts';
import { command, type OutputOf } from '../../client.ts';
import { useRead } from '../../poll.ts';
import { Button } from '../../ui/button.tsx';
import { Card } from '../../ui/card.tsx';
import { Logo } from '../../ui/logo.tsx';
import {
  ConnectionFailure,
  ConnectionSection,
  InspectorFact,
  InspectorRow,
  LastChecked,
  LoadingConnections,
  PreferenceBadge,
  ProbeBadge,
  type ProbeResult,
  type ProbeState,
  Recheck,
  refusal,
  useConnectorChecks,
} from './build-connection-controls.tsx';

type RegistryRow = OutputOf<'listArtifactRegistries'>['registries'][number];
type RegistryProbe = OutputOf<'testRegistryReachability'>;
type RegistryAuth = Pick<RegistryProbe, 'requiresAuth'>;

const REGISTRY_GUIDANCE =
  'Check the registry hostname and make sure kthx can reach its HTTPS distribution API (/v2/), then retry.';

const FLAVOUR_LABEL: Record<RegistryRow['flavour'], string> = {
  artifactRegistry: 'Google Artifact Registry',
  dockerHub: 'Docker Hub',
  ghcr: 'GitHub Container Registry',
  other: 'OCI registry',
};

function RegistryMark({
  flavour,
}: {
  readonly flavour: RegistryRow['flavour'];
}) {
  switch (flavour) {
    case 'artifactRegistry':
      return <Logo name="google-cloud" className="size-4" />;
    case 'dockerHub':
      return (
        <Container
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground"
        />
      );
    case 'ghcr':
      return <Logo name="github" className="size-4" />;
    case 'other':
      return (
        <Package
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground"
        />
      );
  }
}

function registryResult({
  answers,
  requiresAuth,
}: RegistryProbe): ProbeResult<RegistryAuth> {
  return answers
    ? { ok: true, value: { requiresAuth } }
    : {
        ok: false,
        message: `No usable registry API response. ${REGISTRY_GUIDANCE}`,
      };
}

async function probeRegistry(
  namespace: string,
): Promise<ProbeResult<RegistryAuth>> {
  const result = await command('testRegistryReachability', { namespace });
  return result.ok
    ? registryResult(result.value)
    : {
        ok: false,
        message: refusal(
          result.failure,
          `The registry check could not run. ${REGISTRY_GUIDANCE}`,
        ),
      };
}

export function useArtifactRegistryConnections() {
  const read = useRead([['listArtifactRegistries', {}]], null);
  const checks = useConnectorChecks(probeRegistry);
  const keys =
    read.type === 'success'
      ? read.value[0].registries.map((row) => row.namespace)
      : [];
  return { read, checks, keys };
}

export function ArtifactRegistrySection({
  connections,
  focus,
}: {
  readonly connections: ReturnType<typeof useArtifactRegistryConnections>;
  readonly focus?: { readonly key?: string };
}) {
  const { read, checks } = connections;
  if (read.type === 'loading') return <LoadingConnections rows={2} />;
  const view = read.type === 'success' ? read.value[0] : null;

  return (
    <ConnectionSection
      name="Artifact registries"
      mark={<Package aria-hidden="true" className="size-5 shrink-0" />}
      status={view ? `${view.registries.length} configured` : 'Unavailable'}
      description="Builders publish artifacts to registries declared in Git IaC. Targets without a reachable registry override use the first entry."
      focused={
        focus !== undefined && !connections.keys.includes(focus.key ?? '')
      }
    >
      {read.type === 'error' ? (
        <div className="flex flex-wrap items-center gap-2">
          <ConnectionFailure>
            Could not load the artifact registries. Retry the list.
          </ConnectionFailure>
          <Button
            variant="outline"
            size="sm"
            disabled={read.pending}
            onClick={read.reload}
          >
            Retry
          </Button>
        </div>
      ) : null}
      {view && focus?.key && !connections.keys.includes(focus.key) && (
        <ConnectionFailure>
          This registry namespace is not configured.
        </ConnectionFailure>
      )}
      {view &&
        (view.registries.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No artifact registries are configured.
          </p>
        ) : (
          <Card className="gap-0 divide-y divide-border overflow-hidden py-0">
            {view.registries.map((registry) => (
              <RegistryRowView
                key={registry.namespace}
                registry={registry}
                state={checks.states.get(registry.namespace)}
                disabled={read.pending}
                focused={focus?.key === registry.namespace}
                onCheck={() => {
                  void checks.check(registry.namespace);
                }}
              />
            ))}
          </Card>
        ))}
    </ConnectionSection>
  );
}

function RegistryRowView({
  registry,
  state,
  disabled,
  focused,
  onCheck,
}: {
  readonly registry: RegistryRow;
  readonly state?: ProbeState<RegistryAuth>;
  readonly disabled: boolean;
  readonly focused: boolean;
  readonly onCheck: () => void;
}) {
  const last = state?.last;
  const auth = last?.ok ? last.value : null;
  const [example] =
    componentRepositories({
      registries: [registry.namespace],
      app: 'example-app',
      component: 'web',
    }) ?? [];

  return (
    <InspectorRow
      name={registry.namespace}
      mark={<RegistryMark flavour={registry.flavour} />}
      badges={registry.first ? <PreferenceBadge>First</PreferenceBadge> : null}
      status={
        <ProbeBadge
          state={state}
          label={
            !last
              ? 'Unchecked'
              : !last.ok
                ? 'API check failed'
                : 'API reachable'
          }
          tone={!last ? 'idle' : !last.ok ? 'destructive' : 'success'}
        />
      }
      focused={focused}
    >
      <dl className="grid gap-3 sm:grid-cols-2">
        <InspectorFact label="Provider">
          {FLAVOUR_LABEL[registry.flavour]}
        </InspectorFact>
        <InspectorFact label="Namespace">
          <code>{registry.namespace}</code>
        </InspectorFact>
        <InspectorFact label="Distribution API">
          <code>{registryApiBase(registry.host)}</code>
        </InspectorFact>
        <InspectorFact label="Example artifact repository">
          <code>{example ?? '—'}</code>
        </InspectorFact>
        <InspectorFact label="Last checked">
          <LastChecked state={state} />
        </InspectorFact>
        <InspectorFact label="API auth challenge">
          {!auth
            ? 'Not tested'
            : auth.requiresAuth
              ? 'Auth required'
              : 'Answered anonymously'}
        </InspectorFact>
      </dl>
      {last && !last.ok ? (
        <ConnectionFailure>{last.message}</ConnectionFailure>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Recheck
          checking={state?.checking}
          disabled={disabled}
          onCheck={onCheck}
        />
      </div>
    </InspectorRow>
  );
}
