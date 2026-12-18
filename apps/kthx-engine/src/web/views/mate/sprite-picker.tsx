import * as Popover from '@radix-ui/react-popover';
import { swatch } from '@repo/agent-sprites';
import {
  type AgentSprite,
  bodies,
  colors,
  inkys,
  preset,
  roles,
  type SpriteRecipe,
} from '@repo/agent-sprites/recipe';
import { Check, Dices, Pencil, RotateCcw, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '../../ui/button.tsx';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from '../../ui/dialog.tsx';
import { AgentMark } from './agent-mark.tsx';

const names = {
  inky: 'Classic Inky',
  aurora: 'Aurora',
  abyss: 'Abyss',
  captain: 'Captain',
};
const option =
  'rounded-lg border border-transparent text-xs text-muted-foreground transition-colors hover:bg-muted focus-visible:outline-ring aria-pressed:border-brand/40 aria-pressed:bg-brand/10 aria-pressed:text-foreground';
function random<T>(list: readonly T[]) {
  return list[Math.floor(Math.random() * list.length)]!;
}
function editable(sprite: AgentSprite): SpriteRecipe {
  return typeof sprite === 'string'
    ? { ...preset('Coder'), body: 'Inky' }
    : sprite;
}
function variants(recipe: SpriteRecipe) {
  return Array.from({ length: 5 }, (_, i) => ({
    ...recipe,
    seed: (recipe.seed + i) >>> 0,
    body:
      recipe.body === 'Arcade' || recipe.body === 'Pirate'
        ? recipe.body
        : bodies[(bodies.indexOf(recipe.body) + i) % bodies.length]!,
    color: colors[(colors.indexOf(recipe.color) + 2 * i) % colors.length]!,
  }));
}

type PickerProps = {
  automatic: AgentSprite;
  value?: AgentSprite;
  onChange: (recipe?: AgentSprite) => void;
};
export function SpritePicker({
  disabled,
  ...props
}: PickerProps & { disabled: boolean }) {
  const [open, setOpen] = useState(false);
  const [compact, setCompact] = useState(false);
  useEffect(() => {
    const media = window.matchMedia?.(
      '(max-width: 767px), (max-height: 640px)',
    );
    if (!media) return;
    const update = () => setCompact(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  const Root = compact ? Dialog : Popover.Root;
  const Trigger = compact ? DialogTrigger : Popover.Trigger;
  const content = <Editor {...props} compact={compact} />;
  return (
    <Root open={open} onOpenChange={setOpen}>
      <Trigger
        disabled={disabled}
        aria-label="Choose avatar"
        title="Choose avatar"
        className="relative rounded-xl border border-brand/20 bg-background/70 p-1 shadow-sm hover:border-brand focus-visible:outline-ring"
      >
        <AgentMark
          sprite={props.value ?? props.automatic}
          className="size-12 sm:size-16"
        />
        <span className="absolute -right-1 -bottom-1 grid size-5 place-items-center rounded-full border border-background bg-primary text-primary-foreground">
          <Pencil aria-hidden="true" className="size-3" />
        </span>
      </Trigger>
      {open &&
        (compact ? (
          <DialogContent
            aria-describedby={undefined}
            showCloseButton={false}
            className="flex max-h-[calc(100dvh-1.25rem)] w-[min(25rem,calc(100vw-20px))] max-w-none flex-col gap-0 overflow-hidden rounded-2xl p-0"
          >
            {content}
          </DialogContent>
        ) : (
          <Popover.Portal
            container={
              typeof document === 'undefined' ? undefined : document.body
            }
          >
            <Popover.Content
              aria-label="Choose avatar"
              side="right"
              sideOffset={12}
              align="start"
              collisionPadding={10}
              className="z-50 flex max-h-[min(90dvh,var(--radix-popover-content-available-height))] w-[min(25rem,calc(100vw-20px))] flex-col overflow-hidden rounded-2xl border bg-popover text-popover-foreground shadow-2xl outline-none"
            >
              {content}
            </Popover.Content>
          </Popover.Portal>
        ))}
    </Root>
  );
}
function Editor({
  value,
  automatic,
  onChange,
  compact,
}: PickerProps & { compact: boolean }) {
  const Title = compact ? DialogTitle : 'h3';
  const Close = compact ? DialogClose : Popover.Close;
  const [selection, setSelection] = useState(value);
  const [working, setWorking] = useState(true);
  const current = selection ?? automatic;
  const recipe = editable(current);
  const [choices, setChoices] = useState(() => variants(recipe));
  function choose(next: SpriteRecipe) {
    setSelection(next);
    setChoices(variants(next));
  }
  function classSprite(role: SpriteRecipe['role']): SpriteRecipe {
    return recipe.body === 'Arcade' || recipe.body === 'Pirate'
      ? { ...preset(role), body: recipe.body }
      : preset(role);
  }
  function roll() {
    choose({
      role: random(roles),
      body: random(bodies),
      color: random(colors),
      seed: Math.floor(Math.random() * 2 ** 32),
    });
  }
  return (
    <>
      <div className="flex items-center justify-between px-4 pt-3 pb-2">
        <Title className="font-semibold text-sm">Choose avatar</Title>
        <Close asChild>
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label="Cancel avatar changes"
          >
            <X aria-hidden="true" />
          </Button>
        </Close>
      </div>
      <div className="mx-4 flex items-center gap-4 rounded-xl border bg-linear-to-tr from-brand/20 via-brand/5 to-transparent px-4 py-2">
        <AgentMark
          sprite={current}
          live={working}
          className="size-24 [@media(max-height:640px)]:size-16"
        />
        <div className="min-w-0 space-y-2">
          <div className="text-sm font-semibold" aria-live="polite">
            {typeof current === 'string'
              ? names[current]
              : `${current.role} · ${current.body}`}
          </div>
          <div className="flex rounded-lg border bg-background p-0.5">
            {['Idle', 'Working'].map((label) => (
              <button
                type="button"
                className={`${option} min-h-7 flex-1 px-2`}
                key={label}
                aria-pressed={working === (label === 'Working')}
                onClick={() => setWorking(label === 'Working')}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>
      <div className="min-h-0 space-y-3 overflow-y-auto overscroll-contain px-4 py-3">
        <fieldset>
          <legend className="mb-1.5 text-xs font-medium">Inky</legend>
          <div className="grid grid-cols-4 gap-1">
            {inkys.map((design) => (
              <button
                type="button"
                key={design}
                className={`${option} flex flex-col items-center gap-1 py-1 text-[11px]`}
                aria-pressed={current === design}
                onClick={() => {
                  setSelection(design);
                  setChoices(variants(editable(design)));
                }}
              >
                <AgentMark sprite={design} still className="size-12" />
                {names[design]}
              </button>
            ))}
          </div>
        </fieldset>
        <fieldset>
          <legend className="mb-1.5 text-xs font-medium">Pixel class</legend>
          <div className="grid grid-cols-4 gap-1">
            {roles.map((role) => (
              <button
                type="button"
                key={role}
                className={`${option} flex flex-col items-center justify-center gap-0.5 py-1 text-[11px] leading-tight`}
                aria-pressed={
                  typeof current !== 'string' && role === current.role
                }
                onClick={() => choose(classSprite(role))}
              >
                <AgentMark
                  sprite={classSprite(role)}
                  still
                  className="size-8"
                />
                {role}
              </button>
            ))}
          </div>
        </fieldset>
        <fieldset>
          <legend className="mb-1.5 text-xs font-medium">Body</legend>
          <div className="grid grid-cols-3 gap-1 rounded-xl bg-muted/60 p-1">
            {bodies.map((body) => (
              <button
                type="button"
                key={body}
                aria-pressed={
                  typeof current !== 'string' && recipe.body === body
                }
                onClick={() => choose({ ...recipe, body })}
                className={`${option} h-8`}
              >
                {body}
              </button>
            ))}
          </div>
        </fieldset>
        <fieldset>
          <legend className="mb-1 text-xs font-medium">Color</legend>
          <div className="grid grid-cols-9">
            {colors.map((color) => (
              <button
                type="button"
                className="grid h-9 place-items-center rounded-full outline-ring"
                key={color}
                title={color}
                aria-label={color}
                aria-pressed={
                  typeof current !== 'string' && recipe.color === color
                }
                onClick={() => choose({ ...recipe, color })}
              >
                <span
                  className="grid size-6 place-items-center rounded-full border border-black/15 [[aria-pressed=true]>&]:ring-2 [[aria-pressed=true]>&]:ring-foreground [[aria-pressed=true]>&]:ring-offset-2 [[aria-pressed=true]>&]:ring-offset-popover"
                  style={{ backgroundColor: swatch(color) }}
                >
                  {typeof current !== 'string' && recipe.color === color && (
                    <Check
                      aria-hidden="true"
                      className={
                        color === 'Ink'
                          ? 'size-4 text-white'
                          : 'size-4 text-black'
                      }
                    />
                  )}
                </span>
              </button>
            ))}
          </div>
        </fieldset>
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-xs font-medium">
            Variants
            <Button type="button" size="sm" variant="ghost" onClick={roll}>
              <Dices aria-hidden="true" />
              Randomize
            </Button>
          </div>
          <div className="grid grid-cols-5 gap-1.5">
            {choices.map((variant, i) => (
              <button
                type="button"
                key={variant.seed}
                className={`${option} grid place-items-center bg-muted/40 py-1`}
                aria-label={`Variant ${i + 1}: ${variant.color} ${variant.body}`}
                aria-pressed={
                  typeof current !== 'string' &&
                  current.seed === variant.seed &&
                  current.role === variant.role &&
                  current.body === variant.body &&
                  current.color === variant.color
                }
                onClick={() => setSelection(variant)}
              >
                <AgentMark
                  sprite={variant}
                  className="size-10 sm:size-12"
                  still
                />
              </button>
            ))}
          </div>
        </div>
      </div>
      <div className="flex justify-between gap-2 border-t px-4 py-3">
        <Button
          type="button"
          variant="ghost"
          disabled={!selection}
          onClick={() => {
            setSelection(undefined);
            setChoices(variants(editable(automatic)));
          }}
        >
          <RotateCcw aria-hidden="true" />
          Automatic
        </Button>
        <Close asChild>
          <Button
            type="button"
            onClick={() => {
              if (selection !== value) onChange(selection);
            }}
          >
            <Check aria-hidden="true" />
            Use avatar
          </Button>
        </Close>
      </div>
    </>
  );
}
