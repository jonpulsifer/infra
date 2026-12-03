import { expect, test } from 'bun:test';
import { metrics } from '@opentelemetry/api';
import {
  AggregationTemporality,
  DataPointType,
  InMemoryMetricExporter,
  MeterProvider,
  PeriodicExportingMetricReader,
} from '@opentelemetry/sdk-metrics';
import { reconcilerLoopCounter } from '../../src/telemetry/index.ts';

test('an instrument minted before a provider records once one is registered', async () => {
  const previous = metrics.getMeterProvider();
  metrics.disable();
  const unregistered = metrics.getMeterProvider();

  const exporter = new InMemoryMetricExporter(
    AggregationTemporality.CUMULATIVE,
  );
  const reader = new PeriodicExportingMetricReader({
    exporter,
    exportIntervalMillis: 600_000,
  });
  const provider = new MeterProvider({ readers: [reader] });

  try {
    reconcilerLoopCounter.add(1);

    expect(metrics.setGlobalMeterProvider(provider)).toBe(true);
    reconcilerLoopCounter.add(2);
    await reader.forceFlush();

    const exported = exporter
      .getMetrics()
      .flatMap((resource) => resource.scopeMetrics)
      .flatMap((scope) => scope.metrics)
      .find((metric) => metric.descriptor.name === 'reconciler_loop_total');

    if (exported?.dataPointType !== DataPointType.SUM) {
      throw new Error('reconciler_loop_total exported no sum');
    }
    expect(exported.dataPoints.map((point) => point.value)).toEqual([2]);
  } finally {
    await provider.shutdown();
    metrics.disable();
    if (previous !== unregistered) {
      metrics.setGlobalMeterProvider(previous);
    }
  }
});
