import { Container, KeyRound, Package, Plus } from 'lucide-react';
import { useId, useState } from 'react';
import {
  componentRepositories,
  isRegistryNamespace,
  registryApiBase,
  registryFlavour,
  registryHostOf,
} from '../../../domain/artifact-name.ts';
import { command, type OutputOf } from '../../client.ts';
import { useRead } from '../../poll.ts';
import { Button } from '../../ui/button.tsx';
import { Card } from '../../ui/card.tsx';
import { Field } from '../../ui/field.tsx';
import { Logo } from '../../ui/logo.tsx';
import { Timestamp } from '../../ui/timestamp.tsx';
import {
  AddConnection,
  ConfirmConnectionChange,
  ConnectionFailure,
  ConnectionSection,
  type ConnectorMutation,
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
type RegistryAuth = Pick<RegistryProbe, 'requiresAuth' | 'authenticated'>;

const REGISTRY_GUIDANCE =
  'Check the registry hostname and make sure kthx can reach its HTTPS distribution API (/v2/), then retry.';
const REGISTRY_SAVE_GUIDANCE =
  'The registry could not be saved. Check the installation manifest and recheck the registry API.';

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
  authenticated,
}: RegistryProbe): ProbeResult<RegistryAuth> {
  return answers
    ? { ok: true, value: { requiresAuth, authenticated } }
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
  mutation,
  checking,
  focus,
}: {
  readonly connections: ReturnType<typeof useArtifactRegistryConnections>;
  readonly mutation: ConnectorMutation;
  readonly checking: boolean;
  readonly focus?: { readonly key?: string };
}) {
  const { read, checks } = connections;
  const [adding, setAdding] = useState(false);
  if (read.type === 'loading') return <LoadingConnections rows={2} />;
  const view = read.type === 'success' ? read.value[0] : null;
  const blocked = mutation.saving || read.pending;

  async function save(namespace: string, makeFirst: boolean) {
    return mutation.run(async () => {
      const result = await command('useArtifactRegistry', {
        namespace,
        makeFirst,
      });
      if (!result.ok) return refusal(result.failure, REGISTRY_SAVE_GUIDANCE);
      if (!checks.states.get(namespace)?.last?.ok)
        checks.saveResult(namespace, registryResult(result.value.probe));
      read.update(([listed]) => [
        {
          ...listed,
          registries: result.value.registries.map((namespace, index) => {
            const known = listed.registries.find(
              (row) => row.namespace === namespace,
            );
            if (known) return { ...known, first: index === 0 };
            const host = registryHostOf(namespace);
            const stored = listed.registries.find((row) => row.host === host);
            return {
              namespace,
              host,
              flavour: registryFlavour(host),
              first: index === 0,
              credentialUsername: stored?.credentialUsername ?? null,
              credentialUpdatedAt: stored?.credentialUpdatedAt ?? null,
            };
          }),
        },
      ]);
      read.reload();
      return null;
    });
  }

  function credentialChanged(registry: RegistryRow, probe?: RegistryProbe) {
    checks.clear(
      (view?.registries ?? [])
        .filter((row) => row.host === registry.host)
        .map((row) => row.namespace),
    );
    if (probe) checks.saveResult(registry.namespace, registryResult(probe));
    else
      read.update(([listed]) => [
        {
          ...listed,
          registries: listed.registries.map((row) =>
            row.host === registry.host
              ? { ...row, credentialUsername: null, credentialUpdatedAt: null }
              : row,
          ),
        },
      ]);
    read.reload();
  }

  return (
    <ConnectionSection
      name="Artifact registries"
      mark={<Package aria-hidden="true" className="size-5 shrink-0" />}
      status={view ? `${view.registries.length} configured` : 'Unavailable'}
      description="Builders publish artifacts to registries. Targets that do not specify a reachable registry use the first entry."
      focused={
        focus !== undefined && !connections.keys.includes(focus.key ?? '')
      }
      action={
        view ? (
          <Button
            variant="outline"
            aria-expanded={adding}
            disabled={blocked || adding}
            onClick={() => setAdding(true)}
          >
            <Plus aria-hidden="true" /> Connect a registry
          </Button>
        ) : null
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
      {adding && view ? (
        <AddConnection
          label="Registry namespace"
          placeholder="ghcr.io/an-owner"
          hint="Enter a registry host and namespace, without https://. This checks the registry API; it does not push an artifact."
          verifiedHint="The distribution API responded. Push permissions are not tested."
          checkLabel="Check registry"
          addLabel="Connect registry"
          disabled={blocked || checking}
          validate={(name) =>
            name.length > 255 || !isRegistryNamespace(name)
              ? 'Enter a hostname and at least one lowercase path segment, such as ghcr.io/an-owner.'
              : connections.keys.includes(name)
                ? 'This namespace is already configured. Open its row to manage it.'
                : null
          }
          onCheck={checks.check}
          onAdd={async (name) => {
            const error = await save(name, false);
            if (!error) setAdding(false);
            return error;
          }}
          onCancel={() => setAdding(false)}
        />
      ) : null}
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
                disabled={blocked}
                checking={checking}
                focused={focus?.key === registry.namespace}
                canHoldCredentials={view.canHoldCredentials}
                mutation={mutation}
                onCheck={() => {
                  void checks.check(registry.namespace);
                }}
                onMakeFirst={() => save(registry.namespace, true)}
                onCredentialChanged={(probe) =>
                  credentialChanged(registry, probe)
                }
              />
            ))}
          </Card>
        ))}
    </ConnectionSection>
  );
}

function registryAuthentication(
  auth: RegistryAuth | null,
  hasCredential: boolean,
) {
  if (!auth) return 'Not tested';
  if (auth.authenticated === true)
    return 'Stored credential accepted by the registry API';
  if (auth.authenticated === false) return 'Stored credential rejected';
  if (!auth.requiresAuth) return 'Not tested — API answered anonymously';
  return hasCredential
    ? 'Not tested — API requested authentication; recheck with the stored credential'
    : 'Not tested — API requested authentication; no stored credential';
}

function RegistryRowView({
  registry,
  state,
  disabled,
  checking,
  focused,
  canHoldCredentials,
  mutation,
  onCheck,
  onMakeFirst,
  onCredentialChanged,
}: {
  readonly registry: RegistryRow;
  readonly state?: ProbeState<RegistryAuth>;
  readonly disabled: boolean;
  readonly checking: boolean;
  readonly focused: boolean;
  readonly canHoldCredentials: boolean;
  readonly mutation: ConnectorMutation;
  readonly onCheck: () => void;
  readonly onMakeFirst: () => Promise<string | null>;
  readonly onCredentialChanged: (probe?: RegistryProbe) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const last = state?.last;
  const auth = last?.ok ? last.value : null;
  const hasCredential = registry.credentialUsername !== null;
  const [example] =
    componentRepositories({
      registries: [registry.namespace],
      app: 'example-app',
      component: 'web',
    }) ?? [];
  const blocked = disabled || checking;

  async function makeFirst() {
    setSaving(true);
    setError(null);
    try {
      const error = await onMakeFirst();
      setError(error);
      if (!error) setConfirm(false);
    } catch {
      setError('The request did not finish. Refresh the list before retrying.');
    } finally {
      setSaving(false);
    }
  }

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
                : auth?.authenticated === false
                  ? 'API reachable · auth rejected'
                  : 'API reachable'
          }
          tone={
            !last
              ? 'idle'
              : !last.ok
                ? 'destructive'
                : auth?.authenticated === false
                  ? 'warning'
                  : 'success'
          }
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
        <InspectorFact label="Authentication">
          {registryAuthentication(auth, hasCredential)}
        </InspectorFact>
        <InspectorFact label="Stored credential">
          {hasCredential ? (
            <span className="inline-flex flex-wrap items-center gap-1.5">
              <KeyRound aria-hidden="true" className="size-3.5" />
              <code>{registry.credentialUsername}</code>
              {registry.credentialUpdatedAt ? (
                <span>
                  · Updated{' '}
                  <Timestamp at={registry.credentialUpdatedAt} localTitle />
                </span>
              ) : null}
            </span>
          ) : canHoldCredentials ? (
            'None for this host'
          ) : (
            'Credential storage is not configured for this installation'
          )}
        </InspectorFact>
        <InspectorFact label="Push permissions">
          Not tested. This check only calls the distribution API; it does not
          publish to the namespace.
        </InspectorFact>
      </dl>
      {registry.flavour === 'ghcr' && !hasCredential ? (
        <p className="text-xs text-muted-foreground">
          Routes other than hosted Actions need a stored classic GitHub token
          with <code>write:packages</code> to push to this host.
        </p>
      ) : null}
      {last && !last.ok ? (
        <ConnectionFailure>{last.message}</ConnectionFailure>
      ) : null}
      {auth?.authenticated === false ? (
        <ConnectionFailure>
          The API is reachable, but the stored credential was rejected. Check
          the username and replace the token, then recheck.
        </ConnectionFailure>
      ) : null}
      {error ? <ConnectionFailure>{error}</ConnectionFailure> : null}
      <div className="flex flex-wrap gap-2">
        <Recheck
          checking={state?.checking}
          disabled={disabled}
          onCheck={onCheck}
        />
        {!registry.first && !confirm ? (
          <Button
            size="sm"
            variant="ghost"
            disabled={blocked}
            onClick={() => {
              setError(null);
              setConfirm(true);
            }}
          >
            Make first
          </Button>
        ) : null}
        {canHoldCredentials && !editing ? (
          <Button
            size="sm"
            variant="ghost"
            disabled={blocked}
            onClick={() => setEditing(true)}
          >
            {hasCredential ? 'Replace credential' : 'Add a credential'}
          </Button>
        ) : null}
      </div>
      {confirm && !registry.first ? (
        <ConfirmConnectionChange
          label="Confirm first registry"
          disabled={blocked}
          busy={saving}
          confirm={() => {
            void makeFirst();
          }}
          cancel={() => {
            setError(null);
            setConfirm(false);
          }}
        >
          Put <code>{registry.namespace}</code> first? Targets without a
          specified reachable registry will use it for pulls. No artifact is
          moved or removed.
        </ConfirmConnectionChange>
      ) : null}
      {editing ? (
        <RegistryCredentialForm
          registry={registry}
          mutation={mutation}
          blocked={blocked}
          onDone={(probe) => {
            setEditing(false);
            onCredentialChanged(probe);
          }}
          onCancel={() => setEditing(false)}
        />
      ) : null}
    </InspectorRow>
  );
}

function RegistryCredentialForm({
  registry,
  mutation,
  blocked,
  onDone,
  onCancel,
}: {
  readonly registry: RegistryRow;
  readonly mutation: ConnectorMutation;
  readonly blocked: boolean;
  readonly onDone: (probe?: RegistryProbe) => void;
  readonly onCancel: () => void;
}) {
  const id = useId();
  const [username, setUsername] = useState(registry.credentialUsername ?? '');
  const [secret, setSecret] = useState('');
  const [forgetting, setForgetting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function change(forget: boolean) {
    setBusy(true);
    setError(null);
    setSecret('');
    try {
      await mutation.run(async () => {
        if (forget) {
          const result = await command('forgetRegistryCredential', {
            registry: registry.namespace,
          });
          if (result.ok) onDone();
          else
            setError(
              refusal(
                result.failure,
                'The credential could not be removed. Refresh the registry list and check that credential storage is configured.',
              ),
            );
        } else {
          const result = await command('setRegistryCredential', {
            registry: registry.namespace,
            username: username.trim(),
            secret,
          });
          if (result.ok) onDone(result.value.probe);
          else
            setError(
              refusal(
                result.failure,
                'The credential was not saved. Check the username, token and registry API, then enter the token again.',
              ),
            );
        }
      });
    } catch {
      setError('The request did not finish. Refresh the list before retrying.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="space-y-3 rounded-md border border-border bg-card p-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (!blocked && !forgetting && username.trim() && secret)
          void change(false);
      }}
    >
      {forgetting ? (
        <ConfirmConnectionChange
          label="Confirm forgetting credential"
          busy={busy}
          disabled={blocked}
          confirm={() => {
            void change(true);
          }}
          cancel={() => {
            setError(null);
            setForgetting(false);
          }}
        >
          Remove the stored credential for every namespace on{' '}
          <code>{registry.host}</code>? This does not revoke the token at the
          provider.
        </ConfirmConnectionChange>
      ) : (
        <>
          <Field
            name={`${id}-username`}
            label="Username"
            value={username}
            onChange={(event) => setUsername(event.target.value)}
            maxLength={255}
            disabled={busy}
            hint={`This credential is shared by every namespace on ${registry.host}.`}
          />
          <Field
            name={`${id}-token`}
            label="Token"
            type="password"
            autoComplete="new-password"
            value={secret}
            onChange={(event) => setSecret(event.target.value)}
            maxLength={4096}
            disabled={busy}
            hint="Stored encrypted and never shown again. The check does not test push permissions."
          />
          <div className="flex flex-wrap gap-2">
            <Button
              type="submit"
              disabled={
                blocked || busy || username.trim() === '' || secret === ''
              }
            >
              {busy ? 'Checking…' : 'Verify and save'}
            </Button>
            {registry.credentialUsername !== null ? (
              <Button
                type="button"
                variant="outline"
                disabled={blocked}
                onClick={() => {
                  setSecret('');
                  setError(null);
                  setForgetting(true);
                }}
              >
                Forget credential
              </Button>
            ) : null}
            <Button
              type="button"
              variant="ghost"
              disabled={busy}
              onClick={onCancel}
            >
              Cancel
            </Button>
          </div>
        </>
      )}
      {error ? <ConnectionFailure>{error}</ConnectionFailure> : null}
    </form>
  );
}
