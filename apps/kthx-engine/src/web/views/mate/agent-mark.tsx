import {
  type Blend,
  blend,
  fps,
  frame,
  type Pose,
  palette,
  size,
} from '@repo/agent-sprites';
import {
  type AgentSprite,
  defaultSprite,
  resolveSprite,
  type SpriteRecipe,
} from '@repo/agent-sprites/recipe';
import { useEffect, useRef } from 'react';
import { cn } from '../../ui/utils.ts';
import { useDefaultSprite } from './lib/sessions-store.ts';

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
function image(recipe: SpriteRecipe, pose: Pose | Blend, tick: number) {
  const pixels = frame(recipe, pose, tick);
  const data = new ImageData(size, size);
  for (let i = 0; i < pixels.length; i++) {
    const pixel = rgba[pixels[i]!]!;
    for (let channel = 0; channel < 4; channel++)
      data.data[4 * i + channel] = pixel[channel]!;
  }
  return data;
}
type Draw = (time: number, cache: Map<string, ImageData>) => void;
const viewers = new Set<Draw>();
let animation: number;
function paint(time: number) {
  const cache = new Map<string, ImageData>();
  for (const draw of viewers) draw(time, cache);
  if (viewers.size) animation = requestAnimationFrame(paint);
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
  const current = useRef<Blend>(blend(pose));
  useEffect(() => {
    const el = ref.current;
    const ctx = el?.getContext?.('2d');
    if (!el || !ctx) return;
    const recipe = { role, body, color, seed };
    const key = JSON.stringify([role, body, color, seed, pose]);
    const from = current.current;
    const start = performance.now();
    let previous = -1;
    function draw(time: number, cache: Map<string, ImageData>) {
      const tick = Math.floor((time * fps) / 1000);
      if (tick === previous) return;
      previous = tick;
      const k = Math.min(1, Math.max(0, (time - start) / 280));
      current.current = blend(pose, from, k * k * (3 - 2 * k));
      let pixels = k === 1 ? cache.get(key) : undefined;
      if (!pixels) {
        pixels = image(recipe, current.current, tick);
        if (k === 1) cache.set(key, pixels);
      }
      ctx?.putImageData(pixels, 0, 0);
    }
    function freeze() {
      current.current = blend(pose);
      ctx?.putImageData(image(recipe, pose, 0), 0, 0);
    }
    if (still) {
      freeze();
      return;
    }
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    let visible = false;
    function leave() {
      if (viewers.delete(draw) && !viewers.size)
        cancelAnimationFrame(animation);
    }
    function update() {
      leave();
      if (reduced.matches) freeze();
      else if (visible) {
        if (!viewers.size) animation = requestAnimationFrame(paint);
        viewers.add(draw);
      }
    }
    draw(start, new Map());
    const observer = new IntersectionObserver(([entry]) => {
      visible = !!entry?.isIntersecting;
      update();
    });
    observer.observe(el);
    reduced.addEventListener('change', update);
    update();
    return () => {
      observer.disconnect();
      reduced.removeEventListener('change', update);
      leave();
    };
  }, [role, body, color, seed, pose, still]);
  return (
    <canvas
      ref={ref}
      width={size}
      height={size}
      className="size-full [image-rendering:pixelated]"
      data-pose={pose}
      data-persona={body}
      data-color={color}
    />
  );
}
export function AgentMark({
  name = '',
  sprite = defaultSprite(name),
  live = false,
  still = false,
  pose = live && !still ? 'work' : 'idle',
  className,
}: {
  name?: string;
  sprite?: AgentSprite;
  live?: boolean;
  pose?: Pose;
  still?: boolean;
  className?: string;
}) {
  const personal = useDefaultSprite();
  const recipe = resolveSprite(
    name && sprite === 'inky' && personal ? personal : sprite,
  );
  return (
    <span
      aria-hidden="true"
      className={cn(
        'inline-grid size-9 shrink-0 place-items-center',
        className,
      )}
    >
      <Sprite recipe={recipe} pose={pose} still={still} />
    </span>
  );
}
