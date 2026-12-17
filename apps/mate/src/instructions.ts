import type { SQL } from 'bun';
import type { ChannelName } from './channel.ts';
import type { Log } from './log.ts';
import type { People } from './people.ts';

export const INSTRUCTIONS_MAX = 2_000;

export interface Instructions {
  read(person: string): Promise<string>;
  write(person: string, text: string): Promise<void>;
}

export class PostgresInstructions implements Instructions {
  constructor(private readonly sql: SQL) {}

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

  async context(channel: ChannelName, author: string): Promise<string | null> {
    const text = await this.agentPrompt(channel, author);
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
