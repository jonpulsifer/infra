import type {
  Prerequisite,
  PrerequisiteResult,
} from '../../../domain/capabilities.ts';
import type { SurfaceProbe } from '../../../domain/vessel.ts';
import type { CloudResponse } from './http.ts';

export const CLOUD_PREREQUISITES = [
  'PLATFORM_API',
  'OIDC_FEDERATION',
  'VESSEL',
] as const satisfies readonly Prerequisite[];

export interface CloudChecklistSubject {
  readonly project: string;
  readonly service: string;
  readonly scope: string;
}

const SERVICE_DISABLED = 'SERVICE_DISABLED';

export function cloudChecklist(
  probe: CloudResponse<unknown>,
  subject: CloudChecklistSubject,
): readonly PrerequisiteResult[] {
  if (probe.ok) return CLOUD_PREREQUISITES.map((name) => ({ name, met: true }));

  if (probe.kind === 'transport') {
    return allUnmet(
      CLOUD_PREREQUISITES,
      `${subject.service} could not be reached: ${probe.message}`,
    );
  }

  const disabled =
    probe.reason === SERVICE_DISABLED || probe.body.includes(SERVICE_DISABLED);
  if (disabled) {
    const consumer =
      probe.consumer !== null && probe.consumer !== subject.project
        ? probe.consumer
        : undefined;
    return checklist(CLOUD_PREREQUISITES, {
      PLATFORM_API: {
        met: false,
        assessed: true,
        detail: `the ${subject.service} API is not enabled on ${disabledProject(probe.consumer, subject)}`,
        ...(consumer === undefined ? {} : { consumer }),
      },
      OIDC_FEDERATION: notAssessed(subject.service),
      VESSEL: notAssessed(subject.service),
    });
  }

  if (probe.status === 401 || probe.status === 403) {
    return checklist(CLOUD_PREREQUISITES, {
      PLATFORM_API: { met: true },
      OIDC_FEDERATION: {
        met: false,
        assessed: true,
        detail: `the federated identity may not act on ${subject.scope}: ${probe.message}`,
      },
      VESSEL: notAssessed(subject.service),
    });
  }

  if (probe.status === 404) {
    return checklist(CLOUD_PREREQUISITES, {
      PLATFORM_API: { met: true },
      OIDC_FEDERATION: notAssessed(subject.service),
      VESSEL: {
        met: false,
        assessed: true,
        detail: `${subject.scope} does not exist, and kthx never creates a vessel (§14)`,
      },
    });
  }

  return allUnmet(
    CLOUD_PREREQUISITES,
    `${subject.service} answered ${probe.status}: ${probe.message}`,
  );
}

export function cloudSurfaceProbe(
  probe: CloudResponse<unknown>,
  subject: CloudChecklistSubject,
): SurfaceProbe {
  if (probe.ok) return { kind: 'carried' };
  if (probe.kind === 'transport') {
    return {
      kind: 'undetermined',
      detail: `${subject.service} could not be reached: ${probe.message}`,
    };
  }
  if (
    probe.reason === SERVICE_DISABLED ||
    probe.body.includes(SERVICE_DISABLED)
  ) {
    if (probe.consumer !== null && probe.consumer !== subject.project) {
      return {
        kind: 'undetermined',
        detail: `the ${subject.service} API is not enabled on ${probe.consumer}, the project this installation’s calls bill to — nothing was established about ${subject.project}`,
      };
    }
    return {
      kind: 'absent',
      detail: `the ${subject.service} API is not enabled on ${subject.project}, so it carries no ${subject.service} surface`,
    };
  }
  return {
    kind: 'undetermined',
    detail: `${subject.service} answered ${probe.status}: ${probe.message}`,
  };
}

const TOKEN_PREREQUISITES = [
  'PLATFORM_API',
  'API_TOKEN',
  'VESSEL',
] as const satisfies readonly Prerequisite[];

export interface TokenChecklistSubject {
  readonly service: string;
  readonly vessel: string;
  readonly noun: string;
}

export function tokenChecklist(
  probe: CloudResponse<unknown>,
  subject: TokenChecklistSubject,
): readonly PrerequisiteResult[] {
  if (probe.ok) return TOKEN_PREREQUISITES.map((name) => ({ name, met: true }));
  if (probe.kind === 'transport') {
    return allUnmet(
      TOKEN_PREREQUISITES,
      `${subject.service} could not be reached: ${probe.message}`,
    );
  }
  if (probe.status === 401 || probe.status === 403) {
    return checklist(TOKEN_PREREQUISITES, {
      PLATFORM_API: { met: true },
      API_TOKEN: {
        met: false,
        assessed: true,
        detail: `this installation's ${subject.service} token may not act on ${subject.vessel}: ${probe.message}`,
      },
      VESSEL: notAssessed(subject.service),
    });
  }
  if (probe.status === 404) {
    return checklist(TOKEN_PREREQUISITES, {
      PLATFORM_API: { met: true },
      API_TOKEN: { met: true },
      VESSEL: {
        met: false,
        assessed: true,
        detail: `the ${subject.noun} ${subject.vessel} does not exist, and kthx never creates a vessel (§14)`,
      },
    });
  }
  return allUnmet(
    TOKEN_PREREQUISITES,
    `${subject.service} answered ${probe.status}: ${probe.message}`,
  );
}

export function tokenSurfaceProbe(
  probe: CloudResponse<unknown>,
  subject: TokenChecklistSubject,
): SurfaceProbe {
  if (probe.ok) return { kind: 'carried' };
  return {
    kind: 'undetermined',
    detail:
      probe.kind === 'transport'
        ? `${subject.service} could not be reached: ${probe.message}`
        : `${subject.service} answered ${probe.status} for ${subject.vessel}: ${probe.message}`,
  };
}

function disabledProject(
  consumer: string | null,
  subject: CloudChecklistSubject,
): string {
  if (consumer === null || consumer === subject.project) {
    return subject.project;
  }
  return `${consumer} — the project this installation’s calls bill to, not ${subject.project}`;
}

function allUnmet(
  names: readonly Prerequisite[],
  detail: string,
): readonly PrerequisiteResult[] {
  return names.map((name) => ({
    name,
    met: false,
    assessed: false,
    detail,
  }));
}

function notAssessed(service: string): Unmet {
  return {
    met: false,
    assessed: false,
    detail: `not assessed: the ${service} probe did not get far enough to check this`,
  };
}

type Unmet = {
  readonly met: false;
  readonly assessed: boolean;
  readonly detail: string;
  readonly consumer?: string;
};

function checklist<Name extends Prerequisite>(
  names: readonly Name[],
  answers: Record<Name, { met: true } | Unmet>,
): readonly PrerequisiteResult[] {
  return names.map((name) => {
    const answer: { met: true } | Unmet = answers[name];
    return { name, ...answer };
  });
}
