import { type ReactNode, useEffect, useState } from 'react';
import { cn } from '../ui/utils.ts';

export const ROTOR_WIDTH = 23;

const ROTOR_TAPE = 'ROFL:ROFL:LOL:ROFL:ROFL:';

const TAIL_FRAMES: readonly (readonly [string, string, string])[] = [
  [' L ', 'LoL', ' L '],
  ['L L', ' o ', 'L L'],
];

export interface RotorFrame {
  readonly rotor: string;
  readonly tail: readonly [string, string, string];
}

export function rotorFrame(tick: number): RotorFrame {
  const wrapped =
    ((tick % ROTOR_TAPE.length) + ROTOR_TAPE.length) % ROTOR_TAPE.length;
  const rotor = (
    ROTOR_TAPE.slice(wrapped) + ROTOR_TAPE.slice(0, wrapped)
  ).slice(0, ROTOR_WIDTH);
  const tail = TAIL_FRAMES[(wrapped >> 1) % TAIL_FRAMES.length]!;
  return { rotor, tail };
}

const FLYOVER_EVENT = 'kthx:roflcopter-flyover';

function reducedMotionQuery(): MediaQueryList | null {
  return typeof matchMedia === 'function'
    ? matchMedia('(prefers-reduced-motion: reduce)')
    : null;
}

export function flyover(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(FLYOVER_EVENT));
}

function Art({
  frame,
  className,
  onAnimationEnd,
}: {
  readonly frame: RotorFrame;
  readonly className?: string;
  readonly onAnimationEnd?: () => void;
}) {
  return (
    <pre
      aria-hidden="true"
      onAnimationEnd={onAnimationEnd}
      className={cn(
        'pointer-events-none select-none font-mono leading-[1.15]',
        className,
      )}
    >
      <span className="text-brand/75">{frame.rotor}</span>
      {'\n         ___^___ _\n'}
      <span>{frame.tail[0]}</span>
      {'   __/      [] \\\n'}
      <span>{frame.tail[1]}</span>
      {'===__           \\\n'}
      <span>{frame.tail[2]}</span>
      {'     \\___ ___ ___]\n'}
      {'             I   I\n'}
      {'         ----------/'}
    </pre>
  );
}

function useRotor(active: boolean): RotorFrame {
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!active) return;
    const reduced = reducedMotionQuery();
    const id = setInterval(() => {
      if (document.hidden || reduced?.matches) return;
      setTick((current) => current + 1);
    }, 70);
    return () => clearInterval(id);
  }, [active]);

  return rotorFrame(tick);
}

export function Roflcopter({
  flyover: flies = false,
  hover = false,
  className,
}: {
  readonly flyover?: boolean;
  readonly hover?: boolean;
  readonly className?: string;
}): ReactNode {
  const [passing, setPassing] = useState(false);

  useEffect(() => {
    if (!flies) return;
    const reduced = reducedMotionQuery();
    const onFlyover = () => {
      if (!reduced?.matches) setPassing(true);
    };
    window.addEventListener(FLYOVER_EVENT, onFlyover);
    return () => window.removeEventListener(FLYOVER_EVENT, onFlyover);
  }, [flies]);

  const frame = useRotor(!flies || passing);

  if (flies) {
    if (!passing) return null;
    return (
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-full h-24 overflow-hidden contain-strict"
      >
        <Art
          frame={frame}
          onAnimationEnd={() => setPassing(false)}
          className="absolute top-1 text-[10px] text-muted-foreground opacity-25 motion-safe:animate-copter-pass"
        />
      </div>
    );
  }

  if (hover) {
    return (
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 flex select-none justify-center overflow-hidden pt-4 sm:pt-6"
      >
        <Art
          frame={frame}
          className={cn(
            'text-[clamp(9px,1.5vw,16px)] text-foreground opacity-[0.09] motion-safe:animate-copter-hover',
            className,
          )}
        />
      </div>
    );
  }

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 -z-10 flex select-none items-center justify-center overflow-hidden contain-strict"
    >
      <Art
        frame={frame}
        className={cn(
          'text-[clamp(22px,4vw,42px)] text-foreground opacity-[0.04] motion-safe:animate-copter-drift motion-reduce:translate-x-0',
          className,
        )}
      />
    </div>
  );
}
