import { describe, expect, test } from 'bun:test';
import { FATAL_CLOSE_CODES } from '../src/gateway.ts';
import { silentLog } from '../src/log.ts';
import { getInstruments } from '../src/metrics.ts';
import {
  CONNECT_BOUNDARIES,
  COST_BOUNDARIES,
  EXECUTOR_CALL_BOUNDARIES,
  MINT_BOUNDARIES,
  otlpEndpoint,
  startTelemetry,
  stopTelemetry,
} from '../src/telemetry.ts';

function boundsOf(body: string, metric: string): number[] {
  const payload = JSON.parse(body) as {
    resourceMetrics: {
      scopeMetrics: {
        metrics: {
          name: string;
          histogram?: { dataPoints: { explicitBounds: number[] }[] };
        }[];
      }[];
    }[];
  };
  return (
    payload.resourceMetrics
      .flatMap((resource) => resource.scopeMetrics)
      .flatMap((scope) => scope.metrics)
      .find((one) => one.name === metric)?.histogram?.dataPoints[0]
      ?.explicitBounds ?? []
  );
}

describe('the OTLP endpoint', () => {
  test('Crew keeps its own name and falls back to the standard one', () => {
    expect(otlpEndpoint({ MATE_OTEL_ENDPOINT: 'http://a:4318' })).toBe(
      'http://a:4318',
    );
    expect(otlpEndpoint({ OTEL_EXPORTER_OTLP_ENDPOINT: 'http://b:4318' })).toBe(
      'http://b:4318',
    );
    expect(
      otlpEndpoint({
        MATE_OTEL_ENDPOINT: 'http://a:4318',
        OTEL_EXPORTER_OTLP_ENDPOINT: 'http://b:4318',
      }),
    ).toBe('http://a:4318');
  });

  test('a trailing slash is dropped, so the signal path is never doubled', () => {
    expect(otlpEndpoint({ MATE_OTEL_ENDPOINT: 'http://a:4318//' })).toBe(
      'http://a:4318',
    );
  });

  test('unset or blank is no endpoint at all', () => {
    expect(otlpEndpoint({})).toBeNull();
    expect(otlpEndpoint({ MATE_OTEL_ENDPOINT: '   ' })).toBeNull();
  });
});

describe('the SDK', () => {
  test('registers nothing without an endpoint, so a test run exports nothing', async () => {
    expect(startTelemetry({}, silentLog)).toBe(false);
    await stopTelemetry();
  });

  test('an instrument minted after the SDK reaches the collector, and the exit flushes it', async () => {
    const bodies: string[] = [];
    const collector = Bun.serve({
      port: 0,
      fetch: async (request) => {
        bodies.push(await request.text());
        return new Response(null, { status: 200 });
      },
    });
    try {
      getInstruments().turnStarted('operator', 'interactive');
      expect(
        startTelemetry(
          { MATE_OTEL_ENDPOINT: `http://localhost:${collector.port}` },
          silentLog,
        ),
      ).toBe(true);
      getInstruments().gatewayClosed(4004, true);
      getInstruments().discordVoice('interrupt');
      getInstruments().discordVoice('first_audio', 350);
      getInstruments().minted('ok', { source: 'fresh', mintMs: 42_000 });
      getInstruments().executorConnected('ok', {
        reconnect: false,
        execOpenMs: 420,
        connectMs: 510,
      });
      getInstruments().executorCall('exec', 'ok', 90_000);
      getInstruments().turnEnded('end_turn', { costUsd: 0.4 });
      getInstruments().chatgpt({
        signedIn: true,
        expiresAt: Date.now() + 3_600_000,
      });
      getInstruments().modelRouted('fallback', 'limit');
      getInstruments().modelUsage('aperture/gpt-6-luna', 'operator', {
        input: 40,
        cacheRead: 50,
        cacheWrite: 10,
        output: 10,
      });
      getInstruments().primaryFailed('transient');
      getInstruments().primaryUp(false);
      getInstruments().inboundDropped('slack', 'stale');
      await stopTelemetry();
    } finally {
      collector.stop(true);
      getInstruments().chatgpt(null);
      getInstruments().primaryUp(null);
    }

    expect(bodies).toHaveLength(1);
    const sent = bodies[0] ?? '';
    expect(sent).toContain('mate_gateway_closes_total');
    expect(sent).toContain('mate_discord_voice_events_total');
    expect(sent).toContain('interrupt');
    expect(sent).not.toMatch(/voiceCall|voiceSession/);
    expect(
      boundsOf(sent, 'mate_discord_voice_first_audio_milliseconds'),
    ).toContain(500);
    expect(sent).toContain('4004');
    expect(sent).toContain('mate_mint_duration_milliseconds');
    expect(sent).toContain('mate_exec_open_milliseconds');
    expect(sent).toContain('mate_chatgpt_signed_in');
    expect(sent).toContain('mate_chatgpt_token_expiry_seconds');
    expect(sent).toContain('mate_model_routes_total');
    expect(sent).toContain('mate_model_messages_total');
    expect(sent).toContain('mate_model_tokens_total');
    expect(sent).toContain('aperture/gpt-6-luna');
    expect(sent).toContain('mate_model_primary_failures_total');
    expect(sent).toContain('mate_model_primary_up');
    expect(sent).toContain('mate_inbound_dropped_total');
    expect(sent).not.toContain('mate_attach_duration_milliseconds');
    expect(sent).toContain('service.name');
    expect(boundsOf(sent, 'mate_mint_duration_milliseconds')).toEqual([
      ...MINT_BOUNDARIES,
    ]);
    for (const name of [
      'mate_exec_open_milliseconds',
      'mate_hands_connect_milliseconds',
    ]) {
      expect(boundsOf(sent, name)).toEqual([...CONNECT_BOUNDARIES]);
    }
    expect(boundsOf(sent, 'mate_hands_call_milliseconds')).toEqual([
      ...EXECUTOR_CALL_BOUNDARIES,
    ]);
    expect(boundsOf(sent, 'mate_turn_cost_usd')).toEqual([...COST_BOUNDARIES]);
  });
});

describe('the fatal close codes', () => {
  test('are exactly the ones the PrometheusRule calls configuration errors', () => {
    expect([...FATAL_CLOSE_CODES].sort((a, b) => a - b)).toEqual([
      4004, 4010, 4011, 4012, 4013, 4014,
    ]);
  });
});
