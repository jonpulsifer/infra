import type {
  ConversationId,
  ToolRegistration,
} from '@earendil-works/pi-durable';
import { connectRex } from '@repo/rex-client';
import type { TSchema } from 'typebox';
import { z } from 'zod';
import type { AgentDefinition } from './agents.ts';
import { fleetSocket } from './web-rex.ts';

const radioOrigin = 'http://radiopi0.lolwtf.ca:8077';
const reloadKiosk = [
  `code=$(curl -qfsS --max-time 5 -o /dev/null -w '%{http_code}' ${radioOrigin}/studio)`,
  'test "$code" = 200',
  'systemctl is-active --quiet cage-tty1.service',
  'sudo -n systemctl try-restart cage-tty1.service',
  'systemctl is-active cage-tty1.service',
].join(' && ');

type Grants = NonNullable<AgentDefinition['terminalHosts']>;
const request = z.strictObject({
  host: z.string().max(63),
  action: z.enum(['diagnostics', 'shell']),
  command: z
    .string()
    .trim()
    .min(1)
    .max(2048)
    .regex(/^[^\p{Cc}]+$/u)
    .optional(),
});
const empty = z.strictObject({});
const health = `set -e
export LC_ALL=C
uptime=$(awk '{printf "%d",$1}' /proc/uptime)
load=$(awk '{print $1}' /proc/loadavg)
disk=$(df -P / | awk 'NR==2{printf "%d",$5}')
failed=$(systemctl --failed --no-legend --no-pager)
printf '%s %s %s %s\\n' "$uptime" "$load" "$disk" "$(printf '%s' "$failed" | awk 'END {print NR}')"`;
const fail = (text: string) => ({
  isError: true,
  output: [{ type: 'text' as const, text }],
});
const playback = z.strictObject({
  action: z
    .string()
    .regex(
      /^(?:state|stations|start|stop|play|next|prev|up|down|talk|station\/[012]|vol\/(?:100|[1-9]?\d))$/,
    ),
});
const radioState = z.object({
  station: z.int().min(0).max(2),
  playing: z.boolean(),
  volume: z.int().min(0).max(100),
  voice: z.string().max(48),
  now_playing: z.string().max(160),
});
const stations = z
  .array(z.object({ id: z.int(), name: z.string().max(64) }))
  .max(3);
const result = (data: unknown, isError = false) => ({
  isError,
  output: [{ type: 'text' as const, text: JSON.stringify(data) }],
});

export function agentTerminal(
  grants: Grants,
  guard: (
    conversation: ConversationId,
  ) => (grant: Grants[number]) => Promise<boolean>,
  dial = fleetSocket,
): ToolRegistration[] {
  const kiosk = grants.find(
    (g) =>
      (g.access === 'kiosk' || g.access === 'radio') &&
      g.host.startsWith('homepi4.'),
  );
  const fleet = grants.filter(
    (g) => g.access === 'diagnostics' || g.access === 'shell',
  );
  type Operation = {
    grant: Grants[number];
    command: string;
    capture?: 'health' | 'stations' | 'state';
  };
  const tool = (
    name: string,
    description: string,
    schema: z.ZodType,
    prepare: (args: unknown) => Operation | undefined,
  ): ToolRegistration => ({
    name,
    description,
    parameters: z.toJSONSchema(schema) as TSchema,
    replay: 'unsafe',
    execute: async (args, api, context) => {
      const operation = prepare(args);
      if (!operation) return fail('Host or action not granted.');
      const { grant, command, capture } = operation;
      const authorized = guard(api.conversationId);
      const signal = AbortSignal.any([
        AbortSignal.timeout(30000),
        ...(context.abortSignal ? [context.abortSignal] : []),
      ]);
      const checked = async () => {
        if (!(await authorized(grant)) || signal.aborted)
          throw Error('Expired');
      };
      let error = 'Terminal permission unavailable.';
      try {
        await checked();
        error =
          'Could not connect to the agent terminal. No command submitted.';
        const rex = await connectRex(
          dial(grant.host, 'crew-rex'),
          10000,
          AbortSignal.timeout(35000),
        );
        try {
          error = 'Agent account not confirmed. No command submitted.';
          if ((await rex.account()) !== 'rowbutt') return fail(error);
          error = 'Terminal permission expired. No command submitted.';
          await checked();
          error =
            'Submission or completion uncertain. Do not retry automatically.';
          const { exitCode, output } = await rex.runIsolated(
            ['timeout', '-k', '2', '20', '/bin/sh', '-c', command],
            !!capture,
            signal,
          );
          await checked();
          if (!capture) return result({ exitCode }, exitCode !== 0);
          if (exitCode !== 0 || !output) return fail(error);
          if (capture !== 'health') {
            const data = JSON.parse(
              Buffer.from(output, 'base64').toString('utf8'),
            );
            return result(
              (capture === 'stations' ? stations : radioState).parse(data),
            );
          }
          const match = /^(\d+) (\d+\.\d+) (\d+) (\d+)$/.exec(output.trim());
          if (!match) return fail('Could not verify host health.');
          return result({
            uptimeSeconds: Number(match[1]),
            load1: Number(match[2]),
            rootDiskPercent: Number(match[3]),
            failedUnits: Number(match[4]),
          });
        } finally {
          rex.close();
        }
      } catch {
        return fail(error);
      }
    },
  });
  const tools: ToolRegistration[] = [];
  if (fleet.length)
    tools.push(
      tool(
        'agent_terminal',
        `Fleet hosts: ${fleet.map((g) => `${g.host.split('.')[0]} (${g.access})`).join(', ')}. Diagnostics: omit command for uptime, load, root disk use and failed units. Shell: one line as rowbutt, only on shell grants in private superadmin web chats or superadmin schedules. Follow the task's authorization; no secrets. Returns exit code, not terminal text. Never retry an uncertain command.`,
        request,
        (args) => {
          const { host, action, command } = request.parse(args);
          const grant = fleet.find((g) => g.host.split('.')[0] === host);
          if (!grant) return;
          if (action === 'diagnostics' && !command)
            return { grant, command: health, capture: 'health' };
          if (action === 'shell' && grant.access === 'shell' && command)
            return { grant, command: `exec >/dev/null 2>&1; ${command}` };
        },
      ),
    );
  if (kiosk)
    tools.push(
      tool(
        'radio_reload_ui',
        'Refresh only the Radio Folly display on homepi4 after checking the studio page. Does not restart playback. Never retry an uncertain result.',
        empty,
        (args) => {
          empty.parse(args);
          return { grant: kiosk, command: reloadKiosk };
        },
      ),
    );
  if (kiosk?.access === 'radio')
    tools.push(
      tool(
        'radio_playback',
        'Control the physical Radio Folly player, not the household website. Read state or stations. Use start, stop, station/0..2, vol/0..100, next, prev, up, down, play (toggle) or talk (toggle voice). Check state after an uncertain result; never repeat automatically.',
        playback,
        (args) => {
          const { action } = playback.parse(args);
          const read = action === 'state' || action === 'stations';
          const url = `${radioOrigin}/${read ? '' : 'cmd/'}${action}`;
          return {
            grant: kiosk,
            capture: action === 'stations' ? 'stations' : 'state',
            command: `data=$(curl -qfsS --max-time 4 --max-filesize 2048 -X ${read ? 'GET' : 'POST'} -H 'Origin: ${radioOrigin}' '${url}') && printf '%s' "$data" | base64`,
          };
        },
      ),
    );
  return tools;
}
