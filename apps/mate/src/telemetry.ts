import { metrics } from '@opentelemetry/api';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-http';
import { resourceFromAttributes } from '@opentelemetry/resources';
import {
  AggregationType,
  MeterProvider,
  PeriodicExportingMetricReader,
  type ViewOptions,
} from '@opentelemetry/sdk-metrics';
import { ATTR_SERVICE_NAME } from '@opentelemetry/semantic-conventions';
import type { Log } from './log.ts';

export const SERVICE_NAME = 'mate';

export const EXPORT_INTERVAL_MS = 15_000;
export const EXPORT_TIMEOUT_MS = 5_000;

export const MINT_BOUNDARIES = [
  2_000, 3_000, 5_000, 7_500, 10_000, 15_000, 30_000, 60_000, 120_000, 300_000,
];

export const CONNECT_BOUNDARIES = [
  50, 100, 250, 500, 1_000, 2_500, 5_000, 10_000, 30_000, 60_000,
];

export const EXECUTOR_CALL_BOUNDARIES = [
  5, 10, 25, 50, 100, 250, 500, 1_000, 2_500, 10_000, 60_000, 600_000,
];

export const COST_BOUNDARIES = [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];

export const TURN_BOUNDARIES = [
  1_000, 5_000, 15_000, 30_000, 60_000, 120_000, 300_000, 600_000, 1_200_000,
  2_700_000,
];

export const CPU_SECONDS_BOUNDARIES = [0.1, 0.5, 1, 5, 15, 30, 60, 300, 900];

const MIB = 2 ** 20;
export const BYTE_BOUNDARIES = [
  1, 4, 16, 64, 128, 256, 512, 1_024, 2_048, 4_096, 8_192,
].map((mib) => mib * MIB);

function buckets(instrumentName: string, boundaries: number[]): ViewOptions {
  return {
    instrumentName,
    aggregation: {
      type: AggregationType.EXPLICIT_BUCKET_HISTOGRAM,
      options: { boundaries },
    },
  };
}

const VIEWS: ViewOptions[] = [
  buckets(
    'mate_discord_voice_first_audio_milliseconds',
    [100, 250, 500, 750, 1000, 1500, 2000, 3000, 5000, 10000, 30000],
  ),
  buckets(
    'mate_turn_first_token_milliseconds',
    [250, 500, 1_000, 2_500, 5_000, 10_000, 30_000, 60_000, 120_000],
  ),
  buckets('mate_turn_cost_usd', COST_BOUNDARIES),
  buckets('mate_mint_duration_milliseconds', MINT_BOUNDARIES),
  buckets('mate_exec_open_milliseconds', CONNECT_BOUNDARIES),
  buckets('mate_hands_connect_milliseconds', CONNECT_BOUNDARIES),
  buckets('mate_hands_call_milliseconds', EXECUTOR_CALL_BOUNDARIES),
  buckets('mate_turn_duration_milliseconds', TURN_BOUNDARIES),
  buckets('mate_mint_step_milliseconds', MINT_BOUNDARIES),
  buckets('mate_turn_sandbox_cpu_seconds', CPU_SECONDS_BOUNDARIES),
  buckets('mate_turn_sandbox_memory_peak_bytes', BYTE_BOUNDARIES),
  buckets('mate_turn_sandbox_io_bytes', BYTE_BOUNDARIES),
  buckets('mate_turn_sandbox_network_bytes', BYTE_BOUNDARIES),
];

type Env = Record<string, string | undefined>;

let provider: MeterProvider | null = null;

export function otlpEndpoint(env: Env): string | null {
  const raw =
    env.MATE_OTEL_ENDPOINT?.trim() || env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim();
  return raw ? raw.replace(/\/+$/, '') : null;
}

export function startTelemetry(env: Env, log: Log): boolean {
  if (provider) return true;
  const endpoint = otlpEndpoint(env);
  if (!endpoint) {
    log.info('metrics are inert; no OTLP endpoint configured');
    return false;
  }
  provider = new MeterProvider({
    resource: resourceFromAttributes({ [ATTR_SERVICE_NAME]: SERVICE_NAME }),
    views: VIEWS,
    readers: [
      new PeriodicExportingMetricReader({
        exporter: new OTLPMetricExporter({
          url: `${endpoint}/v1/metrics`,
          timeoutMillis: EXPORT_TIMEOUT_MS,
        }),
        exportIntervalMillis: EXPORT_INTERVAL_MS,
      }),
    ],
  });
  metrics.setGlobalMeterProvider(provider);
  log.info('metrics exporting', { endpoint, intervalMs: EXPORT_INTERVAL_MS });
  return true;
}

export async function stopTelemetry(): Promise<void> {
  const current = provider;
  provider = null;
  if (!current) return;
  metrics.disable();
  await current.shutdown();
}
