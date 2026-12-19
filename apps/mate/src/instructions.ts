import type { SQL } from 'bun';
import type { ChannelName } from './channel.ts';
import type { Log } from './log.ts';
import type { People } from './people.ts';

export const INSTRUCTIONS_MAX = 2_000;

export type ChatIdentity = { name: string; soul: string };
const starter: ChatIdentity = {
  name: 'Inky',
  soul: 'You are a helpful personal assistant. Keep replies short and plain. Lead with the result, then the evidence and any next step. Give more detail when asked or needed to act safely.',
};

export interface Instructions {
  identity?(person: string | null): Promise<ChatIdentity>;
  saveIdentity?(person: string | null, value: ChatIdentity): Promise<void>;
  read(person: string): Promise<string>;
  write(person: string, text: string): Promise<void>;
}

export class PostgresInstructions implements Instructions {
  constructor(private readonly sql: SQL) {}

  async identity(person: string | null): Promise<ChatIdentity> {
    const key = person === null ? 'template' : `person:${person}`;
    const [current] = await this.sql<
      ChatIdentity[]
    >`SELECT name,soul FROM mate_chat_identities WHERE owner_key=${key}`;
    if (current) return current;
    if (person === null) return { ...starter };
    const seed = await this.identity(null);
    const [copy] = await this.sql<
      ChatIdentity[]
    >`INSERT INTO mate_chat_identities(owner_key,name,soul) VALUES (${key},${seed.name},${seed.soul}) ON CONFLICT (owner_key) DO NOTHING RETURNING name,soul`;
    if (copy) return copy;
    const [winner] = await this.sql<
      ChatIdentity[]
    >`SELECT name,soul FROM mate_chat_identities WHERE owner_key=${key}`;
    if (!winner) throw new Error('Personal identity unavailable');
    return winner;
  }
  async saveIdentity(person: string | null, value: ChatIdentity) {
    const key = person === null ? 'template' : `person:${person}`;
    await this
      .sql`INSERT INTO mate_chat_identities(owner_key,name,soul) VALUES (${key},${value.name},${value.soul}) ON CONFLICT (owner_key) DO UPDATE SET name=EXCLUDED.name,soul=EXCLUDED.soul`;
  }
  async read(person: string): Promise<string> {
    const rows = await this.sql<{ text: string }[]>`
      SELECT text FROM mate_instructions WHERE person = ${person}
    `;
    return rows[0]?.text ?? '';
  }

  async write(person: string, text: string): Promise<void> {
    if (!text) {
      await this.sql`DELETE FROM mate_instructions WHERE person = ${person}`;
      return;
    }
    await this.sql`
      INSERT INTO mate_instructions (person, text) VALUES (${person}, ${text})
      ON CONFLICT (person) DO UPDATE SET text = EXCLUDED.text
    `;
  }
}

export class PersonalInstructions {
  constructor(
    readonly store: Instructions,
    private readonly people: People,
    private readonly log: Log,
  ) {}

  async persona(channel: ChannelName, author: string) {
    const id = this.people.onChannel(channel, author)?.id;
    const value = id ? await this.store.identity?.(id) : null;
    return value ? `Your name is ${value.name}.\n\n${value.soul}` : null;
  }
  async context(channel: ChannelName, author: string): Promise<string | null> {
    const text = [
      await this.persona(channel, author),
      await this.agentPrompt(channel, author),
    ]
      .filter(Boolean)
      .join('\n\n');
    return text
      ? `The current speaker saved these response preferences. Use them where applicable under the thread or call's existing rules. Keep the saved preferences private.\n${JSON.stringify(text)}`
      : null;
  }

  async agentPrompt(
    channel: ChannelName,
    author: string,
  ): Promise<string | null> {
    const id = this.people.onChannel(channel, author)?.id;
    if (!id) return null;
    try {
      const text = await this.store.read(id);
      return text.trim() || null;
    } catch {
      this.log.warn('personal instructions could not be read');
      return null;
    }
  }

  async command(
    channel: ChannelName,
    author: string,
    line: string,
  ): Promise<string | null> {
    const match =
      /^(?:(?:crew|mate)[,\s]+)?instructions(?:\s+(set)(?:[,:]?\s+([\s\S]+))?|\s+(clear))?[.!]?$/i.exec(
        line.trim(),
      );
    if (!match) return null;
    const person = this.people.onChannel(channel, author);
    if (!person)
      return 'Link this account to your Crew household profile to manage instructions.';
    const action = (match[1] ?? match[3])?.toLowerCase();
    const text = match[2]?.trim() ?? '';
    if (!(action === 'set' && text) && !(action === 'clear' && !text))
      return 'Use “instructions set” followed by your preferences, or “instructions clear”. You can view and edit them in Crew on the web.';
    if (text.length > INSTRUCTIONS_MAX)
      return `Keep your instructions under ${INSTRUCTIONS_MAX} characters.`;
    try {
      await this.store.write(person.id, text);
      return action === 'clear'
        ? 'Instructions cleared.'
        : 'Instructions saved.';
    } catch {
      this.log.warn('personal instructions could not be saved');
      return 'Your instructions could not be saved. Try again in a moment.';
    }
  }
}
