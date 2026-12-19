import { WORDMARK } from '../brand.ts';
import { cn } from '../ui/utils.ts';

function PirateShip() {
  return (
    <svg
      viewBox="0 0 32 32"
      fill="currentColor"
      fillRule="evenodd"
      className="ml-[0.12em] inline-block size-[1.09em] align-[-0.13em]"
    >
      <path d="M14 1H2l3 2-3 2h10v2h2ZM12 20h2v5h-2Z" />
      <path d="M4 7h16q-3 7 0 14Q12 19 2 21q5-8 2-14ZM11.5 9a4.5 4.5 0 0 0-2.5 8.25V19h5v-1.75A4.5 4.5 0 0 0 11.5 9Z" />
      <circle cx="9.5" cy="14" r="1.45" />
      <circle cx="13.5" cy="14" r="1.45" />
      <path d="M22 7l9 12-10 2q3-6 1-14Z" />
      <path d="M0 23h19l13-2-8 10H7ZM8 26h3v2H8Zm5 0h3v2h-3Zm5 0h3v2h-3Z" />
    </svg>
  );
}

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
        {word === 'CREW' ? <PirateShip /> : '_'}
      </span>
    </span>
  );
}
