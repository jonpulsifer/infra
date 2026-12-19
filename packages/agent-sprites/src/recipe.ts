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
export const sea = ['Inky', 'Claws', 'Volt'] as const;
export const crew = ['Pirate', 'Rust', 'Bones'] as const;
export const cast = [...sea, ...crew] as const;
export const bodies = [...cast, 'Human', 'Cat', 'Robot', 'Arcade'] as const;
export type Persona = (typeof cast)[number];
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
    body: 'Bones',
    color: 'Mint',
    tool: 'broom',
    match: /clean|janitor|sweep|tidy|prune/,
  },
  Coder: {
    body: 'Inky',
    color: 'Pink',
    tool: 'laptop',
    match: /code|develop|program|software|build|implement|engineer/,
  },
  Hacker: {
    body: 'Rust',
    color: 'Mint',
    tool: 'deck',
    match: /hack|cyber|infosec|secur|audit/,
  },
  Designer: {
    body: 'Claws',
    color: 'Berry',
    tool: 'palette',
    match: /design|illustrat|paint|artist|writer|docs/,
  },
  'Music Maker': {
    body: 'Volt',
    color: 'Lilac',
    tool: 'keys',
    match: /music|composer|dj|producer|audio|voice/,
  },
  Sysadmin: {
    body: 'Rust',
    color: 'Sky',
    tool: 'cable',
    match: /admin|network|net sec|support|operator|infra|monitor/,
  },
  Maintenance: {
    body: 'Rust',
    color: 'Gold',
    tool: 'wrench',
    match: /mainten|mechanic|electrician|repair|plumb|respond|fix/,
  },
  Wizard: {
    body: 'Volt',
    color: 'Lilac',
    tool: 'wand',
    match: /wizard|mage|witch|sorcer|fairy|dream|plan/,
  },
  Astronaut: {
    body: 'Pirate',
    color: 'Sky',
    tool: 'spyglass',
    match: /astronaut|pilot|cosmonaut|space|weather|explor/,
  },
  Gardener: {
    body: 'Claws',
    color: 'Coral',
    tool: 'shovel',
    match: /garden|farmer|botan|florist|horticultur|household/,
  },
  Chef: {
    body: 'Pirate',
    color: 'Gold',
    tool: 'pan',
    match: /chef|cook|baker/,
  },
  Alchemist: {
    body: 'Bones',
    color: 'Sky',
    tool: 'flask',
    match:
      /alchem|chemist|lab tech|scien|biolog|pharma|investigat|research|review|test|verif/,
  },
} as const satisfies Record<
  Role,
  {
    body: Persona;
    color: SpriteRecipe['color'];
    tool: string;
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

export const personas = {
  Inky: {
    name: 'Inky',
    title: 'Octopus · Curious coder',
    role: 'Coder',
    color: 'Lilac',
  },
  Claws: {
    name: 'Claws',
    title: 'Crab · Treasure hunter',
    role: 'Gardener',
    color: 'Coral',
  },
  Volt: {
    name: 'Volt',
    title: 'Jellyfish · Storm conjurer',
    role: 'Wizard',
    color: 'Mint',
  },
  Pirate: {
    name: 'Privateer',
    title: 'Captain · Horizon watcher',
    role: 'Astronaut',
    color: 'Berry',
  },
  Rust: {
    name: 'Rust',
    title: 'Cyborg · Shipwright',
    role: 'Maintenance',
    color: 'Sky',
  },
  Bones: {
    name: 'Bones',
    title: 'Skeleton · Quartermaster',
    role: 'Alchemist',
    color: 'Gold',
  },
} as const satisfies Record<
  Persona,
  { name: string; title: string; role: Role; color: SpriteRecipe['color'] }
>;
export function persona(body: Persona): SpriteRecipe {
  const { role, color } = personas[body];
  return { body, role, color, seed: 0 };
}
const replacements = {
  Human: 'Pirate',
  Cat: 'Claws',
  Robot: 'Rust',
  Arcade: 'Volt',
} as const;
export function resolveSprite(sprite: AgentSprite) {
  if (typeof sprite === 'string') {
    const color = {
      inky: 'Lilac',
      aurora: 'Mint',
      abyss: 'Sky',
      captain: 'Berry',
    } as const;
    return { ...persona('Inky'), body: 'Inky' as const, color: color[sprite] };
  }
  const { body } = sprite;
  const resolved =
    body === 'Human' || body === 'Cat' || body === 'Robot' || body === 'Arcade'
      ? replacements[body]
      : body;
  return { ...sprite, body: resolved };
}
export function toolFor(role: Role) {
  return classes[role].tool;
}
