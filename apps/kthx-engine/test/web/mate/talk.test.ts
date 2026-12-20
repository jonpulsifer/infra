import { describe, expect, test } from 'bun:test';
import { ago } from '../../../src/web/views/mate/lib/time.ts';
import { micLevel } from '../../../src/web/views/mate/voice/call.ts';
import {
  emptyTranscript,
  parseTalk,
  talkUrl,
  transcribe,
} from '../../../src/web/views/mate/voice/talk.ts';

describe('the talk socket', () => {
  test('dials wss on an https page, with the thread when there is one', () => {
    const page = { protocol: 'https:', host: 'mate.example.ts.net' };
    expect(talkUrl(page, 'th 1')).toBe(
      'wss://mate.example.ts.net/talk?thread=th%201',
    );
    expect(talkUrl(page, null)).toBe('wss://mate.example.ts.net/talk');
    expect(talkUrl({ protocol: 'http:', host: 'localhost:5173' }, null)).toBe(
      'ws://localhost:5173/talk',
    );
  });

  test('sends the selected voice with or without a thread', () => {
    const page = { protocol: 'https:', host: 'mate.example.ts.net' };
    for (const thread of [null, 'existing']) {
      const url = new URL(talkUrl(page, thread, 'spuds', 'preview'));
      expect(url.href).toBe(
        'wss://mate.example.ts.net/talk?thread=preview&voice=spuds&mode=preview',
      );
      expect(url.searchParams.get('thread')).not.toMatch(/^[0-9a-f-]{36}$/i);
    }
    expect(talkUrl(page, null, 'spuds')).toBe(
      'wss://mate.example.ts.net/talk?voice=spuds',
    );
    expect(talkUrl(page, 'th 1', 'vector')).toBe(
      'wss://mate.example.ts.net/talk?thread=th%201&voice=vector',
    );
  });

  test('parses the server frames and drops anything else', () => {
    expect(parseTalk('{"type":"ready","thread":"t1"}')).toEqual({
      type: 'ready',
      thread: 't1',
    });
    expect(
      parseTalk('{"type":"voice","voice":"spuds","label":"Spuds Oxley"}'),
    ).toEqual({
      type: 'voice',
      voice: 'spuds',
      label: 'Spuds Oxley',
    });
    expect(parseTalk('{"type":"heard","text":"hi","final":true}')).toEqual({
      type: 'heard',
      text: 'hi',
      final: true,
    });
    expect(parseTalk('{"type":"hush"}')).toEqual({ type: 'hush' });
    expect(parseTalk('{"type":"ended"}')).toEqual({
      type: 'ended',
      reason: '',
    });
    expect(parseTalk('{"type":"ready"}')).toBeNull();
    expect(parseTalk('{"type":"other"}')).toBeNull();
    expect(parseTalk('nope')).toBeNull();
    expect(
      parseTalk('{"type":"tool","name":"weather_current","state":"running"}'),
    ).toEqual({
      type: 'tool',
      name: 'weather_current',
      state: 'running',
    });
    expect(parseTalk('{"type":"tool","name":"x","state":"bogus"}')).toBeNull();
  });

  test('the transcript shows the partial heard text, active tool, and final reply', () => {
    let t = transcribe(emptyTranscript, {
      type: 'heard',
      text: 'turn on',
      final: false,
    });
    expect(t).toMatchObject({
      heard: 'turn on',
      heardFinal: false,
      tool: null,
    });
    t = transcribe(t, {
      type: 'heard',
      text: 'turn on the lights',
      final: true,
    });
    t = transcribe(t, {
      type: 'tool',
      name: 'weather_current',
      state: 'running',
    });
    expect(t.tool).toBe('weather current');
    t = transcribe(t, {
      type: 'tool',
      name: 'weather_current',
      state: 'done',
    });
    expect(t.tool).toBeNull();
    t = transcribe(t, { type: 'voice', voice: 'spuds', label: 'Spuds Oxley' });
    t = transcribe(t, { type: 'saying', text: 'Which room?' });
    expect(t).toEqual({
      heard: 'turn on the lights',
      heardFinal: true,
      saying: 'Which room?',
      tool: null,
      voice: 'spuds',
      voiceLabel: 'Spuds Oxley',
    });
    expect(transcribe(t, { type: 'hush' }).saying).toBe('');
  });
});

describe('ago', () => {
  const now = Date.parse('2026-12-01T12:00:00Z');
  test('reads like a person would say it', () => {
    expect(ago('2026-12-01T11:59:30Z', now)).toBe('just now');
    expect(ago('2026-12-01T09:00:00Z', now)).toContain('3 hours');
    expect(ago('not a date', now)).toBe('');
  });
});

test('preview distinguishes unavailable latency from zero and rejects malformed counts', () => {
  const sample = {
    type: 'preview_stats',
    latencyMs: null,
    interruptions: 0,
  } as const;
  expect(parseTalk(JSON.stringify(sample))).toEqual(sample);
  expect(parseTalk(JSON.stringify({ ...sample, latencyMs: 0 }))).toMatchObject({
    latencyMs: 0,
  });
  expect(
    parseTalk(JSON.stringify({ ...sample, interruptions: -1 })),
  ).toBeNull();
});

test('mic meter distinguishes no samples, silence and full scale', () => {
  expect(micLevel(new ArrayBuffer(0))).toBeNull();
  expect(micLevel(new ArrayBuffer(2))).toBe(0);
  expect(micLevel(new Uint8Array([0, 128]).buffer)).toBe(100);
});
