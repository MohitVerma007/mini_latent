import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { SqliteDatabase } from '../db/index.js';
import { ValidationError } from '../errors.js';

const tenantPattern = /^[a-z0-9_-]{1,64}$/;
const exemptPaths = new Set(['/healthz', '/metrics', '/metrics.json']);
const mutatingMethods = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function registerTenantAudit(
  app: FastifyInstance,
  db: SqliteDatabase,
): void {
  app.decorateRequest('tenant', null);
  app.decorateRequest('auditOutcome', 'ok');
  app.decorateRequest('auditAttempted', false);

  app.addHook('onRequest', async (request) => {
    const path = request.url.split('?', 1)[0] ?? request.url;
    if (exemptPaths.has(path)) return;

    const tenant = request.headers['x-tenant'];
    if (typeof tenant !== 'string' || !tenantPattern.test(tenant)) {
      throw new ValidationError('invalid_tenant');
    }
    request.tenant = tenant;
  });

  app.addHook('onSend', async (request, reply, payload) => {
    if (
      !mutatingMethods.has(request.method) ||
      request.tenant === null ||
      request.auditAttempted
    )
      return payload;

    request.auditAttempted = true;
    const status = reply.statusCode;
    let outcome = request.auditOutcome;
    if (status >= 500) outcome = 'error';
    else if (status >= 400) outcome = 'rejected';

    try {
      db.prepare(
        `INSERT INTO audit_log
         (ts, tenant_id, method, path, request_id, status, outcome, detail_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        new Date().toISOString(),
        request.tenant,
        request.method,
        request.url,
        request.id,
        status,
        outcome,
        '{}',
      );
    } catch (error) {
      request.log.error(
        { err: error, tenant_id: request.tenant },
        'Audit insert failed; rejecting mutation response',
      );
      throw new Error('Audit insert failed');
    }
    return payload;
  });
}

export function markAuditNoop(request: FastifyRequest): void {
  request.auditOutcome = 'noop';
}
