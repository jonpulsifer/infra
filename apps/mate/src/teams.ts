import { isDeepStrictEqual } from 'node:util';
import type { SQL } from 'bun';
import { z } from 'zod';
import type { Profile } from './profiles.ts';
import { SCOPED_MEMORY_MAX } from './scoped-memory.ts';
import {
  enabledSubagentRoles,
  validateSubagentDelegation,
} from './subagent-roles.ts';
import { TeamStore } from './team-store.ts';

const HISTORY_LIMIT = 20;
const PROPOSAL_LIMIT = 20;
const Id = z.string().regex(/^[a-z][a-z0-9-]{0,30}$/);
const Revision = z.number().int().nonnegative();
const text = (limit: number) =>
  z
    .string()
    .trim()
    .max(limit)
    .refine((s) => !s.includes('\0'));
const Actor = text(256).min(1);
const Kind = z.enum(['draft', 'published']);
const Definition = z
  .strictObject({
    id: Id,
    name: text(80).min(1),
    description: text(1000),
    coordinator: Id,
    members: z
      .array(Id)
      .max(32)
      .refine(
        (ids) => new Set(ids).size === ids.length,
        'Choose distinct members.',
      ),
    delegationFlow: text(4000),
  })
  .refine(
    ({ members, coordinator }) => !members.includes(coordinator),
    'The coordinator cannot also be a member.',
  );
export type TeamDefinition = z.infer<typeof Definition>;
const stamp = {
  revision: Revision,
  actor: Actor,
  at: z.number().int().nonnegative(),
};
const RecordSchema = z.strictObject({
  id: Id,
  revision: Revision.positive(),
  live: Definition.nullable(),
  history: z
    .array(z.strictObject({ ...stamp, kind: Kind, definition: Definition }))
    .min(1)
    .max(HISTORY_LIMIT),
});
export type TeamRecord = z.infer<typeof RecordSchema>;
const Note = text(SCOPED_MEMORY_MAX);
const MemorySchema = z.strictObject({
  text: Note,
  revision: Revision,
  proposals: z
    .array(z.strictObject({ ...stamp, id: z.uuid(), text: Note }))
    .max(PROPOSAL_LIMIT),
  history: z.array(z.strictObject({ ...stamp, text: Note })).max(HISTORY_LIMIT),
});
type TeamMemory = z.infer<typeof MemorySchema>;
const Preview = z.strictObject({ definition: Definition });
const Save = Preview.extend({ expectedRevision: Revision, kind: Kind });
const Review = z.strictObject({
  id: z.uuid(),
  decision: z.enum(['approve', 'reject']),
  expectedRevision: Revision,
});

class TeamError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) {
    const issue = result.error.issues[0]!;
    throw new TeamError(
      400,
      `${issue.path.join('.') || 'Request'}: ${issue.message}`,
    );
  }
  return result.data;
}

function record(id: string, value: string): TeamRecord {
  const team = RecordSchema.parse(JSON.parse(value));
  if (
    team.id !== id ||
    (team.live && team.live.id !== id) ||
    team.history.some(({ definition }) => definition.id !== id)
  )
    throw new Error('Invalid saved Team ID');
  return team;
}

function memory(value?: string): TeamMemory {
  return value === undefined
    ? { text: '', revision: 0, proposals: [], history: [] }
    : MemorySchema.parse(JSON.parse(value));
}

function checkRevision(expected: number, current: number) {
  if (expected !== current)
    throw new TeamError(
      409,
      'Revision is stale. Reload and review the latest changes.',
    );
}

export class TeamRegistry {
  private readonly store: TeamStore;
  private readonly records = new Map<string, TeamRecord>();

  constructor(
    sql: SQL | null,
    private readonly profiles: ReadonlyMap<string, Profile>,
    private readonly onPublish: () => void,
  ) {
    this.store = new TeamStore(sql);
  }

  async load(): Promise<void> {
    await this.store.initialize();
    await this.refresh();
  }

  published(): readonly TeamDefinition[] {
    return structuredClone(
      [...this.records.values()].flatMap(({ live }) => live ?? []),
    );
  }

  private remember(teams: TeamRecord[]) {
    let published = false;
    for (const team of teams) {
      const previous = this.records.get(team.id);
      if (previous && previous.revision >= team.revision) continue;
      this.records.set(team.id, team);
      if (
        team.history[0]?.kind === 'published' ||
        (team.live && !isDeepStrictEqual(previous?.live, team.live))
      )
        published = true;
    }
    if (published) this.onPublish();
  }

  private async refresh() {
    const rows = await this.store.configurations();
    this.remember(rows.map(({ id, value }) => record(id, value)));
  }

  async list(): Promise<TeamRecord[]> {
    await this.refresh();
    return structuredClone(
      [...this.records.values()].sort((a, b) => a.id.localeCompare(b.id)),
    );
  }

  private namedAgent(id: string): Profile {
    const profile = this.profiles.get(id);
    if (
      profile?.id !== id ||
      profile.mode !== 'interactive' ||
      profile.personalChat
    )
      throw new TeamError(
        400,
        `Choose a named interactive agent instead of ${id}.`,
      );
    return profile;
  }

  preview(id: string, definition: TeamDefinition): string[] {
    if (definition.id !== id)
      throw new TeamError(400, 'Team IDs do not match.');
    const parentProfile = this.namedAgent(definition.coordinator);
    const roles = enabledSubagentRoles(parentProfile);
    if (!roles.length)
      throw new TeamError(
        400,
        'The coordinator needs an enabled delegation role.',
      );
    for (const member of definition.members) {
      const agentProfile = this.namedAgent(member);
      const denials = roles.map(({ roleSpec }) =>
        validateSubagentDelegation({ parentProfile, roleSpec, agentProfile }),
      );
      if (!denials.includes(null))
        throw new TeamError(400, `Cannot delegate to ${member}: ${denials[0]}`);
    }
    const warnings: string[] = [];
    if (!definition.members.length)
      warnings.push('The coordinator has no Team members to delegate to.');
    if (!definition.delegationFlow)
      warnings.push('No Team delegation instructions are set.');
    return warnings;
  }

  async save(id: string, input: unknown, actor: string): Promise<TeamRecord> {
    const { definition, expectedRevision, kind } = parse(Save, input);
    const author = parse(Actor, actor);
    const team = await this.store.change('configuration', id, (value) => {
      const previous = value === undefined ? null : record(id, value);
      checkRevision(expectedRevision, previous?.revision ?? 0);
      this.preview(id, definition);
      const revision = expectedRevision + 1;
      const version = {
        revision,
        kind,
        at: Date.now(),
        actor: author,
        definition,
      };
      return {
        id,
        revision,
        live: kind === 'published' ? definition : (previous?.live ?? null),
        history: [version, ...(previous?.history ?? [])].slice(
          0,
          HISTORY_LIMIT,
        ),
      };
    });
    this.remember([team]);
    return structuredClone(team);
  }

  private requirePublished(id: string) {
    if (!this.records.get(id)?.live)
      throw new TeamError(404, 'Published Team not found.');
  }

  async inspectMemory(id: string): Promise<TeamMemory> {
    this.requirePublished(id);
    return memory(await this.store.memory(id));
  }

  async readMemory(id: string): Promise<{ text: string; revision: number }> {
    const { text, revision } = await this.inspectMemory(id);
    return { text, revision };
  }

  async proposeMemory(
    id: string,
    text: string,
    expectedRevision: number,
    actor: string,
  ): Promise<void> {
    this.requirePublished(id);
    const proposal = {
      id: crypto.randomUUID(),
      text: parse(Note, text),
      revision: parse(Revision, expectedRevision),
      actor: parse(Actor, actor),
      at: Date.now(),
    };
    await this.store.change('memory', id, (value) => {
      const current = memory(value);
      checkRevision(proposal.revision, current.revision);
      if (current.proposals.length >= PROPOSAL_LIMIT)
        throw new TeamError(409, 'Review pending proposals first.');
      current.proposals.unshift(proposal);
      return current;
    });
  }

  async reviewMemory(
    id: string,
    input: unknown,
    actor: string,
  ): Promise<TeamMemory> {
    this.requirePublished(id);
    const review = parse(Review, input);
    const author = parse(Actor, actor);
    return this.store.change('memory', id, (value) => {
      const current = memory(value);
      checkRevision(review.expectedRevision, current.revision);
      const proposal = current.proposals.find((item) => item.id === review.id);
      if (!proposal || proposal.revision !== current.revision)
        throw new TeamError(409, 'The proposal is no longer current.');
      if (review.decision === 'reject') {
        current.proposals = current.proposals.filter(
          (item) => item.id !== review.id,
        );
        return current;
      }
      const revision = current.revision + 1;
      const entry = {
        text: proposal.text,
        revision,
        actor: author,
        at: Date.now(),
      };
      return {
        text: proposal.text,
        revision,
        proposals: [],
        history: [entry, ...current.history].slice(0, HISTORY_LIMIT),
      };
    });
  }
}

function reply(value: unknown, status = 200) {
  return Response.json(value, {
    status,
    headers: { 'Cache-Control': 'no-store' },
  });
}

export async function teamRoute(
  request: Request,
  {
    registry,
    actor,
    superAdmin,
  }: { registry: TeamRegistry; actor: string; superAdmin: boolean },
): Promise<Response> {
  try {
    const { pathname, search } = new URL(request.url);
    const { method } = request;
    const path =
      /^\/api\/admin\/teams(?:\/([^/]+)(?:\/(preview|memory))?)?$/.exec(
        pathname,
      );
    if (!path) return reply({ error: 'Team route not found.' }, 404);
    const [, id, action] = path;
    if (action === 'memory' && !superAdmin)
      return reply({ error: 'Crew superadmin required.' }, 403);
    if (search) return reply({ error: 'Unexpected query parameters.' }, 400);
    const unsupported = () => reply({ error: 'Unsupported method.' }, 405);
    if (!id)
      return method === 'GET'
        ? reply({ teams: await registry.list(), canReviewMemory: superAdmin })
        : unsupported();
    parse(Id, id);
    if (action === 'memory' && method === 'GET')
      return reply(await registry.inspectMemory(id));
    if (method !== (action ? 'POST' : 'PUT')) return unsupported();
    const input: unknown = await request.json().catch(() => null);
    if (action === 'preview')
      return reply({
        warnings: registry.preview(id, parse(Preview, input).definition),
      });
    if (action === 'memory')
      return reply(await registry.reviewMemory(id, input, actor));
    return reply({ team: await registry.save(id, input, actor) });
  } catch (error) {
    return error instanceof TeamError
      ? reply({ error: error.message }, error.status)
      : reply({ error: 'Team store unavailable.' }, 503);
  }
}
