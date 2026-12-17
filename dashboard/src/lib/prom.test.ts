import { describe, expect, it } from 'vitest';
import { parsePrometheus, sampleValue } from './prom';

describe('prometheus parser', () => {
  it('parses counters, gauges, labels, and histograms', () => {
    const text = [
      '# HELP ingest_chunks_total Chunk uploads',
      '# TYPE ingest_chunks_total counter',
      'ingest_chunks_total{outcome="ok"} 12',
      'ingest_chunks_total{outcome="conflict"} 2',
      'ingest_inflight 3',
      'slice_query_duration_seconds_bucket{le="0.01"} 4',
      'slice_query_duration_seconds_bucket{le="+Inf"} 5',
      'slice_query_duration_seconds_sum 0.042',
      'slice_query_duration_seconds_count 5',
    ].join('\n');

    const parsed = parsePrometheus(text);
    expect(sampleValue(parsed.samples, 'ingest_chunks_total', { outcome: 'ok' })).toBe(12);
    expect(sampleValue(parsed.samples, 'ingest_inflight')).toBe(3);
    expect(parsed.histograms.slice_query_duration_seconds).toEqual({
      buckets: [
        { le: '0.01', value: 4 },
        { le: '+Inf', value: 5 },
      ],
      sum: 0.042,
      count: 5,
    });
  });
});
