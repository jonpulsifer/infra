export const roles = [
  'Cleaner',
  'Coder',
  'Hacker',
  'Designer',
  'Music Maker',
  'Sysadmin',
  'Maintenance',
  'Wizard',
  'Astronaut',
  'Gardener',
  'Chef',
  'Alchemist',
] as const;
export const bodies = [
  'Human',
  'Cat',
  'Robot',
  'Inky',
  'Arcade',
  'Pirate',
] as const;
export const colors = [
  'Pink',
  'Berry',
  'Coral',
  'Gold',
  'Mint',
  'Sky',
  'Lilac',
  'Frost',
  'Ink',
] as const;
export type Role = (typeof roles)[number];
export type SpriteRecipe = {
  readonly role: Role;
  readonly body: (typeof bodies)[number];
  readonly color: (typeof colors)[number];
  readonly seed: number;
};
export const inkys = ['inky', 'aurora', 'abyss', 'captain'] as const;
export type Inky = (typeof inkys)[number];
export type AgentSprite = SpriteRecipe | Inky;
const classes = {
  Cleaner: {
    body: 'Human',
    color: 'Mint',
    hat: 'kerchief',
    tool: 'broom',
    eyes: 'none',
    outfit: 'Sky',
    tone: 'tan',
    match: /clean|janitor|sweep|tidy|prune/,
  },
  Coder: {
    body: 'Human',
    color: 'Pink',
    hat: 'tuft',
    tool: 'laptop',
    eyes: 'glasses',
    outfit: 'Lilac',
    tone: 'light',
    match: /code|develop|program|software|build|implement|engineer/,
  },
  Hacker: {
    body: 'Inky',
    color: 'Mint',
    hat: 'hood',
    tool: 'deck',
    eyes: 'visor',
    outfit: 'Ink',
    tone: 'deep',
    match: /hack|cyber|infosec|secur|audit/,
  },
  Designer: {
    body: 'Human',
    color: 'Berry',
    hat: 'beret',
    tool: 'palette',
    eyes: 'none',
    outfit: 'Mint',
    tone: 'deep',
    match: /design|illustrat|paint|artist|writer|docs/,
  },
  'Music Maker': {
    body: 'Cat',
    color: 'Lilac',
    hat: 'phones',
    tool: 'keys',
    eyes: 'none',
    outfit: 'Berry',
    tone: 'tan',
    match: /music|composer|dj|producer|audio|voice/,
  },
  Sysadmin: {
    body: 'Robot',
    color: 'Sky',
    hat: 'headset',
    tool: 'cable',
    eyes: 'none',
    outfit: 'Gold',
    tone: 'tan',
    match: /admin|network|net sec|support|operator|infra|monitor/,
  },
  Maintenance: {
    body: 'Human',
    color: 'Gold',
    hat: 'hardhat',
    tool: 'wrench',
    eyes: 'none',
    outfit: 'Sky',
    tone: 'deep',
    match: /mainten|mechanic|electrician|repair|plumb|respond|fix/,
  },
  Wizard: {
    body: 'Human',
    color: 'Lilac',
    hat: 'wizard',
    tool: 'wand',
    eyes: 'none',
    outfit: 'Lilac',
    tone: 'tan',
    match: /wizard|mage|witch|sorcer|fairy|dream|plan/,
  },
  Astronaut: {
    body: 'Robot',
    color: 'Sky',
    hat: 'dome',
    tool: 'satellite',
    eyes: 'none',
    outfit: 'Frost',
    tone: 'light',
    match: /astronaut|pilot|cosmonaut|space|weather|explor/,
  },
  Gardener: {
    body: 'Inky',
    color: 'Coral',
    hat: 'straw',
    tool: 'watering can',
    eyes: 'none',
    outfit: 'Mint',
    tone: 'light',
    match: /garden|farmer|botan|florist|horticultur|household/,
  },
  Chef: {
    body: 'Cat',
    color: 'Gold',
    hat: 'chef',
    tool: 'pan',
    eyes: 'none',
    outfit: 'Frost',
    tone: 'light',
    match: /chef|cook|baker/,
  },
  Alchemist: {
    body: 'Human',
    color: 'Sky',
    hat: 'goggles',
    tool: 'flask',
    eyes: 'none',
    outfit: 'Lilac',
    tone: 'tan',
    match:
      /alchem|chemist|lab tech|scien|biolog|pharma|investigat|research|review|test|verif/,
  },
} as const satisfies Record<
  Role,
  {
    body: SpriteRecipe['body'];
    color: SpriteRecipe['color'];
    hat: string;
    tool: string;
    eyes: string;
    outfit: SpriteRecipe['color'];
    tone: 'light' | 'tan' | 'deep';
    match: RegExp;
  }
>;

function hash(text: string) {
  let value = 2166136261;
  for (const ch of text)
    value = Math.imul(value ^ ch.codePointAt(0)!, 16777619);
  return value >>> 0;
}

export function preset(role: Role): SpriteRecipe {
  const { body, color } = classes[role];
  return { role, body, color, seed: 0 };
}

export function automaticSprite(
  id: string,
  displayName?: string | null,
): SpriteRecipe {
  const seed = hash(id);
  const match = (name: string) =>
    roles.find((r) => classes[r].match.test(name.toLowerCase()));
  const role =
    match(id) ?? match(displayName ?? '') ?? roles[seed % roles.length]!;
  return { ...preset(role), seed };
}

export function defaultSprite(
  id: string,
  displayName?: string | null,
  operator = id === 'operator',
): AgentSprite {
  return operator || id === 'inky' || !id
    ? 'inky'
    : automaticSprite(id, displayName);
}

export function character({ role, body, color, seed }: SpriteRecipe) {
  const { hat, tool, eyes, outfit, tone } = classes[role];
  const variant = hash(role + seed);
  const choose = <T extends string>(list: readonly T[], shift: number) =>
    list[(variant >>> shift) % list.length]!;
  const skin = seed ? choose(['light', 'tan', 'deep'], 3) : tone;
  const cloth = seed
    ? choose(
        ['Sky', 'Pink', 'Lilac', 'Mint', 'Gold', 'Berry', 'Ink', 'Frost'],
        12,
      )
    : outfit;
  const mode = seed
    ? choose(['normal', 'happy', 'wink', 'normal', 'normal'], 19)
    : 'normal';
  const detail = seed ? choose(['scarf', 'patch', 'stars', 'none'], 6) : 'none';
  return {
    kind: role,
    body,
    color,
    hat,
    tool,
    eyes,
    skin,
    cloth,
    mode,
    detail,
    cut: seed ? variant % 4 : 0,
  };
}
