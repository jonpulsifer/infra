import { describe, expect, test } from 'bun:test';
import type { SpeechSocket } from '@repo/mate-voice-speech';
import { Type } from 'typebox';
import { ConfigError, readEdgeConfig, readMateRole } from '../src/config.ts';
import { startEdge } from '../src/edge.ts';
import { RecordingLog } from './support.ts';

const TOKEN = 'a'.repeat(43);

class FakeSpeechSocket {
  readyState = 1;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  readonly sent: string[] = [];
  constructor() {
    queueMicrotask(() => this.onopen?.({} as Event));
  }
  send(data: string) {
    this.sent.push(data);
  }
  close(code?: number, reason?: string) {
    this.readyState = 3;
    this.onclose?.({ code: code ?? 1000, reason: reason ?? '' } as CloseEvent);
  }
}

describe('mate edge role', () => {
  test('readMateRole defaults to primary and rejects unknown roles', () => {
    expect(readMateRole({})).toBe('primary');
    expect(readMateRole({ MATE_ROLE: 'EDGE' })).toBe('edge');
    expect(() => readMateRole({ MATE_ROLE: 'worker' })).toThrow(ConfigError);
  });

  test('readEdgeConfig parses stateless device voice config without Discord', () => {
    const cfg = readEdgeConfig({
      MATE_ELEVENLABS_KEY_FILE: '/var/run/mate/elevenlabs/key',
      MATE_WEB_VOICE_ID: 'WxSn1mAg3IRQM6KmJoAQ',
      MATE_VOICE_REALTIME_MODEL: 'eleven_realtime_v1_max',
      MATE_DEVICE_VOICE_TOKEN_FILE: '/var/run/mate/device-voice/token',
    });
    expect(cfg.port).toBe(8080);
    expect(cfg.webPort).toBe(8081);
    expect(cfg.deviceVoiceTokenFile).toBe('/var/run/mate/device-voice/token');
    expect(cfg.voice.realtime?.model).toBe('eleven_realtime_v1_max');
    expect(cfg.mcpServers).toEqual([]);
    const server = {
      name: 'weather',
      url: 'http://weather.test/mcp',
      access: 'read-only' as const,
      speaker: ['forecast'],
    };

    const withWeather = readEdgeConfig({
      MATE_ELEVENLABS_KEY_FILE: '/var/run/mate/elevenlabs/key',
      MATE_WEB_VOICE_ID: 'WxSn1mAg3IRQM6KmJoAQ',
      MATE_VOICE_REALTIME_MODEL: 'eleven_realtime_v1_max',
      MATE_DEVICE_VOICE_TOKEN_FILE: '/var/run/mate/device-voice/token',
      MATE_MCP_SERVERS: JSON.stringify([
        server,
        { ...server, name: 'other', speaker: undefined },
        { name: 'notes', url: 'https://notes.test/mcp', access: 'owner' },
      ]),
    });
    expect(withWeather.mcpServers).toEqual([server]);

    expect(() =>
      readEdgeConfig({
        MATE_WEB_VOICE_ID: 'WxSn1mAg3IRQM6KmJoAQ',
        MATE_VOICE_REALTIME_MODEL: 'eleven_realtime_v1_max',
        MATE_DEVICE_VOICE_TOKEN_FILE: '/var/run/mate/device-voice/token',
      }),
    ).toThrow('MATE_ELEVENLABS_KEY_FILE');
    expect(() =>
      readEdgeConfig({
        MATE_ELEVENLABS_KEY_FILE: '/var/run/mate/elevenlabs/key',
        MATE_WEB_VOICE_ID: 'WxSn1mAg3IRQM6KmJoAQ',
        MATE_DEVICE_VOICE_TOKEN_FILE: '/var/run/mate/device-voice/token',
      }),
    ).toThrow('MATE_VOICE_REALTIME_MODEL');
    expect(() =>
      readEdgeConfig({
        MATE_ELEVENLABS_KEY_FILE: '/var/run/mate/elevenlabs/key',
        MATE_WEB_VOICE_ID: 'WxSn1mAg3IRQM6KmJoAQ',
        MATE_VOICE_REALTIME_MODEL: 'eleven_realtime_v1_max',
      }),
    ).toThrow('MATE_DEVICE_VOICE_TOKEN_FILE');
  });

  test('startEdge serves /healthz and authenticates /talk/device WebSockets', async () => {
    let hasKey = true;
    let hasToken = true;
    const sockets: FakeSpeechSocket[] = [];
    const cfg = readEdgeConfig({
      MATE_PORT: '8080',
      MATE_WEB_PORT: '8081',
      MATE_ELEVENLABS_KEY_FILE: '/unused/key',
      MATE_WEB_VOICE_ID: 'WxSn1mAg3IRQM6KmJoAQ',
      MATE_VOICE_REALTIME_MODEL: 'eleven_realtime_v1_max',
      MATE_DEVICE_VOICE_TOKEN_FILE: '/unused/token',
    });

    const edge = startEdge(
      { ...cfg, port: 0, webPort: 0 },
      {
        log: new RecordingLog(),
        connect: () => {
          const s = new FakeSpeechSocket();
          sockets.push(s);
          return s as unknown as SpeechSocket;
        },
        readKey: async () => 'eleven-key',
        readDeviceToken: async () => TOKEN,
        deviceTools: () =>
          ['weather_forecast', 'start_task'].map((name) => ({
            name,
            speaker: name === 'weather_forecast',
            description: name,
            parameters: Type.Object({}),
            replay: 'unsafe' as const,
            execute: async () => ({ output: [] }),
          })),
        keyPresent: () => hasKey,
        tokenPresent: () => hasToken,
      },
    );

    try {
      const okHealth = await fetch(`http://127.0.0.1:${edge.port}/healthz`);
      expect(okHealth.status).toBe(200);

      const missHealth = await fetch(`http://127.0.0.1:${edge.port}/other`);
      expect(missHealth.status).toBe(404);

      hasKey = false;
      expect(
        (await fetch(`http://127.0.0.1:${edge.port}/healthz`)).status,
      ).toBe(503);
      hasKey = true;
      hasToken = false;
      expect(
        (await fetch(`http://127.0.0.1:${edge.port}/healthz`)).status,
      ).toBe(503);
      hasToken = true;

      const unknownWeb = await fetch(`http://127.0.0.1:${edge.webPort}/api/me`);
      expect(unknownWeb.status).toBe(404);

      const unauth = await fetch(
        `http://127.0.0.1:${edge.webPort}/talk/device`,
      );
      expect(unauth.status).toBe(401);

      const noUpgrade = await fetch(
        `http://127.0.0.1:${edge.webPort}/talk/device`,
        {
          headers: { authorization: `Bearer ${TOKEN}` },
        },
      );
      expect(noUpgrade.status).toBe(426);

      await new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${edge.webPort}/talk/device`, {
          headers: { authorization: `Bearer ${TOKEN}` },
        } as unknown as string[]);
        ws.onopen = async () => {
          for (let i = 0; i < 20 && sockets.length === 0; i++) {
            await Bun.sleep(5);
          }
          sockets[0]?.onmessage?.({
            data: JSON.stringify({ type: 'session.created' }),
          } as MessageEvent);
          await Bun.sleep(5);
          ws.close();
          resolve();
        };
        ws.onerror = () => reject(new Error('WebSocket failed to open'));
      });
      expect(sockets.length).toBe(1);
      const update = JSON.parse(sockets[0]!.sent[0]!) as {
        type: string;
        session: { tools: { name: string }[] };
      };
      expect(update.type).toBe('session.update');
      expect(update.session.tools.map((t) => t.name)).toEqual([
        'weather_forecast',
      ]);
    } finally {
      await edge.stop();
    }
  });
});
