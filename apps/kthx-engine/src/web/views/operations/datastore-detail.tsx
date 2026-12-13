import { ArrowLeft, Database } from 'lucide-react';
import type { DatastoreDetailView } from '../../../commands/views.ts';
import { useRead } from '../../poll.ts';
import { Button } from '../../ui/button.tsx';
import { Declaration } from '../../ui/declaration.tsx';
import { EmptyState } from '../../ui/empty-state.tsx';
import { Page, PageHeader } from '../../ui/page.tsx';
import { DetailSkeleton, ScreenFailure, ScreenNotFound } from '../screen.tsx';
import {
  Attachment,
  DatastoreCrew,
  DatastoreFacts,
  ENGINE,
  EngineIcon,
  Status,
} from './datastore-info.tsx';

function absence(datastore: DatastoreDetailView): string {
  if (datastore.objectError !== undefined) {
    return `${datastore.target} could not be read: ${datastore.objectError}`;
  }
  if (datastore.provenance === 'external') {
    return 'Externally authored — kthx provisioned nothing, so there is no object it can read.';
  }
  if (!datastore.provisioned) {
    return 'Nothing has been provisioned yet, so there is no object to read.';
  }
  return `${datastore.target} answers with no object of this kind.`;
}

export function DatastoreDetail({
  datastore,
  onNavigate,
}: {
  readonly datastore: DatastoreDetailView;
  readonly onNavigate: (path: string) => void;
}) {
  return (
    <Page width="reading">
      <Button
        size="sm"
        variant="ghost"
        className="-ml-2 self-start text-muted-foreground"
        onClick={() => onNavigate('/datastores')}
      >
        <ArrowLeft aria-hidden="true" />
        All Datastores
      </Button>
      <PageHeader
        title={
          <span className="flex flex-wrap items-center gap-2.5">
            <EngineIcon engine={datastore.engine} />
            <span className="break-all">{datastore.name}</span>
            <Status store={datastore} />
          </span>
        }
        eyebrow={ENGINE[datastore.engine]}
      />
      <div className="grid min-w-0 items-start gap-3 md:grid-cols-2">
        <DatastoreFacts store={datastore} />
        <div className="grid min-w-0 gap-3">
          <Attachment store={datastore} onNavigate={onNavigate} />
          <DatastoreCrew store={datastore} onNavigate={onNavigate} />
        </div>
      </div>
      {datastore.object === null ? (
        <EmptyState icon={<Database />} title="No object to show.">
          {absence(datastore)}
        </EmptyState>
      ) : (
        <Declaration
          title="Runtime configuration"
          label={`${datastore.engine} object`}
          note={`Read from ${datastore.target} just now — the object as the API server holds it, not what kthx asked for. Its status is where a Datastore that is not LIVE says why.`}
          text={datastore.object}
        />
      )}
    </Page>
  );
}

export function DatastoreScreen({
  datastoreId,
  onNavigate,
}: {
  datastoreId: string;
  onNavigate: (path: string) => void;
}) {
  const read = useRead([['getDatastore', { datastoreId }]] as const, null, [
    datastoreId,
  ]);

  if (read.type === 'loading') return <DetailSkeleton />;
  if (read.type === 'error') {
    return read.failure.code === 'NOT_FOUND' ||
      read.failure.code === 'INVALID_INPUT' ? (
      <ScreenNotFound
        title="Datastore not found"
        message={read.failure.message}
        onNavigate={onNavigate}
      />
    ) : (
      <ScreenFailure
        title="Failed to load Datastore"
        message={read.failure.message}
        width="reading"
        onRetry={read.reload}
      />
    );
  }
  const [{ datastore }] = read.value;
  return <DatastoreDetail datastore={datastore} onNavigate={onNavigate} />;
}
