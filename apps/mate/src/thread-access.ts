import type { Person } from './channel.ts';
import { isDiscordCall } from './discord-call.ts';
import {
  mayRun,
  type People,
  type PersonEntry,
  personalChatForSlot,
} from './people.ts';
import { type Profile, runProfile } from './profiles.ts';
import type { ThreadMemberRole, ThreadRow } from './thread-store.ts';
import type { WebArchive } from './web-archive.ts';
import type { WebStore } from './web-store.ts';

export function canRunThreadProfile(
  person: Person | undefined,
  declared: Profile | undefined,
  ceiling: Profile | undefined,
  activeTeam?: Profile,
  automation = false,
): boolean {
  if (!person || !declared || !mayRun(person, declared, ceiling, automation))
    return false;
  return (
    !activeTeam ||
    !!(
      declared.team &&
      activeTeam.team &&
      activeTeam.id === declared.id &&
      mayRun(person, activeTeam, ceiling, automation)
    )
  );
}

export function threadProfile(
  declared: Profile,
  person: Person | undefined,
  ceiling: Profile | undefined,
  row?: Pick<ThreadRow, 'automationId' | 'person'>,
): Profile | undefined {
  if (!declared.personalChat || row?.automationId)
    return runProfile(declared, row?.automationId);
  if (!person || (row && row.person !== person.id)) return;
  return personalChatForSlot(person, declared, ceiling);
}

export function sameThreadSession(
  expected: ThreadRow,
  current: ThreadRow,
): boolean {
  return (
    expected.key === current.key &&
    expected.ref.chat === current.ref.chat &&
    expected.sessionId === current.sessionId &&
    expected.createdAt === current.createdAt &&
    expected.person === current.person &&
    expected.profile === current.profile &&
    expected.automationId === current.automationId
  );
}

export interface ThreadAccess {
  readonly row: ThreadRow;
  readonly role: ThreadMemberRole;
  readonly isCall: boolean;
  readonly channelUserId?: string;
  readonly canDrive: boolean;
  readonly canReply: boolean;
  readonly canStop: boolean;
  readonly canManage: boolean;
  readonly authorize: (action: 'reply' | 'stop') => boolean;
}

interface AccessDeps {
  readonly people: People;
  readonly profiles?: ReadonlyMap<string, Profile>;
  readonly archive?: WebArchive;
  readonly discordCalls?: WebStore;
  readonly admin?: { isAdmin(person: PersonEntry): boolean };
  readonly subagents?: {
    activeTeamProfile?(row: ThreadRow): Profile | undefined;
  } | null;
}

export class ThreadAccessPolicy {
  constructor(private readonly deps: AccessDeps) {}

  canUseProfile(person: PersonEntry, row: ThreadRow): boolean {
    const current = this.deps.people.get(person.id);
    const declared = this.deps.profiles?.get(row.profile);
    if (
      !current ||
      !declared ||
      (!row.automationId && declared.mode !== 'interactive')
    )
      return false;
    const active = declared.team
      ? this.deps.subagents?.activeTeamProfile?.(row)
      : undefined;
    const allowed = (actor: PersonEntry) => {
      const ceiling = this.deps.profiles?.get(actor.profile);
      return (
        !!threadProfile(declared, actor, ceiling, row) &&
        canRunThreadProfile(
          actor,
          declared,
          ceiling,
          active,
          !!row.automationId,
        )
      );
    };
    return allowed(current) && (current === person || allowed(person));
  }

  web(
    person: PersonEntry,
    row: ThreadRow,
    membership?: { readonly role: ThreadMemberRole },
  ): ThreadAccess | null {
    if (row.ref.channel !== 'web') return null;
    const owner = row.person === person.id;
    const legacyRun = !row.automationId && row.profile === 'custodian';
    if (
      !owner &&
      !membership &&
      !legacyRun &&
      row.visibility !== 'household' &&
      row.visibility !== 'space'
    )
      return null;
    return this.decide(
      person,
      row,
      owner ? 'owner' : (membership?.role ?? 'editor'),
    );
  }

  async platform(
    person: PersonEntry,
    row: ThreadRow,
  ): Promise<ThreadAccess | null> {
    if (row.ref.channel === 'web') return null;
    const owned = isDiscordCall(row.ref)
      ? this.deps.discordCalls && row.person === person.id
      : await this.deps.archive?.owns(
          row,
          person.id,
          row.ref.channel === 'discord' ? person.discordId : person.slackId,
        );
    return owned ? this.decide(person, row, 'owner') : null;
  }

  private decide(
    person: PersonEntry,
    row: ThreadRow,
    requested: ThreadMemberRole,
  ): ThreadAccess {
    const { channel } = row.ref;
    const web = channel === 'web';
    const isCall = isDiscordCall(row.ref);
    const channelUserId = web
      ? person.id
      : channel === 'discord'
        ? person.discordId
        : person.slackId;
    const eligible = () =>
      !isCall &&
      !!channelUserId &&
      this.deps.people.onChannel(channel, channelUserId)?.id === person.id &&
      (!row.automationId ||
        (web &&
          row.person === person.id &&
          this.deps.admin?.isAdmin(person) === true)) &&
      this.canUseProfile(person, row);
    const driver = requested !== 'viewer' && eligible();
    const role = requested === 'editor' && !driver ? 'viewer' : requested;
    const hasSender = () => {
      if (web) return true;
      const archive = this.deps.archive;
      return (
        !!channelUserId &&
        !!(channel === 'slack' ? archive?.sendSlack : archive?.sendDiscord) &&
        (archive?.canSend?.(row, person.id, channelUserId) ?? true)
      );
    };
    const canStop = driver && !row.archived;
    const canReply = canStop && hasSender();
    const admin = this.deps.admin;
    return {
      row,
      role,
      isCall,
      channelUserId,
      canDrive: web ? driver : canReply,
      canReply,
      canStop,
      authorize: (action) =>
        eligible() &&
        !row.archived &&
        (action === 'stop' ? canStop : canReply && hasSender()),
      get canManage() {
        return (
          web && (row.person === person.id || admin?.isAdmin(person) === true)
        );
      },
    };
  }
}
