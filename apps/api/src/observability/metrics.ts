import { monitorEventLoopDelay } from 'node:perf_hooks';

const LATENCY_SAMPLE_CAPACITY = 2_048;
const ROUTE_SAMPLE_CAPACITY = 64;

export interface ApiMetricSnapshot {
  capturedAt: string;
  uptimeSeconds: number;
  requestsTotal: number;
  statusCounts: Readonly<Record<string, number>>;
  latencyMs: {
    sampleCount: number;
    p50: number;
    p95: number;
    p99: number;
    max: number;
  };
  routes: ReadonlyArray<{
    route: string;
    requests: number;
    errors: number;
  }>;
  memoryBytes: {
    rss: number;
    heapTotal: number;
    heapUsed: number;
    external: number;
    arrayBuffers: number;
  };
  eventLoopDelayMs: {
    mean: number;
    p95: number;
    max: number;
  };
  postgresPool: {
    total: number;
    idle: number;
    waiting: number;
  };
  redisStatus: string;
}

export function percentile(values: readonly number[], percent: number): number {
  if (
    !Number.isFinite(percent) ||
    percent < 0 ||
    percent > 100
  ) {
    throw new RangeError('percent must be between 0 and 100.');
  }
  if (values.length === 0) return 0;

  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.max(0, Math.ceil((percent / 100) * sorted.length) - 1);
  return sorted[index] ?? 0;
}

type RouteAggregate = {
  route: string;
  requests: number;
  errors: number;
};

export class ApiMetrics {
  private readonly startedAt = Date.now();
  private readonly latencies = new Float64Array(LATENCY_SAMPLE_CAPACITY);
  private latencyCursor = 0;
  private latencyCount = 0;
  private requestsTotal = 0;
  private readonly statusCounts = new Map<number, number>();
  private readonly routes = new Map<string, RouteAggregate>();

  public record(route: string, statusCode: number, durationMs: number): void {
    if (
      !Number.isSafeInteger(statusCode) ||
      statusCode < 100 ||
      statusCode > 599 ||
      !Number.isFinite(durationMs) ||
      durationMs < 0
    ) {
      return;
    }

    const safeRoute = route.trim().slice(0, 128) || 'unmatched';
    this.requestsTotal += 1;
    this.statusCounts.set(statusCode, (this.statusCounts.get(statusCode) ?? 0) + 1);

    this.latencies[this.latencyCursor] = durationMs;
    this.latencyCursor = (this.latencyCursor + 1) % LATENCY_SAMPLE_CAPACITY;
    this.latencyCount = Math.min(this.latencyCount + 1, LATENCY_SAMPLE_CAPACITY);

    const aggregate = this.routes.get(safeRoute);
    if (aggregate) {
      aggregate.requests += 1;
      if (statusCode >= 500) aggregate.errors += 1;
      return;
    }

    if (this.routes.size < ROUTE_SAMPLE_CAPACITY) {
      this.routes.set(safeRoute, {
        route: safeRoute,
        requests: 1,
        errors: statusCode >= 500 ? 1 : 0
      });
    }
  }

  public snapshot(input: {
    memory: NodeJS.MemoryUsage;
    eventLoopDelayNs: { mean: number; p95: number; max: number };
    postgresPool: { total: number; idle: number; waiting: number };
    redisStatus: string;
  }): ApiMetricSnapshot {
    const samples = this.readLatencies();
    const sortedStatuses: Record<string, number> = {};
    for (const [status, count] of [...this.statusCounts.entries()].sort((a, b) => a[0] - b[0])) {
      sortedStatuses[String(status)] = count;
    }

    return {
      capturedAt: new Date().toISOString(),
      uptimeSeconds: Math.max(0, Math.floor((Date.now() - this.startedAt) / 1_000)),
      requestsTotal: this.requestsTotal,
      statusCounts: Object.freeze(sortedStatuses),
      latencyMs: {
        sampleCount: samples.length,
        p50: percentile(samples, 50),
        p95: percentile(samples, 95),
        p99: percentile(samples, 99),
        max: samples.length > 0 ? Math.max(...samples) : 0
      },
      routes: Object.freeze(
        [...this.routes.values()]
          .map((route) => Object.freeze({ ...route }))
          .sort((a, b) => b.requests - a.requests)
      ),
      memoryBytes: {
        rss: input.memory.rss,
        heapTotal: input.memory.heapTotal,
        heapUsed: input.memory.heapUsed,
        external: input.memory.external,
        arrayBuffers: input.memory.arrayBuffers
      },
      eventLoopDelayMs: {
        mean: Number.isFinite(input.eventLoopDelayNs.mean)
          ? input.eventLoopDelayNs.mean / 1_000_000
          : 0,
        p95: Number.isFinite(input.eventLoopDelayNs.p95)
          ? input.eventLoopDelayNs.p95 / 1_000_000
          : 0,
        max: Number.isFinite(input.eventLoopDelayNs.max)
          ? input.eventLoopDelayNs.max / 1_000_000
          : 0
      },
      postgresPool: Object.freeze({ ...input.postgresPool }),
      redisStatus: input.redisStatus
    };
  }

  private readLatencies(): number[] {
    const values: number[] = [];
    if (this.latencyCount === 0) return values;

    const start = this.latencyCount === LATENCY_SAMPLE_CAPACITY
      ? this.latencyCursor
      : 0;
    for (let offset = 0; offset < this.latencyCount; offset += 1) {
      const index = (start + offset) % LATENCY_SAMPLE_CAPACITY;
      values.push(this.latencies[index] ?? 0);
    }
    return values;
  }
}

export const apiMetrics = new ApiMetrics();
export const eventLoopHistogram = monitorEventLoopDelay({ resolution: 20 });
let eventLoopMonitoringEnabled = false;

export function startEventLoopMonitoring(): void {
  if (eventLoopMonitoringEnabled) return;
  eventLoopHistogram.enable();
  eventLoopMonitoringEnabled = true;
}

export function stopEventLoopMonitoring(): void {
  if (!eventLoopMonitoringEnabled) return;
  eventLoopHistogram.disable();
  eventLoopMonitoringEnabled = false;
}

export function getRuntimeMetrics(input: {
  postgresPool: { total: number; idle: number; waiting: number };
  redisStatus: string;
}): ApiMetricSnapshot {
  return apiMetrics.snapshot({
    memory: process.memoryUsage(),
    eventLoopDelayNs: {
      mean: eventLoopHistogram.mean,
      p95: eventLoopHistogram.percentile(95),
      max: eventLoopHistogram.max
    },
    postgresPool: input.postgresPool,
    redisStatus: input.redisStatus
  });
}
