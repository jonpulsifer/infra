import type { CommandName } from '../commands/registry.ts';
import type { CommandFailureCode } from '../commands/types.ts';

export const COMMAND_PATH_PREFIX = '/internal/commands';

export function pathFor(name: CommandName): string {
  return `${COMMAND_PATH_PREFIX}/${name}`;
}

export type TransportFailureCode =
  | CommandFailureCode
  | 'UNAUTHENTICATED'
  | 'METHOD_NOT_ALLOWED'
  | 'MALFORMED_REQUEST'
  | 'INTERNAL';
