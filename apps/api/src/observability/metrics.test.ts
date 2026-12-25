import { describe, expect, it } from 'vitest';
import { ApiMetrics, percentile } from './metrics.ts';

const runtimeInput = {
  memory: {
    rss: 100,
    heapTotal: 80,
    heapUsed: 50,
    external: 10,
    arrayBuffers: 5
  },
  eventLoopDelayNs: {
    mean: 1_000_000,
    p95: 2_000_000,
    max: 3_000_000
  },
  postgresPool: { total: 4, idle: 2, waiting: 1 },
  redisStatus: 'ready'
};

describe('API performance metrics', () => {
  it('calculates nearest-rank percentiles and empty inputs', () => {
    expect(percentile([], 95)).toBe(0);
    expect(percentile([1, 2, 3, 4, 5], 50)).toBe(3);
    expect(percentile([1, 2, 3, 4, 5], 95)).toBe(5);
    expect(() => percentile([1], 101)).toThrow(RangeError);
  });

  it('records request counts, status classes and route latency', () => {
    const metrics = new ApiMetrics();
    metrics.record('/v1/me', 200, 12);
    metrics.record('/v1/me', 401, 20);
    metrics.record('/v1/games/neuro-cascade/spin', 500, 60);

    const snapshot = metrics.snapshot(runtimeInput);
    expect(snapshot.requestsTotal).toBe(3);
    expect(snapshot.statusCounts).toEqual({ '200': 1, '401': 1, '500': 1 });
    expect(snapshot.latencyMs.sampleCount).toBe(3);
    expect(snapshot.latencyMs.p50).toBe(20);
    expect(snapshot.latencyMs.p95).toBe(60);
    expect(snapshot.latencyMs.p99).toBe(60);
    expect(snapshot.routes).toEqual([
      { route: '/v1/me', requests: 2, errors: 0 },
      { route: '/v1/games/neuro-cascade/spin', requests: 1, errors: 1 }
    ]);
    expect(snapshot.memoryBytes.rss).toBe(100);
    expect(snapshot.eventLoopDelayMs.p95).toBe(2);
    expect(snapshot.postgresPool.waiting).toBe(1);
    expect(snapshot.redisStatus).toBe('ready');
  });

  it('caps latency samples and route cardinality', () => {
    const metrics = new ApiMetrics();
    for (let index = 0; index < 3_000; index += 1) {
      metrics.record('/route/' + index, 200, index);
    }

    const snapshot = metrics.snapshot(runtimeInput);
    expect(snapshot.requestsTotal).toBe(3_000);
    expect(snapshot.latencyMs.sampleCount).toBe(2_048);
    expect(snapshot.routes.length).toBe(64);
    expect(snapshot.latencyMs.max).toBe(2_999);
  });

  it('ignores malformed metric observations', () => {
    const metrics = new ApiMetrics();
    metrics.record('/invalid', 700, 1);
    metrics.record('/invalid', 200, Number.NaN);

    expect(metrics.snapshot(runtimeInput).requestsTotal).toBe(0);
  });
});
