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
import { reportSessionExpired } from '../../src/web/session-events.ts';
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
let lastRetry = null as string | null;
const reload = jest.fn();
const browserLocation = {
  reload,
  replace: jest.fn(),
  hash: '',
  pathname: '/',
  search: '',
  origin: 'https://console.example.test',
};
let handoff: unknown;
let sessionFailure:
  | 'expired'
  | 'network'
  | 'invalid'
  | 'refused'
  | 'http'
  | null = null;

beforeAll(() => {
  dom = installDomShim({
    location: browserLocation,
    sessionStorage: {
      getItem: () => lastRetry,
      setItem: (_key: string, value: string) => {
        lastRetry = value;
      },
    },
    localStorage: {
      getItem: () => null,
      setItem: () => undefined,
    },
    fetch: async (url: string, init?: RequestInit) => {
      if (url === '/api/kthx-sites/acme/handoff') {
        handoff = JSON.parse(String(init?.body));
        return Response.json({
          url: 'https://acme.kthx.dev/api/auth/handoff?next=%2Fnotes%3Fq%3D1',
        });
      }
      if (url.endsWith('/session')) {
        if (sessionFailure === 'expired')
          return Response.json({ error: 'sign in to Crew' }, { status: 401 });
        if (sessionFailure === 'network') throw new Error('offline');
        if (sessionFailure === 'invalid')
          return Response.json({ ok: true, value: { principal: null } });
        if (sessionFailure === 'refused') return Response.json({ ok: false });
        if (sessionFailure === 'http')
          return Response.json(
            {
              ok: true,
              value: {
                principal: null,
                claimed: false,
                gatewayUnlinked: false,
              },
            },
            { status: 503 },
          );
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
  lastRetry = null;
  reload.mockClear();
  browserLocation.pathname = '/';
  browserLocation.search = '';
  browserLocation.hash = '';
  browserLocation.origin = 'https://console.example.test';
  sessionFailure = null;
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
  test('expired Crew sessions offer household sign-in rather than passkey setup', async () => {
    browserLocation.origin = 'https://crew.kthx.dev';
    sessionFailure = 'expired';
    const screen = await mount();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(screen.text()).not.toContain('Continue on Tailscale');
    screen.unmount();
    const fallback = await mount();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(fallback.text()).toContain('Sign in to Crew');
    expect(fallback.text()).toContain('Continue on Tailscale');
    expect(fallback.text()).not.toContain('passkey');
    fallback.unmount();
  });

  test('simultaneous Crew expiry events retry once without flashing the login screen', async () => {
    browserLocation.origin = 'https://crew.kthx.dev';
    const screen = await mount();
    act(() => {
      reportSessionExpired();
      reportSessionExpired();
    });
    expect(reload).toHaveBeenCalledTimes(1);
    expect(screen.text()).not.toContain('Continue on Tailscale');
    screen.unmount();
  });

  test('the console keeps the inherited site fragment in the browser', async () => {
    browserLocation.pathname = '/open-site/acme';
    browserLocation.search = '?next=%2Fnotes%3Fq%3D1';
    browserLocation.hash = '#today';
    const screen = await mount();
    expect(handoff).toEqual({ next: '/notes?q=1', restricted: true });
    expect(browserLocation.replace).toHaveBeenCalledWith(
      'https://acme.kthx.dev/api/auth/handoff?next=%2Fnotes%3Fq%3D1#today',
    );
    screen.unmount();
  });

  test.each(['network', 'invalid', 'refused', 'http', 'expired'] as const)(
    'a %s session failure never shows owner setup',
    async (failure) => {
      sessionFailure = failure;
      const screen = await mount();
      expect(screen.text()).toContain('We couldn’t verify your session');
      expect(screen.text()).toContain('Try again');
      expect(screen.text()).not.toContain('Claim this installation');
      expect(screen.text()).not.toContain('Overview');
      screen.unmount();
    },
  );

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
