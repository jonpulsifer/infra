import { expect, test } from 'bun:test';
import { rexClient, rexUrl } from '../cli/rex.ts';

const id = `block:${crypto.randomUUID()}`;
const session = `session:${crypto.randomUUID()}`;

test('a host connects only to a kthx tailnet console over TLS', () => {
  expect(rexUrl('https://kthx.example.ts.net/')).toBe(
    'wss://kthx.example.ts.net/api/mate/rex',
  );
  for (const origin of [
    undefined,
    'http://kthx.example.ts.net',
    'https://kthx.example.ts.net@other.host',
    'https://site.example.ts.net',
  ])
    expect(() => rexUrl(origin)).toThrow();
});

test('create runs a single command in a fresh Rex block, never on the bridge command line', async () => {
  const calls: unknown[] = [];
  const client = rexClient(async (args, input) => {
    calls.push([args, input]);
    return JSON.stringify({
      session_id: session,
      initial_windows: [{ block_ids: [id] }],
    });
  });
  const command = 'printf "%s" "$HOME"';
  expect(await client(JSON.stringify({ type: 'create', command }))).toEqual({
    type: 'created',
    session,
    id,
  });
  expect(calls).toEqual([
    [['new', '--json'], undefined],
    [['send', '-b', id], `${command}\r`],
  ]);
  await expect(
    client(JSON.stringify({ type: 'create', command: 'one\ntwo' })),
  ).rejects.toThrow();
  expect(calls.length).toBe(2);
});

test('terminal input and geometry use the attached block; unchanged VT snapshots do not repeat', async () => {
  const calls: unknown[] = [];
  const client = rexClient(async (args, input) => {
    calls.push([args, JSON.parse(input!)]);
    return JSON.stringify({ content: '\x1b[31mhello' });
  });
  const request = (type: string, params: object = {}) =>
    client(JSON.stringify({ type, id, ...params }));
  await expect(request('attach', { id: '--help' })).rejects.toThrow();
  await expect(request('input', { data: 'a' })).rejects.toThrow();
  await request('attach');
  await expect(
    request('input', { id: `block:${crypto.randomUUID()}`, data: 'a' }),
  ).rejects.toThrow();
  await expect(request('resize', { columns: 0, rows: 10 })).rejects.toThrow();
  await request('input', { data: '\u0003' });
  await request('resize', { columns: 91, rows: 30 });
  expect(calls).toEqual([
    [['block', 'call', '-b', id, 'write', '-'], { data: '\u0003' }],
    [['block', 'call', '-b', id, 'resize', '-'], { columns: 91, rows: 30 }],
  ]);
  expect(await request('read')).toMatchObject({ content: '\x1b[31mhello' });
  expect(await request('read')).toMatchObject({ content: null });
  await request('detach');
  await expect(request('read')).rejects.toThrow();
});
