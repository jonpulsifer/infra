import * as Popover from '@radix-ui/react-popover';
import { type Pose, poses, swatch } from '@repo/agent-sprites';
import {
  type AgentSprite,
  cast,
  colors,
  crew,
  persona,
  personas,
  resolveSprite,
  roles,
  sea,
  toolFor,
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

const option =
  'rounded-lg border border-transparent text-xs text-muted-foreground transition-colors hover:bg-muted focus-visible:outline-ring aria-pressed:border-brand/40 aria-pressed:bg-brand/10 aria-pressed:text-foreground';
function random<T>(list: readonly T[]) {
  return list[Math.floor(Math.random() * list.length)]!;
}
type PickerProps = {
  automatic: AgentSprite;
  value?: AgentSprite;
  personal?: boolean;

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
        title={props.personal ? 'Choose your default avatar' : 'Choose avatar'}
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
  personal,
}: PickerProps & { compact: boolean }) {
  const Title = compact ? DialogTitle : 'h3';
  const Close = compact ? DialogClose : Popover.Close;
  const [selection, setSelection] = useState(value);
  const [pose, setPose] = useState<Pose>('work');
  const recipe = resolveSprite(selection ?? automatic);
  const info = personas[recipe.body];
  function roll() {
    setSelection({
      ...persona(random(cast)),
      role: random(roles),
      color: random(colors),
      seed: Math.floor(Math.random() * 2 ** 32),
    });
  }
  return (
    <>
      <div className="flex items-center justify-between px-4 pt-3 pb-2">
        <Title className="font-semibold text-sm">
          {personal ? 'Your default avatar' : 'Choose avatar'}
        </Title>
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
      <div className="mx-4 flex items-center gap-3 rounded-xl border bg-linear-to-tr from-brand/20 via-brand/5 to-transparent px-3 py-2">
        <AgentMark
          sprite={recipe}
          pose={pose}
          className="size-24 [@media(max-height:640px)]:size-16"
        />
        <div className="min-w-0 flex-1">
          <div className="font-semibold text-sm" aria-live="polite">
            {info.name}
          </div>
          <div className="text-muted-foreground text-xs">{info.title}</div>
          <label className="mt-2 flex items-center gap-2 text-xs">
            Preview
            <select
              className="min-w-0 flex-1 rounded-md border bg-popover p-1 text-foreground"
              value={pose}
              onChange={(e) => setPose(e.target.value as Pose)}
            >
              {poses.map((p) => (
                <option key={p} value={p}>
                  {p === 'work'
                    ? `Working · ${toolFor(recipe.role)}`
                    : p[0]!.toUpperCase() + p.slice(1)}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>
      <div className="min-h-0 space-y-3 overflow-y-auto overscroll-contain px-4 py-3">
        {personal && (
          <p className="text-xs text-muted-foreground">
            Replaces default Inky for you. Agents with their own avatars keep
            them.
          </p>
        )}
        {[sea, crew].map((group) => (
          <fieldset key={group[0]}>
            <legend className="mb-1 text-xs font-medium">
              {group === sea ? 'Inky & friends' : 'Pirate crew'}
            </legend>
            <div className="grid grid-cols-3 gap-1">
              {group.map((body) => (
                <button
                  key={body}
                  className={`${option} flex flex-col items-center py-1`}
                  type="button"
                  aria-pressed={recipe.body === body}
                  onClick={() => {
                    setSelection(persona(body));
                    setPose('work');
                  }}
                >
                  <AgentMark sprite={persona(body)} still className="size-12" />
                  {personas[body].name}
                </button>
              ))}
            </div>
          </fieldset>
        ))}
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
                aria-pressed={recipe.color === color}
                onClick={() => setSelection({ ...recipe, color })}
              >
                <span
                  className="grid size-6 place-items-center rounded-full border border-black/15 [[aria-pressed=true]>&]:ring-2 [[aria-pressed=true]>&]:ring-foreground [[aria-pressed=true]>&]:ring-offset-2 [[aria-pressed=true]>&]:ring-offset-popover"
                  style={{ backgroundColor: swatch(color) }}
                >
                  {recipe.color === color && (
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
        <fieldset>
          <legend className="text-xs font-medium">Working tool</legend>
          <div className="mt-1 grid grid-cols-3 gap-1">
            {roles.map((role) => (
              <button
                type="button"
                key={role}
                aria-pressed={recipe.role === role}
                className={`${option} min-h-8 bg-muted/50 capitalize`}
                onClick={() => {
                  setSelection({ ...recipe, role });
                  setPose('work');
                }}
              >
                {toolFor(role)}
              </button>
            ))}
          </div>
        </fieldset>
      </div>
      <div className="flex justify-between gap-2 border-t px-4 py-3">
        <Button
          type="button"
          variant="ghost"
          disabled={!selection}
          onClick={() => {
            setSelection(undefined);
          }}
        >
          <RotateCcw aria-hidden="true" />
          Automatic
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="Randomize"
          title="Randomize"
          onClick={roll}
        >
          <Dices aria-hidden="true" />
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
