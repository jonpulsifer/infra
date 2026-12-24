import { useEffect, useState } from 'react';
import { Page } from '../../ui/page.tsx';
import { AgentMark } from '../mate/agent-mark.tsx';
import { GhostFleet } from '../mate/ghost-fleet.tsx';
import { api } from '../mate/lib/api.ts';

type Sample = Awaited<ReturnType<typeof api.capacity>> & { at: number };
function rows(s: Sample) {
  return [
    ...s.turns.map((t) => ({
      ...t,
      name: t.lane === 'interactive' ? 'Interactive' : 'Automation',
    })),
    ...s.workers.map((w) => ({ ...w, name: `Workers · ${w.pool}` })),
  ];
}
export function pressure({
  queued,
  cap,
  used,
}: {
  queued: number;
  cap: number | null;
  used: number;
}) {
  if (queued) return 3;
  if (cap === null) return 0;
  if (used >= cap) return 2;
  return used >= cap * 0.8 ? 1 : 0;
}
const colors = ['#bbf766', '#fbc958', '#ff9560', '#ff478f'];
function Ship({ running }: { running: number }) {
  const visible = Math.min(12, running);
  return (
    <div
      aria-hidden="true"
      className="capacity-ship relative mx-auto aspect-square w-full max-w-[390px]"
    >
      <GhostFleet />
      {Array.from({ length: visible }, (_, i) => i).map((i) => (
        <span
          key={i}
          className="deckhand absolute top-[50%] aspect-square w-[15%]"
          style={{
            left: `${3 + (74 * (i + 0.5)) / visible}%`,
            animationDuration: `${1.3 + (i % 4) * 0.3}s`,
            animationDelay: `-${i * 0.7}s`,
          }}
        >
          <AgentMark
            live
            className="size-full"
            sprite={{
              role: 'Coder',
              body: i % 2 ? 'Bones' : 'Pirate',
              color: i % 3 ? 'Gold' : 'Mint',
              seed: i + 1,
            }}
          />
        </span>
      ))}
    </div>
  );
}
export function Capacity() {
  const [samples, setSamples] = useState<Sample[]>([]);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const data = await api.capacity();
        if (!active) return;
        const at = Date.now();
        setSamples((old) => [
          ...old.filter((s) => at - s.at < 300000),
          { ...data, at },
        ]);
        setFailed(false);
      } catch {
        if (active) setFailed(true);
      } finally {
        if (active) timer = setTimeout(poll, 5000);
      }
    }
    void poll();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, []);
  const current = samples.at(-1);
  if (!current)
    return (
      <Page>
        <p role="status">
          {failed
            ? 'Crew capacity unavailable. Retrying…'
            : 'Checking crew capacity…'}
        </p>
      </Page>
    );
  const lanes = rows(current);
  const level = Math.max(0, ...lanes.map(pressure));
  const running = current.turns.reduce((n, t) => n + t.running, 0);
  const queue = current.turns.reduce((n, t) => n + t.queued, 0);
  const waiting = current.workers.reduce((n, w) => n + w.queued, 0);
  return (
    <Page width="reading">
      {failed && (
        <p role="alert" className="text-destructive">
          Stale readings · refresh failed. Retrying…
        </p>
      )}
      <section className="grid items-center overflow-hidden rounded-2xl border border-violet-900 bg-[radial-gradient(ellipse_at_25%_65%,#412070,#100a20_70%)] px-5 text-white md:grid-cols-2">
        <Ship running={running} />
        <div className="pb-6 md:py-8">
          <p className="font-mono text-xs uppercase tracking-widest text-violet-300">
            Crew capacity · {new Date(current.at).toLocaleTimeString()}
          </p>
          <h1
            className="my-3 text-3xl font-semibold tracking-tight"
            style={{ color: colors[level] }}
          >
            {
              [
                'Room on deck',
                'Approaching capacity',
                'At capacity',
                'Work waiting',
              ][level]
            }
          </h1>
          <p className="text-sm text-violet-100">
            {level
              ? lanes
                  .filter((l) => pressure(l) === level)
                  .map((l) => l.name)
                  .join(' · ')
              : 'All queues clear.'}
          </p>
          <div className="mt-6 grid grid-cols-3 gap-2">
            {(
              [
                ['Running turns', running],
                ['Queued turns', queue],
                ['Worker waits', waiting],
              ] as const
            ).map(([label, value]) => (
              <div key={label} className="text-xs text-violet-200">
                <strong className="block font-mono text-3xl text-white">
                  {value}
                </strong>
                {label}
              </div>
            ))}
          </div>
          {running > 12 && (
            <p className="mt-2 text-xs">+{running - 12} below deck</p>
          )}
        </div>
      </section>
      <div className="grid gap-3 sm:grid-cols-2">
        {lanes.map((l) => {
          const history = samples.flatMap((s) =>
            rows(s).filter((r) => r.name === l.name),
          );
          const free = l.cap === null ? null : Math.max(0, l.cap - l.used);
          return (
            <section
              key={l.name}
              className="rounded-xl border bg-card p-4 text-sm"
            >
              <div className="flex justify-between gap-2">
                <h2 className="font-semibold">{l.name}</h2>
                <span className="font-mono">
                  {l.used} / {l.cap ?? '∞'} held
                </span>
              </div>
              {l.cap !== null && (
                <div className="my-3 h-2 overflow-hidden rounded bg-muted">
                  <div
                    className="h-full"
                    style={{
                      background: colors[pressure(l)],
                      width: `${Math.min(100, (100 * l.used) / Math.max(1, l.cap))}%`,
                    }}
                  />
                </div>
              )}
              <p className="my-2">
                {free === null ? 'Uncapped' : `${free} free`} · {l.queued}{' '}
                waiting {pressure(l) === 1 ? '· ≥80% occupied' : ''}
              </p>
              <p className="text-xs text-muted-foreground">
                Peak: {Math.max(...history.map((r) => r.used))} held ·{' '}
                {Math.max(...history.map((r) => r.queued))} waiting
              </p>
            </section>
          );
        })}
      </div>
      <p className="text-xs leading-5 text-muted-foreground">
        Peaks sample up to the last 5 minutes while this view is open. Turn
        slots include startup and cleanup. Workers can be held by idle sessions.
        A running turn can also be waiting for a worker.
      </p>
    </Page>
  );
}
