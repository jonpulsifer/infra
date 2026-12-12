import { WORDMARK } from '../brand.ts';
import { cn } from '../ui/utils.ts';

export function Wordmark({
  setting,
  word = WORDMARK,
  className,
}: {
  readonly setting: 'rail' | 'hero';
  readonly word?: string;
  readonly className?: string;
}) {
  return (
    <span
      className={cn(
        setting === 'rail'
          ? 'font-mono text-[15px] font-medium tracking-tight group-hover:motion-safe:animate-wink'
          : 'font-display text-[clamp(40px,6vw,64px)] font-black uppercase leading-none tracking-display motion-safe:animate-slip',
        className,
      )}
    >
      {word}
      <span aria-hidden="true" className="text-brand">
        _
      </span>
    </span>
  );
}
