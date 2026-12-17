import type { Clock, Handle } from './clock.ts';
import type { Log } from './log.ts';
import type { People, PersonEntry } from './people.ts';
import type { AdminControl } from './web-admin.ts';

const LIFETIME_MS = 15 * 60_000;

interface View {
  id: string;
  actor: string;
  host: string;
  target: string;
  expiresAt: number;
}

export class Impersonations {
  private view?: View;
  private timeout?: Handle;

  constructor(
    private readonly deps: {
      clock: Clock;
      log: Log;
      people: People;
      admin?: AdminControl;
    },
  ) {}

  private eligible(person: PersonEntry) {
    return !person.ownerLogin && this.deps.admin?.isAdmin(person) === false;
  }

  choices() {
    return this.deps.people
      .list()
      .filter((p) => this.eligible(p))
      .map(({ id, name, profile }) => ({ id, name, profile }));
  }

  private end(reason: string) {
    const view = this.view;
    if (!view) return;
    this.view = undefined;
    if (this.timeout) this.deps.clock.cancel(this.timeout);
    this.timeout = undefined;
    this.deps.log.info('console impersonation ended', { ...view, reason });
  }

  start(actor: PersonEntry, host: string, target: string) {
    const subject = this.deps.people.get(target);
    if (!subject || !this.eligible(subject) || subject === actor) return null;
    this.end('replaced');
    const view = {
      id: crypto.randomUUID(),
      actor: actor.id,
      host,
      target,
      expiresAt: this.deps.clock.now() + LIFETIME_MS,
    };
    this.view = view;
    this.deps.log.info('console impersonation started', { ...view });
    this.timeout = this.deps.clock.after(LIFETIME_MS, () => {
      if (this.view === view) this.end('expired');
    });
    return { id: view.id, target, expiresAt: view.expiresAt };
  }

  resolve(actor: PersonEntry, host: string, id: string) {
    const view = this.view;
    if (
      !view ||
      view.actor !== actor.id ||
      view.host !== host ||
      view.id !== id
    )
      return null;
    const subject = this.deps.people.get(view.target);
    const login = subject?.logins[0];
    if (
      !subject ||
      !login ||
      !this.eligible(subject) ||
      view.expiresAt <= this.deps.clock.now()
    ) {
      this.end('unavailable');
      return null;
    }
    return {
      id: subject.id,
      login,
      name: subject.name,
      expiresAt: view.expiresAt,
    };
  }

  allows(subject: PersonEntry, host: string, id: string) {
    const actor = this.view && this.deps.people.get(this.view.actor);
    return (
      !!actor?.ownerLogin && this.resolve(actor, host, id)?.id === subject.id
    );
  }

  shutdown() {
    this.end('shutdown');
  }

  stop(actor: PersonEntry, host: string, id: string) {
    if (this.resolve(actor, host, id)) this.end('stopped');
  }
}
