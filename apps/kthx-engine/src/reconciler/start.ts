import type { SQL } from 'bun';
import { createAdapterRegistry } from '../adapters/registry.ts';
import type { AdapterRegistry, Clock } from '../commands/types.ts';
import { systemClock } from '../commands/types.ts';
import type { InstallationManifest } from '../config/manifest.schema.ts';
import {
  currentInstallation,
  loadInstallation,
} from '../config/manifest-store.ts';
import { createClient, createDb } from '../db/client.ts';
import { enrichInstallationFromConnectors } from './connector-loop.ts';
import { type ReconcilerProcessEvent, runReconciler } from './process.ts';
import { restoreDeclaredTargetConnections } from './target-loop.ts';

type Env = Record<string, string | undefined>;

export interface StartReconcilerOptions {
  readonly signal: AbortSignal;
  readonly env?: Env;
  readonly client?: SQL;
  readonly clock?: Clock;
  readonly createAdapters?: (manifest: InstallationManifest) => AdapterRegistry;
  readonly onStarted?: (manifest: InstallationManifest) => void;
  readonly onEvent?: (event: ReconcilerProcessEvent) => void;
  readonly manifestIntervalMs?: number;
}

import { initTelemetry } from '../telemetry/index.ts';

export async function startReconciler(
  options: StartReconcilerOptions,
): Promise<void> {
  const env = options.env ?? Bun.env;
  initTelemetry('reconciler');

  const ownedClient = options.client === undefined;
  const client = options.client ?? createClient(env);

  try {
    const db = createDb(client);
    const clock = options.clock ?? systemClock;
    const assemble = (manifest: InstallationManifest) => ({
      manifest,
      adapters:
        options.createAdapters?.(manifest) ??
        createAdapterRegistry({ manifest, env, db, clock }),
    });

    const loaded = await loadInstallation(db, env);
    let lastBaseManifest = loaded.manifest;
    let current = assemble(loaded.manifest);
    const enriched = await enrichInstallationFromConnectors(
      current.manifest,
      loaded.policy,
      current.adapters,
      db,
    );
    if (!Bun.deepEquals(enriched, current.manifest, true)) {
      current = assemble(enriched);
    }

    await restoreDeclaredTargetConnections(
      { db, adapters: current.adapters, clock },
      current.manifest,
    );
    options.onStarted?.(current.manifest);

    await runReconciler(
      {
        db,
        clock,
        get manifest() {
          return current.manifest;
        },
        get adapters() {
          return current.adapters;
        },
        refresh: async () => {
          const next = await currentInstallation(db, env);
          if (next === null) return;
          if (Bun.deepEquals(next.manifest, lastBaseManifest, true)) return;
          lastBaseManifest = next.manifest;
          const refreshed = await enrichInstallationFromConnectors(
            next.manifest,
            next.policy,
            current.adapters,
            db,
          );
          if (Bun.deepEquals(refreshed, current.manifest, true)) return;
          current = assemble(refreshed);
        },
      },
      {
        signal: options.signal,
        ...(options.onEvent ? { onEvent: options.onEvent } : {}),
        ...(options.manifestIntervalMs === undefined
          ? {}
          : { manifestIntervalMs: options.manifestIntervalMs }),
      },
    );
  } finally {
    if (ownedClient) await client.close();
  }
}
