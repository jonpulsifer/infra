import { AlertTriangle, Trash2 } from 'lucide-react';
import { useCallback, useRef, useState } from 'react';
import type {
  DeleteAppEffects,
  StrandedWorkload,
} from '../../commands/apps/delete.ts';
import { command } from '../client.ts';
import { Alert, AlertDescription, AlertTitle } from '../ui/alert.tsx';
import { Button } from '../ui/button.tsx';
import { Eyebrow } from '../ui/card.tsx';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '../ui/dialog.tsx';

export interface AppIdentity {
  readonly id: string;
  readonly name: string;
}

export type AppDeletion =
  | { readonly kind: 'idle' }
  | { readonly kind: 'reviewing'; readonly id: string; readonly name: string }
  | {
      readonly kind: 'confirming';
      readonly id: string;
      readonly name: string;
      readonly effects: DeleteAppEffects;
    }
  | {
      readonly kind: 'deleting';
      readonly id: string;
      readonly name: string;
      readonly effects: DeleteAppEffects;
    }
  | {
      readonly kind: 'aftermath';
      readonly id: string;
      readonly name: string;
      readonly retainedWorkloads: readonly string[];
      readonly retainedSecrets: readonly string[];
    }
  | {
      readonly kind: 'failed';
      readonly name: string;
      readonly message: string;
    };

export interface AppDeletionControls {
  readonly state: AppDeletion;
  review(app: AppIdentity): void;
  confirm(): void;
  dismiss(): void;
}

export function useAppDeletion(
  onDeleted: (app: AppIdentity) => void,
): AppDeletionControls {
  const [state, setState] = useState<AppDeletion>({ kind: 'idle' });

  const deleted = useRef(onDeleted);
  deleted.current = onDeleted;

  const review = useCallback(({ id, name }: AppIdentity) => {
    setState({ kind: 'reviewing', id, name });
    command('deleteApp', { name: id, confirm: false })
      .then((result) => {
        if (!result.ok) {
          setState({ kind: 'failed', name, message: result.failure.message });
          return;
        }
        setState({ kind: 'confirming', id, name, effects: result.value });
      })
      .catch((error: unknown) => {
        setState({
          kind: 'failed',
          name,
          message:
            error instanceof Error
              ? error.message
              : 'Could not reach the server',
        });
      });
  }, []);

  const confirm = useCallback(() => {
    setState((current) => {
      if (current.kind !== 'confirming') return current;
      const { id, name, effects } = current;

      command('deleteApp', { name: effects.appId, confirm: true })
        .then((result) => {
          if (!result.ok) {
            setState({ kind: 'failed', name, message: result.failure.message });
            return;
          }
          const value = result.value;
          const retained = value.deleted ? value.retainedSecrets : [];
          const workloads = value.deleted ? value.retainedWorkloads : [];
          if (workloads.length === 0 && retained.length === 0) {
            setState({ kind: 'idle' });
            deleted.current({ id, name });
            return;
          }
          setState({
            kind: 'aftermath',
            id,
            name,
            retainedWorkloads: workloads,
            retainedSecrets: retained,
          });
        })
        .catch((error: unknown) => {
          setState({
            kind: 'failed',
            name,
            message:
              error instanceof Error
                ? error.message
                : 'Could not reach the server',
          });
        });

      return { kind: 'deleting', id, name, effects };
    });
  }, []);

  const dismiss = useCallback(() => {
    setState((current) => {
      if (current.kind === 'aftermath')
        deleted.current({ id: current.id, name: current.name });
      return { kind: 'idle' };
    });
  }, []);

  return { state, review, confirm, dismiss };
}

export function DeleteAppButton({
  appId,
  name,
  deletion,
  label = false,
}: {
  appId: string;
  name: string;
  deletion: AppDeletionControls;
  label?: boolean;
}) {
  return (
    <Button
      variant="ghost"
      size={label ? 'default' : 'icon'}
      aria-label={`Delete ${name}`}
      title={`Delete ${name}`}
      className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
      onClick={(event) => {
        event.stopPropagation();
        deletion.review({ id: appId, name });
      }}
    >
      <Trash2 aria-hidden="true" />
      {label ? 'Delete' : null}
    </Button>
  );
}

export function DeleteAppDialog({
  deletion,
}: {
  deletion: AppDeletionControls;
}) {
  const { state, confirm, dismiss } = deletion;
  const open = state.kind !== 'idle';

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && state.kind !== 'deleting') dismiss();
      }}
    >
      <DialogContent showCloseButton={false} className="gap-4 p-5 sm:max-w-lg">
        <DialogTitle className="sr-only">Delete App</DialogTitle>
        <DialogDescription className="sr-only">
          Review deletion effects before removing an App
        </DialogDescription>
        <Body state={state} />
        <Actions state={state} onConfirm={confirm} onDismiss={dismiss} />
      </DialogContent>
    </Dialog>
  );
}

function Body({ state }: { state: AppDeletion }) {
  if (state.kind === 'idle') return null;

  if (state.kind === 'reviewing') {
    return (
      <p className="text-sm text-muted-foreground">
        Working out what deleting {state.name} would do...
      </p>
    );
  }

  if (state.kind === 'failed') {
    return (
      <div>
        <Eyebrow>Delete failed</Eyebrow>
        <h2 className="mt-1 text-lg font-semibold tracking-tight">
          {state.name} was not deleted
        </h2>
        <p className="mt-2 text-sm text-destructive">{state.message}</p>
      </div>
    );
  }

  if (state.kind === 'aftermath') {
    return (
      <div>
        <Eyebrow>Deleted</Eyebrow>
        <h2 className="mt-1 text-lg font-semibold tracking-tight">
          {state.name} is gone, and this is not
        </h2>
        {state.retainedWorkloads.length > 0 ? (
          <>
            <p className="mt-2 text-sm text-muted-foreground">
              These could not be removed and are still on the Target. Nothing
              manages them now, so removing them is a manual job on the Target.
            </p>
            <ul className="mt-1.5 flex flex-col gap-1">
              {state.retainedWorkloads.map((workload) => (
                <li
                  key={workload}
                  className="font-mono text-xs text-muted-foreground"
                >
                  {workload}
                </li>
              ))}
            </ul>
          </>
        ) : null}
        {state.retainedSecrets.length > 0 ? (
          <>
            <p className="mt-3 text-sm text-muted-foreground">
              These config items are still in the store — nothing will read them
              again:
            </p>
            <ul className="mt-1.5 flex flex-col gap-1">
              {state.retainedSecrets.map((secret) => (
                <li
                  key={secret}
                  className="font-mono text-xs text-muted-foreground"
                >
                  {secret}
                </li>
              ))}
            </ul>
          </>
        ) : null}
      </div>
    );
  }

  const { effects } = state;
  return (
    <div>
      <Eyebrow>Delete App</Eyebrow>
      <h2 className="mt-1 text-lg font-semibold tracking-tight">
        Delete {effects.name}?
      </h2>
      <p className="mt-2 text-sm text-muted-foreground">
        {summarize(effects)} This cannot be undone.
      </p>

      {effects.stranded.length > 0 ? (
        <Alert variant="destructive" className="mt-3">
          <AlertTriangle aria-hidden="true" />
          <AlertTitle>
            {effects.stranded.length === 1
              ? 'One workload is live and will be torn down'
              : `${effects.stranded.length} workloads are live and will be torn down`}
          </AlertTitle>
          <AlertDescription>
            <p>
              Deleting the App stops them. Anything the Target refuses to tear
              down is named afterwards, to remove by hand.
            </p>
            <Stranded stranded={effects.stranded} />
          </AlertDescription>
        </Alert>
      ) : null}

      {effects.detachedDatastores.length > 0 ? (
        <p className="mt-3 text-sm text-muted-foreground">
          {effects.detachedDatastores.join(', ')}{' '}
          {effects.detachedDatastores.length === 1
            ? 'survives, detached'
            : 'survive, detached'}{' '}
          — a Datastore is not deleted with the App it was attached to.
        </p>
      ) : null}
    </div>
  );
}

function Stranded({ stranded }: { stranded: readonly StrandedWorkload[] }) {
  const spent = stranded.filter((workload) => workload.nameSpent);
  return (
    <>
      <ul className="mt-2 flex flex-col gap-1">
        {stranded.map((workload) => (
          <li
            key={workload.deployId}
            className="flex flex-wrap items-baseline gap-x-2 font-mono text-xs"
          >
            <span className="font-semibold">{workload.component}</span>
            <span className="text-muted-foreground">on {workload.target}</span>
            {workload.url ? (
              <span className="text-muted-foreground">{workload.url}</span>
            ) : null}
          </li>
        ))}
      </ul>
      {spent.length > 0 ? (
        <p className="mt-2 text-sm text-destructive">
          {spent.length === 1
            ? `${spent[0]?.component} is on static hosting, and its site id is spent permanently`
            : `${spent.map((workload) => workload.component).join(', ')} are on static hosting, and their site ids are spent permanently`}{' '}
          — tearing the site down does not give the name back, and nothing can
          ever be deployed under it again.
        </p>
      ) : null}
    </>
  );
}

function summarize(effects: DeleteAppEffects): string {
  const parts: string[] = [];
  if (effects.components.length > 0) {
    parts.push(
      effects.components.length === 1
        ? `its Component ${effects.components[0]}`
        : `its ${effects.components.length} Components`,
    );
  }
  if (effects.builds > 0) {
    parts.push(
      `${effects.builds} ${effects.builds === 1 ? 'Build' : 'Builds'}`,
    );
  }
  if (effects.deploys > 0) {
    parts.push(
      `${effects.deploys} ${effects.deploys === 1 ? 'Deploy' : 'Deploys'}`,
    );
  }
  if (effects.configKeys.length > 0) {
    parts.push(
      `${effects.configKeys.length} config ${
        effects.configKeys.length === 1 ? 'key' : 'keys'
      }`,
    );
  }
  if (parts.length === 0) return 'Nothing else belongs to it.';
  const last = parts.pop() as string;
  const list = parts.length === 0 ? last : `${parts.join(', ')} and ${last}`;
  return `This removes ${list}.`;
}

function Actions({
  state,
  onConfirm,
  onDismiss,
}: {
  state: AppDeletion;
  onConfirm: () => void;
  onDismiss: () => void;
}) {
  if (state.kind === 'idle') return null;

  if (state.kind === 'reviewing') {
    return (
      <div className="flex justify-end">
        <Button variant="outline" onClick={onDismiss}>
          Cancel
        </Button>
      </div>
    );
  }

  if (state.kind === 'failed' || state.kind === 'aftermath') {
    return (
      <div className="flex justify-end">
        <Button onClick={onDismiss}>
          {state.kind === 'aftermath' ? 'Understood' : 'Close'}
        </Button>
      </div>
    );
  }

  const deleting = state.kind === 'deleting';
  return (
    <div className="flex justify-end gap-2">
      <Button variant="outline" onClick={onDismiss} disabled={deleting}>
        Cancel
      </Button>
      <Button variant="destructive" onClick={onConfirm} disabled={deleting}>
        {deleting ? 'Deleting...' : `Delete ${state.effects.name}`}
      </Button>
    </div>
  );
}
