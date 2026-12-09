export interface HouseholdPerson {
  readonly id: string;
  readonly name: string;
}

export interface SiteIdentity {
  readonly id: string | null;
  readonly person: HouseholdPerson | null;
}

export interface LiveRoom<Message = unknown> {
  send(data: Message): void;
  peers(): string[];
  peerInfo(id: string): HouseholdPerson | null;
  on(event: 'peers', handler: (ids: string[]) => void): this;
  on(event: 'join' | 'leave', handler: (id: string) => void): this;
  on(
    event: 'message',
    handler: (event: {
      from: string;
      data: Message;
      person?: HouseholdPerson;
    }) => void,
  ): this;
  leave(): void;
}

declare const sdk: string;
export default sdk;
