import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { ActivityDetails } from '../../src/web/views/mate/activity.tsx';
import { AgentMark } from '../../src/web/views/mate/agent-mark.tsx';
import { CallPanel } from '../../src/web/views/mate/call-panel.tsx';
import { MateScreen } from '../../src/web/views/mate/index.tsx';
import {
  activityReport,
  idleCheckpoint,
  turnActivity,
} from '../../src/web/views/mate/lib/activity.ts';
import {
  contentRefusal,
  countRefusal,
  refusal,
} from '../../src/web/views/mate/lib/attachments.ts';
import { Drafts } from '../../src/web/views/mate/lib/drafts.ts';
import {
  asMessage,
  emptyView,
  isRunning,
  mergeMessages,
  parseEvent,
  reduce,
  runningModel,
} from '../../src/web/views/mate/lib/events.ts';
import {
  classifyReference,
  messageReferences,
} from '../../src/web/views/mate/lib/references.ts';
import {
  ComposerByline,
  MessageList,
} from '../../src/web/views/mate/messages.tsx';
import {
  PendingWake,
  WorkerDetails,
} from '../../src/web/views/mate/turn-header.tsx';
import {
  encodeS16le,
  Framer,
  Resampler,
  S16leDecoder,
} from '../../src/web/views/mate/voice/pcm.ts';
import {
  emptyTranscript,
  parseTalk,
  talkUrl,
  transcribe,
} from '../../src/web/views/mate/voice/talk.ts';
import { SettingsScreen } from '../../src/web/views/settings/layout.tsx';
import { type DomShim, installDomShim } from '../harness/dom.ts';
import { chooseMenuOption } from '../harness/picker.ts';

describe('mate event stream reducer', () => {
  test('a worker update clears suspension, but a busy update alone does not', () => {
    const paused = reduce(emptyView(false), {
      type: 'state',
      busy: false,
      sandbox: 'worker',
      sandboxState: 'suspended',
    });
    const waiting = reduce(paused, { type: 'state', busy: true });
    expect(waiting.sandboxState).toBe('suspended');
    const awake = reduce(waiting, {
      type: 'state',
      busy: true,
      sandbox: 'worker',
    });
    expect(awake.sandboxState).toBe('active');
    expect(
      reduce(awake, { type: 'state', busy: false, sandbox: null }).sandboxState,
    ).toBe('none');
  });

  test('tracks working -> live -> tool -> step -> final and resets', () => {
    let view = emptyView(false);
    expect(isRunning(view)).toBe(false);

    view = reduce(view, { type: 'state', busy: true });
    expect(view.awaiting).toBe(true);
    expect(isRunning(view)).toBe(true);

    view = reduce(view, { type: 'working' });
    expect(view.awaiting).toBe(false);
    expect(view.turn).toEqual({ text: '', status: null, tools: [], steps: [] });

    view = reduce(view, { type: 'live', text: 'Working…', status: 'Reading' });
    view = reduce(view, {
      type: 'tool',
      tool: { id: 't1', title: 'bash', state: 'in_progress' },
    });
    view = reduce(view, {
      type: 'tool',
      tool: { id: 't1', title: 'bash', state: 'complete' },
    });
    view = reduce(view, { type: 'step', text: 'Model: gpt-5' });
    expect(view.turn?.tools).toEqual([
      { id: 't1', title: 'bash', state: 'complete' },
    ]);
    expect(view.turn?.steps).toEqual(['Model: gpt-5']);
    expect(runningModel(view)).toBe('gpt-5');
    const fallback = reduce(view, {
      type: 'step',
      text: 'Model: retired/legacy-model',
    });
    expect(
      runningModel(reduce(fallback, { type: 'step', text: 'another step' })),
    ).toBe('retired/legacy-model');

    view = reduce(view, {
      type: 'final',
      message: {
        id: 'm1',
        role: 'assistant',
        author: 'mate',
        text: 'Done.',
        tools: [{ id: 't1', title: 'bash', state: 'complete' }],
        steps: ['Model: gpt-5'],
        outcome: 'done',
        createdAt: '2026-01-01T00:00:00Z',
      },
    });
    expect(view.turn).toBeNull();
    expect(view.messages).toHaveLength(1);

    view = reduce(view, { type: 'reset' });
    expect(view.stale).toBe(true);
  });

  test('merges duplicate messages and parses SSE payloads safely', () => {
    const merged = mergeMessages(
      [
        {
          id: 'm1',
          role: 'user',
          author: 'jon',
          text: 'hi',
          tools: [],
          steps: [],
          outcome: null,
          createdAt: '2026-01-01T00:00:00Z',
        },
      ],
      [
        {
          id: 'm1',
          role: 'user',
          author: 'jon',
          text: 'hi there',
          tools: [],
          steps: [],
          outcome: null,
          createdAt: '2026-01-01T00:00:00Z',
        },
      ],
    );
    expect(merged).toHaveLength(1);
    expect(merged[0]?.text).toBe('hi there');
    expect(parseEvent('state', '{"busy":true}')).toEqual({
      type: 'state',
      busy: true,
    });
    expect(parseEvent('live', 'not-json')).toBeNull();
  });

  test('Team replies keep their own names across history and final events without displaying IDs', () => {
    const saved = asMessage({
      id: 'm1',
      role: 'assistant',
      text: 'First answer',
      authorName: 'Gale & Tide',
      authorId: 'hidden-one',
    })!;
    const next = parseEvent(
      'final',
      JSON.stringify({
        id: 'm2',
        role: 'assistant',
        text: 'Second answer',
        authorName: 'Pilot',
        authorId: 'hidden-two',
        outcome: 'done',
      }),
    )!;
    const view = reduce({ ...emptyView(), messages: [saved] }, next);
    const messages = mergeMessages(view.messages, [
      asMessage({ id: 'm1', role: 'assistant', text: 'First answer' })!,
      asMessage({
        id: 'm3',
        role: 'assistant',
        text: 'Legacy answer',
        authorId: 'hidden-three',
      })!,
    ]);
    const html = renderToStaticMarkup(
      <MessageList view={{ ...view, messages }} threadId="t" emptyLabel="" />,
    );
    expect(html).toMatch(
      /Gale &amp; Tide.*First answer.*Pilot.*Second answer.*Legacy answer/s,
    );
    expect(html.match(/Pilot/g)).toHaveLength(1);
    expect(html).not.toContain('hidden-');
  });

  test('keeps failure summaries in live tools and saved turns', () => {
    const tool = { id: 't1', title: 'bash', state: 'error' } as const;
    const known = {
      ...tool,
      failure: 'failed' as const,
      afterSteps: 1,
      diagnostic: 'Process exited with code 2.',
    };
    const successful = { ...tool, id: 't2', state: 'complete' } as const;
    const unknown = { ...tool, id: 't3' };
    const malformed = { ...tool, id: 't4' };
    const blank = { ...tool, id: 't5' };
    const tools = [
      known,
      { ...successful, diagnostic: 'Not a failure', failure: 'failed' },
      unknown,
      {
        ...malformed,
        diagnostic: { message: 'not a string' },
        failure: 'maybe',
        afterSteps: -1,
      },
      { ...blank, diagnostic: '  ' },
    ];
    const message = { id: 'm1', role: 'assistant', tools, outcome: 'done' };
    const saved = asMessage(message);
    if (!saved) throw new Error('Expected a saved turn');
    expect(saved.tools).toEqual([known, successful, unknown, malformed, blank]);
    expect(parseEvent('final', JSON.stringify(message))).toEqual({
      type: 'final',
      message: saved,
    });
    let view = emptyView();
    for (const input of tools) {
      const event = parseEvent('tool', JSON.stringify(input));
      if (event) view = reduce(view, event);
    }
    expect(view.turn?.tools).toEqual(saved.tools);
  });
});

describe('mate drafts, attachments, and references', () => {
  test('persists drafts and clears them only when sent text matches', () => {
    const drafts = new Drafts('jon');
    drafts.write('thread:t1', 'hello world');
    expect(drafts.read('thread:t1')).toBe('hello world');
    drafts.sent('thread:t1', 'different');
    expect(drafts.read('thread:t1')).toBe('hello world');
    drafts.sent('thread:t1', '  hello world ');
    expect(drafts.read('thread:t1')).toBeNull();
  });

  test('validates file attachments and text encoding', () => {
    expect(
      refusal({ name: 'pic.png', type: 'image/png', size: 1024 }),
    ).toBeNull();
    expect(
      refusal({ name: 'huge.png', type: 'image/png', size: 5 * 1024 * 1024 }),
    ).toContain('4 MiB');
    expect(
      refusal({ name: 'bin.exe', type: 'application/octet-stream', size: 12 }),
    ).toContain('not a supported');
    expect(contentRefusal('bad.txt', 'ok\ufffd')).toContain('UTF-8');
    expect(contentRefusal('good.txt', 'hello world')).toBeNull();
    expect(countRefusal(5)).toContain('4 files');
  });

  test('classifies kthx, ChatGPT, and Gemini HTTPS references outside code blocks', () => {
    expect(classifyReference('http://demo.kthx.dev')).toBeNull();
    expect(classifyReference('https://demo.kthx.dev/app')).toEqual({
      provider: 'kthx',
      href: 'https://demo.kthx.dev/app',
      label: 'demo',
    });
    const refs = messageReferences(
      'Check https://alpha-1.kthx.dev/! and `https://ignore.kthx.dev` and https://chatgpt.com/share/1.',
    );
    expect(refs.map((r) => r.provider)).toEqual(['kthx', 'ChatGPT']);
  });
});

describe('mate voice protocol and PCM DSP', () => {
  test('constructs talk URLs and updates transcripts', () => {
    expect(
      talkUrl({ protocol: 'https:', host: 'kthx.tail.ts.net' }, 't 1', 'spuds'),
    ).toBe('wss://kthx.tail.ts.net/talk?thread=t%201&voice=spuds');

    const msg = parseTalk('{"type":"heard","text":"hello","final":true}');
    expect(msg).toEqual({ type: 'heard', text: 'hello', final: true });
    if (msg) {
      const next = transcribe(emptyTranscript, msg);
      expect(next.heard).toBe('hello');
      expect(next.heardFinal).toBe(true);
    }

    const switched = transcribe(emptyTranscript, {
      type: 'voice',
      voice: 'spuds',
      label: 'Spuds Oxley',
    });
    expect(switched).toMatchObject({
      voice: 'spuds',
      voiceLabel: 'Spuds Oxley',
    });
  });

  test('resamples, frames 20ms PCM buffers, and decodes S16LE', () => {
    const resampler = new Resampler(24_000, 48_000);
    const up = resampler.push(new Float32Array([0, 0.5, 1, 0.5]));
    expect(up.length).toBeGreaterThan(4);

    const framer = new Framer(4);
    expect(framer.push(new Float32Array([0.1, 0.2, 0.3]))).toHaveLength(0);
    const frames = framer.push(new Float32Array([0.4, 0.5]));
    expect(frames).toHaveLength(1);
    expect(frames[0]?.byteLength).toBe(8);

    const decoder = new S16leDecoder();
    const pcm = encodeS16le(new Float32Array([0.5, -0.5]));
    const decoded = decoder.push(pcm);
    expect(decoded.length).toBe(2);
    expect(decoded[0]).toBeCloseTo(0.5, 2);
    expect(decoded[1]).toBeCloseTo(-0.5, 2);
  });
});

describe('role gating in SettingsScreen and CallPanel rendering', () => {
  test('keeps personal settings and explicitly denies an Agent tokens bookmark', () => {
    const memberMarkup = renderToStaticMarkup(
      <SettingsScreen
        principal={{ id: 'm1', displayName: 'Sarah', role: 'member' }}
        path="/settings/identity"
        onNavigate={() => undefined}
      />,
    );
    expect(memberMarkup).toContain('Access required');
    expect(memberMarkup).toContain('>Account<');
    expect(memberMarkup).toContain('>My assistant<');
    expect(memberMarkup).toContain('>Privacy &amp; memory<');
    expect(memberMarkup).not.toContain('>Identity<');
    expect(memberMarkup).not.toContain('Agent tokens');
    expect(memberMarkup).not.toContain('>Connections<');
    expect(memberMarkup).not.toContain('>Installation<');
    expect(memberMarkup).not.toContain('>Danger zone<');

    const adminMarkup = renderToStaticMarkup(
      <SettingsScreen
        principal={{ id: 'a1', displayName: 'Jon', role: 'admin' }}
        path="/settings/identity"
        onNavigate={() => undefined}
      />,
    );
    expect(adminMarkup).toContain('>Voice &amp; channels<');
    expect(adminMarkup).toContain('>My assistant<');
    expect(adminMarkup).not.toContain('>Installation<');
    expect(adminMarkup).toContain('Agent tokens');
    expect(adminMarkup).not.toContain('Operator credentials');
  });

  test('renders CallPanel transcript state and live voice switcher in kthx aesthetic', () => {
    const markup = renderToStaticMarkup(
      <CallPanel
        state="live"
        transcript={{
          heard: 'Check rack health',
          heardFinal: true,
          saying: 'All nodes are healthy.',
          tool: 'net_health',
        }}
        voices={[
          { id: 'pvc', label: 'PVC' },
          { id: 'spuds', label: 'Spuds Oxley' },
          { id: 'vector', label: 'Vector' },
        ]}
        voice="spuds"
        canSwitchVoice
        onVoiceChange={() => undefined}
        onHangup={() => undefined}
      />,
    );
    expect(markup).toContain('On a call with mate');
    expect(markup).toContain('Check rack health');
    expect(markup).toContain('Using net_health…');
    expect(markup).toContain('Spuds Oxley');
    expect(markup).toContain('Hang up');
  });
});

describe('MateScreen mounted interactions', () => {
  let dom: DomShim;
  const origFetch = globalThis.fetch;
  const origEventSource = globalThis.EventSource;

  const storage = new Map<string, string>();
  beforeAll(() => {
    dom = installDomShim({
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
        removeItem: (key: string) => storage.delete(key),
      },
    });
  });

  afterAll(() => {
    globalThis.fetch = origFetch;
    globalThis.EventSource = origEventSource;
    dom.restore();
  });

  test('loads threads, displays messages, sends a message, and stops a running turn', async () => {
    const calls: { url: string; method: string; body?: string }[] = [];

    class FakeEventSource {
      private listeners = new Map<string, ((event: unknown) => void)[]>();
      constructor(public url: string) {
        queueMicrotask(() => {
          for (const fn of this.listeners.get('open') ?? []) fn({});
        });
      }
      addEventListener(type: string, fn: (event: unknown) => void) {
        const list = this.listeners.get(type) ?? [];
        list.push(fn);
        this.listeners.set(type, list);
      }
      close() {}
    }

    globalThis.EventSource = FakeEventSource as unknown as typeof EventSource;
    globalThis.fetch = (async (
      input: string | URL | Request,
      init?: RequestInit,
    ) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';
      calls.push({
        url,
        method,
        body: typeof init?.body === 'string' ? init.body : undefined,
      });

      if (url === '/api/mate/me') {
        return Response.json({
          person: {
            id: 'jon',
            name: 'Jon',
            profile: 'operator',
            voice: true,
            admin: true,
          },
          canManageAgents: true,
          profileSprites: {
            operator: {
              role: 'Gardener',
              body: 'Claws',
              color: 'Mint',
              seed: 1,
            },
          },
          profiles: ['operator', 'member'],
          models: ['gpt-5'],
          modelEfforts: { 'gpt-5': ['low', 'high'] },
          turnsToday: 3,
        });
      }
      if (url === '/api/mate/threads') {
        return Response.json({
          threads: [
            {
              id: 't1',
              title: 'Cluster check',
              role: 'owner',
              sprite: 'inky',
              model: 'gpt-5',
              profile: 'operator',
              state: 'running',
              updatedAt: new Date().toISOString(),
            },
          ],
        });
      }
      if (url.startsWith('/api/mate/threads/t1/messages') && method === 'GET') {
        return Response.json({
          messages: [
            {
              id: 'm1',
              role: 'assistant',
              author: 'mate',
              text: 'Checking cluster nodes now.',
              tools: [],
              steps: [],
              outcome: null,
              createdAt: '2026-01-01T00:00:00Z',
            },
          ],
          hasEarlier: false,
        });
      }
      if (url === '/api/mate/threads/t1/stop' && method === 'POST') {
        return Response.json({ ok: true });
      }
      return Response.json({});
    }) as typeof fetch;

    const host = dom.document.createElement('div');
    const root = createRoot(host as unknown as Element);

    await act(async () => {
      root.render(
        <MateScreen
          principal={{ id: 'jon', displayName: 'Jon', role: 'admin' }}
          threadId="t1"
          onNavigate={() => undefined}
        />,
      );
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(host.textContent).toContain('Cluster check');
    expect(host.textContent).toContain('Checking cluster nodes now.');

    const findByAria = (
      node: typeof host,
      label: string,
    ): typeof host | null => {
      if (node.getAttribute?.('aria-label') === label) return node;
      for (const child of node.childNodes) {
        const hit = findByAria(child as typeof host, label);
        if (hit) return hit;
      }
      return null;
    };

    const avatar = findByAria(host, 'Agent: operator');
    expect(avatar?.getAttribute('type')).toBe('button');
    expect(avatar?.getAttribute('aria-describedby')).toBeTruthy();
    expect(
      avatar?.childNodes[0]?.childNodes[0]?.getAttribute('data-persona'),
    ).toBe('Claws');
    const modelBtn = findByAria(host, 'Model for the next reply');
    expect(modelBtn?.getAttribute('data-slot')).toBe('model-selector-trigger');
    expect(modelBtn?.getAttribute('disabled')).toBeNull();
    expect(modelBtn?.textContent).toContain('gpt-5');
    const controlGroup = modelBtn?.parentNode as typeof host;
    const effortBtn = findByAria(
      controlGroup,
      'Thinking effort for the next reply',
    );
    expect(effortBtn).toBeNull();
    expect(modelBtn?.getAttribute('aria-description')).toBe('gpt-5 · Default');
    const toolbar = controlGroup.parentNode as typeof host;
    expect(findByAria(toolbar, 'Message mode')).toBeNull();
    expect(findByAria(toolbar, 'Post human note')).toBeNull();
    expect(toolbar.parentNode?.parentNode?.getAttribute('data-slot')).toBe(
      'prompt-input-footer',
    );

    expect(findByAria(host, 'Inspector')).toBeNull();
    expect(findByAria(host, 'New chat')).toBeTruthy();
    expect(findByAria(host, 'Actions for Cluster check')).toBeTruthy();
    expect(findByAria(host, 'Add attachment or link')).toBeTruthy();
    const bench = findByAria(host, 'Workbench')!;
    const key = Object.keys(bench).find((key) =>
      key.startsWith('__reactProps$'),
    )!;
    await act(async () => Reflect.get(bench, key).onClick());
    expect(findByAria(host, 'Back to chat')).toBeTruthy();
    expect(host.textContent).toContain('Archive session');
    expect(host.textContent).toContain('Share');
    expect(host.textContent).toContain('Inspector');
    const tab = findByAria(host, 'Inspector')!;
    const props = Object.keys(tab).find((name) =>
      name.startsWith('__reactProps$'),
    )!;
    await act(async () =>
      Reflect.get(tab, props).onKeyDown({
        key: 'Enter',
        target: tab,
        currentTarget: tab,
      }),
    );
    expect(host.textContent).toContain('No assignments yet.');
    expect(host.textContent).toContain('What’s active');
    expect(host.textContent).not.toContain('Configure routing');

    const stopBtn = findByAria(host, 'Stop');
    expect(stopBtn).not.toBeNull();
    const propKey = stopBtn
      ? Object.keys(stopBtn).find((k) => k.startsWith('__reactProps$'))
      : undefined;
    const onClick = propKey
      ? (stopBtn as unknown as Record<string, { onClick?: () => void }>)[
          propKey
        ]?.onClick
      : undefined;
    expect(onClick).toBeDefined();
    await act(async () => {
      onClick?.();
    });

    expect(
      calls.some(
        (c) => c.url === '/api/mate/threads/t1/stop' && c.method === 'POST',
      ),
    ).toBe(true);

    await act(async () => {
      root.unmount();
    });
  });

  test('renders kthx startup screen with usage telemetry, inline selectors and no duplicate session or suggestion buttons', async () => {
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/mate/me') {
        return Response.json({
          person: {
            id: 'jon',
            name: 'Jon',
            profile: 'builder',
            voice: true,
            admin: true,
          },
          profiles: ['operator', 'builder'],
          personalProfile: { id: 'operator', personalChat: true },
          models: ['gpt-5', 'claude-4'],
          profileNames: { operator: 'Crew Operator' },
          profileModels: { operator: 'gpt-5' },
          defaultModel: 'claude-4',
          voices: [{ id: 'pvc', label: 'PVC' }],
          defaultVoice: 'pvc',
          turnsToday: 7,
        });
      }
      if (url === '/api/mate/threads') {
        return Response.json({
          threads: [
            {
              id: 't-recent',
              title: 'DNS audit',
              profile: 'operator',
              state: 'idle',
              turns: 3,
              updatedAt: new Date().toISOString(),
            },
          ],
        });
      }
      return Response.json({});
    }) as typeof fetch;

    const host = dom.document.createElement('div');
    const root = createRoot(host as unknown as Element);

    await act(async () => {
      root.render(
        <MateScreen
          principal={{ id: 'jon', displayName: 'Jon', role: 'admin' }}
          threadId={null}
          onNavigate={() => undefined}
        />,
      );
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(host.textContent).not.toContain('CREW_');
    expect(host.textContent).not.toContain('----------/CREW');
    expect(host.textContent).toContain('Ready, Jon. What are we shipping?');
    expect(host.textContent).toContain('7 turns today');
    expect(host.textContent).not.toContain('Check cluster health');
    expect(host.textContent).not.toContain('Recent sessions');
    expect(host.textContent).not.toContain('DNS audit');

    const findByAttribute = (
      node: typeof host,
      name: string,
      value: string,
    ): typeof host | null => {
      if (node.getAttribute?.(name) === value) return node;
      for (const child of node.childNodes) {
        const hit = findByAttribute(child as typeof host, name, value);
        if (hit) return hit;
      }
      return null;
    };
    expect(
      findByAttribute(host, 'class', 'ghost-fleet')?.getAttribute(
        'aria-hidden',
      ),
    ).toBe('true');
    expect(
      findByAttribute(host, 'aria-label', 'Default agent: Personal chat'),
    ).toBeTruthy();

    expect(findByAttribute(host, 'aria-label', 'Chat with')?.textContent).toBe(
      'Personal chat',
    );
    expect(findByAttribute(host, 'aria-label', 'Model')?.textContent).toBe(
      'claude-4',
    );
    expect(findByAttribute(host, 'aria-label', 'Space')).not.toBeNull();

    const controls = findByAttribute(host, 'id', 'new-chat-options')!;
    expect(controls.getAttribute('class')).not.toContain('max-sm:hidden');
    expect(controls.textContent).toBe('Personal chat');
    expect(controls.textContent).not.toContain('Private');
    expect(findByAttribute(host, 'aria-label', 'Space')?.textContent).toBe(
      'Private',
    );
    expect(findByAttribute(host, 'aria-label', 'Voice call')).not.toBeNull();
    expect(host.textContent).not.toContain('Chat options');
    await act(async () => {
      root.unmount();
    });
  });

  test('submits personal chat unqualified and keeps Agent and Team targets distinct', async () => {
    storage.set('kthx.default-agent:jon', 'reviewer');
    const edits: unknown[] = [];
    const proposals: unknown[] = [];
    const bodies: unknown[] = [];
    globalThis.fetch = (async (input, init) => {
      const path = String(input);
      if (path === '/api/mate/memories') {
        proposals.push(JSON.parse(String(init?.body)));
        return Response.json({ pending: true });
      }
      if (path === '/api/mate/chat-identity') {
        if (init?.method === 'PUT') {
          const edit = JSON.parse(String(init.body));
          edits.push(edit);
          return Response.json(edit);
        }
        return Response.json({
          name: 'Personal chat',
          soul: 'Keep me',
          revision: 'r1',
        });
      }
      if (path === '/api/mate/me') {
        return Response.json({
          person: { id: 'jon', name: 'Jon', profile: 'reviewer', voice: false },
          profiles: ['reviewer', 'team_docs'],
          personalProfile: { id: 'internal-chat', personalChat: true },
          profileNames: { reviewer: 'Docs reviewer', team_docs: 'Docs' },
          teamTargets: {
            team_docs: {
              coordinator: 'Reviewer',
              description: 'Check the docs',
            },
          },
          profileDescriptions: { reviewer: 'Reviews documentation' },
          profileModels: { reviewer: 'gpt-5' },
        });
      }
      if (path === '/api/mate/threads') {
        if (init?.method === 'POST') {
          bodies.push(JSON.parse(String(init.body)));
          return Response.json(
            { error: 'test keeps composer open' },
            { status: 400 },
          );
        }
        return Response.json({ threads: [] });
      }
      return Response.json({});
    }) as typeof fetch;
    const host = dom.document.createElement('div');
    const root = createRoot(host as unknown as Element);
    const all = (node: typeof host): (typeof host)[] => [
      node,
      ...node.childNodes.flatMap(all),
    ];
    const byAria = (label: string) =>
      all(host).find((node) => node.getAttribute('aria-label') === label)!;
    const reactProps = <T,>(node: typeof host): T => {
      const key = Object.keys(node).find((name) =>
        name.startsWith('__reactProps$'),
      )!;
      return (node as unknown as Record<string, T>)[key]!;
    };
    const send = async (message = 'Check the docs') => {
      await act(async () =>
        reactProps<{
          onChange: (event: { currentTarget: { value: string } }) => void;
        }>(byAria('Message')).onChange({
          currentTarget: { value: message },
        }),
      );
      const form = all(host).find(
        (node) => node.getAttribute('data-slot') === 'prompt-input',
      )!;
      await act(async () =>
        reactProps<{
          onSubmit: (event: { preventDefault: () => void }) => void;
        }>(form).onSubmit({ preventDefault() {} }),
      );
    };
    try {
      await act(async () =>
        root.render(
          <MateScreen
            principal={{ id: 'jon', displayName: 'Jon', role: 'admin' }}
            threadId={null}
            onNavigate={() => undefined}
          />,
        ),
      );
      const picker = byAria('Chat with');
      const trigger = byAria('Default agent: Personal chat');
      const open = () =>
        act(async () =>
          reactProps<{ onClick: (event: unknown) => void }>(trigger).onClick({
            defaultPrevented: false,
          }),
        );
      expect(picker.textContent).toBe('Personal chat');
      await send('/remember Use Atlantic time');
      expect(proposals).toEqual([
        { action: 'suggest', text: 'Use Atlantic time' },
      ]);
      expect(bodies).toHaveLength(0);
      await send();
      await open();
      const name = all(dom.document.body).find((n) => n.tagName === 'INPUT')!;
      await act(async () =>
        reactProps<{ onChange: (event: unknown) => void }>(name).onChange({
          target: { value: 'Skipper' },
        }),
      );
      const save = all(dom.document.body).find(
        (n) => n.tagName === 'BUTTON' && n.textContent === 'Save name',
      )!;
      await act(async () =>
        reactProps<{ onClick: () => void }>(save).onClick(),
      );
      expect(edits).toEqual([
        { name: 'Skipper', soul: 'Keep me', revision: 'r1' },
      ]);
      expect(picker.textContent).toBe('Skipper');
      expect(all(dom.document.body).some((n) => n.tagName === 'SELECT')).toBe(
        false,
      );
      await open();
      await chooseMenuOption(
        picker,
        dom.document.body,
        'Docs reviewerReviews documentationgpt-5',
      );
      expect(picker.textContent).toBe('Docs reviewer');
      expect(byAria('Default agent: Skipper')).toBeTruthy();
      await send();
      await chooseMenuOption(
        picker,
        dom.document.body,
        'Team · DocsCoordinator: Reviewer · Check the docsDefault model',
      );
      expect(picker.textContent).toBe('Team · Docs');
      expect(byAria('Default agent: Skipper')).toBeTruthy();
      await send();
      await chooseMenuOption(
        picker,
        dom.document.body,
        'SkipperYour personal assistantDefault model',
      );
      await send();
      expect(bodies).toEqual([
        { text: 'Check the docs' },
        { text: 'Check the docs', profile: 'reviewer' },
        { text: 'Check the docs', profile: 'team_docs' },
        { text: 'Check the docs' },
      ]);
    } finally {
      storage.clear();
      await act(async () => root.unmount());
    }
  });

  test('shows the displayed agent avatar and one hashtag glyph for both space scopes', async () => {
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/mate/me') {
        return Response.json({
          person: {
            id: 'jon',
            name: 'Jon',
            profile: 'legacy',
            voice: false,
          },
          profiles: ['operator', 'builder'],
          profileNames: { operator: 'Crew Operator' },
          defaultSprite: {
            role: 'Maintenance',
            body: 'Rust',
            color: 'Sky',
            seed: 0,
          },
          profileSprites: {
            operator: 'inky',
            builder: { role: 'Gardener', body: 'Cat', color: 'Mint', seed: 1 },
          },
          spaces: ['ops', 'household'],
        });
      }
      if (url === '/api/mate/threads') return Response.json({ threads: [] });
      return Response.json({});
    }) as typeof fetch;

    const host = dom.document.createElement('div');
    const root = createRoot(host as unknown as Element);
    const all = (node: typeof host): (typeof host)[] => [
      node,
      ...node.childNodes.flatMap((child) => all(child as typeof host)),
    ];
    const byAria = (label: string) =>
      all(host).find((node) => node.getAttribute('aria-label') === label)!;
    const markOf = (trigger: typeof host) =>
      all(trigger).find(
        (node) =>
          node.tagName === 'SPAN' &&
          node.getAttribute('aria-hidden') === 'true',
      )!;
    const hashOf = (trigger: typeof host) =>
      all(trigger).find(
        (node) =>
          node.tagName === 'SVG' &&
          (node.getAttribute('class') ?? '')
            .split(/\s+/)
            .includes('lucide-hash'),
      );
    try {
      await act(async () => {
        root.render(
          <MateScreen
            principal={{ id: 'jon', displayName: 'Jon', role: 'admin' }}
            threadId={null}
            onNavigate={() => undefined}
          />,
        );
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 20));
      });

      const agent = byAria('Agent');
      const space = byAria('Space');
      expect(agent.textContent).toBe('Crew Operator');
      expect(markOf(agent).getAttribute('class')).toContain('size-12');
      expect(markOf(agent).childNodes[0]?.tagName).toBe('CANVAS');
      expect(markOf(agent).childNodes[0]?.getAttribute('data-persona')).toBe(
        'Rust',
      );
      expect(space.textContent).toBe('Private');
      expect(hashOf(space)?.getAttribute('aria-hidden')).toBe('true');

      await chooseMenuOption(
        agent,
        dom.document.body,
        'builderGeneral assistanceDefault model',
      );
      expect(agent.textContent).toBe('builder');
      expect(markOf(agent).childNodes[0]?.getAttribute('data-persona')).toBe(
        'Claws',
      );
      expect(markOf(agent).childNodes[0]?.tagName).toBe('CANVAS');
      expect(markOf(agent).childNodes[0]?.getAttribute('data-pose')).toBe(
        'idle',
      );

      await chooseMenuOption(space, dom.document.body, '#ops');
      expect(space.textContent).toBe('#ops');
      expect(hashOf(space)).toBeDefined();
      await chooseMenuOption(space, dom.document.body, 'Private');
      expect(space.textContent).toBe('Private');
      expect(hashOf(space)).toBeDefined();
    } finally {
      await act(async () => {
        root.unmount();
      });
    }
  });

  test('leaves the agent trigger without a generated avatar for a placeholder profile', async () => {
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/mate/me') {
        return Response.json({
          person: { id: 'jon', name: 'Jon', profile: '', voice: false },
          profiles: ['operator'],
        });
      }
      if (url === '/api/mate/threads') return Response.json({ threads: [] });
      return Response.json({});
    }) as typeof fetch;

    const host = dom.document.createElement('div');
    const root = createRoot(host as unknown as Element);
    const all = (node: typeof host): (typeof host)[] => [
      node,
      ...node.childNodes.flatMap((child) => all(child as typeof host)),
    ];

    try {
      await act(async () => {
        root.render(
          <MateScreen
            principal={{ id: 'jon', displayName: 'Jon', role: 'admin' }}
            threadId={null}
            onNavigate={() => undefined}
          />,
        );
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 20));
      });

      const agent = all(host).find(
        (node) => node.getAttribute('aria-label') === 'Agent',
      )!;
      expect(agent.textContent).toBe('Agent');
      expect(
        all(agent).some((node) =>
          (node.getAttribute('class') ?? '').includes('inline-grid'),
        ),
      ).toBe(false);
    } finally {
      await act(async () => {
        root.unmount();
      });
    }
  });

  test('marks the live Discord voice and shows the call banner', async () => {
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/mate/me') {
        return Response.json({
          person: {
            id: 'jon',
            name: 'Jon',
            profile: 'operator',
            voice: true,
            admin: true,
          },
          profiles: ['operator'],
          voices: [
            { id: 'pvc', label: 'PVC' },
            { id: 'spuds', label: 'Spuds Oxley' },
          ],
          defaultVoice: 'pvc',
        });
      }
      if (url === '/api/mate/discord/voice') {
        return Response.json({ inCall: true, voice: 'spuds' });
      }
      if (url === '/api/mate/threads') return Response.json({ threads: [] });
      return Response.json({});
    }) as typeof fetch;

    const host = dom.document.createElement('div');
    const root = createRoot(host as unknown as Element);

    await act(async () => {
      root.render(
        <MateScreen
          principal={{ id: 'jon', displayName: 'Jon', role: 'admin' }}
          threadId={null}
          onNavigate={() => undefined}
        />,
      );
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(host.textContent).toContain('Crew is in a Discord voice call');
    expect(host.textContent).toContain('Spuds Oxley');

    const findByAria = (
      node: typeof host,
      label: string,
    ): typeof host | null => {
      if (node.getAttribute?.('aria-label') === label) return node;
      for (const child of node.childNodes) {
        const hit = findByAria(child as typeof host, label);
        if (hit) return hit;
      }
      return null;
    };

    const voiceButton = findByAria(host, 'Voice call');
    expect(voiceButton?.getAttribute('title')).toBe('Voice call · Spuds Oxley');

    await act(async () => {
      root.unmount();
    });
  });
});

test('loads uploaded pictures from their thread and leaves Markdown pictures as text', () => {
  const base = {
    author: 'user',
    tools: [],
    steps: [],
    outcome: null,
    createdAt: '',
  };
  const markup = renderToStaticMarkup(
    <MessageList
      emptyLabel=""
      threadId="thread/one"
      view={{
        ...emptyView(false),
        messages: [
          { ...base, role: 'user', id: '1', text: '', imageName: 'photo.png' },
          {
            ...base,
            role: 'assistant',
            id: '2',
            text: '![report chart](https://example.com/chart.png)',
          },
        ],
      }}
    />,
  );
  expect(markup).toContain('src="/api/mate/threads/thread%2Fone/images/1"');
  expect(markup).toContain('report chart');
  expect(markup).not.toContain('example.com');
});

test('the avatar prefers progress notes to tool labels and generic thinking', () => {
  let view = reduce(emptyView(true), { type: 'working' });
  const render = () =>
    renderToStaticMarkup(<ComposerByline view={view} queued={false} />);
  const tool = {
    id: 'a',
    title: 'subagent_run',
    subagent: {
      id: 'child',
      agent: 'foobar',
      role: 'reviewer',
      status: 'running' as const,
    },
  };
  view = reduce(view, {
    type: 'tool',
    tool: { ...tool, state: 'in_progress' },
  });
  expect(render()).toContain('Asking foobar…');
  view = reduce(view, { type: 'step', text: 'Checking the layout' });
  expect(render()).toContain('Checking the layout');
  view = reduce(view, { type: 'tool', tool: { ...tool, state: 'complete' } });
  expect(render()).toContain('Checking the layout');
});

test('shows each phase from queue through tools and stops on final', () => {
  let view = emptyView(true);
  const transcript = (queued = false) =>
    renderToStaticMarkup(
      <MessageList queued={queued} view={view} threadId="t" emptyLabel="" />,
    );
  const render = (queued = false) => {
    expect(transcript(queued)).not.toContain('ink-wave');
    return renderToStaticMarkup(<ComposerByline view={view} queued={queued} />);
  };
  expect(
    renderToStaticMarkup(<ComposerByline view={view} queued={false} />),
  ).toContain('aria-haspopup="dialog"');
  expect(render(true)).toContain('Queued…');
  expect(render()).toContain('Starting…');
  view = reduce(view, { type: 'working' });
  expect(render()).toContain('Thinking…');
  expect(render()).toMatch(/role="tooltip".*Thinking…/s);
  for (const status of ['thinking…', 'Working...', 'Thinking…']) {
    view = reduce(view, { type: 'live', text: '', status });
    expect(render()).toContain('Thinking…');
    if (status !== 'Thinking…') expect(render()).not.toContain(status);
  }
  view = reduce(view, { type: 'live', text: 'First words', status: null });
  expect(render()).toMatch(/role="tooltip".*Writing…/s);
  view = reduce(view, { type: 'live', text: '', status: 'Retrying in 5s' });
  expect(render()).toContain('Retrying in 5s');
  const title = '$ gh pr checks 42';
  view = reduce(view, {
    type: 'tool',
    tool: { id: 'a', title, state: 'complete' },
  });
  view = reduce(view, {
    type: 'tool',
    tool: { id: 'b', title, state: 'in_progress' },
  });
  view = reduce(view, { type: 'live', text: '', status: `${title}…` });
  const active = render();
  expect(active).not.toContain('>Activity');
  expect(active).toContain('1 done');
  expect(active).toContain('1 running');
  expect(active).toMatch(/role="tooltip".*Checking CI…/s);
  expect(active).toContain('data-slot="activity-trigger"');
  expect(active).not.toContain(title);
  expect(active).toContain('aria-expanded="false"');
  expect(active).not.toMatch(/Thinking…|Writing…/);
  view = reduce(view, {
    type: 'tool',
    tool: { id: 'b', title, state: 'complete' },
  });
  expect(render()).not.toContain(title);
  expect(render()).toMatch(/role="tooltip".*Thinking…/s);
  view = reduce(view, { type: 'live', text: '', status: 'Retrying in 5s' });
  expect(render()).toMatch(/role="tooltip".*Retrying in 5s/s);
  expect(render()).not.toContain('ink-wave');
  view = reduce(view, { type: 'live', text: '', status: '$ old preview…' });
  expect(render()).not.toContain('old preview');
  view = reduce(view, {
    type: 'live',
    text: 'All green',
    status: 'Writing...',
  });
  const streaming = render();
  expect(transcript()).toContain('All green');
  expect(transcript()).not.toContain('turn-header');
  expect(streaming).toMatch(/role="tooltip".*Writing…/s);
  expect(streaming).not.toContain('Thinking…');
  expect(transcript()).not.toContain('Copy response');
  const final = asMessage({
    id: 'done',
    role: 'assistant',
    text: '',
    outcome: 'stopped',
  });
  if (!final) throw new Error('Invalid fixture');
  view = reduce(view, { type: 'final', message: final });
  const history = transcript();
  expect(render()).not.toContain('turn-header');
  expect(history).toContain('turn-header');
  expect(render()).not.toContain('ink-wave');
  expect(history).toContain('Stopped');
  expect(history).not.toMatch(/>\s*Activity\s*</);
  expect(history).not.toMatch(/ink-wave|ink-swim|Thinking…|Working…/i);
});

test('assistant replies do not render an avatar during live turns or in history', () => {
  let view = reduce(emptyView(), { type: 'working' });
  const render = () =>
    renderToStaticMarkup(
      <MessageList view={view} threadId="t" emptyLabel="" />,
    );
  expect(render()).not.toContain('data-pose="work"');
  const message = asMessage({
    id: 'answer',
    role: 'assistant',
    text: 'Done',
    createdAt: '2026-12-01T00:00:00Z',
    outcome: 'done',
  });
  if (!message) throw Error('Invalid fixture');
  view = reduce(view, { type: 'final', message });
  expect(render()).not.toContain('data-pose="idle"');
  expect(render()).not.toContain('data-pose="work"');
});

test('only the latest explicit request for input gets a static handoff', () => {
  const answer = asMessage({
    id: 'answer',
    role: 'assistant',
    outcome: 'done',
    text: 'Which environment?',
  });
  if (!answer) throw new Error('Invalid fixture');
  let view = reduce(emptyView(), { type: 'final', message: answer });
  const render = () =>
    renderToStaticMarkup(
      <MessageList view={view} threadId="t" emptyLabel="" />,
    );
  const interactive = (text: string, queued = false) =>
    renderToStaticMarkup(
      <MessageList
        view={reduce(emptyView(), {
          type: 'final',
          message: { ...answer, text: `${text}\n\nYour move` },
        })}
        threadId="t"
        emptyLabel=""
        queued={queued}
        onDecision={() => {}}
      />,
    );
  expect(interactive('Review complete.\n\nConfirm: Deploy staging?')).toMatch(
    /Review complete.*Deploy staging.*Decline.*Confirm/s,
  );
  expect(interactive('Confirm: Deploy staging?', true)).not.toContain(
    'Decline',
  );
  expect(
    interactive('Question: Which environment?\n- Staging\n- Production'),
  ).toMatch(/type="radio".*Staging.*Production.*Submit answer/s);
  expect(interactive('Question: Which branch?')).toContain(
    'aria-label="Which branch?"',
  );
  expect(interactive('Confirm: Deploy?\nNot yet')).toContain('Your move');
  expect(render()).not.toContain('Your move');
  view = reduce(view, {
    type: 'final',
    message: { ...answer, text: 'Which environment?\n\nYour move' },
  });
  expect(render()).toMatch(
    /Which environment\?.*role="status"[^>]*>Your move</s,
  );
  expect(render().match(/Your move/g)).toHaveLength(1);
  expect(render()).not.toMatch(/ink-wave|ink-swim/);
  view = reduce(view, { type: 'working' });
  expect(render()).not.toContain('Your move');
  view = reduce(view, {
    type: 'final',
    message: { ...answer, id: 'next', text: 'All set.' },
  });
  expect(render()).not.toContain('Your move');
});

function ConversationWithByline(props: Parameters<typeof MessageList>[0]) {
  return (
    <>
      <ComposerByline view={props.view} queued={false} />
      <MessageList {...props} />
    </>
  );
}

test('keeps mixed live issues in the byline and diagnostics behind inspection', () => {
  const view = emptyView();
  const render = (inspect: boolean) =>
    renderToStaticMarkup(
      <ConversationWithByline
        inspect={inspect}
        view={{
          ...view,
          turn: {
            text: '',
            status: 'Working…',
            steps: [
              'Model: test',
              'Found the title trigger.',
              'Checking CI next.',
            ],
            tools: [
              { id: '1', title: 'read file', state: 'complete', afterSteps: 1 },
              {
                id: '2',
                title: 'edit file',
                state: 'error',
                failure: 'failed',
                afterSteps: 2,
              },
              {
                id: 'sandbox',
                title: 'Waiting for the sandbox',
                state: 'in_progress',
              },
              {
                id: '3',
                title: '$ gh run watch 42',
                state: 'in_progress',
                afterSteps: 3,
              },
              {
                id: '4',
                title: '$ sleep 30',
                state: 'error',
                failure: 'interrupted',
                afterSteps: 3,
                diagnostic: 'Check its effects before retrying.',
              },
              {
                id: '5',
                title: 'search files',
                state: 'error',
                failure: 'unknown',
                afterSteps: 3,
              },
            ],
          },
        }}
        threadId="t1"
        emptyLabel=""
      />,
    );
  const normal = render(false);
  expect(normal).toMatch(
    /aria-label="Agent".*data-slot="sandbox-glyph".*Waiting for the sandbox.*data-slot="turn-header".*data-slot="activity-trigger".*Checking CI next./s,
  );
  expect(normal).toContain('1 interrupted');
  expect(normal).toContain('1 unknown');
  expect(normal).toContain('1 failed');
  expect(normal).not.toContain('data-slot="trace"');
  expect(normal).not.toContain('Found the title trigger.');
  expect(normal).toContain('1 running');
  expect(normal).not.toContain('2 running');
  expect(normal).not.toContain('gh run watch 42');
  expect(normal).not.toContain('Check its effects before retrying.');
  expect(render(true)).toContain('Check its effects before retrying.');
  expect(normal).not.toContain('agent.toolcall');
});

test('a single progress update needs no activity inspector', () => {
  const view = {
    ...emptyView(),
    turn: {
      text: '',
      status: 'Checking the queue',
      steps: ['Checking the queue'],
      tools: [],
    },
  };
  expect(
    renderToStaticMarkup(<ComposerByline view={view} queued={false} />),
  ).not.toMatch(/ink-wave|activity-trigger/);
  const markup = renderToStaticMarkup(
    <MessageList threadId="one" emptyLabel="" view={view} />,
  );
  expect(markup).toContain('Checking the queue');
  expect(markup).not.toContain('activity-trigger');
});

test('keeps unlabeled activity quiet and never auto-opens details on failure', () => {
  const tools = Array.from({ length: 15 }, (_, i) => ({
    id: String(i),
    title: i < 12 ? '$ echo hello' : 'edit app.ts',
    state: 'complete' as const,
  }));
  const render = () =>
    renderToStaticMarkup(
      <ConversationWithByline
        view={{
          ...emptyView(),
          turn: { text: '', steps: [], status: null, tools },
        }}
        threadId="t1"
        emptyLabel=""
      />,
    );
  const compact = render();
  expect(compact).toContain('aria-description="15 done"');
  expect(compact).not.toContain('actions in');
  expect(compact).not.toContain('Run a command');
  expect(compact).not.toContain('echo hello');
  const issue = {
    id: 'error',
    title: 'read file',
    state: 'error',
    failure: 'failed',
  } as const;
  const blocked = renderToStaticMarkup(
    <ConversationWithByline
      view={{
        ...emptyView(),
        turn: { text: '', steps: [], status: null, tools: [...tools, issue] },
      }}
      threadId="t1"
      emptyLabel=""
    />,
  );
  expect(blocked).toContain('aria-expanded="false"');
  expect(blocked).toContain('>1 failed</span>');
  expect(blocked).not.toMatch(
    /Ran 12 commands|Made 3 edits|echo hello|Search all/,
  );
});

test('groups adjacent routine calls in history without hiding unfinished work', () => {
  const message = asMessage({
    id: 'a',
    role: 'assistant',
    text: 'Stopped.',
    outcome: 'stopped',
    tools: [
      { id: '1', title: '$ rg oldest', state: 'complete', afterSteps: 0 },
      { id: '2', title: '$ rg newest', state: 'complete', afterSteps: 0 },
      {
        id: '3',
        title: '$ gh run watch 42',
        state: 'in_progress',
        afterSteps: 0,
      },
    ],
  });
  if (!message) throw new Error('Expected a saved turn');
  const markup = renderToStaticMarkup(
    <MessageList
      view={{ ...emptyView(), messages: [message] }}
      threadId="t1"
      emptyLabel=""
    />,
  );
  expect(markup).toContain('aria-description="2 done · 1 unknown"');
  expect(markup).toContain('>Outcome unknown</span>');
  expect(markup).not.toContain('>Running</span>');
  expect(markup).not.toContain('rg oldest');
});

test('keeps loaded prompts from anchoring the transcript and wraps long notices', () => {
  const base = { author: 'mate', tools: [], steps: [], createdAt: '' };
  const markup = renderToStaticMarkup(
    <MessageList
      threadId="one"
      emptyLabel=""
      view={{
        ...emptyView(),
        messages: [
          { ...base, role: 'user', id: 'u', text: 'hi', outcome: null },
          { ...base, role: 'assistant', id: 'a', text: 'yo', outcome: null },
          {
            ...base,
            role: 'notice',
            id: 'n',
            text: '⏰ wake\nCheck progress',
            outcome: null,
          },
        ],
      }}
    />,
  );
  expect(markup).toContain('data-message-id="u" data-scroll-anchor="false"');
  expect(markup).toContain('Scheduled follow-up started');
  expect(markup).toMatch(
    /<details.*<summary.*Scheduled follow-up started.*<\/summary>.*Check progress.*<\/details>/s,
  );
  expect(markup).not.toContain('⏰');
  expect(markup).toContain('[overflow-wrap:anywhere]');
});

test('keeps a cancelled follow-up compact without losing the notice anchor', () => {
  const at = '2026-12-13T07:05:00.000Z';
  const reply = asMessage({
    id: 'reply',
    role: 'assistant',
    text: 'Checking back soon.',
  });
  const notice = asMessage({
    id: 'cancel',
    role: 'notice',
    text: '⏰ wake cancelled',
    createdAt: at,
  });
  if (!reply || !notice) throw new Error('Invalid fixture');
  const render = (withReply: boolean) =>
    renderToStaticMarkup(
      <MessageList
        threadId="one"
        emptyLabel=""
        view={{
          ...emptyView(),
          messages: withReply ? [reply, notice] : [notice],
        }}
      />,
    );
  const markup = render(true);
  expect(markup).toMatch(
    /data-message-id="reply".*Copy response.*data-message-id="cancel".*Follow-up cancelled/s,
  );
  expect(markup.match(/Copy response/g)).toHaveLength(1);
  expect(markup).toContain(at);
  expect(markup).not.toContain('data-slot="checkpoint"');
  expect(render(false)).toContain('Follow-up cancelled');
  expect(render(false)).not.toContain('Copy response');
});

test('keeps compression in context details, even before the next usage report', () => {
  let view = reduce(emptyView(), {
    type: 'tool',
    tool: {
      id: 'compression:1',
      state: 'complete',
      title: 'Context compressed · Window threshold',
    },
  });
  const render = () =>
    renderToStaticMarkup(
      <ConversationWithByline threadId="one" emptyLabel="" view={view} />,
    );
  const waiting = render();
  expect(waiting).toMatch(/Context details.*Context details/s);
  expect(waiting).toContain('aria-haspopup="dialog"');
  expect(waiting).not.toContain('Window threshold');
  expect(waiting).not.toContain('trace-collapsible-trigger');
  view = reduce(view, {
    type: 'tool',
    tool: {
      id: 'context',
      title: 'Context',
      state: 'complete',
      context: { used: 42, limit: 100 },
    },
  });
  view = reduce(view, {
    type: 'tool',
    tool: { id: 'a', title: '$ rg search', state: 'complete' },
  });
  view = reduce(view, {
    type: 'tool',
    tool: { id: 'b', title: '$ rg another', state: 'in_progress' },
  });
  const active = render();
  expect(active).toMatch(
    /aria-haspopup="dialog".*aria-description="1 done · 1 running".*42%.*Context details/s,
  );
  expect(active).not.toContain('data-slot="badge"');
  expect(active).not.toContain('data-slot="checkpoint"');
  expect(active).not.toContain('Window threshold');
});

test('combines a failed turn and its diagnostic into one retry confirmation', () => {
  const base = { author: 'mate', tools: [], steps: [], createdAt: '' };
  const markup = renderToStaticMarkup(
    <MessageList
      threadId="one"
      emptyLabel=""
      onRetry={() => {}}
      view={{
        ...emptyView(),
        messages: [
          { ...base, role: 'assistant', id: '1', text: '', outcome: 'failed' },
          {
            ...base,
            role: 'notice',
            id: '2',
            text: '⚠️ the agent hit an error: unavailable',
            outcome: null,
          },
        ],
      }}
    />,
  );
  expect(markup.match(/This turn failed/g)).toHaveLength(1);
  expect(markup.match(/unavailable/g)).toHaveLength(1);
  expect(markup).toContain('>Retry<');
});

test('shows the latest saved model and keeps route history in context details', () => {
  const message = asMessage({
    id: 'm',
    role: 'assistant',
    text: 'All clear.',
    outcome: 'done',
    steps: ['Model: openai-codex/first', 'Model: retired/second'],
    tools: [
      { id: 'context', title: 'Context', context: { used: 81, limit: 100 } },
    ],
  });
  if (!message) throw new Error('Expected a saved turn');
  const markup = renderToStaticMarkup(
    <MessageList
      threadId="models"
      emptyLabel=""
      view={{ ...emptyView(), messages: [message] }}
    />,
  );
  expect(markup).toContain(
    'aria-description="openai-codex/first → retired/second"',
  );
  expect(markup).toContain('>retired/second</span>');
  expect(markup).toMatch(
    /data-slot="activity-trigger"[^>]*>.*data-slot="turn-model".*>second<\/span><\/span><\/button>/s,
  );
  expect(markup.match(/data-slot="turn-model"/g)).toHaveLength(1);
  expect(markup).toMatch(/stroke-dasharray="81 100".*<\/button>.*All clear/s);
  expect(markup).not.toContain('Context 81%');
  expect(markup).not.toContain('Agent activity');
  expect(markup).not.toContain('Model: ');
});

test('shows sandbox and session timeouts with a timestamp and no invented history', () => {
  const at = '2026-12-13T07:05:00.000Z';
  const render = (text: string) => {
    const message = asMessage({ id: 'n', role: 'notice', text, createdAt: at });
    if (!message) throw new Error('Expected a notice');
    return renderToStaticMarkup(
      <MessageList
        threadId="one"
        view={{ ...emptyView(), messages: [message] }}
        emptyLabel=""
      />,
    );
  };
  for (const text of [
    '💤 Sandbox resumed',
    '💤 Sandbox suspended after 17 min idle',
    '💤 Session paused after 15 min idle',
  ])
    expect(render(text)).toBe('');
  for (const text of [
    '💾 Sandbox archived\nSuspended for 60 min',
    '💾 Snapshot deleted\nSnapshot abc · 42 bytes',
  ]) {
    const html = render(text);
    expect(html).toContain(text.slice(3).split(/ after |\n/)[0] ?? '');
    expect(html).toContain(at);
    expect(html).not.toContain('<button');
    expect(html).not.toContain('<details');
    expect(html).not.toContain('Sandbox released');
  }
  const oldArchive =
    '\u{1f4be} Sandbox snapshotted to S3 after 17 min idle\nSuspended for 1442 min\nSnapshot d9216e68-e98a-4f38-ab16-b4fef846d3ba \u00B7 43,161,588 bytes';
  const archived = render(oldArchive);
  expect(archived).toContain('Sandbox archived');
  expect(archived).toContain('17 min idle');
  expect(archived).not.toContain('S3');
  expect(archived).toContain('43 MB');
  expect(archived).toContain('Suspended for 1442 min');
  expect(archived).not.toContain('d9216e68');
  expect(
    render('💤 Sandbox released\nWorker needed by another thread'),
  ).toContain('Worker needed by another thread');
  expect(idleCheckpoint(oldArchive)?.details).toEqual([
    'Suspended for 1442 min',
    '43 MB',
  ]);
  expect(
    idleCheckpoint('\u{1f4be} Snapshot deleted\nSnapshot abc \u00B7 42 bytes')
      ?.details,
  ).toEqual(['42 B']);
  const released = render('\u{1f4a4} Sandbox released after 17 min idle');
  expect(released).toContain('Sandbox released');
  expect(released).toContain('17 min idle');
  expect(released).toContain(at);
  expect(released).not.toContain('Infrastructure');
  const legacy = render('💤 closed for now — reply to pick this back up');
  expect(legacy).toBe('');
  expect(legacy).not.toContain('min idle');
  expect(legacy).not.toContain('Sandbox released');
  expect(legacy).not.toContain('closed for now');
});

test('a retained sandbox ID only shows an attachment when active', () => {
  const release = asMessage({
    id: 'n',
    role: 'notice',
    text: '💤 Sandbox released after 30 min idle',
  });
  if (!release) throw new Error('Expected a notice');
  const render = (sandboxState: 'suspended' | 'active' | 'snapshotted') =>
    renderToStaticMarkup(
      <MessageList
        threadId="one"
        emptyLabel=""
        view={{
          ...emptyView(),
          sandbox: 'crew-old',
          sandboxState,
          messages: [release],
        }}
      />,
    );
  for (const state of ['suspended', 'snapshotted'] as const) {
    expect(render(state)).toContain('Sandbox released');
    expect(render(state)).not.toContain('Sandbox attached');
  }
  expect(render('active')).not.toContain('Sandbox attached');
  expect(render('active')).not.toContain('Sandbox released');
});

test('sandbox glyph survives startup, resume and saved turns without a checkpoint', () => {
  const notice = asMessage({
    id: 'n',
    role: 'notice',
    text: '💤 Sandbox resumed',
  });
  const saved = asMessage({
    id: 'a',
    role: 'assistant',
    text: 'Done',
    tools: [{ id: 'sandbox', state: 'complete', title: 'worker ready' }],
  });
  if (!notice || !saved) throw new Error('Expected timeline');
  const render = (messages: NonNullable<typeof saved>[]) =>
    renderToStaticMarkup(
      <MessageList
        threadId="one"
        emptyLabel=""
        onOpenContext={() => {}}
        view={{ ...emptyView(), sandbox: 'crew-current', messages }}
      />,
    );
  const paired = render([notice, saved]);
  expect(paired).not.toContain('Sandbox resumed');
  expect(paired).toContain('Sandbox ready');
  expect(paired).toContain('data-slot="sandbox-glyph"');
  expect(paired).not.toContain('data-slot="checkpoint"');
  expect(paired).toContain('Done');
  for (const state of ['in_progress', 'complete'] as const) {
    const view = {
      ...emptyView(),
      messages: [notice],
      turn: {
        text: '',
        steps: [],
        status: null,
        tools: [{ id: 'sandbox', title: '⏳ connecting to the worker', state }],
      },
    };
    const html = renderToStaticMarkup(
      <>
        <ComposerByline view={view} queued={false} />
        <MessageList view={view} threadId="one" emptyLabel="" />
      </>,
    );
    expect(html).toContain(
      state === 'in_progress' ? 'Connecting to sandbox' : 'Sandbox ready',
    );
    expect(html.match(/data-slot="sandbox-glyph"/g)).toHaveLength(1);
    expect(html).not.toContain('data-slot="checkpoint"');
  }
  const later = render([notice, saved, { ...saved, id: 'b' }]);
  expect(later.match(/data-slot="sandbox-glyph"/g)).toHaveLength(2);
  expect(later).not.toContain('basis-64');
});

test('historical replies do not repeat sandbox controls', () => {
  const saved = asMessage({
    id: '1',
    role: 'assistant',
    outcome: 'done',
    text: 'Ready.',
    tools: [{ id: 'sandbox', state: 'complete', title: 'worker ready' }],
  });
  if (!saved) throw new Error('Expected a saved turn');
  const markup = renderToStaticMarkup(
    <MessageList
      threadId="one"
      emptyLabel=""
      view={{
        ...emptyView(),
        sandbox: 'crew-current',
        messages: [saved, { ...saved, id: '2' }],
      }}
    />,
  );
  expect(markup).not.toContain('Sandbox controls');
  expect(markup.match(/aria-description="crew-current"/g)).toHaveLength(1);
  expect(markup.match(/data-slot="activity-trigger"/g)).toHaveLength(2);
});

test('a failed sandbox keeps its diagnostic instead of offering a ready worker', () => {
  const markup = renderToStaticMarkup(
    <MessageList
      threadId="one"
      emptyLabel=""
      view={{
        ...emptyView(),
        sandbox: 'crew-old',
        turn: {
          text: '',
          steps: [],
          status: null,
          tools: [
            {
              id: 'sandbox',
              title: "⚠️ couldn't start a worker: connection timed out",
              state: 'error',
              failure: 'failed',
            },
          ],
        },
      }}
    />,
  );
  expect(markup).toContain('Sandbox failed:</strong> connection timed out');
  expect(markup).not.toContain('aria-haspopup="dialog"');
  expect(markup).toContain('Sandbox failed');
  expect(markup).not.toContain(' · Failed');
  expect(markup).not.toContain('sandbox-spooling');
  expect(markup).not.toContain('crew-old');
});

test('a failed startup keeps repeated action errors collapsed but counted', () => {
  const markup = renderToStaticMarkup(
    <ConversationWithByline
      threadId="one"
      emptyLabel=""
      view={{
        ...emptyView(),
        turn: {
          text: '',
          steps: [],
          status: null,
          tools: [
            {
              id: 'sandbox',
              title: "⚠️ couldn't start a worker: could not clone owner/private",
              state: 'error',
              failure: 'failed',
            },
            { id: '1', title: 'read file', state: 'error', failure: 'failed' },
            {
              id: '2',
              title: '$ echo test',
              state: 'error',
              failure: 'failed',
            },
          ],
        },
      }}
    />,
  );
  expect(markup).toContain(
    'Sandbox failed:</strong> could not clone owner/private',
  );
  expect(markup).toContain('2 failed');
  expect(markup).not.toContain('Gather context');
  expect(markup).not.toContain('Run a command');
});

test('sandbox details expose copy actions and only link to HTTPS metrics', () => {
  const render = (url: string) =>
    renderToStaticMarkup(
      <WorkerDetails sandbox="sb-discord-2" workerMetricsUrl={url} />,
    );
  const url = 'https://grafana.example/d/pod?var-pod=worker-2';
  const markup = render(url);
  expect(markup).toContain('sb-discord-2');
  expect(markup).toContain('worker-2</span>');
  expect(markup).toContain('Copy worker name');
  expect(markup).toContain('Copy pod name');
  expect(markup).toContain(
    `href="${url}" target="_blank" rel="noopener noreferrer"`,
  );
  expect(render('http://insecure.example')).not.toContain('Grafana');
});

test('streams Discord sessions over SSE with sandbox glyph, allows stop, and preserves traces on merge', async () => {
  const dom = installDomShim();
  const origFetch = globalThis.fetch;
  const origEventSource = globalThis.EventSource;
  const openedStreams: string[] = [];
  const stopped: string[] = [];
  let sourceInstance: {
    emit(type: string, data: unknown): void;
  } | null = null;

  class FakeEventSource {
    private readonly listeners = new Map<
      string,
      ((ev: MessageEvent) => void)[]
    >();
    constructor(readonly url: string) {
      openedStreams.push(url);
      sourceInstance = this;
    }
    addEventListener(type: string, fn: (ev: MessageEvent) => void) {
      const list = this.listeners.get(type) ?? [];
      list.push(fn);
      this.listeners.set(type, list);
    }
    emit(type: string, data: unknown) {
      for (const fn of this.listeners.get(type) ?? []) {
        fn({ data: JSON.stringify(data) } as MessageEvent);
      }
    }
    close() {}
  }

  globalThis.EventSource = FakeEventSource as unknown as typeof EventSource;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url === '/api/mate/me') {
      return Response.json({
        person: { id: 'jon', name: 'Jon', profile: 'operator', voice: false },
        profiles: ['operator'],
      });
    }
    if (url.startsWith('/api/mate/threads?') || url === '/api/mate/threads') {
      return Response.json({
        threads: [
          {
            id: 'discord:1509024937422356777',
            title: 'Discord deploy',
            profile: 'operator',
            state: 'running',
            source: 'discord',
            canDrive: true,
            sandbox: 'sb-discord-1',
            updatedAt: new Date().toISOString(),
          },
        ],
      });
    }
    if (url.includes('/messages') && (!init?.method || init.method === 'GET')) {
      return Response.json({ messages: [], hasEarlier: false });
    }
    if (url.endsWith('/stop') && init?.method === 'POST') {
      stopped.push(url);
      return Response.json({}, { status: 202 });
    }
    return Response.json({});
  }) as typeof fetch;

  const host = dom.document.createElement('div');
  const root = createRoot(host as unknown as Element);

  try {
    await act(async () => {
      root.render(
        <MateScreen
          principal={{ id: 'jon', displayName: 'Jon', role: 'admin' }}
          threadId="discord:1509024937422356777"
          onNavigate={() => undefined}
        />,
      );
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(openedStreams).toContain(
      '/api/mate/threads/discord%3A1509024937422356777/events',
    );
    expect(host.textContent).toContain('Discord');
    expect(host.textContent).not.toContain('sb-discord-1');
    expect(host.textContent).not.toContain('Sandbox controls');
    const checkpoint = (node: typeof host): typeof host | null => {
      if (
        node.getAttribute?.('title') === 'Sandbox details' &&
        node.getAttribute?.('aria-description') &&
        node.textContent.includes('Sandbox')
      )
        return node;
      for (const child of node.childNodes) {
        const match = checkpoint(child as typeof host);
        if (match) return match;
      }
      return null;
    };

    const title = '⏳ booting a worker and cloning the repo';
    await act(async () => {
      sourceInstance?.emit('state', {
        busy: true,
        sandbox: null,
        workerMetricsUrl: null,
      });
      sourceInstance?.emit('working', {});
      sourceInstance?.emit('tool', {
        id: 'sandbox',
        title,
        state: 'in_progress',
      });
      sourceInstance?.emit('live', { text: '', status: `${title}…` });
    });
    expect(host.textContent).toContain('Booting sandbox · Cloning repo');
    expect(host.textContent).not.toContain(title);
    expect(checkpoint(host)).toBeNull();
    const workerMetricsUrl =
      'https://grafana.example/d/pod?var-namespace=mate&var-pod=worker-2';

    await act(async () => {
      sourceInstance?.emit('state', {
        busy: true,
        sandbox: 'sb-discord-2',
        workerMetricsUrl,
      });
      sourceInstance?.emit('tool', {
        id: 'sandbox',
        title: '🖥️ worker ready',
        state: 'complete',
      });
      sourceInstance?.emit('tool', {
        id: 't1',
        title: '$ kubectl get pods',
        state: 'in_progress',
      });
      sourceInstance?.emit('live', {
        text: 'Checking pods',
        status: '$ kubectl get pods…',
      });
    });

    expect(host.textContent).not.toContain('sb-discord-2');
    expect(checkpoint(host)?.textContent).toBe('Sandbox ready');
    expect(checkpoint(host)?.getAttribute('aria-description')).toBe(
      'sb-discord-2',
    );
    expect(host.textContent).toContain('Checking pods');
    expect(host.textContent).not.toContain('Checking live state');
    expect(host.textContent).not.toContain('kubectl get pods');
    const activity = (node: typeof host): typeof host | undefined => {
      if (node.getAttribute?.('data-slot') === 'activity-trigger') return node;
      for (const child of node.childNodes) {
        const match = activity(child);
        if (match) return match;
      }
    };
    expect(activity(host)?.getAttribute('aria-expanded')).toBe('false');
    expect(activity(host)?.getAttribute('aria-description')).toBe('1 running');
    expect(activity(host)?.textContent).toContain('Inspect live state');

    const findByAria = (
      node: typeof host,
      label: string,
    ): typeof host | null => {
      if (node.getAttribute?.('aria-label') === label) return node;
      for (const child of node.childNodes) {
        const hit = findByAria(child as typeof host, label);
        if (hit) return hit;
      }
      return null;
    };

    const stopBtn = findByAria(host, 'Stop');
    expect(stopBtn).not.toBeNull();
    const propKey = stopBtn
      ? Object.keys(stopBtn).find((k) => k.startsWith('__reactProps$'))
      : undefined;
    const onClick = propKey
      ? (stopBtn as unknown as Record<string, { onClick?: () => void }>)[
          propKey
        ]?.onClick
      : undefined;
    expect(onClick).toBeDefined();
    await act(async () => {
      onClick?.();
    });
    expect(stopped).toEqual([
      '/api/mate/threads/discord%3A1509024937422356777/stop',
    ]);

    expect(findByAria(host, 'Steer message')).not.toBeNull();
    await act(async () => {
      sourceInstance?.emit('state', { busy: false });
    });
    expect(findByAria(host, 'Send')).not.toBeNull();
    expect(findByAria(host, 'Stop')).toBeNull();
    expect(host.textContent).not.toContain('Checking pods');

    const merged = mergeMessages(
      [
        {
          id: 'm1',
          role: 'assistant',
          author: 'mate',
          text: 'Done',
          tools: [{ id: 't1', title: '$ ls', state: 'complete' }],
          steps: ['Model: gpt-5'],
          outcome: 'done',
          createdAt: '2026-01-01T00:00:00Z',
        },
      ],
      [
        {
          id: 'm1',
          role: 'assistant',
          author: 'mate',
          text: 'Done',
          tools: [],
          steps: [],
          outcome: null,
          createdAt: '2026-01-01T00:00:00Z',
        },
      ],
    );
    expect(merged[0]?.tools).toEqual([
      { id: 't1', title: '$ ls', state: 'complete' },
    ]);
    expect(merged[0]?.steps).toEqual(['Model: gpt-5']);
    expect(merged[0]?.outcome).toBe('done');

    const parsedSnap = parseEvent(
      'snapshot',
      JSON.stringify({
        action: 'created',
        snapshot: {
          id: 'snap-1',
          threadKey: 'web:t-1',
          kind: 'checkpoint',
          trigger: 'manual',
          label: 'saved state',
          sandboxName: 'crew-web-t-1',
          sizeBytes: 4096,
          sha256: 'aa'.repeat(32),
          codec: 'tar.zst',
          gitBranch: 'main',
          gitSha: '1234567890abcdef',
          gitDirty: true,
          shapeKey: 'shape',
          createdAt: '2026-01-01T00:00:00Z',
          expiresAt: '2026-01-31T00:00:00Z',
        },
      }),
    );
    expect(parsedSnap?.type).toBe('snapshot');
    const parsedState = parseEvent(
      'state',
      JSON.stringify({
        busy: false,
        sandbox: 'crew-web-t-1',
        sandboxState: 'suspended',
      }),
    );
    expect(parsedState).toEqual({
      type: 'state',
      busy: false,
      sandbox: 'crew-web-t-1',
      sandboxState: 'suspended',
    });
    const reducedState = reduce(emptyView(), parsedState!);
    expect(reducedState.sandboxState).toBe('suspended');

    await act(async () => {
      root.unmount();
    });
  } finally {
    globalThis.fetch = origFetch;
    globalThis.EventSource = origEventSource;
    dom.restore();
  }
});

test('keeps verified recoveries distinct from open failures without an inline drawer', () => {
  const failed = {
    id: 'test',
    title: '$ bun test',
    state: 'error',
    failure: 'failed',
    diagnostic: 'Process exited with code 1.',
    afterSteps: 1,
  };
  const retried = {
    id: 'rerun',
    title: failed.title,
    state: 'complete' as const,
    durationMs: 1050,
    retryOf: ['test'],
    tests: { passed: 14, failed: 0, skipped: 0 },
    afterSteps: 1,
  };
  const data = {
    id: 'm1',
    role: 'assistant',
    text: 'The playback tests passed.',
    steps: ['Checking the player.'],
    tools: [
      failed,
      retried,
      {
        ...failed,
        id: 'next',
        title: 'elevenlabs_account_get_usage',
        afterSteps: 2,
      },
    ],
    outcome: 'done',
  };
  const message = asMessage(data);
  if (!message) throw Error('Expected a saved turn');
  expect(message.tools[1]).toEqual(retried);
  expect(parseEvent('tool', JSON.stringify(retried))).toEqual({
    type: 'tool',
    tool: retried,
  });
  const markup = renderToStaticMarkup(
    <MessageList
      threadId="x"
      view={{ ...emptyView(), messages: [message] }}
      emptyLabel=""
    />,
  );
  expect(markup).toMatch(
    /data-slot="turn-header".*1 recovered.*1 failed.*Copy response.*The playback tests passed\./s,
  );
  expect(markup).not.toMatch(
    /Passed on retry|Inky|message-toolbar|trace-collapsible|Checking the player/,
  );
  expect(markup).not.toContain('Process exited');
  expect(markup).not.toContain('$ bun test');
  expect(
    asMessage({
      ...data,
      tools: [
        {
          ...retried,
          retryOf: [7],
          durationMs: -2,
          tests: { passed: -1, failed: 0, skipped: 0 },
        },
      ],
    })?.tools,
  ).toEqual([
    {
      id: retried.id,
      title: retried.title,
      state: retried.state,
      afterSteps: 1,
    },
  ]);
});

test('shows live activity without a model label', () => {
  const view = {
    ...emptyView(),
    turn: {
      text: 'Four probes passed.',
      status: null,
      steps: ['Model: provider/current', 'Testing failure cases'],
      tools: [
        {
          id: 'a',
          title: '$ cat >file',
          state: 'in_progress' as const,
          afterSteps: 2,
        },
      ],
    },
  };
  const markup = renderToStaticMarkup(
    <ConversationWithByline view={view} threadId="thread" emptyLabel="" />,
  );
  expect(markup).toMatch(
    /data-slot="turn-header".*activity-trigger.*1 running.*Testing failure cases.*Four probes passed\./s,
  );
  expect(markup).not.toContain('>provider/current</span>');
  const fallback = {
    ...view,
    turn: {
      ...view.turn,
      tools: [],
      status: '↪️ second is answering — ChatGPT is paused',
      steps: [
        ...view.turn.steps,
        'Model: provider/second · Fallback: ChatGPT is paused',
      ],
    },
  };
  expect(runningModel(fallback)).toBe('provider/second');
  const html = renderToStaticMarkup(
    <ConversationWithByline view={fallback} threadId="thread" emptyLabel="" />,
  );
  expect(html).not.toContain(
    '>provider/second · Fallback: ChatGPT is paused</span>',
  );
  expect(html).not.toContain('is answering');
  expect(html).not.toContain('data-slot="turn-model"');
  expect(markup).not.toMatch(
    />current<|Inky|Running cat|cat &gt;|Copy response|ink-wave|trace-collapsible/,
  );
});

test('drills into exact retry evidence, returns to task labels and keeps subagent inspection', async () => {
  const failed = {
    id: 'a',
    title: '$ bun test',
    state: 'error',
    failure: 'failed',
    afterSteps: 1,
    diagnostic: 'Process exited with code 1.',
  } as const;
  const { entries } = turnActivity(
    [
      failed,
      {
        id: 'b',
        title: failed.title,
        state: 'complete',
        retryOf: ['a'],
        afterSteps: 1,
        durationMs: 1050,
        tests: { passed: 14, failed: 0, skipped: 1 },
      },
      {
        id: 'review',
        title: 'subagent (reviewer)',
        state: 'complete',
        subagent: {
          id: 'sub',
          role: 'reviewer',
          model: 'example',
          status: 'done',
          isolation: 'shared',
        },
      },
    ],
    ['Testing playback'],
    '',
  );
  const dom = installDomShim();
  const host = dom.document.createElement('div');
  const root = createRoot(host as unknown as HTMLElement);
  const inspected: string[] = [];
  try {
    await act(async () =>
      root.render(
        <ActivityDetails
          report={activityReport(entries, false)}
          onInspectSubagent={(id) => inspected.push(id)}
        />,
      ),
    );
    const click = async (label: string) => {
      const find = (node: typeof host): typeof host | undefined => {
        if (
          node.tagName === 'BUTTON' &&
          (node.textContent.includes(label) ||
            node.getAttribute('aria-label') === label)
        )
          return node;
        for (const child of node.childNodes) {
          const found = find(child);
          if (found) return found;
        }
      };
      const button = find(host);
      if (!button) throw Error(label);
      const key = Object.keys(button).find((k) =>
        k.startsWith('__reactProps$'),
      )!;
      const props = (
        button as unknown as Record<string, { onClick: () => void }>
      )[key]!;
      await act(async () => props.onClick());
    };
    expect(host.textContent).toContain('Search all 3 actions');
    expect(host.textContent).not.toContain('Process exited');
    await click('Testing playback');
    expect(host.textContent).toContain('Process exited with code 1.');
    expect(host.textContent).toContain('Same check succeeded in action #2');
    expect(host.textContent).toContain('14 passed');
    expect(host.textContent).toContain('1 skipped');
    expect(host.textContent).toContain('1.1s');
    await click('Back');
    await click('Search all 3 actions');
    expect(host.textContent).toContain('All actions');
    await click('$ bun test');
    expect(host.textContent).toContain('Action 1 of 3');
    await click('Back');
    expect(host.textContent).toContain('All actions');
    await click('subagent (reviewer)');
    await click('Inspect');
    expect(inspected).toEqual(['sub']);
  } finally {
    await act(async () => root.unmount());
    dom.restore();
  }
});

test('legacy Inky designs resolve to distinct palettes, animate live and respect still', () => {
  for (const sprite of ['aurora', 'abyss', 'captain'] as const) {
    const markup = renderToStaticMarkup(
      <>
        <AgentMark sprite={sprite} />
        <AgentMark sprite={sprite} live />
        <AgentMark sprite={sprite} live still />
      </>,
    );
    expect(markup.match(/data-persona="Inky"/g)).toHaveLength(3);
    expect(markup.match(/data-pose="work"/g)).toHaveLength(1);
    expect(markup.match(/data-pose="idle"/g)).toHaveLength(2);
    expect(markup).toContain(
      'data-color="' +
        { aurora: 'Mint', abyss: 'Sky', captain: 'Berry' }[sprite] +
        '"',
    );
  }
});

test('pins only the pending wake across replies and replacements', () => {
  const render = (...events: string[]) => {
    const messages = events.map(
      (text, i) => asMessage({ id: String(i), role: 'notice', text })!,
    );
    messages.push(asMessage({ id: 'reply', role: 'user', text: '⏰ wake' })!);
    return renderToStaticMarkup(<PendingWake messages={messages} />);
  };
  const scheduled = '⏰ checking back at 10:00';
  const watching =
    '⏰ watching PR #42; checking back when its checks finish, or at 11:00';
  expect(render()).toBe('');
  expect(render(scheduled, 'Other notice')).toContain('Checking back at 10:00');
  expect(render(scheduled)).toContain('text-primary');
  expect(render(scheduled, watching)).toContain('text-status-building');
  expect(render(scheduled, watching)).toContain('Watching PR #42');
  expect(render(scheduled, watching)).not.toContain('10:00');
  expect(render(scheduled, '⏰ wake cancelled')).toBe('');
  expect(render(scheduled, '⏰ wake\nCheck progress')).toBe('');
  expect(render(watching, '⏰ PR #42 at abc: 1 success')).toBe('');
});

test('a watch moves between the idle byline and transcript checkpoint', () => {
  const watch = asMessage({
    id: 'watch',
    role: 'notice',
    text: '⏰ watching PR #42; checking back when its checks finish, or at 11:00',
  })!;
  const done = asMessage({
    id: 'done',
    role: 'notice',
    text: '⏰ PR #42 at abc: 1 success',
  })!;
  for (const [awaiting, messages, pinned] of [
    [false, [watch], true],
    [true, [watch], false],
    [
      false,
      [
        watch,
        asMessage({ id: 'reply', role: 'user', text: 'Still waiting?' })!,
        done,
      ],
      false,
    ],
  ] as const) {
    const view = { ...emptyView(false), awaiting, messages: [...messages] };
    const byline = renderToStaticMarkup(
      <ComposerByline view={view} queued={false} />,
    );
    const history = renderToStaticMarkup(
      <MessageList view={view} threadId="t" emptyLabel="" />,
    );
    expect(byline.includes('Watching PR')).toBe(pinned);
    if (messages.includes(done)) {
      expect(byline + history).not.toContain('Watching PR');
      expect(history).toContain('Checks passed · #42');
      expect(history).toContain('1 run passed');
      expect(history).toContain('Still waiting?');
      expect(history).not.toContain(`data-slot="checkpoint"`);
      continue;
    }
    expect((byline + history).match(/Watching PR #42/g)).toHaveLength(1);
    expect(byline + history).toContain('Until checks finish or 11:00');
    if (!pinned) expect(history).not.toContain('data-slot="checkpoint"');
  }
});

test('mobile groups nearby messages only for the same speaker', () => {
  const render = (author: string, minute: number) =>
    renderToStaticMarkup(
      <MessageList
        threadId="group"
        emptyLabel=""
        view={{
          ...emptyView(),
          messages: ['Ada', author].map(
            (name, i) =>
              asMessage({
                id: `m${i}`,
                role: 'user',
                author: name,
                authorId: name,
                text: 'hello',
                createdAt: `2026-12-13T07:0${i ? minute : 0}:00.000Z`,
              })!,
          ),
        }}
      />,
    );
  expect(render('Ada', 1)).toContain('max-sm:-mt-2');
  expect(render('Bob', 1)).not.toContain('max-sm:-mt-2');
  expect(render('Ada', 6)).not.toContain('max-sm:-mt-2');
});

test('avatar sleeps with the sandbox even during a pending watch and wakes on reply', () => {
  const view = { ...emptyView(false), sandboxState: 'suspended' as const };
  const render = () =>
    renderToStaticMarkup(
      <ComposerByline avatar={{ pose: 'wait' }} view={view} queued={false} />,
    );
  expect(render()).toContain('Sleeping · Reply to wake');
  expect(render()).toContain('data-pose="sleep"');
  view.messages.push(
    asMessage({
      id: 'watch',
      role: 'notice',
      text: '⏰ watching PR #42; checking back when its checks finish, or at 11:00',
    })!,
  );
  expect(render()).toContain('Watching PR #42');
  expect(render()).toContain('data-slot="sandbox-glyph"');
  expect(render()).toContain('data-pose="sleep"');
  view.awaiting = true;
  expect(render()).toContain('data-pose="wait"');
  expect(render()).toContain('Waking up…');
});

test('connection statuses and sandbox events use the same clean activity label', () => {
  for (const status of [
    '🔌 connecting to the worker…',
    '🔌 connecting to the agent',
    null,
  ]) {
    const view = {
      ...emptyView(),
      turn: {
        status,
        text: '',
        steps: [],
        tools: status
          ? []
          : [
              {
                id: 'sandbox',
                state: 'in_progress' as const,
                title: '🔌 connecting to the worker',
              },
            ],
      },
    };
    const html = renderToStaticMarkup(
      <ComposerByline view={view} queued={false} />,
    );
    expect(html).toContain('Connecting…');
    expect(html).not.toContain('🔌');
  }
});
