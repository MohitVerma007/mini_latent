import 'fastify';

declare module 'fastify' {
  interface FastifyRequest {
    tenant: string | null;
    auditOutcome: 'ok' | 'noop' | 'rejected' | 'error';
    auditAttempted: boolean;
  }
}
