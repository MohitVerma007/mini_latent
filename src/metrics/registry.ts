interface HistogramState {
  buckets: number[];
  counts: number[];
  count: number;
  sum: number;
  max: number;
}

export interface HistogramSummary {
  count: number;
  sum: number;
  p50: number;
  p99: number;
}

function labelText(labels: Record<string, string>): string {
  const entries = Object.entries(labels).sort(([left], [right]) => left.localeCompare(right));
  if (entries.length === 0) return '';
  return `{${entries.map(([key, value]) => `${key}="${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('\n', '\\n')}"`).join(',')}}`;
}

export class MetricsRegistry {
  private readonly counters = new Map<string, { name: string; labels: Record<string, string>; value: number }>();
  private readonly gauges = new Map<string, number>();
  private readonly histograms = new Map<string, HistogramState>();

  constructor() {
    for (const outcome of ['ok', 'noop', 'conflict', 'gap', 'invalid']) this.increment('ingest_chunks_total', { outcome }, 0);
    for (const outcome of ['ok', 'noop', 'error']) this.increment('dataset_exports_total', { outcome }, 0);
    for (const name of ['ingest_retries_total', 'ingest_backpressure_429_total', 'verify_failures_total']) this.increment(name, {}, 0);
    this.setGauge('ingest_inflight', 0); this.setGauge('sessions_open', 0);
    this.defineHistogram('slice_query_duration_seconds', [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2, 5]);
    this.defineHistogram('slice_chunks_touched', [0, 1, 2, 4, 8, 16, 32, 64, 128, 256, 512]);
  }

  increment(name: string, labels: Record<string, string> = {}, amount = 1): void {
    const key = `${name}${labelText(labels)}`;
    const existing = this.counters.get(key);
    this.counters.set(key, { name, labels: { ...labels }, value: (existing?.value ?? 0) + amount });
  }

  setGauge(name: string, value: number): void { this.gauges.set(name, value); }

  defineHistogram(name: string, buckets: number[]): void {
    if (this.histograms.has(name)) return;
    const sorted = [...buckets].sort((a, b) => a - b);
    this.histograms.set(name, { buckets: sorted, counts: sorted.map(() => 0), count: 0, sum: 0, max: 0 });
  }

  observe(name: string, value: number): void {
    const state = this.histograms.get(name);
    if (!state || !Number.isFinite(value) || value < 0) return;
    state.count++;
    state.sum += value;
    state.max = Math.max(state.max, value);
    const index = state.buckets.findIndex((bound) => value <= bound);
    if (index >= 0) state.counts[index] = (state.counts[index] ?? 0) + 1;
  }

  histogramSummary(name: string): HistogramSummary {
    const state = this.histograms.get(name);
    if (!state) return { count: 0, sum: 0, p50: 0, p99: 0 };
    return { count: state.count, sum: state.sum, p50: this.quantile(state, 0.5), p99: this.quantile(state, 0.99) };
  }

  snapshot(): { counters: Record<string, number>; gauges: Record<string, number>; histograms: Record<string, HistogramSummary> } {
    const counters: Record<string, number> = {};
    for (const value of this.counters.values()) counters[`${value.name}${labelText(value.labels)}`] = value.value;
    const histograms: Record<string, HistogramSummary> = {};
    for (const name of this.histograms.keys()) histograms[name] = this.histogramSummary(name);
    return { counters, gauges: Object.fromEntries(this.gauges), histograms };
  }

  prometheus(): string {
    const lines = [
      '# HELP ingest_chunks_total Chunk upload requests by outcome.', '# TYPE ingest_chunks_total counter',
      '# HELP ingest_retries_total Idempotent retries across ingest mutations.', '# TYPE ingest_retries_total counter',
      '# HELP ingest_rejected_total Rejected ingest requests by reason.', '# TYPE ingest_rejected_total counter',
      '# HELP ingest_backpressure_429_total Chunk requests rejected by backpressure.', '# TYPE ingest_backpressure_429_total counter',
      '# HELP ingest_inflight Current chunk uploads holding a slot.', '# TYPE ingest_inflight gauge',
      '# HELP sessions_open Current OPEN session count.', '# TYPE sessions_open gauge',
      '# HELP slice_query_duration_seconds Slice query duration.', '# TYPE slice_query_duration_seconds histogram',
      '# HELP slice_chunks_touched Chunks read by a slice query.', '# TYPE slice_chunks_touched histogram',
      '# HELP dataset_exports_total Dataset exports by outcome.', '# TYPE dataset_exports_total counter',
      '# HELP verify_failures_total Failed dataset verification requests.', '# TYPE verify_failures_total counter',
    ];
    for (const counter of this.counters.values()) lines.push(`${counter.name}${labelText(counter.labels)} ${counter.value}`);
    for (const [name, value] of this.gauges) lines.push(`${name} ${value}`);
    for (const [name, histogram] of this.histograms) {
      let cumulative = 0;
      histogram.buckets.forEach((bound, index) => {
        cumulative += histogram.counts[index] ?? 0;
        lines.push(`${name}_bucket{le="${bound}"} ${cumulative}`);
      });
      lines.push(`${name}_bucket{le="+Inf"} ${histogram.count}`, `${name}_sum ${histogram.sum}`, `${name}_count ${histogram.count}`);
    }
    return `${lines.join('\n')}\n`;
  }

  private quantile(state: HistogramState, quantile: number): number {
    if (state.count === 0) return 0;
    const target = Math.max(1, quantile * state.count);
    let cumulative = 0;
    let lower = 0;
    for (let index = 0; index < state.buckets.length; index++) {
      const bound = state.buckets[index]!;
      const inBucket = state.counts[index] ?? 0;
      if (cumulative + inBucket >= target) {
        if (inBucket === 0) return bound;
        return lower + ((target - cumulative) / inBucket) * (bound - lower);
      }
      cumulative += inBucket;
      lower = bound;
    }
    return Math.max(state.max, lower);
  }
}
