import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { AudioPanel } from '../../../src/web/views/mate/audio-panel.tsx';
import { api } from '../../../src/web/views/mate/lib/api.ts';
import {
  type AudioListing,
  privateAudioThread,
} from '../../../src/web/views/mate/lib/audio.ts';
import type { Thread } from '../../../src/web/views/mate/lib/types.ts';
import {
  type DomShim,
  type FakeNode,
  installDomShim,
} from '../../harness/dom.ts';

const path = '/api/mate/threads/chat/audio';
const take = {
  id: 'one',
  name: 'First.mp3',
  saved: false,
  agent: true,
  bytes: 1500,
};
const saved = { ...take, id: 'two', name: 'Second.mp3', saved: true };
const panel = createRef<{ open(): void }>();
let status: number;
let listing: AudioListing;
let dom: DomShim;
let root: Root;
let host: FakeNode;
let confirmed: boolean;
const calls: { url: string; init: RequestInit }[] = [];
let starts = 0;

beforeEach(() => {
  listing = { takes: [], library: [], proposal: null };
  status = 200;
  confirmed = false;
  calls.length = starts = 0;
  dom = installDomShim({
    confirm: () => confirmed,
    OfflineAudioContext: undefined,
    fetch: async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      if (status !== 200)
        return Response.json({ error: 'Unavailable' }, { status });
      if (init.method === 'GET') return Response.json(listing);
      return Response.json({ ok: true });
    },
  });
  const create = dom.document.createElement.bind(dom.document);
  dom.document.createElement = (tag) => {
    const node = create(tag);
    if (tag === 'audio')
      Object.assign(node, {
        currentTime: 0,
        duration: 60,
        paused: true,
        play: async () => {
          starts++;
        },
        pause() {},
      });
    return node;
  };
  host = create('div');
  root = createRoot(host as unknown as HTMLElement);
});

afterEach(async () => {
  await act(async () => root.unmount());
  dom.restore();
});

function render(turn?: string) {
  return act(async () =>
    root.render(<AudioPanel ref={panel} thread="chat" turn={turn} />),
  );
}
function nodes(node = host): FakeNode[] {
  return [node, ...node.children.flatMap((child) => nodes(child))];
}
function find(name: string) {
  const node = nodes().find(
    (n) =>
      n.getAttribute('aria-label') === name ||
      (n.tagName === 'BUTTON' && n.textContent.trim() === name),
  );
  if (!node) throw Error(`Missing ${name}`);
  return node;
}
function trigger(
  name: string,
  event = 'onClick',
  target: unknown = find(name),
) {
  const node = find(name);
  const key = Object.keys(node).find((k) => k.startsWith('__reactProps$'))!;
  return act(async () => {
    Reflect.get(node, key)[event]({ currentTarget: target });
  });
}

test('only a known private, unshared web thread owned by the viewer is eligible', () => {
  const thread: Thread = {
    id: 'chat',
    title: '',
    profile: 'test',
    state: 'idle',
    updatedAt: '',
    role: 'owner',
    ownerId: 'a',
    visibility: 'private',
    memberCount: 0,
  };
  expect(privateAudioThread(thread, 'a')).toBe(true);
  expect(privateAudioThread(thread, 'b')).toBe(false);
  for (const patch of [
    { archived: true },
    { automationId: 'scheduled' },
    { source: 'discord' },
    { source: 'slack' },
    { role: 'editor' },
    { visibility: 'space' },
    { visibility: 'household' },
    { memberCount: 1 },
    { memberCount: undefined },
    { callPeers: [{ id: 'a', name: 'A', mode: 'listen' }] },
  ] satisfies Partial<Thread>[])
    expect(privateAudioThread({ ...thread, ...patch }, 'a')).toBe(false);
});

test('empty chats, saved library entries and manual uploads have no audio glyph', async () => {
  await render();
  expect(host.children).toHaveLength(0);
  listing.library = [saved];
  await render('library');
  expect(host.children).toHaveLength(0);
  listing.takes = [{ ...take, agent: false }];
  await render('upload');
  expect(host.children).toHaveLength(0);
  await act(async () => panel.current!.open());
  expect(find('Audio take').textContent).toContain(take.name);
  expect(find('Audio take').textContent).toContain(saved.name);
  await trigger('Close audio');
  expect(host.children).toHaveLength(0);
});

test('an agent attachment reveals only a glyph until opened and disappears with the last attachment', async () => {
  await render();
  listing.takes = [take];
  await render('attached');
  expect(host.children).toHaveLength(1);
  expect(find('Audio').getAttribute('aria-expanded')).toBe('false');
  expect(find('Audio').getAttribute('title')).toBe('Audio');
  expect(host.textContent).not.toContain('Upload MP3');
  expect(nodes().some((n) => n.tagName === 'AUDIO')).toBe(false);
  await trigger('Audio');
  expect(find('Audio').getAttribute('aria-expanded')).toBe('true');
  expect(find('Preview take').getAttribute('src')).toBe(`${path}/one`);
  expect(starts).toBe(0);
  await trigger('Close audio');
  expect(find('Audio').getAttribute('aria-expanded')).toBe('false');
  expect(nodes().some((n) => n.tagName === 'AUDIO')).toBe(false);
  listing.takes = [{ ...take, agent: false, id: 'upload' }];
  await render('removed');
  expect(host.children).toHaveLength(0);
});

test('a failed listing stays hidden until opened, retries on demand and closes on lost access', async () => {
  status = 500;
  await render();
  expect(host.children).toHaveLength(0);
  for (const denied of [401, 403, 404]) {
    status = 200;
    listing.takes = [take];
    await act(async () => panel.current!.open());
    expect(find('Preview take').getAttribute('src')).toBe(`${path}/one`);
    status = denied;
    await trigger('Refresh audio');
    expect(host.children).toHaveLength(0);
  }
});

test('on-demand MP3 upload is raw, same-origin and size limited', async () => {
  await render();
  await act(async () => panel.current!.open());
  expect(host.textContent).toContain('Upload MP3');
  expect(nodes().some((n) => n.tagName === 'AUDIO')).toBe(false);
  for (const file of [
    new File([], 'empty.mp3'),
    new File(['mock'], 'bad.wav'),
    { name: 'big.mp3', size: 4194305 } as File,
  ]) {
    await expect(api.uploadAudio('chat', file)).rejects.toThrow('4 MiB');
  }
  expect(calls).toHaveLength(1);
  const file = new File(['mock'], 'a & b.MP3');
  listing.takes = [{ ...take, agent: false }];
  await trigger('Choose MP3', 'onChange', { files: [file] });
  expect(calls[1]?.url).toBe(`${path}?name=a%20%26%20b.MP3`);
  expect(calls[1]?.init).toMatchObject({
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'audio/mpeg' },
  });
  expect(calls[1]?.init.body).toBe(file);
  expect(calls[2]?.url).toBe(path);
  expect(find('Audio take').textContent).toContain(take.name);
  expect(find('Preview take').getAttribute('src')).toBe(`${path}/one`);
  expect(starts).toBe(0);
});

test('upload selects a fresh take when idle, but never replaces a playing take', async () => {
  listing.takes = [take];
  await render();
  await trigger('Audio');
  async function upload(id: string) {
    const file = new File(['mock'], take.name);
    listing.takes.push({ ...take, id, agent: false });
    await trigger('Choose MP3', 'onChange', { files: [file] });
  }
  await upload('two');
  const player = find('Preview take');
  expect(player.getAttribute('src')).toBe(`${path}/two`);
  expect(starts).toBe(0);
  Object.assign(player, { currentTime: 12, paused: false });
  await upload('three');
  expect(find('Preview take')).toBe(player);
  expect(Reflect.get(player, 'currentTime')).toBe(12);
  await trigger('A/B switch to First.mp3');
  expect(find('Preview take').getAttribute('src')).toBe(`${path}/three`);
});

test('new turns reveal takes, de-duplicate library entries and keep the same player on refresh', async () => {
  await render();
  listing.takes = [take, saved];
  listing.library = [saved];
  await render('turn-1');
  await trigger('Audio');
  expect(nodes().filter((n) => n.tagName === 'OPTION')).toHaveLength(2);
  expect(calls.map((c) => c.url)).toEqual([path, path]);
  Object.assign(find('Preview take'), { currentTime: 14.25, paused: false });
  await trigger('A/B switch to Second.mp3');
  const second = find('Preview take');
  await trigger('Preview take', 'onLoadedMetadata');
  expect(starts).toBe(1);
  expect(Reflect.get(second, 'currentTime')).toBe(14.25);
  listing.takes = [{ ...take, id: 'three' }, take, saved];
  await render('turn-2');
  await trigger('Refresh audio');
  expect(find('Preview take')).toBe(second);
  expect(
    nodes()
      .find((n) => n.tagName === 'A')
      ?.getAttribute('href'),
  ).toBe(`${path}/two`);
  await trigger('A/B switch to First.mp3');
  await trigger(
    'Preview take',
    'onLoadedMetadata',
    Object.assign(find('Preview take'), { duration: 10 }),
  );
  expect(Reflect.get(find('Preview take'), 'currentTime')).toBe(10);
  expect(starts).toBe(1);
});

test('on-demand waveform uses both channels and seeks the native player', async () => {
  const mock = installDomShim({
    OfflineAudioContext: class {
      async decodeAudioData() {
        return {
          length: 2,
          numberOfChannels: 2,
          getChannelData: (channel: number) => (channel ? [0, -1] : [0.5, 0]),
        };
      }
    },
  });
  try {
    listing.takes = [take];
    await render();
    await trigger('Audio');
    expect(calls).toHaveLength(1);
    await trigger('Waveform');
    expect(calls[1]?.url).toBe(`${path}/one`);
    await trigger('Preview take', 'onDurationChange');
    expect(
      nodes()
        .filter(
          (n) =>
            n.tagName === 'RECT' && n.getAttribute('fill') === 'currentColor',
        )
        .map((n) => n.getAttribute('height')),
    ).toEqual(['18', '35']);
    await trigger('Seek in waveform', 'onChange', { valueAsNumber: 5 });
    expect(Reflect.get(find('Preview take'), 'currentTime')).toBe(5);
  } finally {
    mock.restore();
  }
});

test('decode failure leaves native controls available; server errors are visible', async () => {
  listing.library = [saved];
  await render();
  await act(async () => panel.current!.open());
  await trigger('Waveform');
  expect(host.textContent).toContain('Waveform unavailable');
  expect(find('Preview take').hasAttribute('controls')).toBe(true);
  globalThis.fetch = (async () =>
    Response.json(
      { error: 'Unsaving refused' },
      { status: 409 },
    )) as unknown as typeof fetch;
  await trigger('Unsave');
  expect(host.textContent).toContain('Unsaving refused');
});

const proposal: AudioListing['proposal'] = {
  id: 'pending',
  action: 'rollback',
  expected: '42',
  program: {
    assets: [{ id: 'song', title: 'Example', kind: 'music' }],
    stations: [['song']],
    ads: ['spot'],
    links: { song: 'dj' },
    dayOnly: ['song'],
    songsPerBreak: 3,
  },
};

test('a proposal without takes has a radio glyph for owner approval', async () => {
  listing.proposal = proposal;
  await render();
  expect(host.children).toHaveLength(1);
  expect(find('Review radio programming').getAttribute('aria-expanded')).toBe(
    'false',
  );
  expect(host.textContent).not.toContain('Upload MP3');
  await trigger('Review radio programming');
  expect(host.textContent).toContain('Review radio rollback');
  expect(calls).toHaveLength(1);
  confirmed = true;
  listing.proposal = null;
  await trigger('Roll back live radio…');
  expect(calls[1]).toMatchObject({
    url: `${path}/approve`,
    init: { method: 'POST', body: '{"id":"pending"}' },
  });
  expect(host.textContent).toContain('Radio programming rolled back.');
  await trigger('Close audio');
  expect(host.children).toHaveLength(0);
});

test('saving never publishes; review shows programming, confirmation approves only the pending ID', async () => {
  listing.takes = [take];
  listing.proposal = proposal;
  await render();
  await trigger('Review radio programming');
  for (const text of [
    'Review radio rollback',
    'revision 42',
    'Example',
    'music · song',
    'Station 1: song',
    'Ads: spot',
    'song → dj',
    'Day only: song',
    '3 songs per break',
  ])
    expect(host.textContent).toContain(text);
  listing.takes = [{ ...take, saved: true }];
  await trigger('Save privately');
  expect(
    nodes().some((n) => n.getAttribute('aria-label') === 'Delete unsaved take'),
  ).toBe(false);
  listing.takes = [take];
  await trigger('Unsave');
  await trigger('Roll back live radio…');
  await trigger('Delete unsaved take');
  expect(calls.map((c) => c.init.method)).toEqual([
    'GET',
    'PUT',
    'GET',
    'PUT',
    'GET',
  ]);
  expect(calls[1]?.init.body).toBe('{"saved":true}');
  expect(calls[3]?.init.body).toBe('{"saved":false}');
  confirmed = true;
  listing.proposal = null;
  await trigger('Roll back live radio…');
  expect(calls[5]).toMatchObject({
    url: `${path}/approve`,
    init: {
      method: 'POST',
      body: '{"id":"pending"}',
      headers: { 'content-type': 'application/json' },
    },
  });
  expect(host.textContent).not.toContain('live radio');
  listing.takes = [];
  await trigger('Delete unsaved take');
  expect(calls[7]?.url).toBe(`${path}/one`);
  expect(calls[7]?.init.method).toBe('DELETE');
  expect(calls[7]?.init.body).toBeUndefined();
  expect(calls[8]?.init.method).toBe('GET');
});

test('household review labels the destination, restore, order, UI, retained hashes and sends the exact approval target', async () => {
  const sha256 = 'a'.repeat(64);
  listing.proposal = {
    ...proposal,
    target: 'household',
    restore: '7',
    program: {
      ...proposal.program,
      assets: [{ ...proposal.program.assets[0]!, sha256, bytes: 1500 }],
      stations: [['song', 'next'], [], []],
      ui: { headline: 'Morning', accent: 'gold' },
    },
  };
  await render();
  await trigger('Review radio programming');
  for (const text of [
    'Radio Folly household site',
    'Restore revision 7',
    'Station 1: song → next',
    'Headline: Morning',
    'Accent: gold',
    'Retained audio',
    sha256,
    '1500 bytes',
    'stays in site history',
  ])
    expect(host.textContent).toContain(text);
  const button = 'Roll back Radio Folly household site…';
  await trigger(button);
  expect(calls).toHaveLength(1);
  confirmed = true;
  listing.proposal = null;
  await trigger(button);
  expect(calls[1]).toMatchObject({
    url: `${path}/approve`,
    init: { method: 'POST', body: '{"id":"pending","target":"household"}' },
  });
});
