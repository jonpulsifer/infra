import { expect, test } from 'bun:test';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import {
  ROOT_CONVERSATION_ID,
  type ToolExecutionApi,
} from '@earendil-works/pi-durable';
import { REX_PROTOCOL } from '@repo/rex-client';
import RexSocket from 'rex-ws';
import { agentTerminal } from '../src/agent-terminal.ts';
import { fleetHosts, registry } from '../src/rex-hosts.ts';

const host = 'homepi4.example.ts.net';
const api = { conversationId: ROOT_CONVERSATION_ID } as ToolExecutionApi;
test('only enabled fleet identities are grantable, not aliases, removed devices or personal terminals', () => {
  const config = {
    rexHost: 'rex.example.ts.net',
    rexTallboyHost: 'tallboy-rex.example.ts.net',
    rexFleetHosts: ['homepi4'],
  };
  const { rows } = registry(config);
  const row = rows.find((r) => r.host === host)!;
  row.name = 'display';
  expect(fleetHosts(config, rows)).toEqual([host]);
  expect(fleetHosts({ ...config, rexFleetHosts: ['forge'] }, rows)).toEqual([]);
  row.enabled = false;
  expect(fleetHosts(config, rows)).toEqual([]);
});

test('agent commands verify the fleet account and current grant, return only structured results and clean up the isolated session', async () => {
  let account = 'jawn';
  let allow = true;
  let revoke = false;
  let content = '100 0.51 23 1\n';
  const targets: string[] = [];
  const methods: string[] = [];
  const commands: string[][] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(req, s) {
      if (
        !s.upgrade(req, { headers: { 'sec-websocket-protocol': REX_PROTOCOL } })
      )
        return new Response('bad');
    },
    websocket: {
      message(ws, raw) {
        const m = JSON.parse(String(raw));
        if (m.type === 'hello') {
          ws.send(
            JSON.stringify({
              type: 'welcome',
              protocol: REX_PROTOCOL,
              api_revision: 31,
            }),
          );
          return;
        }
        methods.push(m.method);
        let payload: unknown = {};
        if (m.method === 'server.whoami') {
          if (revoke) allow = false;
          payload = { account };
        }
        if (m.method === 'session.create') {
          commands.push(
            m.payload.initial_windows[0].layout.block.options.command,
          );
          payload = {
            session_id: 'new',
            initial_windows: [{ block_ids: ['block'] }],
          };
        }
        if (m.method === 'block.method')
          payload =
            m.payload.method === 'process'
              ? { last_exit: { exit_code: 0 } }
              : { content };
        ws.send(JSON.stringify({ type: 'response', id: m.id, payload }));
      },
    },
  });
  try {
    const make = (
      access: 'diagnostics' | 'shell' | 'kiosk' | 'radio',
      index = 0,
    ) =>
      agentTerminal(
        [{ host, access }],
        () => async () => allow,
        (target, proxy) => {
          targets.push(`${proxy}:${target}`);
          return new RexSocket(
            server.url.href.replace('http:', 'ws:'),
            REX_PROTOCOL,
          );
        },
      )[index]!;
    const health = make('diagnostics');
    const query = { host: 'homepi4', action: 'diagnostics' };
    const shell = {
      host: 'homepi4',
      action: 'shell',
      command: `printf 'done'`,
    };
    for (const input of [
      shell,
      { ...query, host: 'forge' },
      { ...query, command: 'uname' },
    ])
      expect(
        (await health.execute(input, api, BACKGROUND_CONTEXT)).isError,
      ).toBe(true);
    expect(targets).toEqual([]);
    expect((await health.execute(query, api, BACKGROUND_CONTEXT)).isError).toBe(
      true,
    );
    account = 'rowbutt';
    revoke = true;
    expect((await health.execute(query, api, BACKGROUND_CONTEXT)).isError).toBe(
      true,
    );
    expect(commands).toEqual([]);
    allow = true;
    revoke = false;
    const result = await health.execute(query, api, BACKGROUND_CONTEXT);
    expect(result.output).toEqual([
      {
        type: 'text',
        text: JSON.stringify({
          uptimeSeconds: 100,
          load1: 0.51,
          rootDiskPercent: 23,
          failedUnits: 1,
        }),
      },
    ]);
    expect(commands[0]?.at(-1)).toContain('/proc/loadavg');
    const terminal = make('shell');
    await expect(
      terminal.execute(
        { ...shell, command: 'first\nnext' },
        api,
        BACKGROUND_CONTEXT,
      ),
    ).rejects.toThrow();
    expect(
      (await terminal.execute(shell, api, BACKGROUND_CONTEXT)).output,
    ).toEqual([{ type: 'text', text: '{"exitCode":0}' }]);
    expect(commands[1]?.at(-1)).toEndWith(shell.command);
    const kiosk = make('kiosk');
    expect(kiosk.name).toBe('radio_reload_ui');
    await expect(
      kiosk.execute(shell, api, BACKGROUND_CONTEXT),
    ).rejects.toThrow();
    await kiosk.execute({}, api, BACKGROUND_CONTEXT);
    expect(commands[2]?.at(-1)).toContain(
      'http://radiopi0.lolwtf.ca:8077/studio',
    );
    expect(commands[2]?.at(-1)).toContain(
      '&& sudo -n systemctl try-restart cage-tty1.service',
    );
    expect(targets.at(-1)).toBe(`crew-rex:${host}`);
    revoke = true;
    expect((await kiosk.execute({}, api, BACKGROUND_CONTEXT)).isError).toBe(
      true,
    );
    expect(commands).toHaveLength(3);
    allow = true;
    revoke = false;
    expect(commands[2]?.at(-1)).not.toMatch(
      /radio-folly.service|\/cmd\/|reboot|ssh /,
    );
    const playback = make('radio', 1);
    expect(playback.name).toBe('radio_playback');
    for (const action of [
      'station/3',
      'vol/101',
      'stop; reboot',
      'state\n',
      '../studio',
      'http://example.invalid',
    ])
      await expect(
        playback.execute({ action }, api, BACKGROUND_CONTEXT),
      ).rejects.toThrow();
    expect(commands).toHaveLength(3);
    const state = {
      playing: true,
      station: 1,
      volume: 25,
      voice: '',
      now_playing: 'Track',
    };
    content = Buffer.from(
      JSON.stringify({ ...state, internal: 'not returned' }),
    ).toString('base64');
    const played = await playback.execute(
      { action: 'station/1' },
      api,
      BACKGROUND_CONTEXT,
    );
    expect(played.output).toEqual([
      {
        type: 'text',
        text: JSON.stringify({
          station: 1,
          playing: true,
          volume: 25,
          voice: '',
          now_playing: 'Track',
        }),
      },
    ]);
    expect(commands[3]?.at(-1)).toContain(
      "-X POST -H 'Origin: http://radiopi0.lolwtf.ca:8077' 'http://radiopi0.lolwtf.ca:8077/cmd/station/1'",
    );
    content = 'untrusted output';
    expect(
      (await playback.execute({ action: 'state' }, api, BACKGROUND_CONTEXT))
        .isError,
    ).toBe(true);
    expect(commands[4]?.at(-1)).toContain('-X GET');
    expect(new Set(targets)).toEqual(new Set([`crew-rex:${host}`]));
    expect(methods.filter((m) => m === 'session.destroy')).toHaveLength(5);
    expect(methods).not.toContain('session.list');
  } finally {
    await server.stop(true);
  }
});
