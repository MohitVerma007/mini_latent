import 'fastify';
import type { InflightLimiter } from '../ingest/inflightLimiter.js';

declare module 'fastify' {
  interface FastifyInstance {
    inflightLimiter: InflightLimiter;
  }

  interface FastifyRequest {
    tenant: string | null;
    auditOutcome: 'ok' | 'noop' | 'rejected' | 'error';
    auditAttempted: boolean;
    inflightRelease: (() => void) | null;
  }
}
