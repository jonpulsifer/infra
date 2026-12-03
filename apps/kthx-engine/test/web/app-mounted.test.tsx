import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  jest,
  test,
} from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { DEFAULT_PLACEHOLDER_MANIFEST } from '../../src/config/manifest.ts';
import { App } from '../../src/web/app.tsx';
import { type DomShim, installDomShim } from '../harness/dom.ts';

const OPERATOR = { id: 'usr_test', displayName: 'Operator' };

let answer:
  | {
      readonly kind: 'ok';
      readonly configured: boolean;
    }
  | { readonly kind: 'throws' }
  | { readonly kind: 'never' } = { kind: 'ok', configured: true };

let dom: DomShim;

beforeAll(() => {
  dom = installDomShim({
    location: { hash: '' },
    localStorage: {
      getItem: () => null,
      setItem: () => undefined,
    },
    fetch: async (url: string) => {
      if (url.endsWith('/session')) {
        return {
          json: async () => ({
            ok: true,
            value: {
              principal: OPERATOR,
              claimed: true,
              gatewayUnlinked: false,
            },
          }),
        };
      }
      if (url.endsWith('getInstallationManifest')) {
        if (answer.kind === 'throws') throw new Error('the socket went away');
        if (answer.kind === 'never') return await new Promise(() => {});
        return {
          json: async () => ({
            ok: true,
            value: {
              manifest: DEFAULT_PLACEHOLDER_MANIFEST,
              configured: answer.kind === 'ok' && answer.configured,
            },
          }),
        };
      }
      return await new Promise(() => {});
    },
  });
});

afterAll(() => dom.restore());

beforeEach(() => {
  answer = { kind: 'ok', configured: true };
});

async function mount(): Promise<{ text: () => string; unmount: () => void }> {
  const container = dom.document.createElement('div');
  let root!: Root;
  await act(async () => {
    root = createRoot(container as unknown as Element);
    root.render(<App />);
  });
  await act(async () => {});
  return {
    text: () => container.textContent,
    unmount: () => {
      act(() => root.unmount());
    },
  };
}

describe('the installation decides which application is rendered', () => {
  test('an installation nobody has configured is handed the wizard', async () => {
    answer = { kind: 'ok', configured: false };

    const screen = await mount();

    expect(screen.text()).toContain('Step 1 of 3');
    expect(screen.text()).not.toContain('Overview');

    screen.unmount();
  });

  test('a configured installation is handed the product', async () => {
    answer = { kind: 'ok', configured: true };

    const screen = await mount();

    expect(screen.text()).toContain('Overview');
    expect(screen.text()).not.toContain('Step 1 of 4');

    screen.unmount();
  });

  test('a read that fails is the product, not onboarding', async () => {
    answer = { kind: 'throws' };

    const screen = await mount();

    expect(screen.text()).toContain('Overview');

    screen.unmount();
  });

  test('a read that never answers is the product once the deadline passes', async () => {
    answer = { kind: 'never' };
    jest.useFakeTimers();
    try {
      const screen = await mount();

      expect(screen.text()).toBe('');

      await act(async () => {
        jest.advanceTimersByTime(60_000);
      });

      expect(screen.text()).toContain('Overview');

      screen.unmount();
    } finally {
      jest.useRealTimers();
    }
  });
});
