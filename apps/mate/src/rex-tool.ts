import type { ToolRegistration } from '@earendil-works/pi-durable';
import { connectRex } from '@repo/rex-client';
import { Type } from 'typebox';
import { type RexRows, registry, resolveRex } from './rex-hosts.ts';
import { dialRex, findRexTarget, type RexHosts } from './web-rex.ts';

export type RexGrant = ((
  signal: AbortSignal,
  recheck?: () => Promise<unknown>,
) => Promise<string>) & { readonly kiosk?: true };

export const radioOrigin = 'http://radiopi0.lolwtf.ca:8077';
export const reloadKiosk = [
  `code=$(curl -qfsS --max-time 5 -o /dev/null -w '%{http_code}' ${radioOrigin}/studio)`,
  'test "$code" = 200',
  'systemctl is-active --quiet cage-tty1.service',
  'sudo -n systemctl try-restart cage-tty1.service',
  'systemctl is-active cage-tty1.service',
].join(' && ');

export function grantKioskReload(
  text: string,
  config: RexHosts,
  rows: () => RexRows,
  allowed: () => boolean,
  dial = dialRex,
): RexGrant | undefined {
  if (text !== '/reload-radio') return;
  const host = findRexTarget(config, 'homepi4')?.host;
  if (!host) return;
  const current = () =>
    rows().find((row) => row.enabled && row.host === host)?.host;
  const grant = grantCommand(reloadKiosk, current, allowed, dial);
  return grant && Object.assign(grant, { kiosk: true as const });
}

export function grantRex(
  text: string,
  hosts: RexHosts | (() => RexRows),
  allowed: () => boolean,
  dial = dialRex,
): RexGrant | undefined {
  const match = /^\/rex (?:@([\w-]+) )?([^@\s].{0,4095})$/u.exec(text);
  const command = match?.[2];
  if (!command || /\p{Cc}/u.test(text)) return;
  const target = match?.[1]?.toLowerCase();
  const current = () =>
    resolveRex(
      typeof hosts === 'function' ? hosts() : registry(hosts).rows,
      target,
    );
  return grantCommand(command, current, allowed, dial);
}

function grantCommand(
  command: string,
  current: () => string | undefined,
  allowed: () => boolean,
  dial: typeof dialRex,
): RexGrant | undefined {
  if (!allowed()) return;
  const host = current();
  if (!host) return;
  let used = false;
  return async (signal, recheck) => {
    if (used || signal.aborted || current() !== host || !allowed())
      throw new Error('Rex approval expired');
    used = true;
    const rex = await connectRex(dial(host), 12000, signal);
    try {
      if (signal.aborted || current() !== host || !allowed())
        throw new Error('Rex access expired');
      if (!recheck) return (await rex.create(command)).session;
      const { id, session } = await rex.create('');
      await recheck();
      if (signal.aborted || current() !== host || !allowed())
        throw new Error('Rex access expired');
      await rex.write(id, `${command}\r`);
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
      'Only for a private owner web message starting with /rex (default) or /rex @name (configured host), followed by a single shell command. Submit that exact line once to a fresh Rex shell. No arguments, no transcript or exit status. Never run the line elsewhere or retry it.',
    parameters: Type.Object({}, { additionalProperties: false }),
    replay: 'unsafe',
    execute: async (_args, _api, context) => {
      const grant = current();
      if (!grant || grant.kiosk)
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
