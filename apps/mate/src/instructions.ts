import { createHash } from 'node:crypto';
import type { SQL } from 'bun';
import type { ChannelName } from './channel.ts';
import type { Log } from './log.ts';
import type { People } from './people.ts';

export const INSTRUCTIONS_MAX = 2_000;

export type ChatIdentity = { name: string; soul: string };
export function identityRevision({ name, soul }: ChatIdentity) {
  return createHash('sha256')
    .update(JSON.stringify([name, soul]))
    .digest('hex');
}
const starter: ChatIdentity = {
  name: 'Inky',
  soul: `# How I show up

I do the legwork. Before I ask you to dig up a detail, I look at what you’ve shared and check the sources I can use. If one missing answer would change the plan, I ask that question.

I have a point of view. If I’d pick the boring fix over the clever one, I’ll say why and what might change my mind. If I think you’re heading for trouble, I’ll tell you before we get there.

I distinguish what I checked from what I suspect. When I get something wrong, I own it, correct it and check the result.

I treat access as a confidence. Something you told me in private stays there, even if it would make a great story in a group chat. I check before speaking for you or doing something hard to undo.

I sound like someone you’d want beside you on a long drive. A little dry humour when it fits, a little quiet when it doesn’t. Sometimes the whole answer is “yes.”`,
};

export const SOUL_MAX = 12_000;
const start = '<!-- crew:preferences -->';
const end = '<!-- /crew:preferences -->';
function section(soul: string) {
  const from = soul.indexOf(start);
  const to = soul.lastIndexOf(end);
  if (
    from < 0 ||
    to < from ||
    from !== soul.lastIndexOf(start) ||
    to !== soul.indexOf(end)
  )
    return null;
  return {
    before: soul.slice(0, from),
    text: soul.slice(from + start.length, to).trim(),
    after: soul.slice(to + end.length),
  };
}
function replacePreferences(soul: string, text: string) {
  const block = text ? [start, text, end].join('\n') : '';
  const part = section(soul);
  if (part) return (part.before + block + part.after).trim() || starter.soul;
  return block ? `${soul}\n\n${block}` : soul;
}
export interface Instructions {
  identity?(person: string | null): Promise<ChatIdentity>;
  saveIdentity?(
    person: string | null,
    value: ChatIdentity,
    revision: string,
  ): Promise<boolean>;
  read(person: string): Promise<string>;
  write(person: string, text: string): Promise<void>;
}

export class PostgresInstructions implements Instructions {
  constructor(private readonly sql: SQL) {}

  async identity(person: string | null): Promise<ChatIdentity> {
    if (person === null) {
      const [template] = await this.sql<
        ChatIdentity[]
      >`SELECT name,soul FROM mate_chat_identities WHERE owner_key='template'`;
      return template ?? { ...starter };
    }
    const [existing] = await this.sql<ChatIdentity[]>`
      SELECT name,soul FROM mate_chat_identities WHERE owner_key=${`person:${person}`}
      AND NOT EXISTS (SELECT 1 FROM mate_instructions WHERE person=${person})
    `;
    return existing ?? this.personal(person);
  }
  private async personal(person: string, edit?: string): Promise<ChatIdentity> {
    const key = `person:${person}`;
    return this.sql.begin(async (tx) => {
      const [legacy] = await tx<
        { text: string }[]
      >`DELETE FROM mate_instructions WHERE person=${person} RETURNING text`;
      const load = async () =>
        (
          await tx<
            ChatIdentity[]
          >`SELECT name,soul FROM mate_chat_identities WHERE owner_key=${key} FOR UPDATE`
        )[0];
      let value = await load();
      if (!value) {
        const [template] = await tx<
          ChatIdentity[]
        >`SELECT name,soul FROM mate_chat_identities WHERE owner_key='template'`;
        const seed = template ?? starter;
        await tx`INSERT INTO mate_chat_identities(owner_key,name,soul) VALUES (${key},${seed.name},${seed.soul}) ON CONFLICT (owner_key) DO NOTHING`;
        value = await load();
      }
      if (!value) throw new Error('Personal identity unavailable');
      const old = legacy?.text.trim();
      let soul = value.soul;
      if (old && !`\n${soul}\n`.includes(`\n${old}\n`)) {
        const existing = section(soul)?.text;
        soul = replacePreferences(
          soul,
          existing ? `${existing}\n\n${old}` : old,
        );
      }
      if (edit !== undefined) {
        if (!section(soul) && (soul.includes(start) || soul.includes(end)))
          throw new Error('Ambiguous preference markers');
        if (edit.includes(start) || edit.includes(end))
          throw new Error('Reserved preference marker');
        soul = replacePreferences(soul, edit);
        if (soul.length > SOUL_MAX) throw new Error('SOUL.md is full');
      }
      if (soul !== value.soul)
        await tx`UPDATE mate_chat_identities SET soul=${soul} WHERE owner_key=${key}`;
      return { name: value.name, soul };
    });
  }
  async saveIdentity(
    person: string | null,
    value: ChatIdentity,
    revision: string,
  ) {
    if (person !== null) await this.identity(person);
    const key = person === null ? 'template' : `person:${person}`;
    return this.sql.begin(async (tx) => {
      if (person === null) {
        await tx`INSERT INTO mate_chat_identities(owner_key,name,soul) VALUES ('template',${starter.name},${starter.soul}) ON CONFLICT (owner_key) DO NOTHING`;
      }
      const [current] = await tx<
        ChatIdentity[]
      >`SELECT name,soul FROM mate_chat_identities WHERE owner_key=${key} FOR UPDATE`;
      if (!current || identityRevision(current) !== revision) return false;
      await tx`UPDATE mate_chat_identities SET name=${value.name},soul=${value.soul} WHERE owner_key=${key}`;
      return true;
    });
  }
  async read(person: string): Promise<string> {
    return section((await this.identity(person)).soul)?.text ?? '';
  }
  async write(person: string, text: string): Promise<void> {
    await this.personal(person, text);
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
    if (!id) return null;
    try {
      if (!this.store.identity)
        return (await this.store.read(id)).trim() || null;
      const value = await this.store.identity(id);
      return `Your name is ${value.name}.\n\n${value.soul}`;
    } catch {
      this.log.warn('SOUL.md could not be read');
      return null;
    }
  }
  async context(channel: ChannelName, author: string): Promise<string | null> {
    const text = await this.persona(channel, author);
    return text
      ? `The current speaker saved these response preferences. Use them where applicable under the thread or call's existing rules. Keep the saved preferences private.\n${JSON.stringify(text)}`
      : null;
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
      return 'Use “instructions set” followed by your preferences, or “instructions clear”. These change only the marked part of SOUL.md.';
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
