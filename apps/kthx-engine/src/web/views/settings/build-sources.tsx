import { AlertTriangle } from 'lucide-react';
import { command } from '../../client.ts';
import { useRead } from '../../poll.ts';
import { Alert, AlertDescription } from '../../ui/alert.tsx';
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

const BUCKET_GUIDANCE =
  'Check the bucket name and grant the kthx federated identity storage.buckets.get, then retry.';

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
  focus,
}: {
  readonly connections: ReturnType<typeof useSourceBucketConnections>;
  readonly focus?: { readonly key?: string };
}) {
  const { read, checks } = connections;
  if (read.type === 'loading') return <LoadingConnections rows={3} />;
  const view = read.type === 'success' ? read.value[0] : null;

  return (
    <ConnectionSection
      name="Source buckets"
      mark={<Logo name="google-cloud" />}
      status={view ? `${view.buckets.length} configured` : 'Unavailable'}
      tone={!view?.canVerify ? 'warning' : 'idle'}
      description="Cloud Storage stages uploaded archives and repository source for builders. Declared in Git IaC and discovered via Workload Identity."
      focused={focus !== undefined && !view?.buckets.includes(focus.key ?? '')}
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
            check buckets. The buckets below are declared, not verified.
          </AlertDescription>
        </Alert>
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
                disabled={read.pending}
                onCheck={() => {
                  void checks.check(bucket);
                }}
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
  onCheck,
}: {
  readonly bucket: string;
  readonly isDefault: boolean;
  readonly canVerify: boolean;
  readonly state?: BucketCheck;
  readonly focused: boolean;
  readonly disabled: boolean;
  readonly onCheck: () => void;
}) {
  const last = state?.last;
  const label = !canVerify
    ? 'No federated identity'
    : !last
      ? 'Unchecked'
      : last.ok
        ? 'Metadata readable'
        : 'Check failed';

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
      <div className="flex flex-wrap gap-2">
        <Recheck
          checking={state?.checking}
          disabled={!canVerify || disabled}
          onCheck={onCheck}
        />
      </div>
    </InspectorRow>
  );
}
