import { describe, expect, test } from 'bun:test';
import {
  defaults,
  keyFor,
  ledFrame,
  restore,
} from '../../src/web/views/mate/lib/helm.ts';
import {
  type HelmPort,
  runHelm,
} from '../../src/web/views/mate/lib/helm-serial.ts';
import type { Thread } from '../../src/web/views/mate/lib/types.ts';

const thread: Thread = {
  id: 'a/b?#',
  profile: 'operator',
  title: 'Private session',
  updatedAt: '',
  state: 'running',
};
const binding = {
  action: `thread:${thread.id}`,
  pulse: false,
  color: '#ff86c8',
};

describe('Helm keys', () => {
  test('each deck restores sixteen independent bindings or falls back as a unit', () => {
    const layout = defaults();
    expect(layout.Platform).toHaveLength(16);
    expect(layout.Crew).toHaveLength(16);
    layout.Crew[0] = binding;
    expect(restore(JSON.stringify(layout))).toEqual(layout);
    layout.Platform.pop();
    expect(restore(JSON.stringify(layout))).toEqual(defaults());
    expect(restore('broken')).toEqual(defaults());
  });
  test('only resolves shortcuts and visible sessions; pins survive reordering, not loss of access', () => {
    const running = keyFor(binding, [{ ...thread, id: 'other' }, thread]);
    expect(running).toMatchObject({
      pulse: true,
      label: thread.title,
      action: '/mate/a%2Fb%3F%23',
    });
    expect(keyFor(binding, [{ ...thread, state: 'queued' }]).color).not.toBe(
      running.color,
    );
    expect(keyFor(binding, [{ ...thread, state: 'idle' }])).toMatchObject({
      color: binding.color,
      pulse: false,
    });
    expect(keyFor(binding, [])).toMatchObject({ action: '', color: '#000000' });
    expect(keyFor({ ...binding, action: '/mate?ask=run' }, []).action).toBe('');
    expect(keyFor({ ...binding, action: '/builds' }, []).action).toBe(
      '/builds',
    );
  });
  test('only colours and pulse flags cross USB in display order', () => {
    const layout = defaults().Crew;
    layout[0] = binding;
    const frame = ledFrame(layout.map((b) => keyFor(b, [thread])));
    expect(frame).toMatch(/^LP[0-9a-f]{6}S000000([SP][0-9a-f]{6}){14}\n$/);
    expect(frame).toHaveLength(114);
  });
});

function fakePort(chunks: string[]) {
  const output: string[] = [];
  const port: HelmPort = {
    async open() {},
    async close() {
      output.push('closed');
    },
    async setSignals({ dataTerminalReady }) {
      expect(dataTerminalReady).toBe(true);
    },
    readable: new ReadableStream({
      start(c) {
        for (const chunk of chunks) c.enqueue(new TextEncoder().encode(chunk));
      },
    }),
    writable: new WritableStream({
      write(data) {
        output.push(new TextDecoder().decode(data));
      },
    }),
  };
  return { port, output };
}

describe('Helm USB', () => {
  test('requires a greeting, reassembles split lines, ignores garbage and releases both streams', async () => {
    const { port, output } = fakePort([
      'K4\nHELM1!!!\nK1\nHE',
      'LM1\nK16\nK-1\nK02\nK0\nK1',
      '5\nK4\n',
    ]);
    const controller = new AbortController();
    await runHelm(port, controller.signal, {
      ready: () => output.push('ready'),
      frame: () => 'lights',
      press: (i) => {
        output.push(String(i));
        if (i === 15) controller.abort();
      },
    });
    expect(output).toEqual(['ready', 'lights', '0', '15', 'closed']);
    expect(port.readable?.locked).toBe(false);
    expect(port.writable?.locked).toBe(false);
  });
  test('a different device receives no payload', async () => {
    const { port, output } = fakePort([]);
    port.readable = new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode('K0\n'));
        c.close();
      },
    });
    await expect(
      runHelm(port, new AbortController().signal, {
        ready: () => output.push('ready'),
        frame: () => 'lights',
        press: () => output.push('key'),
      }),
    ).rejects.toThrow('No Helm signal');
    expect(output).toEqual(['closed']);
  });
});
