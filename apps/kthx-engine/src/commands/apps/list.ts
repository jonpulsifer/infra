import { z } from 'zod';
import { artifactSummary } from '../../domain/artifact-name.ts';
import { elapsedSince } from '../../domain/elapsed.ts';
import { type Command, type CommandContext, ok } from '../types.ts';
import type { AppListItem, DeployPhase } from '../views.ts';

const SEVERITY = {
  FAILED: 0,
  PENDING: 1,
  APPLYING: 2,
  WAITING: 3,
  LIVE: 4,
} as const satisfies Record<DeployPhase, number>;

export const listAppsInput = z.object({});
export type ListAppsInput = z.infer<typeof listAppsInput>;

export const listApps: Command<
  ListAppsInput,
  { apps: readonly AppListItem[] }
> = async (_input, context) => ok({ apps: await appListItems(context) });

export async function appListItems(
  context: CommandContext,
): Promise<AppListItem[]> {
  const allApps = await context.db.query.apps.findMany({
    orderBy: (apps, { desc }) => [desc(apps.createdAt)],
    with: {
      repository: true,
      components: {
        with: {
          deploys: {
            orderBy: (deploys, { desc }) => [desc(deploys.createdAt)],
            limit: 1,
            with: {
              target: { with: { vessel: true } },
              build: true,
            },
          },
          placedTarget: { with: { vessel: true } },
        },
      },
    },
  });

  const now = context.clock.now();

  return allApps.map((app) => {
    let source = 'archive';
    if (app.sourceKind === 'repo') {
      if (app.repository) {
        source = app.repository.fullName;
        if (app.sourceRepoSubpath) {
          source += `/${app.sourceRepoSubpath}`;
        }
      } else if (app.sourceRepoUrl) {
        try {
          const url = new URL(app.sourceRepoUrl);
          source = url.pathname.slice(1).replace(/\.git$/, '');
        } catch {
          source = app.sourceRepoUrl;
        }
      }
    }

    const ranked = app.components.map((component) => ({
      component,
      deploy: component.deploys[0],
      phase: (component.deploys[0]?.phase ?? 'PENDING') as DeployPhase,
      faulty: component.deploys[0]?.faultyAt != null,
    }));
    const severity = (row: (typeof ranked)[number]) =>
      row.faulty ? SEVERITY.FAILED : SEVERITY[row.phase];
    const worst = ranked.reduce<(typeof ranked)[number] | undefined>(
      (chosen, candidate) =>
        chosen === undefined || severity(candidate) < severity(chosen)
          ? candidate
          : chosen,
      undefined,
    );

    const comp = worst?.component;
    const deploy = worst?.deploy;
    const target = deploy?.target;
    const placed = deploy === undefined ? comp?.placedTarget : undefined;

    return {
      id: app.id,
      name: app.name,
      placedVesselIds: [
        ...new Set(
          app.components.flatMap(({ placedTarget }) =>
            placedTarget ? [placedTarget.vesselId] : [],
          ),
        ),
      ],
      vessel: target?.vessel.name ?? placed?.vessel.name ?? '',
      source,
      kind: comp?.kind ?? 'service',
      phase: worst?.phase ?? 'PENDING',
      target:
        target?.adapter ??
        (placed == null ? 'none' : `${placed.adapter} (awaiting first deploy)`),
      url: deploy?.url ?? '',
      urlLive: deploy?.phase === 'LIVE' && !worst?.faulty,
      faulty: worst?.faulty ?? false,
      componentCount: app.components.length,
      failing: ranked.filter((row) => row.phase === 'FAILED' || row.faulty)
        .length,
      ...(deploy === undefined
        ? {}
        : {
            commit: deploy.build.commit,
            commitMessage: deploy.build.commitMessage,
            when: elapsedSince(deploy.createdAt, now),
            at: deploy.createdAt.toISOString(),
            deployId: deploy.id,
          }),
      artifact: artifactSummary(deploy?.build),
    } satisfies AppListItem;
  });
}
