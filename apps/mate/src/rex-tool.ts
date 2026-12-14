import type { ToolRegistration } from '@earendil-works/pi-durable';
import { connectRex } from '@repo/rex-client';
import { Type } from 'typebox';
import { dialRex } from './web-rex.ts';

export type RexGrant = (signal: AbortSignal) => Promise<string>;

export function grantRex(
  text: string,
  host: string,
  allowed: () => boolean,
  dial = dialRex,
): RexGrant | undefined {
  const command = /^\/rex ([^\r\n\0]{1,4096})$/.exec(text)?.[1];
  if (!command?.trim() || /\p{Cc}/u.test(text) || !allowed()) return;
  let used = false;
  return async (signal) => {
    if (used || signal.aborted || !allowed())
      throw new Error('Rex approval expired');
    used = true;
    const rex = await connectRex(dial(host), 12000, signal);
    try {
      if (!allowed()) throw new Error('Rex access expired');
      const { session } = await rex.create(command);
      return session;
    } finally {
      rex.close();
    }
  };
}

export function rexTool(current: () => RexGrant | undefined): ToolRegistration {
  return {
    name: 'rex_run',
    description:
      'Only for a private owner web message starting with /rex followed by a single shell command. Submit that exact line once to a fresh Rex shell. No arguments, no transcript or exit status. Never run the line elsewhere or retry it.',
    parameters: Type.Object({}, { additionalProperties: false }),
    replay: 'unsafe',
    execute: async (_args, _api, context) => {
      const grant = current();
      if (!grant)
        return {
          output: [
            { type: 'text', text: 'No owner /rex command for this turn.' },
          ],
          isError: true,
        };
      try {
        const session = await grant(
          AbortSignal.any([
            AbortSignal.timeout(30000),
            ...(context.abortSignal ? [context.abortSignal] : []),
          ]),
        );
        return {
          output: [
            {
              type: 'text',
              text: `Submitted to Rex session ${session.slice(-8)}. Open Terminal to see the result.`,
            },
          ],
        };
      } catch {
        return {
          output: [
            {
              type: 'text',
              text: 'Could not confirm submission. Check Terminal before retrying.',
            },
          ],
          isError: true,
        };
      }
    },
  };
}
