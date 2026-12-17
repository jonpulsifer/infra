import { expect, test } from 'bun:test';
import {
  type RepoSourceReader,
  type RepoSourceStore,
  RepoSources,
  RepoSourcesUpdate,
} from '../src/repo-source.ts';

const repo = 'example/project';
const path = '.agents/skills/review/SKILL.md';
const revision = 'a'.repeat(40);
const pin = { repo, base: 'main', revision, agents: true, skills: [path] };
const skill = `---
name: review
description: Review guidance
resources: []
requires: [read]
---
Review only.`;

function setup() {
  let state: Awaited<ReturnType<RepoSourceStore['read']>> = {
    version: null,
    pins: [],
  };
  const source = {
    id: 123,
    skill,
    available: true,
    reads: 0,
    beforeRead: async () => {},
  };
  const store: RepoSourceStore = {
    read: async () => state,
    replace: async (expected, next) => {
      if (state.version !== expected) return false;
      state = next;
      return true;
    },
  };
  const reader: RepoSourceReader = {
    inspect: async (request, expectedId) => {
      source.reads++;
      await source.beforeRead();
      if (
        !source.available ||
        (expectedId !== undefined && source.id !== expectedId)
      )
        throw new Error('denied');
      expect(request.revision).toBe(revision);
      return {
        repositoryId: source.id,
        files: new Map([
          ['AGENTS.md', 'Run approved checks.'],
          [path, source.skill],
        ]),
      };
    },
  };
  return { store, sources: new RepoSources(store, reader), source };
}

test('pins are opt-in, exact, repository-scoped and subject to capabilities', async () => {
  const { sources, source } = setup();
  expect(await sources.context([repo], new Set(['read']))).toEqual({
    instructions: [],
    skills: [],
  });
  const saved = await sources.save({ version: null, pins: [pin] });
  expect(saved.snapshot?.pins[0]?.repositoryId).toBe(123);
  const reads = source.reads;
  expect(
    (await sources.context(['example/other'], new Set(['read']))).instructions,
  ).toEqual([]);
  expect(source.reads).toBe(reads);
  const noTools = await sources.context([repo], new Set());
  expect(noTools.instructions[0]?.text).toBe('Run approved checks.');
  expect(noTools.skills).toEqual([]);
  expect(
    (await sources.context([repo], new Set(['read']))).skills[0]?.text,
  ).toBe('Review only.');
});

test('a prior writer cannot overwrite a new pin; revoke during a read drops content', async () => {
  const { sources, source } = setup();
  const saved = await sources.save({ version: null, pins: [pin] });
  expect(await sources.save({ version: null, pins: [] })).toEqual({
    conflict: true,
  });
  source.beforeRead = async () => {
    await sources.save({ version: saved.snapshot?.version ?? null, pins: [] });
  };
  expect(await sources.context([repo], new Set(['read']))).toEqual({
    instructions: [],
    skills: [],
  });
});

test('repository replacement and unverifiable pins fail closed', async () => {
  const { sources, source } = setup();
  const saved = await sources.save({ version: null, pins: [pin] });
  source.id++;
  expect(await sources.context([repo], new Set(['read']))).toEqual({
    instructions: [],
    skills: [],
  });
  expect(
    await sources.save({
      version: saved.snapshot?.version ?? null,
      pins: [{ ...pin, agents: false }],
    }),
  ).toEqual({ invalid: repo });
});

test('unsafe paths, branch refs, raw token fields, and skill resources are rejected', async () => {
  for (const invalid of [
    { ...pin, revision: 'main' },
    { ...pin, base: '../main' },
    { ...pin, skills: ['../review/SKILL.md'] },
    { ...pin, token: 'not-accepted' },
  ]) {
    expect(
      RepoSourcesUpdate.safeParse({ version: null, pins: [invalid] }).success,
    ).toBe(false);
  }
  const { sources, source } = setup();
  source.skill = skill.replace('resources: []', 'resources: [run.sh]');
  expect(await sources.save({ version: null, pins: [pin] })).toEqual({
    invalid: repo,
  });
});
