import type { Profile } from './profiles.ts';
import type { TeamDefinition } from './teams.ts';

export function teamAddress(id: string): string {
  return `team_${id}`;
}

export function chatAddress(id: string): string {
  return id.startsWith('team_') ? `team:${id.slice(5)}` : id;
}

export class ChatTargets {
  readonly profiles = new Map<string, Profile>();
  private readonly teams = new Map<
    string,
    { coordinator: Profile; target: Profile }
  >();

  sync(agents: ReadonlyMap<string, Profile>, live: readonly TeamDefinition[]) {
    const next = new Map(agents);
    for (const team of live) {
      const coordinator = agents.get(team.coordinator);
      if (
        coordinator?.mode !== 'interactive' ||
        coordinator.personalChat ||
        coordinator.team
      )
        continue;
      const id = teamAddress(team.id);
      const members = team.members.filter((member) => {
        const peer = agents.get(member);
        return (
          peer &&
          peer.mode === 'interactive' &&
          !peer.personalChat &&
          !peer.team &&
          peer !== coordinator &&
          (!coordinator.teammates || coordinator.teammates.includes(member))
        );
      });
      const flow = team.delegationFlow || coordinator.delegationFlow;
      const cached = this.teams.get(id);
      if (
        cached?.coordinator === coordinator &&
        cached.target.displayName === team.name &&
        cached.target.team?.description === team.description &&
        cached.target.delegationFlow === flow &&
        cached.target.teammates?.length === members.length &&
        cached.target.teammates.every((member, i) => members[i] === member)
      ) {
        next.set(id, cached.target);
        continue;
      }
      const target: Profile = {
        ...coordinator,
        id,
        team: {
          id: team.id,
          description: team.description,
          coordinator: coordinator.id,
          coordinatorName: coordinator.displayName ?? coordinator.id,
        },
        authorizationId: coordinator.id,
        displayName: team.name,
        teammates: members,
        delegationFlow: flow,
        tools: { ...coordinator.tools, recall: false },
      };
      next.set(id, target);
      this.teams.set(id, { coordinator, target });
    }
    for (const id of this.teams.keys())
      if (!next.has(id)) this.teams.delete(id);
    this.profiles.clear();
    for (const [id, profile] of next) this.profiles.set(id, profile);
  }
}

export function currentTeamLimits(
  active: Profile,
  live: Profile | undefined,
): Profile {
  if (!active.team || active === live) return active;
  return {
    ...active,
    teammates:
      active.teammates?.filter((id) => live?.teammates?.includes(id)) ?? [],
  };
}
