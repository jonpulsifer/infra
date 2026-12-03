import { ConfigError } from './config.ts';

export type Role = 'ring' | 'board';

export function readRole(env: Record<string, string | undefined>): Role {
  const value = env.SWITCHBOARD_ROLE?.trim() || 'ring';
  if (value === 'ring' || value === 'board') return value;
  throw new ConfigError(`SWITCHBOARD_ROLE must be ring or board, got ${value}`);
}
