import type { BuildLevel } from '../adapters/build/contract.ts';

export const DEFAULT_MINIMUM_BUILD_LEVEL: BuildLevel = 2;

export interface BuildRouteProfile {
  readonly name: string;
  readonly level: BuildLevel;
}

export interface BuildRouteDemand {
  readonly minimumLevel?: BuildLevel | null;
  readonly routes?: readonly string[] | null;
}

export const BUILD_ROUTE_REFUSALS = ['below-minimum', 'not-admitted'] as const;

export type BuildRouteRefusal =
  | {
      readonly kind: (typeof BUILD_ROUTE_REFUSALS)[0];
      readonly required: BuildLevel;
    }
  | { readonly kind: (typeof BUILD_ROUTE_REFUSALS)[1] };

export interface BuildRouteCandidate {
  readonly route: string;
  readonly level: BuildLevel;
  readonly eligible: boolean;
  readonly reason: string;
  readonly refusal?: BuildRouteRefusal;
}

function sentence(refusal: BuildRouteRefusal, level: BuildLevel): string {
  return refusal.kind === 'below-minimum'
    ? `this route guarantees SLSA Build Level ${level} and this Target requires at least L${refusal.required}`
    : 'this Target does not admit this route';
}

export function buildRouteCandidates(
  routes: readonly BuildRouteProfile[],
  demand: BuildRouteDemand = {},
): BuildRouteCandidate[] {
  const required = demand.minimumLevel ?? DEFAULT_MINIMUM_BUILD_LEVEL;
  const admitted = demand.routes == null ? null : new Set(demand.routes);

  return routes.map((route) => {
    const refusal: BuildRouteRefusal | null =
      admitted !== null && !admitted.has(route.name)
        ? { kind: 'not-admitted' }
        : route.level < required
          ? { kind: 'below-minimum', required }
          : null;

    return refusal === null
      ? { route: route.name, level: route.level, eligible: true, reason: '' }
      : {
          route: route.name,
          level: route.level,
          eligible: false,
          reason: sentence(refusal, route.level),
          refusal,
        };
  });
}

export interface BuildRouteSelection {
  readonly route: string | null;
  readonly candidates: readonly BuildRouteCandidate[];
}

export function selectBuildRoute(
  routes: readonly BuildRouteProfile[],
  demand: BuildRouteDemand = {},
  isAvailable: (routeName: string) => boolean = () => true,
): BuildRouteSelection {
  const candidates = buildRouteCandidates(routes, demand);
  return {
    route:
      candidates.find(
        (candidate) => candidate.eligible && isAvailable(candidate.route),
      )?.route ?? null,
    candidates,
  };
}
