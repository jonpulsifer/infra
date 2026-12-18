import type { Inky } from '@repo/agent-sprites/recipe';
import { useId } from 'react';

const colors = {
  aurora: ['#affff2', '#41d9dc', '#6754ed', '#362066'],
  abyss: ['#efbcff', '#ae6cff', '#5255e8', '#24144f'],
  captain: ['#ffcca6', '#ff7392', '#d13577', '#561649'],
} as const;
const arms = [
  'M39 72C25 107 6 88 13 73',
  'M48 79C43 119 15 114 21 98',
  'M57 84Q58 118 43 112',
  'M71 84Q70 118 85 112',
  'M80 79C85 119 113 114 107 98',
  'M89 72C103 107 122 88 115 73',
];
export function InkyHD({
  design,
  working,
}: {
  design: Exclude<Inky, 'inky'>;
  working: boolean;
}) {
  const id = useId();
  const [light, mid, deep, shadow] = colors[design];
  const gold = '#ffdc70';
  return (
    <svg
      viewBox="0 0 128 128"
      aria-hidden="true"
      data-pose={working ? 'work' : 'idle'}
      className={working ? 'size-full inky-hd-live' : 'size-full'}
    >
      <defs>
        <radialGradient id={id} cx="38%" cy="20%" r="83%">
          <stop stopColor={light} />
          <stop offset=".51" stopColor={mid} />
          <stop offset=".88" stopColor={deep} />
          <stop offset="1" stopColor={shadow} />
        </radialGradient>
      </defs>
      <g strokeLinecap="round" fill="none">
        {arms.map((path, i) => (
          <g
            key={path}
            className="inky-arm"
            style={{ animationDelay: `${-i * 0.19}s` }}
          >
            <path d={path} stroke={shadow} strokeWidth="17" />
            <path d={path} stroke={deep} strokeWidth="14" />
            <path
              d={path}
              stroke={mid}
              strokeWidth="10"
              transform="translate(0 -2)"
            />
            <path
              d={path}
              stroke={light}
              strokeWidth="3"
              strokeDasharray="1 7"
              transform="translate(0 3)"
            />
          </g>
        ))}
      </g>
      <path
        d="M22 68C22 40 36 19 64 19S106 40 106 68C106 91 87 99 64 99S22 91 22 68Z"
        fill={`url(#${id})`}
        stroke={shadow}
        strokeWidth="3"
      />
      <path
        d="M32 51Q36 37 51 32"
        stroke="white"
        strokeWidth="6"
        opacity=".6"
        fill="none"
        strokeLinecap="round"
      />
      {design === 'aurora' && (
        <g fill="#eaffff">
          <path d="M73 12Q74 29 90 30Q74 32 73 47Q70 32 56 30Q70 28 73 12Z" />
          <circle cx="91" cy="18" r="4" />
          <circle cx="95" cy="38" r="2" />
        </g>
      )}
      {design === 'abyss' && (
        <>
          <path
            d="M57 27Q70 -5 93 18"
            stroke={mid}
            strokeWidth="5"
            fill="none"
          />
          <circle cx="94" cy="19" r="15" fill="#68ffee" opacity=".26" />
          <circle cx="94" cy="19" r="9" fill="#7bffdf" />
          <circle cx="92" cy="16" r="4" fill="white" />
          <path
            d="M38 49L44 43L50 49M78 49L84 43L90 49"
            stroke="#80ffef"
            strokeWidth="4"
            fill="none"
          />
        </>
      )}
      {design === 'captain' && (
        <>
          <path
            d="M24 49L11 20L34 24Q64 -10 94 24L117 20L104 49Q64 38 24 49Z"
            fill="#252144"
            stroke={gold}
            strokeWidth="4"
            strokeLinejoin="round"
          />
          <path d="M64 14L75 27L64 38L53 27Z" fill={gold} />
          <path
            d="M29 47L85 73L100 47"
            stroke="#26172e"
            strokeWidth="5"
            fill="none"
          />
          <circle
            cx="104"
            cy="82"
            r="7"
            fill="none"
            stroke={gold}
            strokeWidth="4"
          />
        </>
      )}
      {[45, 83].map((x) => (
        <g key={x}>
          <ellipse cx={x} cy="79" rx="9" ry="4" fill="#ff94b7" opacity=".8" />
          {design === 'captain' && x === 83 ? (
            <path d="M70 57H97V67A13.5 13.5 0 0 1 70 67Z" fill="#201933" />
          ) : (
            <>
              <ellipse cx={x} cy="64" rx="8" ry="12" fill="#17112e" />
              <circle cx={x - 2} cy="59" r="3.5" fill="white" />
              <circle cx={x + 3} cy="69" r="1.7" fill={light} />
            </>
          )}
        </g>
      ))}
      <path
        d="M59 76Q64 83 69 76"
        fill="none"
        stroke="#25153d"
        strokeWidth="4"
        strokeLinecap="round"
      />
    </svg>
  );
}
