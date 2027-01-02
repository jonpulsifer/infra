import { describe, expect, test } from 'bun:test';
import { silentLog } from '../src/log.ts';
import { Reply, RUN_GRACE_MS, STOPPED, splitAt } from '../src/reply.ts';
import { FakeCanvas } from './fake-channel.ts';
import { FakeClock, RecordingLog, settle } from './support.ts';

describe('the chunk rule', () => {
  test('splits at the last line break inside the budget', () => {
    const [head, tail] = splitAt('one\ntwo\nthree', 9);
    expect(head).toBe('one\ntwo\n');
    expect(tail).toBe('three');
  });

  test('hard-cuts when no line break is near the budget', () => {
    const [head, tail] = splitAt('x'.repeat(50), 20);
    expect(head).toHaveLength(20);
    expect(tail).toHaveLength(30);
  });
});

describe('a streamed reply', () => {
  test('a turn whose updates all land in one tick still ends with the last frame', async () => {
    const clock = new FakeClock();
    const canvas = new FakeCanvas();
    const reply = new Reply(canvas, clock, silentLog, 't', 1_000);
    reply.update({ kind: 'status', line: 'thinking' });
    reply.update({ kind: 'text', delta: 'an answer' });
    reply.update({ kind: 'status', line: null });
    await reply.finish('done');
    expect(canvas.frames.at(-1)).toEqual({
      text: 'an answer',
      status: null,
      outcome: 'done',
    });
  });

  test('leaves the stopped marker to the canvas, which is told the outcome', async () => {
    const canvas = new FakeCanvas();
    const reply = new Reply(canvas, new FakeClock(), silentLog, 't', 1_000);
    reply.update({ kind: 'text', delta: 'partial' });
    await reply.finish('stopped');
    expect(canvas.frames.at(-1)).toEqual({
      text: 'partial',
      status: null,
      outcome: 'stopped',
    });
    expect(canvas.answer).not.toContain(STOPPED);
  });
});

describe('tool calls', () => {
  test('reach a canvas that has cards at once, in order with the text', async () => {
    const clock = new FakeClock();
    const canvas = new FakeCanvas();
    const reply = new Reply(canvas, clock, silentLog, 't', 1_000);
    reply.update({ kind: 'text', delta: 'a' });
    reply.update({
      kind: 'tool',
      call: { id: 'c1', title: 'read files', state: 'in_progress' },
    });
    await settle();
    expect(canvas.cards).toEqual([
      { id: 'c1', title: 'read files', state: 'in_progress' },
    ]);
    reply.update({
      kind: 'tool',
      call: { id: 'c1', title: 'read files', state: 'complete' },
    });
    await reply.finish('done');
    expect(canvas.cards.at(-1)?.state).toBe('complete');
    expect(canvas.answer).toBe('a');
  });

  test('a card that cannot be painted is one warning and still an answer', async () => {
    const clock = new FakeClock();
    const canvas = new FakeCanvas();
    const log = new RecordingLog();
    const reply = new Reply(canvas, clock, log, 't', 1_000);
    canvas.failTool = new Error('invalid_blocks');
    reply.update({
      kind: 'tool',
      call: { id: 'c1', title: 'read files', state: 'in_progress' },
    });
    reply.update({
      kind: 'tool',
      call: { id: 'c1', title: 'read files', state: 'complete' },
    });
    reply.update({ kind: 'text', delta: 'the answer' });
    await clock.advance(0);
    await reply.finish('done');
    expect(log.of('a tool card could not be painted')).toHaveLength(1);
    expect(canvas.answer).toBe('the answer');
    expect(canvas.outcome).toBe('done');
  });
});

describe('what the agent says between tool calls', () => {
  test('is a step of its own, and the closing run is the answer', async () => {
    const clock = new FakeClock();
    const canvas = new FakeCanvas();
    const reply = new Reply(canvas, clock, silentLog, 't', 1_000);
    reply.update({ kind: 'text', delta: "I'll check the auth first." });
    reply.update({
      kind: 'tool',
      call: { id: 'c1', title: 'gh auth status', state: 'in_progress' },
    });
    reply.update({
      kind: 'tool',
      call: { id: 'c1', title: 'gh auth status', state: 'complete' },
    });
    reply.update({ kind: 'text', delta: 'No token here.' });
    await reply.finish('done');
    expect(canvas.steps).toEqual(["I'll check the auth first."]);
    expect(canvas.answer).toBe('No token here.');
  });

  test('is answer text once it outlives the grace, tool call behind it or not', async () => {
    const clock = new FakeClock();
    const canvas = new FakeCanvas();
    const reply = new Reply(canvas, clock, silentLog, 't', 1_000);
    reply.update({ kind: 'text', delta: 'a long preamble ' });
    await clock.advance(RUN_GRACE_MS);
    reply.update({ kind: 'text', delta: 'that kept going.' });
    reply.update({
      kind: 'tool',
      call: { id: 'c1', title: 'read files', state: 'in_progress' },
    });
    reply.update({ kind: 'text', delta: ' The answer.' });
    await reply.finish('done');
    expect(canvas.steps).toEqual([]);
    expect(canvas.answer).toBe(
      'a long preamble that kept going.\n\nThe answer.',
    );
  });

  test('is a report in the thread when it runs past one line, labelled by its first sentence', async () => {
    const clock = new FakeClock();
    const canvas = new FakeCanvas();
    const reply = new Reply(canvas, clock, silentLog, 't', 1_000);
    const report =
      'I found 15 open Renovate PRs. Ten have green checks; two change Atlantis-managed infrastructure, and three have failing checks.';
    reply.update({ kind: 'text', delta: report });
    reply.update({
      kind: 'tool',
      call: { id: 'c1', title: 'gh pr merge', state: 'complete' },
    });
    await clock.advance(1_000);
    expect(canvas.answer).toBe(report);
    reply.update({ kind: 'text', delta: 'Let me merge the green ones.' });
    reply.update({
      kind: 'tool',
      call: { id: 'c2', title: 'gh pr merge', state: 'complete' },
    });
    reply.update({ kind: 'text', delta: '\n\nNine PRs are merged.' });
    await reply.finish('done');
    expect(canvas.steps).toEqual([
      'I found 15 open Renovate PRs.',
      'Let me merge the green ones.',
    ]);
    expect(canvas.answer).toBe(`${report}\n\nNine PRs are merged.`);
  });

  test('is the answer of a turn that ended on a tool call', async () => {
    const clock = new FakeClock();
    const canvas = new FakeCanvas();
    const reply = new Reply(canvas, clock, silentLog, 't', 1_000);
    reply.update({ kind: 'text', delta: 'Writing the file now.' });
    reply.update({
      kind: 'tool',
      call: { id: 'c1', title: 'write', state: 'complete' },
    });
    await reply.finish('done');
    expect(canvas.steps).toEqual(['Writing the file now.']);
    expect(canvas.answer).toBe('Writing the file now.');
  });

  test('a step card that cannot be painted is one warning and still an answer', async () => {
    const clock = new FakeClock();
    const canvas = new FakeCanvas();
    const log = new RecordingLog();
    const reply = new Reply(canvas, clock, log, 't', 1_000);
    canvas.failStep = new Error('invalid_blocks');
    reply.update({ kind: 'text', delta: 'about to look' });
    reply.update({
      kind: 'tool',
      call: { id: 'c1', title: 'read files', state: 'complete' },
    });
    reply.update({ kind: 'text', delta: 'the answer' });
    await reply.finish('done');
    expect(log.of('a step card could not be painted')).toHaveLength(1);
    expect(canvas.answer).toBe('the answer');
  });
});
