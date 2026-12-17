import 'fastify';
import type { InflightLimiter } from '../ingest/inflightLimiter.js';
import type { MetricsRegistry } from '../metrics/registry.js';

declare module 'fastify' {
  interface FastifyInstance {
    inflightLimiter: InflightLimiter;
    metrics: MetricsRegistry;
  }

  interface FastifyRequest {
    tenant: string | null;
    auditOutcome: 'ok' | 'noop' | 'rejected' | 'error';
    auditAttempted: boolean;
    inflightRelease: (() => void) | null;
    chunkMetricRecorded: boolean;
  }
}
