import { z } from 'zod';
import type { Auth, ComponentKind, Reach } from './desired-state.ts';
import { digestSchema } from './digest.ts';

export const ENTRIES = [
  {
    id: 'repo',
    label: 'GitHub repository',
    note: 'Deploy a directory from a repository',
  },
  {
    id: 'upload',
    label: 'Upload an archive',
    note: 'ZIP or tarball, built the same way',
  },
] as const;

export const componentKind = z.enum(['service', 'website', 'job']);
export const reach = z.enum(['none', 'private', 'public']);
export const auth = z.enum(['none', 'proxy']);
const entry = z.enum(['service', 'website', 'upload', 'repo', 'discover']);

export const appNameSchema = z
  .string()
  .trim()
  .min(1, 'the App needs a name')
  .max(63, 'at most 63 characters')
  .regex(
    /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/,
    'must be lowercase letters, digits and hyphens',
  );

export const componentNameSchema = z
  .string()
  .min(1, 'the Component needs a name');

const source = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('repo'),
      repo: z.string(),
      url: z.union([z.url(), z.literal('')]),
      subpath: z.string().min(1),
      connect: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('archive'),
      filename: z.string().min(1),
      digest: digestSchema,
      location: z.string().min(1).nullable().optional(),
      contents: z.enum(['artifact', 'source']).optional(),
      subpath: z.string().min(1).optional(),
    })
    .strict(),
]);

const detection = z
  .object({
    kind: componentKind,
    reason: z.string().min(1),
    available: z.array(componentKind),
    unavailable: z.partialRecord(componentKind, z.string().min(1)),
    scope: z.string().min(1).optional(),
  })
  .strict();

const vessel = z
  .object({
    name: z.string().min(1),
    ready: z.boolean(),
    note: z.string().min(1),
  })
  .strict();

const configKey = z
  .object({
    name: z.string().min(1),
    supplied: z.boolean(),
  })
  .strict();

export const creationDraftSchema = z
  .object({
    entry,
    source,
    appName: appNameSchema,
    componentName: componentNameSchema,
    detection,
    kind: componentKind,
    vessel,
    targetId: z.string(),
    reach,
    auth,
    config: z.array(configKey),
    stashed: source.optional(),
    appNameByOperator: z.boolean().optional(),
    scopeByOperator: z.boolean().optional(),
  })
  .strict();

const storedDraftSchema = z.object(creationDraftSchema.shape);

export function storedDraft(draft: Draft): Draft {
  const parsed = storedDraftSchema.safeParse(draft);
  return parsed.success ? (parsed.data as Draft) : draft;
}

export type Draft = z.infer<typeof creationDraftSchema>;
export type EntryId = Draft['entry'];
export type DraftSource = Draft['source'];
export type Detection = Draft['detection'];
export type Vessel = Draft['vessel'];
export type DraftConfigKey = Draft['config'][number];

export type DraftAction =
  | { type: 'entry'; entry: EntryId }
  | { type: 'field'; field: 'appName' | 'componentName'; value: string }
  | { type: 'kind'; kind: ComponentKind }
  | { type: 'target'; targetId: string }
  | { type: 'reach'; reach: Reach }
  | { type: 'auth'; auth: Auth }
  | { type: 'repo'; fullName: string; url: string; connect?: boolean }
  | { type: 'subpath'; subpath: string; settled?: boolean }
  | {
      type: 'detect';
      scope: string;
      kind: ComponentKind;
      reason: string;
      unavailable: Readonly<Partial<Record<ComponentKind, string>>>;
    }
  | {
      type: 'archive';
      filename: string;
      digest: string;
      location?: string | null;
      contents?: 'artifact' | 'source';
    };

export const CREATION_BLOCKER_CODES = [
  'VESSEL_UNAVAILABLE',
  'TARGET_UNAVAILABLE',
  'CONFIG_INCOMPLETE',
  'REPOSITORY_UNAVAILABLE',
  'SOURCE_UNAVAILABLE',
  'BUILD_ROUTE_UNAVAILABLE',
] as const;

export type CreationBlockerCode = (typeof CREATION_BLOCKER_CODES)[number];

export interface Blocker {
  readonly code: CreationBlockerCode;
  readonly title: string;
  readonly remediation: string;
}

export interface CreationDraftView {
  readonly id: string;
  readonly revision: number;
  readonly draft: Draft;
  readonly blockers: readonly Blocker[];
  readonly ready: boolean;
}

function openingDetection(): Detection {
  return {
    kind: 'service',
    reason:
      'the default is a long-running service until detection says otherwise',
    available: ['service', 'website', 'job'],
    unavailable: {},
  };
}

export function initialCreationDraft(input: {
  readonly targetId: string | null;
  readonly vessel: string;
}): Draft {
  return {
    entry: 'repo',
    source: blankSource('repo'),
    appName: 'app',
    componentName: 'web',
    detection: openingDetection(),
    kind: 'service',
    vessel: {
      name: input.vessel,
      ready: true,
      note: 'the installation home vessel',
    },
    targetId: input.targetId ?? '',
    reach: OPENING_REACH,
    auth: OPENING_AUTH,
    config: [],
  };
}

export const OPENING_REACH: Reach = 'private';
export const OPENING_AUTH: Auth = 'proxy';

function emptyArchive(): DraftSource {
  return {
    kind: 'archive',
    filename: 'upload.zip',
    digest: `sha256:${'0'.repeat(64)}`,
    location: null,
    contents: 'source',
    subpath: '.',
  };
}

function sourceKindFor(entry: EntryId): DraftSource['kind'] | null {
  if (entry === 'upload') return 'archive';
  return entry === 'repo' || entry === 'discover' ? 'repo' : null;
}

function blankSource(kind: DraftSource['kind']): DraftSource {
  return kind === 'archive'
    ? emptyArchive()
    : { kind: 'repo', repo: '', url: '', subpath: '.' };
}

export function draftReducer(draft: Draft, action: DraftAction): Draft {
  switch (action.type) {
    case 'entry': {
      const named =
        action.entry === 'service' || action.entry === 'website'
          ? action.entry
          : null;
      const kind =
        named !== null && draft.detection.unavailable[named] === undefined
          ? named
          : draft.kind;
      const wanted = sourceKindFor(action.entry);
      if (wanted === null || wanted === draft.source.kind) {
        return { ...draft, entry: action.entry, kind };
      }
      return {
        ...draft,
        entry: action.entry,
        kind,
        source:
          draft.stashed?.kind === wanted ? draft.stashed : blankSource(wanted),
        stashed: draft.source,
      };
    }
    case 'field':
      return {
        ...draft,
        [action.field]: action.value,
        ...(action.field === 'appName' ? { appNameByOperator: true } : {}),
      };
    case 'kind':
      return { ...draft, kind: action.kind };
    case 'target':
      return { ...draft, targetId: action.targetId };
    case 'reach':
      return {
        ...draft,
        reach: action.reach,
        ...(action.reach === 'none' ? { auth: 'none' as const } : {}),
      };
    case 'auth':
      return { ...draft, auth: action.auth };
    case 'detect': {
      const available = (['service', 'website', 'job'] as const).filter(
        (kind) => action.unavailable[kind] === undefined,
      );
      return {
        ...draft,
        kind: action.kind,
        detection: {
          kind: action.kind,
          reason: action.reason,
          available,
          unavailable: action.unavailable,
          scope: action.scope,
        },
        componentName:
          action.scope === '.'
            ? draft.componentName
            : (action.scope.split('/').pop() ?? draft.componentName),
        source:
          draft.source.kind === 'repo'
            ? { ...draft.source, subpath: action.scope }
            : draft.source,
      };
    }
    case 'repo': {
      const name = action.fullName.split('/').pop() ?? action.fullName;
      return {
        ...draft,
        source: {
          kind: 'repo',
          repo: action.fullName,
          url: action.url,
          subpath: '.',
          ...(action.connect === true ? { connect: true as const } : {}),
        },
        appName: draft.appNameByOperator ? draft.appName : name,
        scopeByOperator: undefined,
        detection: openingDetection(),
      };
    }
    case 'subpath':
      return draft.source.kind === 'repo'
        ? {
            ...draft,
            source: { ...draft.source, subpath: action.subpath },
            ...(action.settled === true ? { scopeByOperator: true } : {}),
          }
        : draft;
    case 'archive':
      return {
        ...draft,
        entry: 'upload',
        source: {
          kind: 'archive',
          filename: action.filename,
          digest: action.digest,
          location:
            action.location ??
            (draft.source.kind === 'archive' ? draft.source.location : null),
          contents:
            action.contents ??
            (draft.source.kind === 'archive'
              ? draft.source.contents
              : 'source'),
          subpath: draft.source.kind === 'archive' ? draft.source.subpath : '.',
        },
      };
  }
}

export function blockersFor(
  draft: Draft,
  candidateTargetIds: readonly string[],
): readonly Blocker[] {
  const blockers: Blocker[] = [];

  if (!draft.vessel.ready) {
    blockers.push({
      code: 'VESSEL_UNAVAILABLE',
      title: `${draft.vessel.name} is not ready to take an App yet.`,
      remediation:
        'Vessels are pre-provisioned through Terraform and adopted by Atlantis. Creation waits for that merge; the draft is kept.',
    });
  }

  if (!candidateTargetIds.includes(draft.targetId)) {
    blockers.push({
      code: 'TARGET_UNAVAILABLE',
      title: 'Nothing chosen can run this App.',
      remediation:
        'Open \u201cWhere it runs\u201d and pick one of the places listed as able to run it. Each one that cannot says why.',
    });
  }

  if (draft.source.kind === 'repo' && draft.source.repo === '') {
    blockers.push({
      code: 'SOURCE_UNAVAILABLE',
      title: 'No repository is chosen.',
      remediation:
        'Pick one above. Every repository the GitHub App installation grants is listed, whether kthx has connected it or not.',
    });
  }

  const missing = draft.config.filter((key) => !key.supplied);
  if (missing.length > 0) {
    blockers.push({
      code: 'CONFIG_INCOMPLETE',
      title: `${missing.length} configuration key${missing.length === 1 ? '' : 's'} still needs a value.`,
      remediation: `Supply ${missing.map((key) => key.name).join(', ')} from the App's Config screen once it exists. Values are write-only once stored, so they cannot be filled in later from here.`,
    });
  }

  if (draft.source.kind === 'archive' && !draft.source.location) {
    blockers.push({
      code: 'SOURCE_UNAVAILABLE',
      title: `${draft.source.filename} has not been staged.`,
      remediation:
        'Finish the upload before deploying. The draft is kept while it is incomplete.',
    });
  }

  return blockers;
}
