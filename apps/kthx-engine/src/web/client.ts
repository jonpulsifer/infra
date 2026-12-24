import type { commandRegistry } from '../commands/registry.ts';
import type { CommandResult } from '../commands/types.ts';
import { pathFor, type TransportFailureCode } from './command-path.ts';
import { isCrewHost } from './crew.ts';
import { consolePath } from './impersonation.ts';
import { reportSessionExpired } from './session-events.ts';

type Registry = typeof commandRegistry;

export type InputOf<Name extends keyof Registry> = Registry[Name] extends {
  input: { _output: infer Input };
}
  ? Input
  : never;

export type OutputOf<Name extends keyof Registry> = Registry[Name] extends {
  handler: (...args: never) => Promise<CommandResult<infer Output>>;
}
  ? Output
  : never;

export type Call = {
  [Name in keyof Registry & string]: readonly [Name, InputOf<Name>];
}[keyof Registry & string];

export type OutputsOf<Calls extends readonly Call[]> = {
  [Index in keyof Calls]: Calls[Index] extends readonly [
    infer Name extends keyof Registry & string,
    unknown,
  ]
    ? OutputOf<Name>
    : never;
};

export interface TransportFailure {
  readonly code: TransportFailureCode;
  readonly message: string;
  readonly issues?: readonly { path: string; message: string }[];
}

export type ClientResult<Output> =
  | { readonly ok: true; readonly value: Output }
  | { readonly ok: false; readonly failure: TransportFailure };

export async function command<Name extends keyof Registry & string>(
  name: Name,
  input: InputOf<Name>,
): Promise<ClientResult<OutputOf<Name>>> {
  const response = await fetch(consolePath(pathFor(name)), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify(input),
  });

  if (response.status === 401 && isCrewHost()) {
    reportSessionExpired();
    return {
      ok: false,
      failure: { code: 'UNAUTHENTICATED', message: 'Sign in to Crew' },
    };
  }
  const body: unknown = await response.json().catch(() => null);
  if (body === null || typeof body !== 'object' || !('ok' in body)) {
    throw new Error(
      `dispatch of ${name} answered ${response.status} with no command result`,
    );
  }

  const result = body as ClientResult<OutputOf<Name>>;
  if (!result.ok && result.failure.code === 'UNAUTHENTICATED') {
    reportSessionExpired();
  }
  return result;
}
