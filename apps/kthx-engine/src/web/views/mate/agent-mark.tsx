import {
  fps,
  frame,
  frames,
  type Pose,
  palette,
  size,
} from '@repo/agent-sprites';
import {
  type AgentSprite,
  defaultSprite,
  type SpriteRecipe,
} from '@repo/agent-sprites/recipe';
import { useEffect, useRef } from 'react';
import { Octopus } from '../../components/identity.tsx';
import { cn } from '../../ui/utils.ts';
import { InkyHD } from './inky-hd.tsx';

const rgba = palette.map((hex) =>
  hex
    ? [
        Number.parseInt(hex.slice(1, 3), 16),
        Number.parseInt(hex.slice(3, 5), 16),
        Number.parseInt(hex.slice(5), 16),
        255,
      ]
    : [0, 0, 0, 0],
);
function image(recipe: SpriteRecipe, pose: Pose, tick: number) {
  const data = new ImageData(size, size);
  const pixels = frame(recipe, pose, tick);
  for (let i = 0; i < pixels.length; i++)
    data.data.set(rgba[pixels[i]!]!, i * 4);
  return data;
}

const loops = new Map<string, Set<CanvasRenderingContext2D>>();
function join(ctx: CanvasRenderingContext2D, recipe: SpriteRecipe, pose: Pose) {
  const key = JSON.stringify([recipe, pose]);
  const active = loops.get(key);
  const viewers = active ?? new Set<CanvasRenderingContext2D>();
  viewers.add(ctx);
  if (!active) {
    loops.set(key, viewers);
    const cache: ImageData[] = [];
    let previous = -1;
    function draw(time: number) {
      if (!viewers.size) return;
      const tick = Math.floor((time * fps) / 1000) % frames;
      if (previous !== tick) {
        cache[tick] ??= image(recipe, pose, tick);
        const pixels = cache[tick];
        for (const viewer of viewers) viewer.putImageData(pixels, 0, 0);
        previous = tick;
      }
      requestAnimationFrame(draw);
    }
    requestAnimationFrame(draw);
  }
  return () => {
    viewers.delete(ctx);
    if (!viewers.size) loops.delete(key);
  };
}

function Sprite({
  recipe: { role, body, color, seed },
  pose,
  still,
}: {
  recipe: SpriteRecipe;
  pose: Pose;
  still: boolean;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const el = ref.current;
    const ctx = el?.getContext?.('2d');
    if (!el || !ctx) return;
    const recipe = { role, body, color, seed };
    const first = image(recipe, pose, 0);
    ctx.putImageData(first, 0, 0);
    if (still || pose === 'idle') return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    let visible = false;
    let leave: (() => void) | undefined;
    function update() {
      leave?.();
      leave = undefined;
      if (reduced.matches) ctx?.putImageData(first, 0, 0);
      else if (visible && ctx) leave = join(ctx, recipe, pose);
    }
    const observer = new IntersectionObserver(([entry]) => {
      visible = !!entry?.isIntersecting;
      update();
    });
    observer.observe(el);
    reduced.addEventListener('change', update);
    return () => {
      observer.disconnect();
      reduced.removeEventListener('change', update);
      leave?.();
    };
  }, [body, color, pose, role, seed, still]);
  return (
    <canvas
      ref={ref}
      width={size}
      height={size}
      className="size-full [image-rendering:pixelated]"
      data-pose={pose}
    />
  );
}

export function AgentMark({
  name = '',
  sprite = defaultSprite(name),
  live = false,
  still = false,
  className,
}: {
  name?: string;
  sprite?: AgentSprite;
  live?: boolean;
  still?: boolean;
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'inline-grid size-9 shrink-0 place-items-center',
        className,
      )}
    >
      {sprite === 'inky' ? (
        <Octopus
          className={cn(
            'size-4/5',
            !still &&
              (live ? 'ink-swim' : 'motion-safe:group-hover:animate-wink'),
          )}
        />
      ) : typeof sprite === 'string' ? (
        <InkyHD design={sprite} working={live && !still} />
      ) : (
        <Sprite recipe={sprite} pose={live ? 'work' : 'idle'} still={still} />
      )}
    </span>
  );
}
