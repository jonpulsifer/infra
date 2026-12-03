import { useCallback, useEffect, useState } from 'react';
import {
  type Call,
  command,
  type OutputsOf,
  type TransportFailure,
} from './client.ts';

function hidden(): boolean {
  return document.visibilityState === 'hidden';
}

export function usePoll(
  read: (signal: AbortSignal) => Promise<unknown>,
  ms: number | null,
  deps: readonly unknown[] = [],
): void {
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | null = null;
    let reading = false;

    const arm = () => {
      if (ms === null || controller.signal.aborted || timer !== null) return;
      timer = setTimeout(() => {
        timer = null;
        tick();
      }, ms);
    };

    const tick = () => {
      if (controller.signal.aborted || reading) return;
      if (ms !== null && hidden()) {
        arm();
        return;
      }
      reading = true;
      void read(controller.signal)
        .catch(() => {})
        .finally(() => {
          reading = false;
          arm();
        });
    };

    const onVisibility = () => {
      if (ms === null) return;
      if (hidden()) return;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      tick();
    };

    tick();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      controller.abort();
      if (timer !== null) clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [ms, ...deps]);
}

export type ReadState<Value> =
  | { readonly type: 'loading' }
  | { readonly type: 'error'; readonly failure: TransportFailure }
  | { readonly type: 'success'; readonly value: Value };

export type Cadence<Value> = number | null | ((value: Value | null) => number);

export type Read<Value> = ReadState<Value> & {
  readonly pending: boolean;
  reload(): void;
  update(next: (value: Value) => Value): void;
};

export function useRead<const Calls extends readonly Call[]>(
  calls: Calls,
  cadence: Cadence<OutputsOf<Calls>>,
  deps: readonly unknown[] = [],
  merge?: (
    fresh: OutputsOf<Calls>,
    current: OutputsOf<Calls>,
  ) => OutputsOf<Calls>,
): Read<OutputsOf<Calls>> {
  const [state, setState] = useState<ReadState<OutputsOf<Calls>>>({
    type: 'loading',
  });
  const [pending, setPending] = useState(false);
  const [token, setToken] = useState(0);

  const ms =
    typeof cadence === 'function'
      ? cadence(state.type === 'success' ? state.value : null)
      : cadence;

  usePoll(
    async (signal) => {
      setPending(true);
      try {
        const results = await Promise.all(
          calls.map(([name, input]) => command(name, input as never)),
        );
        if (signal.aborted) return;
        const refused = results.find((result) => !result.ok);
        if (refused !== undefined && !refused.ok) {
          setState({ type: 'error', failure: refused.failure });
          return;
        }
        const fresh = results.map((result) =>
          result.ok ? result.value : null,
        ) as OutputsOf<Calls>;
        setState((current) => ({
          type: 'success',
          value:
            current.type === 'success' && merge !== undefined
              ? merge(fresh, current.value)
              : fresh,
        }));
      } catch (cause: unknown) {
        if (signal.aborted) return;
        setState((current) =>
          current.type === 'success'
            ? current
            : {
                type: 'error',
                failure: {
                  code: 'INTERNAL',
                  message:
                    cause instanceof Error ? cause.message : 'Server failure',
                },
              },
        );
      } finally {
        if (!signal.aborted) setPending(false);
      }
    },
    ms,
    [...deps, token],
  );

  const reload = useCallback(() => setToken((value) => value + 1), []);
  const update = useCallback(
    (next: (value: OutputsOf<Calls>) => OutputsOf<Calls>) =>
      setState((current) => {
        if (current.type !== 'success') return current;
        const value = next(current.value);
        return value === current.value ? current : { type: 'success', value };
      }),
    [],
  );

  return { ...state, pending, reload, update };
}
