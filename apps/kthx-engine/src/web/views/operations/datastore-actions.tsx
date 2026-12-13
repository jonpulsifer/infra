import {
  ArrowRight,
  HardDrive,
  Link2,
  Plus,
  Server,
  Trash2,
} from 'lucide-react';
import { useState } from 'react';
import type {
  AppListItem,
  DatastoreListItem,
  DatastoreVesselOption,
} from '../../../commands/views.ts';
import { DATASTORE_VARIABLE } from '../../../domain/desired-state.ts';
import { DATASTORE_NAME_LIMIT, isLabel } from '../../../domain/naming.ts';
import { AppIcon } from '../../components/identity.tsx';
import { SettingSelect } from '../../components/setting-select.tsx';
import { Button } from '../../ui/button.tsx';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
  DialogTrigger,
} from '../../ui/dialog.tsx';
import { Field } from '../../ui/field.tsx';
import { SheetDescription, SheetHeader, SheetTitle } from '../../ui/sheet.tsx';
import { notify } from '../../ui/toast.tsx';
import {
  Attachment,
  DatastoreCrew,
  DatastoreFacts,
  ENGINE,
  EngineIcon,
  Status,
} from './datastore-info.tsx';

type Result =
  | { readonly ok: true; readonly id?: string }
  | { readonly ok: false; readonly message: string };
export type DatastoreAct = (datastoreId: string) => Promise<Result>;
export type AttachLedgerDatastore = (
  datastoreId: string,
  appId: string,
) => Promise<Result>;
export type CreateLedgerDatastore = (create: {
  name: string;
  engine: DatastoreListItem['engine'];
  vesselId: string;
  storageGiB: number;
}) => Promise<Result>;
export interface Actions {
  onAttach: AttachLedgerDatastore;
  onDetach: DatastoreAct;
  onDestroy: DatastoreAct;
}

export function NewDatastore({
  vessels,
  onCreate,
  onCreated,
}: {
  vessels: readonly DatastoreVesselOption[];
  onCreate: CreateLedgerDatastore;
  onCreated: (id?: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [vesselId, setVessel] = useState(vessels[0]?.vesselId);
  const [chosen, setEngine] = useState<DatastoreListItem['engine']>('postgres');
  const [size, setSize] = useState('10');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const vessel = vessels.find((row) => row.vesselId === vesselId);
  const engines = vessel?.engines ?? [];
  const engine = engines.includes(chosen) ? chosen : engines[0];
  const nameIssue =
    name.trim() &&
    (!isLabel(name.trim()) || name.trim().length > DATASTORE_NAME_LIMIT)
      ? `Use up to ${DATASTORE_NAME_LIMIT} lowercase letters, digits or interior hyphens.`
      : null;
  async function save() {
    if (!engine || !vessel || !name.trim() || nameIssue !== null || saving)
      return;
    setSaving(true);
    setError('');
    try {
      const result = await onCreate({
        name: name.trim(),
        engine,
        vesselId: vessel.vesselId,
        storageGiB: Number(size),
      });
      if (!result.ok) {
        setError(result.message);
        return;
      }
      notify({
        tone: 'success',
        title: `Created ${name.trim()}`,
        detail: 'Provisioning started. No app is attached.',
      });
      setOpen(false);
      onCreated(result.id);
    } catch {
      setError('Could not create the datastore.');
    } finally {
      setSaving(false);
    }
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (saving) return;
        if (next) {
          setError('');
          setName('');
          setEngine('postgres');
          setSize('10');
          setVessel(vessels[0]?.vesselId);
        }
        setOpen(next);
      }}
    >
      <DialogTrigger asChild>
        <Button size="sm">
          <Plus aria-hidden="true" />
          New datastore
        </Button>
      </DialogTrigger>
      <DialogContent
        showCloseButton={!saving}
        className="max-h-[92dvh] overflow-y-auto sm:max-w-md"
      >
        <div>
          <DialogTitle>New datastore</DialogTitle>
          <DialogDescription className="mt-1">
            Create storage first. Attach an app when you’re ready.
          </DialogDescription>
        </div>
        <form
          className="grid min-w-0 gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <Field
            name="datastore-name"
            issue={nameIssue}
            label="Name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="app-data"
            required
            disabled={saving}
            autoComplete="off"
          />
          <SettingSelect
            label="Vessel"
            value={vessel?.vesselId ?? null}
            options={vessels.map((row) => ({
              value: row.vesselId,
              title: row.label,
              icon: <Server />,
            }))}
            onChange={setVessel}
            disabled={saving}
          />
          <div className="grid min-w-0 grid-cols-2 gap-3">
            <SettingSelect
              label="Engine"
              value={engine ?? null}
              disabled={saving}
              options={engines.map((value) => ({
                value,
                title: ENGINE[value],
                icon: <EngineIcon engine={value} compact />,
              }))}
              onChange={setEngine}
            />
            <SettingSelect
              label="Storage"
              value={size}
              options={['4', '10', '20', '40'].map((value) => ({
                value,
                title: `${value} GiB`,
                icon: <HardDrive />,
              }))}
              disabled={saving}
              onChange={setSize}
            />
          </div>
          {engine && (
            <p className="rounded-lg bg-muted px-3 py-2 text-xs text-muted-foreground">
              Connection key after attachment:{' '}
              <code className="text-foreground">
                {DATASTORE_VARIABLE[engine]}
              </code>
            </p>
          )}
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              disabled={saving}
              onClick={() => setOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={!engine || !name.trim() || nameIssue !== null || saving}
            >
              {saving ? 'Creating…' : 'Create datastore'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function attachmentOptions(
  store: DatastoreListItem,
  apps: readonly AppListItem[],
  stores: readonly DatastoreListItem[],
) {
  const occupied = new Map(
    stores
      .filter(
        (row) =>
          row.appId !== null &&
          row.engine === store.engine &&
          row.id !== store.id,
      )
      .map((row) => [row.appId, row.name]),
  );
  const names = new Set<string>();
  const duplicates = new Set<string>();
  for (const { name } of apps) {
    if (names.has(name)) duplicates.add(name);
    names.add(name);
  }
  return apps
    .map((app) => {
      const existing = occupied.get(app.id);
      const note = existing
        ? `Already uses ${existing} for ${DATASTORE_VARIABLE[store.engine]}`
        : store.clusterLocal &&
            app.placedVesselIds?.some((id) => id !== store.vesselId)
          ? 'A component is placed on another vessel'
          : undefined;
      return {
        value: app.id,
        name: app.name,
        title: duplicates.has(app.name) ? `${app.name} · ${app.id}` : app.name,
        disabled: !!note,
        note,
      };
    })
    .sort(
      (a, b) =>
        Number(a.disabled) - Number(b.disabled) ||
        a.title.localeCompare(b.title),
    );
}

export function DatastoreInspector({
  store,
  stores,
  apps,
  actions,
  onNavigate,
  onDone,
  busy,
  setBusy,
}: {
  store: DatastoreListItem;
  stores: readonly DatastoreListItem[];
  apps: readonly AppListItem[];
  actions?: Actions;
  onNavigate: (path: string) => void;
  onDone: () => void;
  busy: boolean;
  setBusy: (busy: boolean) => void;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<'detach' | 'destroy' | null>(null);
  const [typed, setTyped] = useState('');

  const [error, setError] = useState('');
  const options =
    actions && store.appId === null
      ? attachmentOptions(store, apps, stores)
      : [];
  const eligible = options.filter((option) => !option.disabled);
  const app = eligible.find((option) => option.value === selected);
  const external = store.provenance === 'external';
  async function run(action: () => Promise<Result>, title: string) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const result = await action();
      if (!result.ok) {
        setError(result.message);
        return;
      }
      notify({ tone: 'success', title });
      onDone();
    } catch {
      setError('Could not update this datastore.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <SheetHeader className="gap-2 pr-12">
        <SheetTitle className="flex items-center gap-2.5 text-base">
          <EngineIcon engine={store.engine} />
          <span className="min-w-0 break-all">{store.name}</span>
          <Status store={store} />
        </SheetTitle>
        <SheetDescription className="text-xs">
          {ENGINE[store.engine]} · {store.target}
        </SheetDescription>
      </SheetHeader>
      <div className="flex flex-col gap-4 overflow-y-auto px-4 pb-5">
        <DatastoreFacts store={store} />
        <Attachment store={store} onNavigate={onNavigate}>
          {actions && store.appId === null && (
            <>
              {eligible.length > 0 ? (
                <>
                  <SettingSelect
                    label={`Eligible apps (${eligible.length})`}
                    value={app?.value ?? null}
                    disabled={busy || !!confirm}
                    options={options.map((option) => ({
                      ...option,
                      icon: <AppIcon name={option.name} className="size-5" />,
                    }))}
                    onChange={(id) => {
                      setSelected(id);
                      setError('');
                    }}
                  />
                  {app && app.title !== app.name && (
                    <p className="break-all font-mono text-xs text-muted-foreground">
                      {app.title}
                    </p>
                  )}
                  <Button
                    disabled={!app || busy || !!confirm}
                    onClick={() => {
                      if (app)
                        void run(
                          () => actions.onAttach(store.id, app.value),
                          `Attached ${store.name} to ${app.title}`,
                        );
                    }}
                  >
                    <Link2 aria-hidden="true" />
                    {busy && !confirm ? 'Attaching…' : 'Attach app'}
                  </Button>
                </>
              ) : (
                <div className="text-xs text-muted-foreground">
                  <p className="font-medium text-foreground">
                    No eligible apps
                  </p>
                  {options.length ? (
                    <ul className="mt-1 max-h-40 space-y-1 overflow-y-auto">
                      {options.map((option) => (
                        <li key={option.value} className="break-words">
                          {option.title} · {option.note}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    'Create an app before attaching this datastore.'
                  )}
                </div>
              )}
            </>
          )}
          {actions &&
            store.appId !== null &&
            (confirm === 'detach' ? (
              <div className="space-y-2">
                <p className="text-[13px]">
                  Detach from {store.attachedTo}? The datastore and data stay
                  intact. Redeploy the app to remove the connection.
                </p>
                <div className="flex gap-2">
                  <Button
                    disabled={busy}
                    onClick={() =>
                      void run(
                        () => actions.onDetach(store.id),
                        `Detached ${store.name}`,
                      )
                    }
                  >
                    Confirm detach
                  </Button>
                  <Button
                    disabled={busy}
                    variant="ghost"
                    onClick={() => {
                      setConfirm(null);
                      setError('');
                    }}
                  >
                    Cancel
                  </Button>
                </div>
              </div>
            ) : (
              <Button
                variant="outline"
                size="sm"
                onClick={() => setConfirm('detach')}
              >
                Detach app
              </Button>
            ))}
        </Attachment>
        {error && confirm !== 'destroy' && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <DatastoreCrew store={store} onNavigate={onNavigate} />
        <Button
          variant="outline"
          onClick={() => onNavigate(`/datastores/${store.id}`)}
        >
          Open datastore <ArrowRight aria-hidden="true" />
        </Button>
        {actions &&
          store.appId === null &&
          (external || store.provisioned || store.phase === 'FAILED') &&
          (confirm === 'destroy' ? (
            <div className="space-y-3 rounded-xl border border-destructive/40 p-3">
              <p className="text-[13px]">
                {external
                  ? 'Remove this external connection from kthx. Its data stays with the provider.'
                  : `Destroy ${store.name} on ${store.target}? This can permanently delete its data.`}
              </p>
              <Field
                label={`Type ${store.name} to confirm`}
                name="confirm-datastore"
                value={typed}
                disabled={busy}
                onChange={(event) => setTyped(event.target.value)}
              />
              {error && (
                <p role="alert" className="text-sm text-destructive">
                  {error}
                </p>
              )}
              <div className="flex gap-2">
                <Button
                  variant="destructive"
                  disabled={busy || typed !== store.name}
                  onClick={() =>
                    void run(
                      () => actions.onDestroy(store.id),
                      `Removed ${store.name}`,
                    )
                  }
                >
                  {external ? 'Confirm removal' : 'Confirm destruction'}
                </Button>
                <Button
                  variant="ghost"
                  disabled={busy}
                  onClick={() => {
                    setTyped('');
                    setConfirm(null);
                    setError('');
                  }}
                >
                  Cancel
                </Button>
              </div>
            </div>
          ) : (
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              className="self-start text-destructive"
              onClick={() => {
                setConfirm('destroy');
                setError('');
              }}
            >
              <Trash2 aria-hidden="true" />
              {external ? 'Remove connection' : 'Destroy datastore'}
            </Button>
          ))}
      </div>
    </>
  );
}
