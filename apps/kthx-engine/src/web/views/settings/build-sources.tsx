import { AlertTriangle, Plus } from 'lucide-react';
import { useState } from 'react';
import { command } from '../../client.ts';
import { useRead } from '../../poll.ts';
import { Alert, AlertDescription } from '../../ui/alert.tsx';
import { Button } from '../../ui/button.tsx';
import { Card } from '../../ui/card.tsx';
import { Logo } from '../../ui/logo.tsx';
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

const BUCKET_NAME = /^[a-z0-9][a-z0-9._-]*[a-z0-9]$/;
const BUCKET_GUIDANCE =
  'Check the bucket name and grant the kthx federated identity storage.buckets.get, then retry.';
const BUCKET_SAVE_GUIDANCE =
  'The bucket could not be saved. Check that the installation manifest is writable and recheck bucket metadata access.';

type BucketCheck = ProbeState<true>;

async function probeBucket(bucketName: string): Promise<ProbeResult<true>> {
  const result = await command('testBucketPermissions', { bucketName });
  if (!result.ok) {
    const status = /refused with status (\d{3}):/.exec(
      result.failure.message,
    )?.[1];
    return {
      ok: false,
      message: refusal(
        result.failure,
        status
          ? `Cloud Storage denied the metadata request (HTTP ${status}). ${BUCKET_GUIDANCE}`
          : `Cloud Storage metadata could not be read. Check Workload Identity Federation. ${BUCKET_GUIDANCE}`,
      ),
    };
  }
  return result.value.accessible
    ? { ok: true, value: true }
    : {
        ok: false,
        message: `Bucket metadata was not confirmed. ${BUCKET_GUIDANCE}`,
      };
}

export function useSourceBucketConnections() {
  const read = useRead([['listSourceBuckets', {}]], null);
  const checks = useConnectorChecks(probeBucket);
  const keys =
    read.type === 'success' && read.value[0].canVerify
      ? read.value[0].buckets
      : [];
  return { read, checks, keys };
}

export function SourceBucketSection({
  connections,
  mutation,
  checking,
  focus,
}: {
  readonly connections: ReturnType<typeof useSourceBucketConnections>;
  readonly mutation: ConnectorMutation;
  readonly checking: boolean;
  readonly focus?: { readonly key?: string };
}) {
  const { read, checks } = connections;
  const [adding, setAdding] = useState(false);
  if (read.type === 'loading') return <LoadingConnections rows={3} />;
  const view = read.type === 'success' ? read.value[0] : null;
  const blocked = mutation.saving || read.pending;

  async function save(bucketName: string, makeDefault: boolean) {
    return mutation.run(async () => {
      const result = await command('useSourceBucket', {
        bucketName,
        makeDefault,
      });
      if (!result.ok) return refusal(result.failure, BUCKET_SAVE_GUIDANCE);
      const { buckets, defaultBucket } = result.value;
      checks.saveResult(bucketName, { ok: true, value: true });
      read.update(([current]) => [{ ...current, buckets, defaultBucket }]);
      read.reload();
      return null;
    });
  }

  return (
    <ConnectionSection
      name="Source buckets"
      mark={<Logo name="google-cloud" />}
      status={view ? `${view.buckets.length} configured` : 'Unavailable'}
      tone={!view?.canVerify ? 'warning' : 'idle'}
      description="Cloud Storage stages uploaded archives and repository source for builders. New source uploads use the default bucket."
      focused={focus !== undefined && !view?.buckets.includes(focus.key ?? '')}
      action={
        view?.canVerify ? (
          <Button
            variant="outline"
            aria-expanded={adding}
            disabled={blocked || adding}
            onClick={() => setAdding(true)}
          >
            <Plus aria-hidden="true" /> Add a bucket
          </Button>
        ) : null
      }
    >
      {read.type === 'error' ? (
        <div className="flex flex-wrap items-center gap-2">
          <ConnectionFailure>
            Could not load the source buckets. Retry the list.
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
      {view && focus?.key && !view.buckets.includes(focus.key) && (
        <ConnectionFailure>This bucket is not configured.</ConnectionFailure>
      )}
      {view && !view.canVerify ? (
        <Alert variant="warning">
          <AlertTriangle aria-hidden="true" />
          <AlertDescription>
            Configure Workload Identity Federation for the kthx controller to
            check or add buckets. The buckets below are declared, not verified.
          </AlertDescription>
        </Alert>
      ) : null}
      {adding && view?.canVerify ? (
        <AddConnection
          label="Bucket name"
          placeholder="kthx-sources"
          hint="Enter the bucket name without gs://. The check reads bucket metadata, not objects."
          verifiedHint="Metadata is readable. Object creation and reads are not tested."
          checkLabel="Check bucket"
          addLabel="Add bucket"
          disabled={blocked || checking}
          validate={(name) =>
            !BUCKET_NAME.test(name) || name.length < 3 || name.length > 222
              ? 'Enter a bucket name (3–222 characters) using lowercase letters, digits, dots, hyphens or underscores, starting and ending with a letter or digit.'
              : view.buckets.includes(name)
                ? 'This bucket is already configured. Open its row to manage it.'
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
        (view.buckets.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No source buckets are configured.
          </p>
        ) : (
          <Card className="gap-0 divide-y divide-border overflow-hidden py-0">
            {view.buckets.map((bucket) => (
              <BucketRow
                key={bucket}
                bucket={bucket}
                isDefault={bucket === view.defaultBucket}
                canVerify={view.canVerify}
                state={checks.states.get(bucket)}
                focused={focus?.key === bucket}
                disabled={blocked}
                checking={checking}
                onCheck={() => {
                  void checks.check(bucket);
                }}
                onMakeDefault={() => save(bucket, true)}
              />
            ))}
          </Card>
        ))}
    </ConnectionSection>
  );
}

function BucketRow({
  bucket,
  isDefault,
  canVerify,
  state,
  focused,
  disabled,
  checking,
  onCheck,
  onMakeDefault,
}: {
  readonly bucket: string;
  readonly isDefault: boolean;
  readonly canVerify: boolean;
  readonly state?: BucketCheck;
  readonly focused: boolean;
  readonly disabled: boolean;
  readonly checking: boolean;
  readonly onCheck: () => void;
  readonly onMakeDefault: () => Promise<string | null>;
}) {
  const [confirm, setConfirm] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const last = state?.last;
  const label = !canVerify
    ? 'No federated identity'
    : !last
      ? 'Unchecked'
      : last.ok
        ? 'Metadata readable'
        : 'Check failed';

  async function makeDefault() {
    setSaving(true);
    setError(null);
    try {
      const error = await onMakeDefault();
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
      name={bucket}
      mark={<Logo name="google-cloud" className="size-4" />}
      focused={focused}
      badges={isDefault ? <PreferenceBadge>Default</PreferenceBadge> : null}
      status={
        <ProbeBadge
          state={state}
          label={label}
          tone={
            !canVerify
              ? 'warning'
              : !last
                ? 'idle'
                : last.ok
                  ? 'success'
                  : 'destructive'
          }
        />
      }
    >
      <dl className="grid gap-3 sm:grid-cols-2">
        <InspectorFact label="Bucket URI">
          <code>gs://{bucket}</code>
        </InspectorFact>
        <InspectorFact label="Provider">Google Cloud Storage</InspectorFact>
        <InspectorFact label="Check identity">
          {canVerify
            ? 'kthx controller via Workload Identity Federation (WIF)'
            : 'No Workload Identity Federation configured'}
        </InspectorFact>
        <InspectorFact label="Last checked">
          <LastChecked state={state} />
        </InspectorFact>
        <InspectorFact label="What is tested">
          A Cloud Storage JSON API bucket metadata GET (
          <code>storage.buckets.get</code>).
        </InspectorFact>
        <InspectorFact label="Required for staging">
          <code>storage.objects.create</code> and{' '}
          <code>storage.objects.get</code>. Object writes and reads are not
          tested.
        </InspectorFact>
      </dl>
      {last && !last.ok ? (
        <ConnectionFailure>{last.message}</ConnectionFailure>
      ) : null}
      {error ? <ConnectionFailure>{error}</ConnectionFailure> : null}
      <div className="flex flex-wrap gap-2">
        <Recheck
          checking={state?.checking}
          disabled={!canVerify || disabled}
          onCheck={onCheck}
        />
        {!isDefault && canVerify && !confirm ? (
          <Button
            size="sm"
            variant="ghost"
            disabled={disabled || checking}
            onClick={() => {
              setError(null);
              setConfirm(true);
            }}
          >
            Make default
          </Button>
        ) : null}
      </div>
      {confirm && !isDefault ? (
        <ConfirmConnectionChange
          label="Confirm default bucket"
          disabled={disabled || checking}
          busy={saving}
          confirm={() => {
            void makeDefault();
          }}
          cancel={() => {
            setError(null);
            setConfirm(false);
          }}
        >
          Use <code>{bucket}</code> for new source uploads? Existing sources
          stay where they are.
        </ConfirmConnectionChange>
      ) : null}
    </InspectorRow>
  );
}
